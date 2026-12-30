//! Stable Linux packages from this fork's GitHub releases.
use anyhow::{ensure, Context, Result};
use reqwest::Client;
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::Mutex;

const REPO: &str = "LiberVixer/AI-Switcher";
const MAX_BYTES: u64 = 128 * 1024 * 1024;
static UPDATE_LOCK: Mutex<()> = Mutex::const_new(());

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
}

struct Package {
    version: String,
    asset: Asset,
}

fn select_package(release: Release, current: &str) -> Result<Option<Package>> {
    ensure!(!release.draft && !release.prerelease);
    let version = Version::parse(release.tag_name.strip_prefix('v').context("Missing version tag")?)?;
    ensure!(version.pre.is_empty() && version.build.is_empty());
    if version <= Version::parse(current)? {
        return Ok(None);
    }
    let name = format!("ai-switcher_{version}_amd64.deb");
    let asset = release.assets.into_iter().find(|asset| asset.name == name)
        .context("Missing amd64 package")?;
    ensure!((1..=MAX_BYTES).contains(&asset.size));
    let hash = asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:"))
        .context("Missing release digest")?;
    ensure!(hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()));
    Ok(Some(Package { version: version.to_string(), asset }))
}

fn client() -> Result<Client> {
    Ok(Client::builder()
        .https_only(true)
        .user_agent(concat!("AI-Switcher/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(180))
        .build()?)
}

async fn latest(client: &Client, current: &str) -> Result<Option<Package>> {
    let release = client.get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .timeout(Duration::from_secs(30))
        .send().await?.error_for_status()?.json::<Release>().await?;
    select_package(release, current)
}

impl Package {
    fn matches(&self, bytes: &[u8]) -> bool {
        bytes.len() as u64 == self.asset.size
            && self.asset.digest.as_deref() == Some(&format!("sha256:{:x}", Sha256::digest(bytes)))
    }

    async fn download(&self, client: &Client, path: &Path) -> Result<()> {
        if tokio::fs::metadata(path).await.is_ok_and(|meta| meta.len() == self.asset.size) {
            if let Ok(bytes) = tokio::fs::read(path).await {
                if self.matches(&bytes) {
                    return Ok(());
                }
            }
        }
        let url = format!("https://github.com/{REPO}/releases/download/v{}/{}", self.version, self.asset.name);
        let mut response = client.get(url).send().await?.error_for_status()?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!((bytes.len() + chunk.len()) as u64 <= self.asset.size);
            bytes.extend_from_slice(&chunk);
        }
        ensure!(self.matches(&bytes), "Package checksum mismatch");
        crate::providers::storage::write_private_file(path, &bytes)
    }

    async fn verify_control(&self, path: &Path) -> Result<()> {
        let control = Command::new("/usr/bin/dpkg-deb")
            .arg("--field").arg(path).args(["Package", "Version", "Architecture"])
            .output().await?;
        ensure!(control.status.success());
        let fields = String::from_utf8(control.stdout)?;
        for expected in ["Package: ai-switcher".to_string(), format!("Version: {}", self.version),
                         "Architecture: amd64".to_string()] {
            ensure!(fields.lines().any(|field| field == expected), "Incorrect package attributes");
        }
        Ok(())
    }
}

fn cache_path() -> Result<PathBuf> {
    Ok(dirs::cache_dir().context("No cache directory")?.join("ai-switcher/update.deb"))
}

#[tauri::command]
pub async fn check_app_update() -> Result<Option<String>, String> {
    let _guard = UPDATE_LOCK.lock().await;
    let check_error = "Could not check GitHub for updates.";
    let download_error = "Could not download or verify the update.";
    let client = client().map_err(|_| check_error)?;
    let Some(package) = latest(&client, env!("CARGO_PKG_VERSION")).await.map_err(|_| check_error)? else {
        return Ok(None);
    };
    let path = cache_path().map_err(|_| download_error)?;
    package.download(&client, &path).await.map_err(|_| download_error)?;
    package.verify_control(&path).await.map_err(|_| download_error)?;
    Ok(Some(package.version))
}

async fn installed_version() -> Result<String> {
    let output = Command::new("/usr/bin/dpkg-query")
        .args(["-W", "-f=${db:Status-Status} ${Version}", "ai-switcher"])
        .output().await?;
    ensure!(output.status.success());
    let line = String::from_utf8(output.stdout)?;
    Ok(line.strip_prefix("installed ").context("AI Switcher is not installed")?.to_owned())
}

const NETWORK: &str = "Could not check GitHub for updates.";
const CHANGED: &str = "The release changed. Check for updates again.";
const VERIFY: &str = "Could not download or verify the update.";
const INSTALL: &str = "Package installation failed. Check the system package manager.";
const AUTHORIZE: &str = "Update installation failed. Check system authorization and try again.";

async fn install(version: &str) -> Result<(), &'static str> {
    // Revalidate against GitHub, never trust an asset path from the webview.
    let client = client().map_err(|_| NETWORK)?;
    let package = latest(&client, env!("CARGO_PKG_VERSION")).await.map_err(|_| NETWORK)?.ok_or(CHANGED)?;
    if package.version != version { return Err(CHANGED); }
    let installed = installed_version().await.map_err(|_| INSTALL)?;
    if installed == package.version { return Ok(()); }
    if Version::parse(&installed).map_err(|_| INSTALL)? >= Version::parse(version).map_err(|_| CHANGED)? {
        return Err(CHANGED);
    }
    let path = cache_path().map_err(|_| VERIFY)?;
    package.download(&client, &path).await.map_err(|_| VERIFY)?;
    let bytes = tokio::fs::read(&path).await.map_err(|_| VERIFY)?;
    if !package.matches(&bytes) { return Err(VERIFY); }
    let staging = tempfile::tempdir_in("/var/tmp").map_err(|_| INSTALL)?;
    let file = staging.path().join(&package.asset.name);
    tokio::fs::write(&file, bytes).await.map_err(|_| INSTALL)?;
    package.verify_control(&file).await.map_err(|_| VERIFY)?;
    let result = Command::new("/usr/bin/pkexec")
        .args(["/usr/bin/apt-get", "--yes", "--no-remove", "install"])
        .arg(&file).output().await.map_err(|_| AUTHORIZE)?;
    if matches!(result.status.code(), Some(126 | 127)) { return Err(AUTHORIZE); }
    if !result.status.success() || installed_version().await.map_err(|_| INSTALL)? != version {
        return Err(INSTALL);
    }
    let _ = tokio::fs::remove_file(path).await;
    Ok(())
}

#[tauri::command]
pub async fn install_app_update(version: String) -> Result<(), String> {
    let _guard = UPDATE_LOCK.lock().await;
    install(&version).await.map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release() -> Release {
        Release {
            tag_name: "v0.4.10".into(), draft: false, prerelease: false,
            assets: vec![Asset {
                name: "ai-switcher_0.4.10_amd64.deb".into(), size: 3,
                digest: Some(format!("sha256:{:x}", Sha256::digest(b"abc"))),
            }],
        }
    }

    #[test]
    fn only_a_newer_stable_deb_with_a_matching_digest_is_accepted() {
        let package = select_package(release(), "0.4.9").unwrap().unwrap();
        assert!(package.matches(b"abc"));
        assert!(!package.matches(b"xyz"));
        assert!(select_package(release(), "0.4.10").unwrap().is_none());
        assert!(select_package(release(), "0.5.0").unwrap().is_none());
        let mut bad = release();
        bad.assets[0].digest = None;
        assert!(select_package(bad, "0.4.9").is_err());
        let mut bad = release();
        bad.assets[0].name = "other.deb".into();
        assert!(select_package(bad, "0.4.9").is_err());
        let mut bad = release();
        bad.prerelease = true;
        assert!(select_package(bad, "0.4.9").is_err());
    }

    #[tokio::test]
    #[ignore = "requires a published stable GitHub release and dpkg-deb"]
    async fn verify_published_package_without_installing() {
        let client = client().unwrap();
        let package = latest(&client, "0.0.0").await.unwrap().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("test.deb");
        package.download(&client, &file).await.unwrap();
        package.verify_control(&file).await.unwrap();
        println!("Verified {}", package.asset.name);
    }
}
