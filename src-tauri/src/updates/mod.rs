mod assets;
mod recovery;
mod release;
mod state;

use crate::{
    domain::*,
    store::{Store, atomic_write},
};
pub use assets::Interface;
use release::{FINGERPRINT, PACKAGE, Signed, invalid};
use semver::Version;
use serde_json::{Value, json};
use state::{Native, State, Trial, busy};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, WebviewWindow};

pub(crate) fn needed_for_rollback(store: &Store, job: &str) -> Result<bool> {
    let state = State::read(&store.root.join("updates/state.json"))?;
    Ok(state
        .native
        .is_some_and(|n| n.candidate == store.dataset_id && n.voices.contains_key(job)))
}

#[cfg(test)]
pub(crate) fn prepare_test_upgrade(store: &Store) -> Result<Native> {
    Native::prepare(
        store,
        Version::new(1, 0, 0),
        Version::new(1, 1, 0),
        serde_json::from_str(r#"{"body":"","signature":""}"#).unwrap(),
    )
}

struct Offer {
    token: String,
    signed: Signed,
    hot: bool,
    downloaded: Option<Vec<u8>>,
    previous: Option<Signed>,
}

pub struct Updates {
    dir: PathBuf,
    assets: Interface,
    host: Version,
    state: Mutex<State>,
    offer: tokio::sync::Mutex<Option<Offer>>,
}

impl Updates {
    pub fn new(root: &Path, assets: Interface, app: &AppHandle) -> Self {
        Self {
            dir: root.join("updates"),
            assets,
            host: app.package_info().version.clone(),
            state: Mutex::default(),
            offer: Default::default(),
        }
    }

    fn state(&self) -> Result<State> {
        self.state.lock().map(|s| s.clone()).map_err(|_| invalid())
    }
    fn save(&self, state: State) -> Result<()> {
        state.save(&self.dir.join("state.json"))?;
        *self.state.lock().map_err(|_| invalid())? = state;
        Ok(())
    }

    fn ui(&self, v: &Version) -> PathBuf {
        self.dir.join(format!("ui-{v}.zip"))
    }
    fn recovery(&self, v: &Version) -> PathBuf {
        self.dir.join(format!("restore-{v}.{PACKAGE}"))
    }

    fn restore_ui(&self, app: &AppHandle, state: &mut State) -> Result<()> {
        let Some(ref current) = state.current else {
            return self.assets.replace(None);
        };
        let files = (|| {
            let r = current.release(app)?;
            if !r.hot(&self.host, FINGERPRINT.unwrap_or(""), None) {
                return Err(invalid());
            }
            let (_, bytes) = r.ui.cached(app, &r.version, &self.ui(&r.version))?;
            assets::unpack(&bytes)
        })();
        match files {
            Ok(files) => self.assets.replace(Some(files)),
            Err(_) => {
                self.assets.replace(None)?;
                state.current = None;
                state.message = "旧界面缓存无法核实，已使用安装包内的界面。".into();
                Ok(())
            }
        }
    }

    pub fn startup(&self, root: &Path, app: &AppHandle) -> Result<()> {
        if recovery::standalone(app) {
            return Err(AppError::new(
                "UPDATE_RECOVERY",
                "当前为独立恢复程序。请先退出主程序。仅在升级未完成时可以离线恢复上一版本。",
            ));
        }
        let path = self.dir.join("state.json");
        if !path.try_exists()? && !path.with_extension("backup").try_exists()? {
            return Ok(());
        }
        let mut state = State::read(&path)?;
        state.reject_ui();
        state.start_native(root, &path, &self.host)?;
        if state.native.is_none() {
            self.restore_ui(app, &mut state)?;
        }
        self.save(state)
    }

    pub fn info(&self) -> Result<Value> {
        let s = self.state()?;
        let native = s.native.as_ref().and_then(|n| n.boot.as_ref());
        let ui = s.trial.as_ref();
        let version = if let Some(trial) = ui {
            trial.version.clone()
        } else if let Some(current) = s.current.as_ref().filter(|_| native.is_none()) {
            current.version()?
        } else {
            self.host.clone()
        };
        Ok(
            json!({"enabled":release::enabled(),"native":self.host,"version":version,"message":s.message,
            "token":native.or_else(||ui.map(|t|&t.token)), "switchingUi":ui.is_some()}),
        )
    }
    pub fn switching(&self) -> bool {
        self.state
            .lock()
            .map(|s| s.native.is_some() || s.trial.is_some())
            .unwrap_or(true)
    }

    pub async fn check(&self, app: &AppHandle) -> Result<Value> {
        if !release::enabled() {
            return Err(AppError::new("UPDATE_DISABLED", "此构建未配置发行公钥。"));
        }
        let mut slot = self.offer.try_lock().map_err(|_| busy())?;
        let signed = Signed::fetch(app, None).await?;
        let r = signed.release(app)?;
        let s = self.state()?;
        let current = s
            .current
            .as_ref()
            .map(Signed::version)
            .transpose()?
            .unwrap_or_else(|| self.host.clone());
        if r.version <= current {
            *slot = None;
            return Ok(Value::Null);
        }
        let hot = r.hot(&self.host, FINGERPRINT.unwrap_or(""), s.failed.as_ref());
        let token = id();
        let info =
            json!({"token":token,"version":r.version,"hot":hot,"bytes":r.artifact(hot).bytes});
        *slot = Some(Offer {
            token,
            signed,
            hot,
            downloaded: None,
            previous: None,
        });
        Ok(info)
    }

    pub async fn download(&self, app: &AppHandle, token: &str) -> Result<()> {
        let mut slot = self.offer.try_lock().map_err(|_| busy())?;
        let plan = slot
            .as_mut()
            .filter(|o| o.token == token)
            .ok_or_else(invalid)?;
        let r = plan.signed.release(app)?;
        let data = r.download(app, plan.hot).await?;
        fs::create_dir_all(&self.dir)?;
        if !plan.hot {
            // 必须先取得运行中原生版本的已签名安装件，恢复不依赖网络或新程序能否启动。
            let signed = Signed::fetch(app, Some(&self.host)).await?;
            let prior = signed.release(app)?;
            if prior.version != self.host || Some(prior.fingerprint.as_str()) != FINGERPRINT {
                return Err(invalid());
            }
            let bytes = prior.download(app, false).await?;
            let path = self.recovery(&self.host);
            atomic_write(&path, &bytes)?;
            #[cfg(target_os = "linux")]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
            }
            plan.previous = Some(signed);
        }
        plan.downloaded = Some(data);
        Ok(())
    }

    pub fn apply(&self, app: &AppHandle, store: &Store, token: &str) -> Result<Option<String>> {
        let mut offer = self.offer.try_lock().map_err(|_| busy())?;
        let plan = offer
            .as_ref()
            .filter(|o| o.token == token)
            .ok_or_else(invalid)?;
        let data = plan.downloaded.as_ref().ok_or_else(invalid)?;
        let r = plan.signed.release(app)?;
        let installer = r.artifact(plan.hot).verify(app, &r.version, data)?;
        let mut state = self.state()?;
        if self.switching() {
            return Err(busy());
        }
        if plan.hot {
            // 验签失败必须直接拒绝。已验签但不能加载的界面才改走整包。
            let Ok(files) = assets::unpack(data) else {
                state.failed = Some(r.version);
                state.message = "界面包无法加载，已保留当前版本。请改用完整安装包。".into();
                let error = AppError::new("UPDATE_UI", &state.message);
                self.save(state)?;
                *offer = None;
                return Err(error);
            };
            state::snapshot(store)?;
            atomic_write(&self.ui(&r.version), data)?;
            let token = id();
            state.trial = Some(Trial {
                token: token.clone(),
                version: r.version,
                signed: plan.signed.clone(),
            });
            self.save(state)?;
            self.assets.replace(Some(files))?;
            *offer = None;
            return Ok(Some(token));
        }

        let previous = plan.previous.as_ref().ok_or_else(invalid)?;
        self.old_package(app, previous, &self.host)?;
        state.native = Some(Native::prepare(
            store,
            self.host.clone(),
            r.version,
            previous.clone(),
        )?);
        recovery::prepare(app, &self.dir)?;
        self.save(state.clone())?;
        if let Err(error) = installer.install(data) {
            if recovery::needs_recovery(app, &error) {
                return Err(AppError::new(
                    "UPDATE_RECOVERY",
                    "安装中断，原程序未能恢复。请退出并打开保留的独立恢复程序。",
                ));
            }
            state.reverted = state.native.take().map(|n| n.to);
            self.save(state)?;
            return Err(AppError::new(
                "UPDATE_INSTALL",
                "安装未能启动。当前程序和原数据已保留。",
            ));
        }
        app.restart()
    }

    fn old_package(
        &self,
        app: &AppHandle,
        signed: &Signed,
        version: &Version,
    ) -> Result<(tauri_plugin_updater::Update, Vec<u8>)> {
        let r = signed.release(app)?;
        if r.version != *version {
            return Err(invalid());
        }
        r.full.cached(app, version, &self.recovery(version))
    }

    pub fn recovery_path(&self) -> Option<String> {
        let s = State::read(&self.dir.join("state.json")).ok()?;
        let n = s.native?;
        (n.to == self.host || n.from == self.host)
            .then(|| self.recovery(&n.from).to_string_lossy().into_owned())
    }
    pub fn recover(&self, app: &AppHandle, use_backup: bool) -> Result<Value> {
        let root = self.dir.parent().ok_or_else(invalid)?;
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(root.join("workspace.lock"))?;
        lock.try_lock().map_err(|_| busy())?;
        let path = self.dir.join("state.json");
        let mut state = State::read(&path)?;
        let n = state.native.as_mut().ok_or_else(invalid)?;
        if (n.to != self.host && n.from != self.host)
            || n.from >= n.to
            || (recovery::standalone(app) && n.from != self.host)
        {
            return Err(invalid());
        }
        let (installer, bytes) = self.old_package(app, &n.installer, &n.from)?;
        if n.validate(root, true).is_err() {
            n.restore_backup(root, use_backup)?;
        }
        n.rollback = true;
        state.save(&path)?;
        recovery::install(app, installer, &bytes)?;
        drop(lock);
        #[cfg(unix)]
        if let Some(program) = recovery::original(app) {
            std::process::Command::new(program).spawn()?;
            app.exit(0);
            return Ok(Value::Null);
        }
        app.restart()
    }

    pub fn confirm(&self, token: &str, version: &Version) -> Result<()> {
        let mut s = self.state()?;
        if let Some(t) = s
            .trial
            .take()
            .filter(|t| t.token == token && &t.version == version)
        {
            s.current = Some(t.signed);
            s.message = "界面已更新。升级前的完整备份已保留。".into();
        } else if s
            .native
            .as_ref()
            .is_some_and(|n| n.boot.as_deref() == Some(token) && &n.to == version)
        {
            s = State {
                message: "完整升级已确认，原工作区和恢复安装件已保留。".into(),
                ..Default::default()
            };
        } else {
            return Err(invalid());
        }
        self.save(s)
    }

    pub fn timeout(&self, app: &AppHandle, token: &str) -> Result<bool> {
        let mut state = self.state()?;
        if state.trial.as_ref().is_none_or(|t| t.token != token) {
            return Ok(false);
        }
        state.reject_ui();
        self.restore_ui(app, &mut state)?;
        self.save(state)?;
        Ok(true)
    }
}

pub fn navigate(window: &WebviewWindow, token: Option<&str>) -> Result<()> {
    let mut url = window.url().map_err(|_| invalid())?;
    if !super::desktop::local_url(&url) {
        return Err(invalid());
    }
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    url.query_pairs_mut()
        .append_pair("activation", token.unwrap_or("recovered"));
    window
        .navigate(url)
        .map_err(|_| AppError::new("UPDATE_RELOAD", "未能切换界面，请重启恢复。"))
}
