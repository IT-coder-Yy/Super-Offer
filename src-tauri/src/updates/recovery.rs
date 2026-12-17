//! 安装前保留当前可信宿主。恢复窗口只运行旧版内嵌界面，不打开业务库。
use super::release::invalid;
use crate::domain::{AppError, Result};
use std::{fs, path::Path};
use tauri::AppHandle;

#[cfg(windows)]
const RECOVERY: &str = "Super-Offer-Recovery.exe";

#[cfg(windows)]
pub fn prepare(_: &AppHandle, dir: &Path) -> Result<()> {
    let temp = tempfile::NamedTempFile::new_in(dir)?;
    let mut source = fs::File::open(std::env::current_exe()?)?;
    std::io::copy(&mut source, &mut temp.as_file())?;
    temp.as_file().sync_all()?;
    temp.persist(dir.join(RECOVERY)).map_err(|_| invalid())?;
    Ok(())
}

#[cfg(windows)]
pub fn standalone(_: &AppHandle) -> bool {
    std::env::current_exe().is_ok_and(|p| p.file_name().is_some_and(|n| n == RECOVERY))
}

#[cfg(unix)]
use std::path::PathBuf;

#[cfg(target_os = "linux")]
fn bundle(app: &AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.env().appimage.map(PathBuf::from)
}

#[cfg(target_os = "macos")]
fn bundle(_: &AppHandle) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let app = exe.ancestors().nth(3)?;
    (app.extension()? == "app").then(|| app.to_owned())
}

#[cfg(unix)]
const PREFIX: &str = "Super-Offer-Recovery-";

// AppImage 和 .app 会被原地替换。把旧宿主放在旁边的独立目录，不从可编辑的
// 状态文件读取安装目标，也不让更新插件把恢复入口本身替换掉。
#[cfg(unix)]
pub fn prepare(app: &AppHandle, _: &Path) -> Result<()> {
    let source = bundle(app).ok_or_else(invalid)?;
    let dir = tempfile::Builder::new()
        .prefix(&format!("{PREFIX}{}-", app.package_info().version))
        .tempdir_in(source.parent().ok_or_else(invalid)?)?;
    let target = dir.path().join(source.file_name().ok_or_else(invalid)?);
    #[cfg(target_os = "linux")]
    fs::copy(&source, &target)?;
    #[cfg(target_os = "macos")]
    if !std::process::Command::new("/usr/bin/ditto")
        .arg(&source)
        .arg(&target)
        .status()?
        .success()
    {
        return Err(invalid());
    }
    let _ = dir.keep();
    Ok(())
}

#[cfg(unix)]
pub fn original(app: &AppHandle) -> Option<PathBuf> {
    let copy = bundle(app)?;
    let dir = copy.parent()?;
    dir.file_name()?.to_str()?.strip_prefix(PREFIX)?;
    let path = dir.parent()?.join(copy.file_name()?);
    #[cfg(target_os = "macos")]
    let path = path.join("Contents/MacOS/super-offer");
    Some(path)
}

#[cfg(unix)]
pub fn standalone(app: &AppHandle) -> bool {
    original(app).is_some()
}

pub fn needs_recovery(_app: &AppHandle, error: &tauri_plugin_updater::Error) -> bool {
    if matches!(
        error,
        tauri_plugin_updater::Error::PreviousAppNotRestored(_)
    ) {
        return true;
    }
    #[cfg(target_os = "linux")]
    if let Some(path) = bundle(_app) {
        use std::os::unix::fs::PermissionsExt;
        return !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o100 != 0);
    }
    false
}

// 只接收 old_package 已核对签名、版本和摘要的安装件。
pub fn install(
    _app: &AppHandle,
    installer: tauri_plugin_updater::Update,
    bytes: &[u8],
) -> Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(path) = original(_app) {
        return restore_appimage(&path, bytes);
    }
    #[cfg(target_os = "macos")]
    if let Some(path) = original(_app) {
        // 插件需要原 .app 所在卷的元数据才能解包并交换目录。
        let bundle = path.ancestors().nth(3).ok_or_else(invalid)?;
        if !bundle.try_exists()? {
            fs::create_dir(bundle)?;
        }
    }
    installer.install(bytes).map_err(|_| {
        AppError::new(
            "UPDATE_RECOVERY",
            "未能安装上版，请保留更新目录和原工作区。",
        )
    })
}

#[cfg(target_os = "linux")]
fn restore_appimage(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::{io::Write, os::unix::fs::PermissionsExt};
    // 插件会继承原文件权限。独立恢复时原文件可能已消失或不能执行。
    if !bytes.starts_with(b"\x7fELF") {
        return Err(invalid());
    }
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or_else(invalid)?)?;
    temp.write_all(bytes)?;
    temp.as_file()
        .set_permissions(fs::Permissions::from_mode(0o700))?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn offline_restore_does_not_inherit_a_missing_or_non_executable_appimage() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Super-Offer.AppImage");
    let old = b"\x7fELF old";
    for missing in [true, false] {
        if !missing {
            fs::write(&path, b"broken").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(restore_appimage(&path, b"invalid").is_err());
            assert_eq!(fs::read(&path).unwrap(), b"broken");
        }
        restore_appimage(&path, old).unwrap();
        assert_eq!(fs::read(&path).unwrap(), old);
        assert_ne!(path.metadata().unwrap().permissions().mode() & 0o100, 0);
    }
}
