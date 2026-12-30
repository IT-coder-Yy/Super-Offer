use crate::{
    audio::{AudioCommand, AudioHost},
    backup,
    browser::{BrowserCommand, BrowserEvent, BrowserHost},
    domain::*,
    files,
    interview::{InterviewCommand, InterviewHost},
    knowledge::KnowledgeCommand,
    model::{Runtime, SaveProvider},
    source::{SourceCommand, SourceHost},
    store::Store,
    updates::{self, Updates},
    vault::SystemVault,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

struct Host {
    runtime: Result<Arc<Runtime>>,
    updates: Updates,
    pending: Mutex<Option<backup::Prepared>>,
    browser: Option<Arc<BrowserHost>>,
    source: Arc<SourceHost>,
    interview: Arc<InterviewHost>,
    audio: Arc<AudioHost>,
    transitions: tokio::sync::RwLock<()>,
}
impl Host {
    fn activity(&self) -> Value {
        json!({"browser":self.browser.as_ref().is_some_and(|b| b.is_active()),"source":self.source.has_active(),"interview":self.interview.has_active(),"audio":self.audio.has_active()})
    }
    fn is_active(&self) -> bool {
        self.browser.as_ref().is_some_and(|b| b.is_active())
            || self.source.has_active()
            || self.interview.has_active()
            || self.audio.has_active()
    }
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Snapshot,
    CheckUpdate,
    DownloadUpdate {
        token: String,
    },
    ApplyUpdate {
        token: String,
        has_unsaved_edits: bool,
    },
    UpdateReady {
        token: String,
        version: semver::Version,
    },
    RecoveryPath,
    RecoverProgram {
        confirmed: bool,
        #[serde(default)]
        use_backup: bool,
    },
    Mutate {
        dataset_id: String,
        operation_id: String,
        mutation: Mutation,
    },
    ValidateResume {
        name: String,
        bytes: Vec<u8>,
    },
    ImportAsset {
        dataset_id: String,
        name: String,
        bytes: Vec<u8>,
        asset_kind: AssetKind,
    },
    SaveProvider {
        dataset_id: String,
        config: SaveProvider,
    },
    StartTask {
        dataset_id: String,
        input: TaskInput,
    },
    CancelTask {
        dataset_id: String,
        task_id: String,
    },
    CancelContext {
        dataset_id: String,
        context_id: String,
    },
    Browser {
        dataset_id: String,
        command: BrowserCommand,
    },
    SourceSelect {
        dataset_id: String,
        is_directory: bool,
    },
    Source {
        dataset_id: String,
        command: SourceCommand,
    },
    Interview {
        dataset_id: String,
        command: InterviewCommand,
    },
    Knowledge {
        dataset_id: String,
        command: KnowledgeCommand,
    },
    Audio {
        dataset_id: String,
        command: AudioCommand,
    },
    AudioSelect {
        dataset_id: String,
    },
    MaterialUsage {
        dataset_id: String,
    },
    CleanCopy {
        dataset_id: String,
        asset_id: String,
        confirmed: bool,
    },
    BackupCreate {
        include_audio: bool,
        include_source: bool,
    },
    BackupSaveAs {
        backup_id: String,
    },
    RestorePreview {
        bytes: Vec<u8>,
    },
    RestoreSelect,
    RestoreCancel,
    RestoreCommit {
        token: String,
        confirmed: bool,
        has_unsaved_edits: bool,
    },
    Exit {
        confirmed: bool,
    },
}
pub(crate) fn local_url(url: &tauri::Url) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none())
        || (matches!(url.scheme(), "http" | "https")
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none())
        || (cfg!(debug_assertions)
            && url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port() == Some(1420))
}
fn knowledge_reference(conn: &rusqlite::Connection, url: &tauri::Url) -> Result<bool> {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Ok(false);
    }
    if matches!(
        url.as_str(),
        "https://github.com/IT-coder-Yy/Super-Offer"
            | "https://creativecommons.org/licenses/by/4.0/"
    ) {
        return Ok(true);
    }
    let mut query =
        conn.prepare("SELECT DISTINCT json_extract(data,'$.sourceUrl') FROM question_versions")?;
    for source in query.query_map([], |row| row.get::<_, String>(0))? {
        if tauri::Url::parse(&source?).as_ref() == Ok(url) {
            return Ok(true);
        }
    }
    Ok(false)
}
#[cfg(test)]
mod tests {
    use super::local_url;
    #[test]
    fn ipc_origin_requires_exact_local_scheme_host_and_port() {
        for url in ["tauri://localhost/", "http://tauri.localhost/"] {
            assert!(local_url(&url.parse().unwrap()));
        }
        for url in [
            "https://example.test/",
            "http://tauri.localhost:9000/",
            "tauri://other/",
            "https://127.0.0.1:1420/",
        ] {
            assert!(!local_url(&url.parse().unwrap()));
        }
    }
    #[test]
    fn mac_reference_opener_accepts_only_saved_https_sources_and_attribution() {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(dir.path()).unwrap();
        let source: String = store
            .conn
            .query_row(
                "SELECT json_extract(data,'$.sourceUrl') FROM question_versions LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        for address in [
            source.as_str(),
            "https://github.com/IT-coder-Yy/Super-Offer",
            "https://creativecommons.org/licenses/by/4.0/",
        ] {
            assert!(super::knowledge_reference(&store.conn, &address.parse().unwrap()).unwrap());
        }
        for address in [
            "https://example.test/",
            "file:///tmp/file",
            "https://user@github.com/IT-coder-Yy/Super-Offer",
        ] {
            assert!(!super::knowledge_reference(&store.conn, &address.parse().unwrap()).unwrap());
        }
    }
}
#[tauri::command]
async fn request(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Host>,
    request: Request,
) -> Result<Value> {
    if window.label() != "main"
        || !local_url(
            &window
                .url()
                .map_err(|_| AppError::new("AUTH_REQUIRED", "无法核对当前窗口。"))?,
        )
    {
        return Err(AppError::new("AUTH_REQUIRED", "此页面没有本地业务权限。"));
    }
    if host.runtime.is_err() {
        match request {
            Request::Exit { confirmed: true } => {
                app.exit(0);
                return Ok(json!(true));
            }
            Request::RecoveryPath => return Ok(json!(host.updates.recovery_path())),
            Request::RecoverProgram {
                confirmed: true,
                use_backup,
            } => return host.updates.recover(&app, use_backup),
            _ => {}
        }
    }
    let runtime = host.runtime.as_ref().map_err(Clone::clone)?;
    // 恢复独占数据集切换；其它请求可并发，停止不会被正在填写或导入的请求挡住。
    // 特别覆盖原生选择对话框尚未返回、或浏览器连接正在建立时的恢复竞态。
    let restoring = matches!(
        &request,
        Request::RestoreCommit { .. } | Request::ApplyUpdate { .. }
    );
    let _restore_guard = if restoring {
        // 让正在刷新的界面先读完快照，不能无限等待文件选择窗口。
        let wait = std::time::Duration::from_millis(250);
        Some(
            tokio::time::timeout(wait, host.transitions.write())
                .await
                .map_err(|_| {
                    AppError::new(
                        "TASK_ACTIVE",
                        "请先完成当前操作或关闭文件选择窗口，再恢复备份或应用更新。",
                    )
                })?,
        )
    } else {
        None
    };
    let _request_guard = if restoring {
        None
    } else {
        Some(host.transitions.read().await)
    };
    if host.updates.switching()
        && !matches!(
            request,
            Request::Snapshot | Request::UpdateReady { .. } | Request::Exit { .. }
        )
    {
        return Err(AppError::new(
            "UPDATE_PENDING",
            "新版正在核对工作区，请稍候。",
        ));
    }
    match &request {
        // 查询和下载只用更新目录，不让慢网占住工作区，阻塞备份恢复。
        Request::CheckUpdate => {
            drop(_request_guard);
            return host.updates.check(&app).await;
        }
        Request::DownloadUpdate { token } => {
            drop(_request_guard);
            host.updates.download(&app, token).await?;
            return Ok(json!(true));
        }
        Request::ApplyUpdate {
            token,
            has_unsaved_edits,
        } => {
            if *has_unsaved_edits
                || host.is_active()
                || host
                    .pending
                    .lock()
                    .map_err(|_| AppError::invalid("恢复预检状态异常。"))?
                    .is_some()
            {
                return Err(AppError::new(
                    "TASK_ACTIVE",
                    "请先处理草稿、活动任务及恢复预检，下载内容会保留。",
                ));
            }
            if let Some(token) = host.updates.apply(&app, &*runtime.lock()?, token)? {
                if let Err(e) = updates::navigate(&window, Some(&token)) {
                    host.updates.timeout(&app, &token)?;
                    return Err(e);
                }
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                    let host = app.state::<Host>();
                    let _guard = host.transitions.write().await;
                    if host.updates.timeout(&app, &token).unwrap_or(false) {
                        let _ = updates::navigate(&window, None);
                    }
                });
            }
            return Ok(json!(true));
        }
        Request::UpdateReady { token, version } => {
            host.updates.confirm(token, version)?;
            if let Ok(store) = runtime.lock()
                && let Err(error) = crate::audio::retry_cleanup(&store)
            {
                store.log(&error.code);
            }
            return Ok(json!(true));
        }
        _ => {}
    }
    let workspace_revision = || -> Result<_> {
        let store = runtime.lock()?;
        Ok((
            store.dataset_id.clone(),
            crate::store::revision(&store.conn)?,
        ))
    };
    // 采样分片只写已打开的 WAV。工作区通知的修订号不可读时，已交付的尾帧也要写完。
    let changes = !matches!(
        &request,
        Request::Snapshot
            | Request::ValidateResume { .. }
            | Request::Audio {
                command: AudioCommand::VoiceChunk { .. },
                ..
            }
    );
    // 用户主动停止时先中止工作，即使工作区通知的修订号暂时读不到。
    let stopping = matches!(
        &request,
        Request::CancelTask { .. }
            | Request::CancelContext { .. }
            | Request::Audio {
                command: AudioCommand::Stop { .. } | AudioCommand::CancelVoice { .. },
                ..
            }
            | Request::Interview {
                command: InterviewCommand::Stop { .. },
                ..
            }
            | Request::Source {
                command: SourceCommand::Cancel { .. },
                ..
            }
    );
    let previous = if changes && !stopping {
        Some(workspace_revision().or_else(|error| {
            if let Request::Audio {
                dataset_id,
                command: AudioCommand::SealVoice { job_id },
            } = &request
            {
                // 封存请求到达时这个作业已结束采样，入口报错也要归还对应采集器。
                host.audio.release_finished_capture(dataset_id, job_id)?;
            }
            Err(error)
        })?)
    } else {
        None
    };
    let result = match request {
        Request::Snapshot => {
            let (snapshot, path) = {
                let store = runtime.lock()?;
                (store.snapshot()?, store.root.to_string_lossy().into_owned())
            };
            Ok(
                json!({"state":snapshot,"providerStatus":runtime.provider_status()?,"dataDirectory":path,"activity":host.activity(),"update":host.updates.info()?}),
            )
        }
        Request::Mutate {
            dataset_id,
            operation_id,
            mutation,
        } => {
            if let (Some(browser), Mutation::UpdateApplication { id, .. }) =
                (&host.browser, &mutation)
            {
                let browser = Arc::clone(browser);
                let id = id.clone();
                tokio::task::spawn_blocking(move || {
                    browser.update_application(&dataset_id, &operation_id, &id, mutation)
                })
                .await
                .map_err(|_| AppError::new("BROWSER_FAILED", "申请更新中断，请刷新核对。"))?
            } else {
                runtime.lock()?.mutate(&operation_id, &dataset_id, mutation)
            }
        }
        Request::ValidateResume { name, bytes } => {
            files::validate_resume(&name, &bytes)?;
            Ok(json!(true))
        }
        Request::ImportAsset {
            dataset_id,
            name,
            bytes,
            asset_kind,
        } => Ok(serde_json::to_value(runtime.lock()?.import_asset(
            &dataset_id,
            &name,
            &bytes,
            asset_kind,
        )?)?),
        Request::SaveProvider { dataset_id, config } => Ok(serde_json::to_value(
            runtime.save_provider(&dataset_id, config)?,
        )?),
        Request::StartTask { dataset_id, input } => {
            Ok(serde_json::to_value(runtime.start(&dataset_id, input)?)?)
        }
        Request::CancelTask {
            dataset_id,
            task_id,
        } => Ok(serde_json::to_value(
            runtime.cancel(&dataset_id, &task_id)?,
        )?),
        Request::CancelContext {
            dataset_id,
            context_id,
        } => {
            runtime.cancel_context(&dataset_id, &context_id)?;
            Ok(json!(true))
        }
        Request::Browser {
            dataset_id,
            command,
        } => {
            host.browser
                .as_ref()
                .ok_or_else(|| AppError::new("BROWSER_FAILED", "浏览器服务不可用。"))?
                .handle(&dataset_id, command)
                .await
        }
        Request::SourceSelect {
            dataset_id,
            is_directory,
        } => {
            if runtime.lock()?.dataset_id != dataset_id {
                return Err(AppError::new("STALE_TASK", "数据集已经变化。"));
            }
            let dialog = app.dialog().file().set_title(if is_directory {
                "选择只读导入的项目目录"
            } else {
                "选择项目 ZIP"
            });
            let path = if is_directory {
                dialog.blocking_pick_folder()
            } else {
                dialog.add_filter("项目 ZIP", &["zip"]).blocking_pick_file()
            };
            match path {
                Some(path) => Ok(serde_json::to_value(
                    host.source.select(
                        &dataset_id,
                        path.into_path()
                            .map_err(|_| AppError::invalid("请选择本地项目。"))?,
                        is_directory,
                    )?,
                )?),
                None => Ok(Value::Null),
            }
        }
        Request::Source {
            dataset_id,
            command,
        } => {
            let source = Arc::clone(&host.source);
            let runtime = Arc::clone(runtime);
            tokio::task::spawn_blocking(move || source.handle(&runtime, &dataset_id, command))
                .await
                .map_err(|_| AppError::new("SOURCE_FAILED", "项目操作中断，已保存内容保留。"))?
        }
        Request::Interview {
            dataset_id,
            command,
        } => {
            let interview = Arc::clone(&host.interview);
            let runtime = Arc::clone(runtime);
            tokio::task::spawn_blocking(move || interview.handle(&runtime, &dataset_id, command))
                .await
                .map_err(|_| AppError::new("INTERVIEW_FAILED", "面试操作中断，已保存回答保留。"))?
        }
        Request::Knowledge {
            dataset_id,
            command,
        } => crate::knowledge::handle(&mut *runtime.lock()?, &dataset_id, command),
        Request::Audio {
            dataset_id,
            command,
        } => host.audio.handle(runtime, &dataset_id, command).await,
        Request::AudioSelect { dataset_id } => {
            crate::source::check_dataset(&*runtime.lock()?, &dataset_id)?;
            let audio = Arc::clone(&host.audio);
            let runtime = Arc::clone(runtime);
            let dialog_app = app.clone();
            tokio::task::spawn_blocking(move || {
                let selected = dialog_app
                    .dialog()
                    .file()
                    .set_title("选择面试音频")
                    .add_filter("MP3、WAV、M4A", &["mp3", "wav", "m4a"])
                    .blocking_pick_file();
                let Some(file) = selected else {
                    return Ok(Value::Null);
                };
                let path = file
                    .into_path()
                    .map_err(|_| AppError::invalid("请选择本地音频文件。"))?;
                audio.import_path(&runtime, &dataset_id, &path)
            })
            .await
            .map_err(|_| AppError::new("AUDIO_FAILED", "音频导入中断。"))?
        }
        Request::MaterialUsage { dataset_id } => {
            let store = runtime.lock()?;
            crate::source::check_dataset(&store, &dataset_id)?;
            crate::materials::usage(&store)
        }
        Request::CleanCopy {
            dataset_id,
            asset_id,
            confirmed,
        } => crate::materials::clean(runtime, &host.source, &dataset_id, &asset_id, confirmed),
        Request::BackupCreate {
            include_audio,
            include_source,
        } => Ok(serde_json::to_value(backup::export(
            &*runtime.lock()?,
            include_audio,
            include_source,
        )?)?),
        Request::BackupSaveAs { backup_id } => {
            let destination = app
                .dialog()
                .file()
                .set_title("将备份另存为")
                .set_file_name("Super-Offer.superoffer")
                .add_filter("Super-Offer 备份", &["superoffer"])
                .blocking_save_file();
            if let Some(path) = destination {
                let path = path
                    .into_path()
                    .map_err(|_| AppError::invalid("请选择本地文件。"))?;
                backup::copy_backup(&*runtime.lock()?, &backup_id, &path)?;
                Ok(json!({"saved":true,"path":path.to_string_lossy()}))
            } else {
                Ok(json!({"saved":false}))
            }
        }
        Request::RestorePreview { bytes } => {
            let prepared = backup::prepare(&*runtime.lock()?, &bytes)?;
            let value = serde_json::to_value(&prepared.preview)?;
            *host
                .pending
                .lock()
                .map_err(|_| AppError::invalid("恢复预检状态异常。"))? = Some(prepared);
            Ok(value)
        }
        Request::RestoreSelect => {
            let selected = app
                .dialog()
                .file()
                .set_title("选择 Super-Offer 备份")
                .add_filter("Super-Offer 备份", &["superoffer"])
                .blocking_pick_file();
            if let Some(path) = selected {
                let prepared = backup::prepare_path(
                    &*runtime.lock()?,
                    &path
                        .into_path()
                        .map_err(|_| AppError::invalid("请选择本地备份。"))?,
                )?;
                let value = serde_json::to_value(&prepared.preview)?;
                *host
                    .pending
                    .lock()
                    .map_err(|_| AppError::invalid("恢复预检状态异常。"))? = Some(prepared);
                Ok(value)
            } else {
                Ok(Value::Null)
            }
        }
        Request::RestoreCancel => {
            host.pending
                .lock()
                .map_err(|_| AppError::invalid("恢复预检状态异常。"))?
                .take();
            Ok(json!(true))
        }
        Request::RestoreCommit {
            token,
            confirmed,
            has_unsaved_edits,
        } => {
            if host.is_active() {
                return Err(AppError::new(
                    "TASK_ACTIVE",
                    "请先停止填写、项目导入、面试生成和录音转写，再恢复备份。",
                ));
            }
            let prepared = host
                .pending
                .lock()
                .map_err(|_| AppError::invalid("恢复预检状态异常。"))?
                .take()
                .ok_or_else(|| AppError::new("PREVIEW_REQUIRED", "请先重新选择备份并核对范围。"))?;
            if let Some(browser) = &host.browser {
                browser.shutdown()?;
            }
            host.source.cancel_all();
            host.interview.cancel_all();
            host.audio.cancel_all();
            Ok(serde_json::to_value(backup::commit(
                &mut *runtime.lock()?,
                prepared,
                &token,
                confirmed,
                has_unsaved_edits,
            )?)?)
        }
        Request::Exit { confirmed } => {
            if !confirmed {
                return Err(AppError::new(
                    "CONFIRMATION_REQUIRED",
                    "请先处理未保存内容。",
                ));
            }
            if let Some(browser) = &host.browser {
                browser.shutdown()?;
            }
            host.source.cancel_all();
            host.interview.cancel_all();
            host.audio.cancel_all();
            let (dataset, tasks) = {
                let store = runtime.lock()?;
                (store.dataset_id.clone(), store.snapshot()?.tasks)
            };
            for task in tasks.into_iter().filter(|t| t.status == "running") {
                runtime.cancel(&dataset, &task.id)?;
            }
            app.exit(0);
            Ok(json!(true))
        }
        Request::RecoveryPath
        | Request::RecoverProgram { .. }
        | Request::CheckUpdate
        | Request::DownloadUpdate { .. }
        | Request::ApplyUpdate { .. }
        | Request::UpdateReady { .. } => Err(AppError::invalid("此操作与当前更新状态不符。")),
    };
    if let Err(error) = &result
        && let Ok(store) = runtime.lock()
    {
        store.log(&error.code);
    }
    if result.is_ok()
        && match previous {
            Some(previous) => previous != workspace_revision()?,
            None => stopping,
        }
    {
        let _ = app.emit("state-changed", json!({"contractVersion":CONTRACT_VERSION}));
    }
    result
}

// WebKitGTK 即使播放静音视频也会创建音频输出。缓存可能指向上次 AppImage
// 的临时挂载点，必须实际加载插件，仅查注册表无法判断本次能否使用。
#[cfg(target_os = "linux")]
fn can_play_intro() -> bool {
    use std::ffi::{c_char, c_int, c_void};
    use std::ptr::{null, null_mut};

    #[link(name = "libgstreamer-1.0.so.0", modifiers = "+verbatim")]
    unsafe extern "C" {
        fn gst_init_check(
            argc: *mut c_int,
            argv: *mut *mut *mut c_char,
            error: *mut *mut c_void,
        ) -> c_int;
        fn gst_element_factory_make(factory: *const c_char, name: *const c_char) -> *mut c_void;
        fn gst_object_unref(object: *mut c_void);
    }

    // SAFETY: 初始化参数和实例名均可为空。工厂名是静态 C 字符串，每个实例只释放一次。
    unsafe {
        if gst_init_check(null_mut(), null_mut(), null_mut()) == 0 {
            return false;
        }
        for name in [
            c"fakesink",
            c"appsrc",
            c"appsink",
            c"playbin3",
            c"autoaudiosink",
            c"audioconvert",
            c"audioresample",
            c"volume",
            c"matroskademux",
            c"vp8dec",
            c"videoconvert",
            c"videoscale",
        ] {
            let element = gst_element_factory_make(name.as_ptr(), null());
            if element.is_null() {
                return false;
            }
            gst_object_unref(element);
        }
        true
    }
}

pub fn run() {
    let mut context = tauri::generate_context!();
    let assets = updates::Interface::attach(&mut context);
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let data_root = std::env::var_os("SUPER_OFFER_DATA_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_data_dir()?);
            let handle = app.handle().clone();
            let updates = Updates::new(&data_root, assets, app.handle());
            let runtime = Store::open_with(data_root, |root| updates.startup(root, app.handle()))
                .map(|store| {
                    Runtime::new(
                        store,
                        Arc::new(SystemVault),
                        Arc::new(move |task| {
                            let _ = handle.emit("model-task-updated", task);
                        }),
                    )
                });
            if let Ok(runtime) = &runtime {
                let handle = app.handle().clone();
                let runtime = Arc::clone(runtime);
                tauri::async_runtime::spawn(runtime.watch_stop_recovery(move || {
                    let _ =
                        handle.emit("state-changed", json!({"contractVersion":CONTRACT_VERSION}));
                }));
            }
            let resources = if cfg!(debug_assertions) {
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../.s0-work/browser-runtime")
            } else {
                app.path().resource_dir()?.join("browser-runtime")
            };
            let handle = app.handle().clone();
            let browser = runtime.as_ref().ok().map(|runtime| {
                BrowserHost::new(
                    Arc::clone(runtime),
                    resources.join(if cfg!(windows) { "node.exe" } else { "node" }),
                    resources.join("browser/host.mjs"),
                    Arc::new(move |event| {
                        match event {
                            BrowserEvent::Ready => {
                                if let Some(window) = handle.get_webview_window("main") {
                                    let _ = window.minimize();
                                }
                            }
                            BrowserEvent::Return => {
                                if let Some(window) = handle.get_webview_window("main") {
                                    let _ = window.unminimize();
                                    let _ = window.show();
                                    let _ = window.set_focus();
                                }
                            }
                            BrowserEvent::Changed => {}
                        }
                        let _ = handle
                            .emit("state-changed", json!({"contractVersion":CONTRACT_VERSION}));
                    }),
                )
            });
            let audio = Arc::new(AudioHost::default());
            app.manage(Host {
                runtime,
                updates,
                pending: Mutex::new(None),
                browser,
                source: Arc::new(SourceHost::new()),
                interview: Arc::new(InterviewHost::new()),
                audio: Arc::clone(&audio),
                transitions: tokio::sync::RwLock::new(()),
            });
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .ok_or("缺少主窗口配置。")?;
            let window =
                tauri::WebviewWindowBuilder::from_config(app, config)?.on_navigation(local_url);
            #[cfg(target_os = "linux")]
            let window = window.initialization_script(format!(
                "window.__SUPER_OFFER_WEBM__ = {};",
                can_play_intro()
            ));
            let window = if cfg!(target_os = "macos") {
                let handle = app.handle().clone();
                window.on_new_window(move |url, _| {
                    let host = handle.state::<Host>();
                    if let Ok(runtime) = &host.runtime
                        && runtime
                            .lock()
                            .and_then(|store| knowledge_reference(&store.conn, &url))
                            .unwrap_or(false)
                        && !std::process::Command::new("/usr/bin/open")
                            .arg(url.as_str())
                            .status()
                            .is_ok_and(|s| s.success())
                    {
                        handle
                            .dialog()
                            .message("无法打开系统浏览器，请复制题源链接后打开。")
                            .show(|_| {});
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
            } else {
                window
            };
            window
                .on_permission_request(move |view, kind| {
                    use tauri::webview::{PermissionKind, PermissionResponse};
                    if kind == PermissionKind::Microphone
                        && view.label() == "main"
                        && audio.microphone_requested()
                    {
                        if cfg!(target_os = "linux") {
                            PermissionResponse::Allow
                        } else {
                            PermissionResponse::Default
                        }
                    } else {
                        PermissionResponse::Deny
                    }
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("request-close", ());
            }
        })
        .invoke_handler(tauri::generate_handler![request])
        .run(context)
        .expect("无法启动桌面窗口");
}
