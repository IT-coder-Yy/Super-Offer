use super::release::{Signed, invalid};
use crate::{
    backup,
    domain::*,
    store::{Store, atomic_write, digest, list},
};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct State {
    pub current: Option<Signed>,
    pub trial: Option<Trial>,
    pub failed: Option<Version>,
    pub native: Option<Native>,
    pub message: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Trial {
    pub token: String,
    pub version: Version,
    pub signed: Signed,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Native {
    pub from: Version,
    pub to: Version,
    pub previous: String,
    pub candidate: String,
    pub backup_id: String,
    pub installer: Signed,
    pub boot: Option<String>,
}

impl State {
    pub fn read(path: &Path) -> Result<Self> {
        let primary = path.try_exists()?.then(|| fs::read(path)).transpose()?;
        let mirror = path.with_extension("backup");
        let preserve = |data: &[u8]| -> Result<()> {
            let damaged = path.with_extension(format!("damaged-{}", digest(data)));
            if !damaged.try_exists()? {
                atomic_write(&damaged, data)?;
            }
            Ok(())
        };
        let has_mirror = mirror.try_exists()?;
        if has_mirror {
            let bytes = fs::read(&mirror)?;
            if let Ok((hash, mut state)) = serde_json::from_slice::<(String, Self)>(&bytes)
                && hash == digest(&serde_json::to_vec(&state)?)
            {
                if primary.as_ref().is_none_or(|data| digest(data) != hash) {
                    if let Some(data) = primary {
                        preserve(&data)?;
                    }
                    state.message = "更新记录损坏，已从本机副本恢复。".into();
                }
                return Ok(state);
            }
        }
        let Some(data) = primary else {
            return if has_mirror {
                Err(invalid())
            } else {
                Ok(Self::default())
            };
        };
        if let Ok(state) = serde_json::from_slice(&data) {
            return Ok(state);
        }
        // 旧版单文件记录只有在未下载过任何恢复安装件时，才可确定没有待处理的整包升级。
        if !has_mirror
            && fs::read_dir(path.parent().ok_or_else(invalid)?)?
                .all(|e| e.is_ok_and(|e| !e.file_name().to_string_lossy().starts_with("restore-")))
        {
            preserve(&data)?;
            return Ok(Self {
                message: "旧更新记录损坏，已使用安装包内的界面。".into(),
                ..Default::default()
            });
        }
        Err(AppError::new(
            "UPDATE_RECOVERY",
            "无法核对整包升级进度。已保留数据，请保留更新目录和备份。",
        ))
    }
    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec(self)?;
        // 两份记录都写好后才允许安装和切换。写入中断时优先使用上次提交的完整记录。
        atomic_write(path, &bytes)?;
        atomic_write(
            &path.with_extension("backup"),
            &serde_json::to_vec(&(digest(&bytes), self))?,
        )
    }

    pub fn reject_ui(&mut self) {
        if let Some(trial) = self.trial.take() {
            self.failed = Some(trial.version);
            self.message = "新版界面未能确认，已恢复上次可用的界面。可改用完整安装包。".into();
        }
    }

    // 必须在取得工作区排他锁后、打开 SQLite 和执行迁移之前运行。
    pub fn start_native(&mut self, root: &Path, path: &Path, host: &Version) -> Result<()> {
        let Some(ref mut native) = self.native else {
            return Ok(());
        };
        let active = root.join("active");
        let folder = |id: &String| -> Result<_> {
            uuid::Uuid::parse_str(id).map_err(|_| invalid())?;
            let db = root.join("datasets").join(id).join("data.sqlite");
            if !db.is_file() {
                return Err(invalid());
            }
            Ok(db)
        };
        if host == &native.from {
            backup::validate_database(&folder(&native.previous)?)?;
            atomic_write(&active, native.previous.as_bytes())?;
            self.native = None;
            self.message = "上次完整升级未完成，已打开上一版本的原工作区。".into();
            return self.save(path);
        }
        if host != &native.to
            || native.boot.is_some()
            || fs::read_to_string(&active)? != native.previous
        {
            return Err(AppError::new(
                "UPDATE_RECOVERY",
                "上次升级没有完成启动检查。请恢复上一版本，原工作区已保留。",
            ));
        }
        backup::validate_candidate(&folder(&native.candidate)?)?;
        let next = native.candidate.clone();
        native.boot = Some(id());
        self.save(path)?;
        atomic_write(&active, next.as_bytes())
    }
}

pub fn snapshot(store: &Store) -> Result<(backup::BackupReceipt, backup::Prepared)> {
    if list::<ModelTask>(&store.conn, "tasks")?
        .iter()
        .any(|t| t.status == "running")
    {
        return Err(busy());
    }
    let receipt = backup::export(store, true, true)?;
    let prepared = backup::prepare_path(store, Path::new(&receipt.path))?;
    // 普通导出可以注明缺失的材料，升级不能把原本可用的副本静默丢掉。
    let included: std::collections::HashSet<_> = prepared
        .preview
        .manifest
        .assets
        .iter()
        .filter(|a| a.status == AssetStatus::Available)
        .map(|a| &a.id)
        .collect();
    for file in list::<FileAsset>(&store.conn, "assets")? {
        if file.status == AssetStatus::Available && !included.contains(&file.id) {
            return Err(AppError::new(
                "UPDATE_BACKUP",
                "有材料副本缺失，请先检查数据备份。未切换版本。",
            ));
        }
    }
    Ok((receipt, prepared))
}
pub fn busy() -> AppError {
    AppError::new(
        "TASK_ACTIVE",
        "请先完成当前任务、处理草稿和恢复预检，再应用更新。",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    #[test]
    fn a_broken_update_record_cannot_silently_discard_an_install() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        fs::write(&path, b"{").unwrap();
        assert!(State::read(&path).unwrap().message.contains("安装包内"));
        fs::write(dir.path().join("restore-1.0.0.setup.exe"), b"fixture").unwrap();
        assert!(State::read(&path).is_err());
        let state = State {
            failed: Some(Version::new(1, 1, 1)),
            ..Default::default()
        };
        state.save(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(State::read(&path).unwrap().failed, state.failed);
        fs::write(path.with_extension("backup"), b"bad").unwrap();
        assert!(State::read(&path).is_err());
    }

    #[test]
    fn an_interrupted_native_trial_cannot_write_into_the_previous_dataset() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("transition");
        let mut store = Store::open(root).unwrap();
        let audio = store
            .import_asset(
                &store.dataset_id.clone(),
                "合成.wav",
                b"sample",
                AssetKind::Audio,
            )
            .unwrap();
        let (receipt, prepared) = snapshot(&store).unwrap();
        let (candidate, conn, namespace) =
            backup::stage(&store, prepared, Some(store.credential_namespace.clone())).unwrap();
        assert_eq!(namespace, store.credential_namespace);
        drop(conn);
        let previous = store.dataset_id.clone();
        let from = Version::new(1, 0, 0);
        let to = Version::new(1, 1, 0);
        let mut state = State {
            native: Some(Native {
                from: from.clone(),
                to: to.clone(),
                previous: previous.clone(),
                candidate: candidate.clone(),
                backup_id: receipt.id,
                installer: serde_json::from_str(r#"{"body":"","signature":""}"#).unwrap(),
                boot: None,
            }),
            ..Default::default()
        };
        state.save(&path).unwrap();
        assert!(Store::open_with(root, |p| state.start_native(p, &path, &to)).is_err());
        assert!(state.native.as_ref().unwrap().boot.is_none());
        assert_eq!(fs::read_to_string(root.join("active")).unwrap(), previous);
        drop(store);
        // 安装期间副本即使只变了一个字节，也不能把旧库切走。
        let file = root
            .join("datasets")
            .join(&candidate)
            .join("assets")
            .join(&audio.id);
        fs::write(&file, b"Sample").unwrap();
        assert!(Store::open_with(root, |p| state.start_native(p, &path, &to)).is_err());
        assert_eq!(fs::read_to_string(root.join("active")).unwrap(), previous);
        fs::write(&file, b"sample").unwrap();
        let new = Store::open_with(root, |p| state.start_native(p, &path, &to)).unwrap();
        assert_eq!(new.dataset_id, candidate);
        crate::store::bump(&new.conn).unwrap();
        let rev = crate::store::revision(&new.conn).unwrap();
        drop(new);
        state = State::read(&path).unwrap();
        assert!(Store::open_with(root, |p| state.start_native(p, &path, &to)).is_err());
        let old = Store::open_with(root, |p| state.start_native(p, &path, &from)).unwrap();
        assert_eq!(old.dataset_id, previous);
        assert!(crate::store::revision(&old.conn).unwrap() < rev);
        assert!(State::read(&path).unwrap().native.is_none());
    }
}
