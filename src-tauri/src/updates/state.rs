use super::release::{Signed, invalid};
use crate::{
    backup,
    domain::*,
    store::{Store, atomic_write, credential_namespace, digest, list},
};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct State {
    pub current: Option<Signed>,
    pub trial: Option<Trial>,
    pub failed: Option<Version>,
    pub reverted: Option<Version>,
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
    pub namespace: String,
    pub previous_hash: String,
    pub candidate_hash: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) voices: BTreeMap<String, String>,
    pub backup_id: String,
    pub backup_hash: String,
    pub installer: Signed,
    pub boot: Option<String>,
    pub rollback: bool,
}

impl Native {
    pub fn prepare(store: &Store, from: Version, to: Version, installer: Signed) -> Result<Self> {
        crate::audio::prepare_cleanup(&store.conn, None)?;
        let voices = crate::audio::voice_hashes(&store.conn, &store.dir())?;
        let (receipt, prepared) = snapshot(store)?;
        let (candidate, conn, namespace) = backup::stage(
            store,
            prepared,
            Some(store.credential_namespace.clone()),
            Some(&voices),
        )?;
        drop(conn);
        let db = store
            .root
            .join("datasets")
            .join(&candidate)
            .join("data.sqlite");
        Ok(Self {
            from,
            to,
            previous: store.dataset_id.clone(),
            previous_hash: backup::file_digest(&store.dir().join("data.sqlite"))?,
            candidate_hash: backup::file_digest(&db)?,
            voices,
            candidate,
            namespace,
            backup_id: receipt.id,
            backup_hash: backup::file_digest(Path::new(&receipt.path))?,
            installer,
            boot: None,
            rollback: false,
        })
    }

    fn checked_dir(&self, root: &Path, previous: bool) -> Result<std::path::PathBuf> {
        let (id, hash) = if previous {
            (&self.previous, &self.previous_hash)
        } else {
            (&self.candidate, &self.candidate_hash)
        };
        uuid::Uuid::parse_str(id).map_err(|_| invalid())?;
        let dir = root.join("datasets").join(id);
        let db = dir.join("data.sqlite");
        // 这里的数据库在 DELETE 模式下已提交。不能让额外日志在校验后改变其内容。
        if self.previous == self.candidate
            || credential_namespace(&dir, id)? != self.namespace
            || db.with_file_name("data.sqlite-wal").try_exists()?
            || db.with_file_name("data.sqlite-journal").try_exists()?
            || backup::file_digest(&db)? != *hash
        {
            return Err(invalid());
        }
        Ok(dir)
    }

    pub fn validate(&self, root: &Path, previous: bool) -> Result<()> {
        let dir = self.checked_dir(root, previous)?;
        if !previous {
            match backup::validate_candidate(&dir, &self.voices) {
                Err(e) if e.code == "UPDATE_VOICES" => (),
                result => return result,
            }
        }
        // 旧宿主可能漏记未封存的录音。回退时即使原件丢失、清单为空，也要核对副本。
        let old = if previous {
            &dir
        } else {
            &self.checked_dir(root, true)?
        };
        uuid::Uuid::parse_str(&self.candidate).map_err(|_| invalid())?;
        let next = root.join("datasets").join(&self.candidate);
        let mut expected = self.voices.clone();
        crate::audio::check_unsealed(old, &next, &mut expected)?;
        backup::validate_candidate(&dir, &expected)
    }

    // 原库或附件受损时，仅在核实升级前备份并由用户另行确认后，才恢复到新目录。
    pub fn restore_backup(&mut self, root: &Path, confirmed: bool) -> Result<()> {
        uuid::Uuid::parse_str(&self.backup_id).map_err(|_| invalid())?;
        let file = root
            .join("backups")
            .join(format!("{}.superoffer", self.backup_id));
        if backup::file_digest(&file)? != self.backup_hash {
            return Err(AppError::new(
                "UPDATE_BACKUP",
                "升级前的备份也未通过校验，未切换数据。",
            ));
        }
        let temp = tempfile::tempdir_in(root)?;
        let scratch = Store::open(temp.path())?;
        let prepared = backup::prepare_path(&scratch, &file)?;
        let manifest = &prepared.preview.manifest;
        if manifest.schema_version != SCHEMA_VERSION {
            return Err(AppError::new(
                "UPDATE_BACKUP",
                "请使用升级前保留的独立恢复程序读取旧备份。",
            ));
        }
        if !confirmed {
            return Err(AppError::new(
                "UPDATE_USE_BACKUP",
                &format!(
                    "原工作区或材料未通过校验。已核实 {} 的升级前备份，含 {} 份档案、{} 份材料记录，不含临时录音。是否恢复到新目录？原目录会保留。",
                    manifest.created_at,
                    manifest.counts["profiles"],
                    manifest.assets.len()
                ),
            ));
        }
        let (restored, conn, _) =
            backup::stage(&scratch, prepared, Some(self.namespace.clone()), None)?;
        // 普通备份没有临时录音。本机回退仍要接续已发回答的清理任务。
        crate::audio::prepare_cleanup(&conn, Some((root, &self.namespace)))?;
        drop(conn);
        let target = root.join("datasets").join(&restored);
        fs::rename(temp.path().join("datasets").join(&restored), &target)?;
        self.previous = restored;
        self.previous_hash = backup::file_digest(&target.join("data.sqlite"))?;
        // 用户已确认从不含临时录音的备份另行恢复。
        self.voices.clear();
        self.validate(root, true)
    }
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
            if self.reverted.as_ref() == Some(host) {
                return Err(AppError::new(
                    "UPDATE_RECOVERY",
                    "此版本已回退，请从上一版本重新发起升级。",
                ));
            }
            return Ok(());
        };
        let active = root.join("active");
        if host == &native.from {
            if native.boot.is_none() && !native.rollback {
                return Err(AppError::new(
                    "UPDATE_PENDING",
                    "完整升级仍在等待新版启动。请关闭此窗口并等安装完成。仅在安装已取消或失败时恢复上一版本。",
                ));
            }
            native.validate(root, true).map_err(|_| {
                AppError::new(
                    "UPDATE_RECOVERY",
                    "升级前的工作区或材料未通过校验，未切换数据。",
                )
            })?;
            atomic_write(&active, native.previous.as_bytes())?;
            self.reverted = Some(native.to.clone());
            self.native = None;
            self.message = "已恢复上一版本并核对升级前的数据和材料。".into();
            return self.save(path);
        }
        if host != &native.to
            || native.rollback
            || native.boot.is_some()
            || fs::read_to_string(&active)? != native.previous
        {
            return Err(AppError::new(
                "UPDATE_RECOVERY",
                "上次升级没有完成启动检查。请恢复上一版本，原工作区已保留。",
            ));
        }
        native.validate(root, false).map_err(|_| {
            AppError::new(
                "UPDATE_RECOVERY",
                "升级副本、凭证关联或材料未通过校验，原工作区已保留。",
            )
        })?;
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
    fn damaged_original_requires_the_matching_backup_and_a_second_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut store = Store::open(root).unwrap();
        let original = store.dataset_id.clone();
        let item = store
            .import_asset(&original, "样本.wav", b"voice", AssetKind::Audio)
            .unwrap();
        let installer = serde_json::from_str(r#"{"body":"","signature":""}"#).unwrap();
        let mut n = Native::prepare(
            &store,
            Version::new(1, 0, 0),
            Version::new(2, 0, 0),
            installer,
        )
        .unwrap();
        let old = store.dir().join("assets").join(&item.id);
        fs::write(&old, b"Voice").unwrap();
        assert!(n.validate(root, true).is_err());
        assert_eq!(
            n.restore_backup(root, false).unwrap_err().code,
            "UPDATE_USE_BACKUP"
        );
        let copy = root
            .join("backups")
            .join(format!("{}.superoffer", n.backup_id));
        let archive = fs::read(&copy).unwrap();
        fs::write(&copy, b"wrong").unwrap();
        assert!(n.restore_backup(root, true).is_err());
        assert_eq!(n.previous, original);
        fs::write(&copy, archive).unwrap();
        n.restore_backup(root, true).unwrap();
        assert_ne!(n.previous, original);
        assert_ne!(n.previous, n.candidate);
        assert_eq!(fs::read_to_string(root.join("active")).unwrap(), original);
        assert_eq!(fs::read(old).unwrap(), b"Voice");
        assert_eq!(
            fs::read(
                root.join("datasets")
                    .join(n.previous)
                    .join("assets")
                    .join(item.id)
            )
            .unwrap(),
            b"voice"
        );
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
        let previous = store.dataset_id.clone();
        let from = Version::new(1, 0, 0);
        let to = Version::new(1, 1, 0);
        let installer = serde_json::from_str(r#"{"body":"","signature":""}"#).unwrap();
        let native = Native::prepare(&store, from.clone(), to.clone(), installer).unwrap();
        assert_eq!(native.namespace, store.credential_namespace);
        let candidate = native.candidate.clone();
        let mut state = State {
            native: Some(native),
            ..Default::default()
        };
        state.save(&path).unwrap();
        assert!(Store::open_with(root, |p| state.start_native(p, &path, &to)).is_err());
        assert!(state.native.as_ref().unwrap().boot.is_none());
        assert_eq!(fs::read_to_string(root.join("active")).unwrap(), previous);
        drop(store);
        fs::write(&path, b"{").unwrap();
        state = State::read(&path).unwrap();
        assert!(Store::open_with(root, |p| state.start_native(p, &path, &from)).is_err());
        assert!(state.native.is_some());
        let staged = root.join("datasets").join(&candidate);
        let marker = staged.join(crate::store::CREDENTIAL_NAMESPACE_FILE);
        fs::remove_file(&marker).unwrap();
        assert!(state.start_native(root, &path, &to).is_err());
        fs::write(&marker, id()).unwrap();
        assert!(state.start_native(root, &path, &to).is_err());
        fs::write(&marker, &previous).unwrap();
        let db = staged.join("data.sqlite");
        let original = fs::read(&db).unwrap();
        crate::store::bump(&crate::store::connect(&db).unwrap()).unwrap();
        assert!(state.start_native(root, &path, &to).is_err());
        fs::write(&db, original).unwrap();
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
        let old_file = root
            .join("datasets")
            .join(&previous)
            .join("assets")
            .join(&audio.id);
        fs::write(&old_file, b"Sample").unwrap();
        assert!(Store::open_with(root, |p| state.start_native(p, &path, &from)).is_err());
        assert_eq!(fs::read_to_string(root.join("active")).unwrap(), candidate);
        assert!(State::read(&path).unwrap().native.is_some());
        fs::write(&old_file, b"sample").unwrap();
        let old = Store::open_with(root, |p| state.start_native(p, &path, &from)).unwrap();
        assert_eq!(old.dataset_id, previous);
        assert!(crate::store::revision(&old.conn).unwrap() < rev);
        assert!(State::read(&path).unwrap().native.is_none());
        drop(old);
        assert!(
            Store::open_with(root, |p| State::read(&path)?.start_native(p, &path, &to)).is_err()
        );
    }
}
