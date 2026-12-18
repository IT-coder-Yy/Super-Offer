use crate::{
    domain::{AppError, Result},
    store::digest,
};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, time::Duration};
use tauri::{AppHandle, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const TARGET: &str = env!("SUPER_OFFER_TARGET");
pub const FINGERPRINT: Option<&str> = option_env!("SUPER_OFFER_NATIVE_HASH");
const KEY: Option<&str> = option_env!("SUPER_OFFER_UPDATE_PUBLIC_KEY");
const REPO: &str = "https://github.com/IT-coder-Yy/Super-Offer/releases";
pub const PACKAGE: &str = if cfg!(windows) {
    "setup.exe"
} else if cfg!(target_os = "macos") {
    "app.tar.gz"
} else {
    "AppImage"
};
const UI: &str = "ui.zip";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signed {
    body: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Release {
    identifier: String,
    target: String,
    pub version: Version,
    pub fingerprint: String,
    hosts: Vec<Version>,
    pub ui: Artifact,
    pub full: Artifact,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Artifact {
    pub bytes: u64,
    sha256: String,
    signature: String,
}

pub fn enabled() -> bool {
    KEY.is_some_and(|key| !key.is_empty()) && FINGERPRINT.is_some()
}

pub fn invalid() -> AppError {
    AppError::new(
        "UPDATE_INVALID",
        "更新来源、版本、架构、签名或内容无法核实，已停止更新。",
    )
}

fn network() -> AppError {
    AppError::new(
        "UPDATE_NETWORK",
        "未能从发布源下载完整文件。请检查网络后重试。",
    )
}

// 正式包只访问本仓 Releases，测试源只在独立演练标识下编译生效。
fn origin(app: &AppHandle) -> String {
    if app.config().identifier == "io.superoffer.rehearsal"
        && let Some(port) =
            option_env!("SUPER_OFFER_REHEARSAL_PORT").and_then(|s| s.parse::<u16>().ok())
    {
        return format!("http://127.0.0.1:{port}");
    }
    REPO.into()
}

fn trusted_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host_str() {
            Some("github.com") => url.as_str().starts_with(&format!("{REPO}/download/")),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com") => true,
            _ => false,
        }
}

async fn fetch(url: String, max: u64) -> Result<Vec<u8>> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("Super-Offer/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 4 && trusted_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .timeout(Duration::from_secs(if max <= 65536 { 20 } else { 300 }))
        .build()
        .map_err(|_| network())?;
    let mut response = client.get(url).send().await.map_err(|_| network())?;
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n > max)
    {
        return Err(network());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| network())? {
        if bytes.len() as u64 + chunk.len() as u64 > max {
            return Err(invalid());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

// restore_update 强制核对签名中绑定的版本。旧包也要验签，前进版本另在 check 中比较。
fn verified(app: &AppHandle, version: &Version, sig: &str, data: &[u8]) -> Result<Update> {
    let endpoint = Url::parse(REPO).map_err(|_| invalid())?;
    let builder = app.updater_builder();
    #[cfg(unix)]
    let builder = match super::recovery::original(app) {
        Some(path) => builder.executable_path(path),
        None => builder,
    };
    let update = builder
        .pubkey(KEY.ok_or_else(invalid)?)
        .endpoints(vec![endpoint])
        .map_err(|_| invalid())?
        .version_comparator(|_, _| true)
        .build()
        .map_err(|_| invalid())?
        .restore_update(serde_json::json!({"version": version, "signature":sig, "url":REPO}))
        .map_err(|_| invalid())?
        .ok_or_else(invalid)?;
    update.verify(data).map_err(|_| invalid())?;
    Ok(update)
}

impl Signed {
    pub fn version(&self) -> Result<Version> {
        Ok(serde_json::from_str::<Release>(&self.body)
            .map_err(|_| invalid())?
            .version)
    }
    pub async fn fetch(app: &AppHandle, version: Option<&Version>) -> Result<Self> {
        let tag = version
            .map(|v| format!("download/v{v}"))
            .unwrap_or_else(|| "latest/download".into());
        let url = format!("{}/{tag}/super-offer-{TARGET}.json", origin(app));
        serde_json::from_slice(&fetch(url, 65536).await?).map_err(|_| invalid())
    }

    pub fn release(&self, app: &AppHandle) -> Result<Release> {
        let release: Release = serde_json::from_str(&self.body).map_err(|_| invalid())?;
        verified(app, &release.version, &self.signature, self.body.as_bytes())?;
        release.validate(&app.config().identifier)?;
        Ok(release)
    }
}

impl Release {
    fn validate(&self, identifier: &str) -> Result<()> {
        if self.target != TARGET
            || self.identifier != identifier
            || !self.version.pre.is_empty()
            || !self.version.build.is_empty()
            || self.full.bytes == 0
            || self.full.bytes > 512 * 1024 * 1024
            || self.ui.bytes == 0
            || self.ui.bytes > 64 * 1024 * 1024
            || self.fingerprint.len() != 64
            || !self.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(invalid());
        }
        Ok(())
    }

    pub fn hot(&self, host: &Version, fingerprint: &str, failed: Option<&Version>) -> bool {
        self.version > *host
            && self.fingerprint == fingerprint
            && self.hosts.contains(host)
            && failed != Some(&self.version)
    }

    pub fn artifact(&self, hot: bool) -> &Artifact {
        if hot { &self.ui } else { &self.full }
    }

    pub async fn download(&self, app: &AppHandle, hot: bool) -> Result<Vec<u8>> {
        let ext = if hot { UI } else { PACKAGE };
        let url = format!(
            "{}/download/v{}/super-offer-{TARGET}.{ext}",
            origin(app),
            self.version
        );
        let bytes = fetch(url, self.artifact(hot).bytes).await?;
        self.artifact(hot).verify(app, &self.version, &bytes)?;
        Ok(bytes)
    }
}

impl Artifact {
    pub fn verify(&self, app: &AppHandle, version: &Version, bytes: &[u8]) -> Result<Update> {
        if bytes.len() as u64 != self.bytes || digest(bytes) != self.sha256 {
            return Err(invalid());
        }
        verified(app, version, &self.signature, bytes)
    }

    pub fn cached(
        &self,
        app: &AppHandle,
        version: &Version,
        path: &Path,
    ) -> Result<(Update, Vec<u8>)> {
        if fs::metadata(path)?.len() != self.bytes {
            return Err(invalid());
        }
        let bytes = fs::read(path)?;
        Ok((self.verify(app, version, &bytes)?, bytes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_local_compatible_tested_hosts_switch_without_installing() {
        let host = Version::new(1, 0, 0);
        let artifact = || Artifact {
            bytes: 10,
            signature: String::new(),
            sha256: String::new(),
        };
        let hash = "1".repeat(64);
        let mut r = Release {
            identifier: "app".into(),
            target: TARGET.into(),
            version: Version::new(1, 0, 1),
            fingerprint: hash.clone(),
            hosts: vec![],
            ui: artifact(),
            full: artifact(),
        };
        r.validate("app").unwrap();
        assert!(!r.hot(&host, &hash, None));
        r.hosts.push(host.clone());
        assert!(r.hot(&host, &hash, None));
        assert!(!r.hot(&host, "another", None));
        assert!(!r.hot(&host, &hash, Some(&r.version)));
        assert!(!r.hot(&Version::new(1, 0, 2), &hash, None));
        assert!(r.validate("other").is_err());
        r.target = "wrong".into();
        assert!(r.validate("app").is_err());
    }

    #[test]
    fn redirects_stay_on_release_hosts() {
        assert!(trusted_redirect(
            &Url::parse(&format!("{REPO}/download/v1.0.0/asset")).unwrap()
        ));
        assert!(trusted_redirect(
            &Url::parse("https://release-assets.githubusercontent.com/blob").unwrap()
        ));
        for url in [
            "https://github.com/other/project",
            "http://objects.githubusercontent.com/blob",
            "https://github.com.example.org/release",
            "https://user@release-assets.githubusercontent.com/blob",
        ] {
            assert!(!trusted_redirect(&Url::parse(url).unwrap()));
        }
    }
}
