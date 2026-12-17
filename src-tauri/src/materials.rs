use crate::{
    domain::*,
    safe_fs::{Entry, SafeDir},
    source::{SourceCommand, SourceHost, SourceVersion},
    store::{Store, bump, get, list, put},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{ffi::OsStr, io::ErrorKind, path::Path, sync::Arc};

fn ordinary_size(dir: &SafeDir, name: &str) -> Result<Option<u64>> {
    match dir.open_child(OsStr::new(name)) {
        Ok(Entry::File(f)) => Ok(Some(f.metadata()?.len())),
        Ok(_) => Err(AppError::invalid("受管副本路径不是普通文件。")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn usage(store: &Store) -> Result<Value> {
    let dir = SafeDir::open_root(&store.dir().join("assets"))?;
    let mut entries = Vec::new();
    let mut audio_bytes = 0;
    let mut source_bytes = 0;
    let mut unknown_sizes = 0;
    for asset in list::<FileAsset>(&store.conn, "assets")? {
        if asset.kind == AssetKind::Resume {
            continue;
        }
        uuid::Uuid::parse_str(&asset.id).map_err(|_| AppError::invalid("材料标识不正确。"))?;
        let live = ordinary_size(&dir, &asset.id);
        let staged = ordinary_size(&dir, &format!(".cleanup-{}", asset.id));
        let measured = live.is_ok() && staged.is_ok();
        unknown_sizes += usize::from(!measured);
        let live = live.ok().flatten();
        let staged = staged.ok().flatten();
        let bytes = live.unwrap_or(0) + staged.unwrap_or(0);
        if asset.kind == AssetKind::Audio {
            audio_bytes += bytes;
        } else {
            source_bytes += bytes;
        }
        let state = if staged.is_some() {
            "cleanup_pending"
        } else if store.asset_is_borrowed(&asset.id)
            || asset.kind == AssetKind::Audio && crate::audio::asset_in_use(&store.conn, &asset.id)?
        {
            "in_use"
        } else if !measured {
            "unreadable"
        } else if live.is_none() && asset.status == AssetStatus::Available {
            "missing"
        } else {
            match asset.status {
                AssetStatus::Available => "available",
                AssetStatus::Missing => "missing",
                AssetStatus::ExcludedByUser => "excluded_by_user",
                AssetStatus::Cleaned => "cleaned",
            }
        };
        entries.push(
            json!({"id":asset.id,"kind":asset.kind,"name":asset.name,"bytes":measured.then_some(bytes),"status":state}),
        );
    }
    // 升级后，被占用的待清理录音可能只留在上一份工作区。
    let mut voices = store.conn.prepare(
        "SELECT id, json_extract(data,'$.status') FROM audio_jobs WHERE json_extract(data,'$.kind')='voice'",
    )?.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<std::collections::BTreeMap<_, _>>>()?;
    let voice_dir = store.dir().join("voice-temp");
    let mut voice_bytes = 0;
    if voice_dir.try_exists()? {
        let voice = SafeDir::open_root(&voice_dir)?;
        for item in voice.names(usize::MAX)? {
            let file = Path::new(&item);
            if file.extension().and_then(|s| s.to_str()) != Some("wav") {
                continue;
            }
            let Some(id) = file
                .file_stem()
                .and_then(|s| s.to_str())
                .filter(|v| uuid::Uuid::parse_str(v).is_ok())
            else {
                continue;
            };
            let bytes = ordinary_size(&voice, &format!("{id}.wav")).ok().flatten();
            unknown_sizes += usize::from(bytes.is_none());
            voice_bytes += bytes.unwrap_or_default();
            let state = match voices.remove(id).as_deref() {
                Some("recording" | "running") => "in_use",
                Some("cleanup_pending") => "cleanup_pending",
                Some(_) => "available",
                None => "unlinked",
            };
            entries.push(
                json!({"id":id,"kind":"voice","name":"临时回答录音","bytes":bytes,"status":state}),
            );
        }
    }
    for (id, status) in voices {
        if status != "cleanup_pending" {
            continue;
        }
        unknown_sizes += 1;
        entries.push(json!({"id":id,"kind":"voice","name":"临时回答录音","bytes":null,"status":"cleanup_pending"}));
    }
    Ok(
        json!({"entries":entries,"sourceBytes":source_bytes,"audioBytes":audio_bytes,"voiceBytes":voice_bytes,"unknownSizes":unknown_sizes}),
    )
}

pub fn clean(
    runtime: &Arc<crate::model::Runtime>,
    source: &Arc<SourceHost>,
    dataset: &str,
    asset_id: &str,
    confirmed: bool,
) -> Result<Value> {
    if !confirmed {
        return Err(AppError::new(
            "CONFIRMATION_REQUIRED",
            "请确认清理所选应用副本。",
        ));
    }
    let mut store = runtime.lock()?;
    crate::source::check_dataset(&store, dataset)?;
    let asset: FileAsset = get(&store.conn, "assets", asset_id)?;
    match asset.kind {
        AssetKind::Resume => Err(AppError::invalid("此处只管理音频与项目副本。")),
        AssetKind::Audio => {
            if crate::audio::asset_in_use(&store.conn, asset_id)?
                || list::<ModelTask>(&store.conn, "tasks")?.iter().any(|t| {
                    t.status == "running"
                        && (t.input.asset_id.as_deref() == Some(asset_id)
                            || t.versions
                                .iter()
                                .any(|v| v.kind == "asset" && v.id == asset_id))
                })
            {
                return Err(AppError::new(
                    "TASK_ACTIVE",
                    "此音频正在使用，请先停止转写。",
                ));
            }
            Ok(json!(remove_copy(
                &mut store,
                asset,
                SafeDir::remove_file,
                |_| Ok(())
            )?))
        }
        AssetKind::Source => {
            let version = list::<SourceVersion>(&store.conn, "source_versions")?
                .into_iter()
                .find(|v| v.asset_id == asset_id)
                .ok_or_else(|| AppError::invalid("项目副本缺少关联版本。"))?;
            drop(store);
            source.handle(
                runtime,
                dataset,
                SourceCommand::Cleanup {
                    version_id: version.id,
                    confirmed,
                },
            )
        }
    }
}

pub(crate) fn remove_copy(
    store: &mut Store,
    mut asset: FileAsset,
    remove_file: impl FnOnce(&SafeDir, &OsStr) -> std::io::Result<()>,
    update: impl FnOnce(&Connection) -> Result<()>,
) -> Result<FileAsset> {
    uuid::Uuid::parse_str(&asset.id).map_err(|_| AppError::invalid("材料标识不正确。"))?;
    if store.asset_is_borrowed(&asset.id) {
        return Err(AppError::new(
            "TASK_ACTIVE",
            "本地检索正在使用此副本，请先停止检索。",
        ));
    }
    let dir = SafeDir::open_root(&store.dir().join("assets"))?;
    let staged = format!(".cleanup-{}", asset.id);
    if ordinary_size(&dir, &staged)?.is_some() {
        recover_one(&dir, &asset, &staged)?;
    }
    let exists = ordinary_size(&dir, &asset.id)?.is_some();
    if asset.status == AssetStatus::Cleaned && !exists {
        return Ok(asset);
    }
    if exists {
        dir.rename_file(asset.id.as_ref(), staged.as_ref())?;
    }
    asset.status = AssetStatus::Cleaned;
    let saved = (|| {
        let tx = store.conn.transaction()?;
        update(&tx)?;
        put(&tx, "assets", &asset.id, &asset)?;
        bump(&tx)?;
        tx.commit()?;
        Ok::<_, AppError>(())
    })();
    if let Err(e) = saved {
        if exists {
            dir.rename_file(staged.as_ref(), asset.id.as_ref())?;
        }
        return Err(e);
    }
    if exists && remove_file(&dir, staged.as_ref()).is_err() {
        // 先提交可恢复状态，再将副本归位。断电时启动恢复按数据库的状态继续。
        asset.status = AssetStatus::Available;
        let tx = store.conn.transaction()?;
        put(&tx, "assets", &asset.id, &asset)?;
        bump(&tx)?;
        tx.commit()?;
        recover_one(&dir, &asset, &staged)?;
        return Err(AppError::new(
            "FILE_FAILED",
            "清理失败，副本已恢复可用。请稍后重试。",
        ));
    }
    Ok(asset)
}

fn recover_one(dir: &SafeDir, asset: &FileAsset, staged: &str) -> Result<()> {
    if ordinary_size(dir, staged)?.is_none() {
        return Ok(());
    }
    if asset.status == AssetStatus::Cleaned {
        dir.remove_file(staged.as_ref())?;
    } else if ordinary_size(dir, &asset.id)?.is_none() {
        dir.rename_file(staged.as_ref(), asset.id.as_ref())?;
    } else {
        return Err(AppError::new(
            "RECOVERY_REQUIRED",
            "发现两份待核对的应用副本，请保留数据目录。",
        ));
    }
    Ok(())
}

pub(crate) fn recover_cleanups(store: &Store) -> Result<()> {
    let dir = SafeDir::open_root(&store.dir().join("assets"))?;
    for name in dir.names(usize::MAX)? {
        let Some(staged) = name.to_str() else {
            continue;
        };
        let Some(id) = staged
            .strip_prefix(".cleanup-")
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
        else {
            continue;
        };
        // 旧版的暂存文件使用随机名，无法据此推知它属于哪条材料。
        let Some(data) = store
            .conn
            .query_row("SELECT data FROM assets WHERE id=?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
        else {
            continue;
        };
        let asset: FileAsset = serde_json::from_str(&data)?;
        if asset.id != id {
            return Err(AppError::invalid("材料标识不一致。"));
        }
        if let Err(e) = recover_one(&dir, &asset, staged) {
            store.log(&e.code);
        }
    }
    Ok(())
}
