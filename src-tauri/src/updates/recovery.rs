//! 安装前保留当前可信宿主。恢复窗口只运行旧版内嵌界面，不打开业务库。
use super::release::invalid;
use crate::domain::Result;
#[cfg(not(target_os = "macos"))]
use std::fs;
use std::path::Path;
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
