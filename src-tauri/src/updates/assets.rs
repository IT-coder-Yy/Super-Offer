use super::release::invalid;
use crate::domain::Result;
use std::{
    borrow::Cow,
    collections::HashMap,
    io::{Cursor, Read},
    sync::{Arc, OnceLock, RwLock},
};
use tauri::{
    Assets, Context, Wry,
    utils::assets::{AssetKey, AssetsIter, CspHash},
};

pub type Files = HashMap<String, Vec<u8>>;
#[derive(Clone, Default)]
pub struct Interface(Arc<RwLock<Option<Files>>>);

impl Interface {
    pub fn attach(context: &mut Context<Wry>) -> Self {
        let layer = Self::default();
        let embedded = Arc::new(OnceLock::new());
        let original = context.set_assets(Box::new(Provider {
            embedded: embedded.clone(),
            layer: layer.clone(),
        }));
        let _ = embedded.set(original);
        layer
    }

    pub fn replace(&self, files: Option<Files>) -> Result<()> {
        *self.0.write().map_err(|_| invalid())? = files;
        Ok(())
    }
}

// 仍由 Tauri 本地协议提供资源并执行原有 CSP。不把更新目录暴露给 WebView。
struct Provider {
    embedded: Arc<OnceLock<Box<dyn Assets<Wry>>>>,
    layer: Interface,
}
impl Assets<Wry> for Provider {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        if let Some(files) = self.layer.0.read().ok()?.as_ref() {
            return files.get(key.as_ref()).cloned().map(Cow::Owned);
        }
        self.embedded.get()?.get(key)
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.embedded.get().unwrap().iter()
    }
    fn csp_hashes(&self, key: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.embedded.get().unwrap().csp_hashes(key)
    }
}

// 只在验签之后解压到内存，不允许目录穿越、链接、同名文件或无限展开。
pub fn unpack(bytes: &[u8]) -> Result<Files> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    if zip.has_duplicate_names() || zip.len() > 4096 {
        return Err(invalid());
    }
    let mut remaining = 128 * 1024 * 1024u64;
    let mut files = Files::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let name = entry.name()?.into_owned();
        if !entry.is_file()
            || entry.is_symlink()
            || entry.encrypted()
            || entry.enclosed_name().is_none()
            || name.contains(['\\', ':'])
            || name.split('/').any(|s| matches!(s, "" | "." | ".."))
        {
            return Err(invalid());
        }
        let size = entry.size();
        remaining = remaining.checked_sub(size).ok_or_else(invalid)?;
        let mut data = Vec::new();
        entry.by_ref().take(size + 1).read_to_end(&mut data)?;
        if data.len() as u64 != size {
            return Err(invalid());
        }
        files.insert(format!("/{name}"), data);
    }
    if !files.contains_key("/index.html") {
        return Err(invalid());
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn interface_archive_is_complete_and_never_extracts_paths() {
        fn build(names: &[&str]) -> Vec<u8> {
            let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
            for name in names {
                out.start_file(*name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                out.write_all(b"view").unwrap();
            }
            out.finish().unwrap().into_inner()
        }
        assert_eq!(
            unpack(&build(&["index.html", "assets/app.js"])).unwrap()["/assets/app.js"],
            b"view"
        );
        assert!(unpack(&build(&["assets/app.js"])).is_err());
        assert!(unpack(&build(&["index.html", "../outside"])).is_err());
    }
}
