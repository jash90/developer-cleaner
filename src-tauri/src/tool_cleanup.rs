//! Background inventory. IPC only selects an existing action by id. Commands,
//! arguments and protected targets are reconstructed before each operation.
use crate::fs_size::scan_until;
use crate::scan_cancel::{ScanToken, SCAN_STOPPED};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Serialize, Default)]
pub(crate) struct Item {
    id: String,
    label: String,
    path: PathBuf,
    bytes: Option<u64>,
    note: String,
    preview: Option<String>,
    action: Option<String>,
    #[serde(skip)]
    check: Option<Call>,
    #[serde(skip)]
    apply: Option<Call>,
}
#[derive(Clone)]
struct Call(PathBuf, Vec<String>);
impl Call {
    fn new(bin: &Path, args: &[&str]) -> Self {
        Self(bin.into(), args.iter().map(|x| x.to_string()).collect())
    }
    fn display(&self) -> String {
        format!("{} {}", self.0.display(), self.1.join(" "))
    }
    fn run(&self, home: &Path) -> Result<String, String> {
        let mut cmd = Command::new(&self.0);
        cmd.args(&self.1)
            .current_dir(home)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // Many tools here are scripts (`#!/usr/bin/env node`, `ruby`, `python3`) that fail
            // under the launchd PATH a Finder-opened app inherits.
            .env("PATH", crate::tool_path::child_path())
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HF_HUB_OFFLINE", "1")
            .env("GOTOOLCHAIN", "local")
            .env_remove("DOCKER_CONTEXT")
            .env_remove("DOCKER_HOST")
            .env_remove("BUILDX_BUILDER");
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        fn drain(mut stream: impl Read + Send + 'static) -> std::thread::JoinHandle<String> {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let _ = stream.by_ref().take(2_000_000).read_to_end(&mut bytes);
                let _ = std::io::copy(&mut stream, &mut std::io::sink());
                String::from_utf8_lossy(&bytes).into_owned()
            })
        }
        let out = drain(child.stdout.take().unwrap());
        let err = drain(child.stderr.take().unwrap());
        let start = Instant::now();
        loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                let output = out.join().unwrap_or_default();
                let error = err.join().unwrap_or_default();
                if !status.success() {
                    return Err(format!("{status} {error} {output}"));
                }
                return Ok(if output.trim().is_empty() {
                    error
                } else {
                    output
                });
            }
            if start.elapsed() > Duration::from_secs(90) {
                #[cfg(unix)]
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                let _ = child.kill();
                let _ = child.wait();
                return Err("Timed out. Check the tool and refresh before retrying.".into());
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
}
fn bin(home: &Path, name: &str) -> Option<PathBuf> {
    [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        ".cargo/bin",
        ".local/bin",
        ".rbenv/shims",
        ".pyenv/shims",
        "miniconda3/bin",
        "/usr/bin",
    ]
    .iter()
    .map(|p| home.join(p).join(name))
    .find(|p| p.is_file())
}
/// `pod cache list` is not read-only: when the cache was written by another CocoaPods version
/// (or has no VERSION file), CocoaPods deletes the whole cache before listing it. Seen on
/// 2026-12-15, when an automatic preview wiped 1.9 GB. The preview runs on its own, so it
/// must never do that: report the mismatch instead of running `pod`.
fn cocoapods_reset_risk(call: &Call, home: &Path) -> Option<String> {
    if call.0.file_name()? != "pod" {
        return None;
    }
    let pods = home.join("Library/Caches/CocoaPods/Pods");
    if !pods.is_dir() {
        return None;
    }
    let cached = fs::read_to_string(pods.join("VERSION")).ok();
    let current = Call::new(&call.0, &["--version"]).run(home).ok()?;
    let current = current.trim();
    if cached.as_deref().map(str::trim) == Some(current) {
        return None;
    }
    Some(format!(
        "Preview skipped: this cache was written by CocoaPods {}, and pod {current} deletes such \
         a cache the first time it reads it. Listing it would remove it, so removing it loses \
         nothing more.",
        cached
            .as_deref()
            .map(str::trim)
            .unwrap_or("of unknown version"),
    ))
}

fn real(p: &Path) -> bool {
    p.is_dir() && p.canonicalize().is_ok_and(|v| v == p)
}
fn names(p: &Path) -> Vec<String> {
    if !real(p) {
        return vec![];
    }
    let mut result: Vec<_> = fs::read_dir(p)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.'))
        .collect();
    result.sort();
    result
}
fn safe(s: &str) -> bool {
    !s.is_empty()
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-+".contains(&c))
}
impl Item {
    fn info(label: impl Into<String>, path: PathBuf, note: impl Into<String>) -> Self {
        let label = label.into();
        Self {
            id: format!("{}|{}", label, path.display()),
            label,
            path,
            note: note.into(),
            ..Default::default()
        }
    }
    fn calls(mut self, bin: Option<PathBuf>, check: &[&str], apply: &[&str]) -> Self {
        if let Some(b) = bin {
            if !check.is_empty() {
                self.check = Some(Call::new(&b, check))
            }
            if !apply.is_empty() {
                self.apply = Some(Call::new(&b, apply))
            }
        } else {
            self.note.push_str(" Required tool unavailable.")
        }
        self.preview = self.check.as_ref().map(Call::display);
        self.action = self.apply.as_ref().map(Call::display);
        self.id
            .push_str(&format!("|{:?}|{:?}", self.preview, self.action));
        self
    }
    fn trash(mut self) -> Self {
        if !real(&self.path)
            || self.path.join(".git").exists()
            || crate::build_artifacts::holds_running_executable(&self.path)
            || crate::build_artifacts::tracked_by_git(&self.path).unwrap_or(true)
        {
            self.note
                .push_str(" Protected because the folder could not be verified as disposable.");
            return self;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let Ok(m) = self.path.symlink_metadata() else {
                return self;
            };
            self.id
                .push_str(&format!("|{}:{}:{}", m.dev(), m.ino(), m.ctime()));
        }
        let Some(path) = self.path.to_str().map(String::from) else {
            return self;
        };
        let trash = PathBuf::from("/usr/bin/trash");
        self.calls(trash.is_file().then_some(trash), &[], &[&path])
    }
}
fn apple(h: &Path, items: &mut Vec<Item>) {
    let x = h.join("Library/Developer/Xcode");
    let dd = x.join("DerivedData");
    for name in names(&dd) {
        let dir = dd.join(&name);
        let build = dir.join("Build");
        if dir.join("info.plist").is_file()
            && real(&build)
            && (build.join("Products").is_dir() || build.join("Intermediates.noindex").is_dir())
        {
            items.push(Item::info(format!("Xcode · {name}"),build,"Close Xcode first. Moves only Build to Trash, including any debug symbols inside. Keep symbols needed for crash reports. Checkouts and archives stay.").trash());
        }
    }
    items.push(Item::info("CocoaPods downloads",h.join("Library/Caches/CocoaPods"),"All shared pod downloads. Installed Pods and lockfiles stay. Next install needs network access.").calls(bin(h,"pod"),&["cache","list"],&["cache","clean","--all"]));
    let pods = h.join("Library/Caches/CocoaPods/Pods/Release");
    for name in names(&pods).into_iter().filter(|n| safe(n)) {
        items.push(Item::info(format!("CocoaPods · {name}"),pods.join(&name),"Removes all cached versions of this pod only. Review any external versions in the preview.").calls(bin(h,"pod"),&["cache","list",&name],&["cache","clean",&name,"--all"]));
    }
    let support = x.join("iOS DeviceSupport");
    for name in names(&support) {
        let path = support.join(&name);
        let known = ["iPhone", "iPad", "iPod"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
            && name.ends_with(')')
            && name.contains(" (")
            && (real(&path.join("Symbols"))
                || path.join(".processed_dyld_shared_cache_arm64e").is_file());
        let item=Item::info(format!("iOS DeviceSupport · {name}"),path,
            "Device debugging symbols. Disconnect this device and quit Xcode first. Moving this version to Trash can prevent symbolication until Xcode restores it from the device.");
        items.push(if known { item.trash() } else { item });
    }
}
fn simulators(h: &Path, items: &mut Vec<Item>) -> Result<(), String> {
    if !real(&h.join("Library/Developer/CoreSimulator/Devices")) {
        return Ok(());
    }
    let tool = PathBuf::from("/usr/bin/xcrun");
    let raw = Call::new(&tool, &["simctl", "list", "devices", "--json"]).run(h)?;
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    for (runtime, list) in v["devices"].as_object().ok_or("Missing device inventory")? {
        for device in list.as_array().into_iter().flatten() {
            let id = device["udid"].as_str().unwrap_or("");
            if id.len() != 36
                || !id.bytes().enumerate().all(|(i, b)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        b == b'-'
                    } else {
                        b.is_ascii_hexdigit()
                    }
                })
            {
                continue;
            }
            let state = device["state"].as_str().unwrap_or("Unknown");
            let p = h.join("Library/Developer/CoreSimulator/Devices").join(id);
            let name = format!(
                "{} · {} · {state}",
                device["name"].as_str().unwrap_or(id),
                runtime.rsplit('.').next().unwrap_or(runtime)
            );
            let item=Item::info(name,p.clone(),"Permanently deletes this device, installed apps, settings and local data. Runtimes stay installed. Only shut down devices qualify.");
            items.push(
                if state == "Shutdown"
                    && real(&p)
                    && device["dataPath"]
                        .as_str()
                        .is_some_and(|s| Path::new(s) == p.join("data"))
                {
                    item.calls(Some(tool.clone()), &[], &["simctl", "delete", id])
                } else {
                    item
                },
            );
        }
    }
    Ok(())
}
// Read project configuration as text. Never load a build script or execute a manifest.
fn references(h: &Path, project: Option<&Path>) -> Vec<(PathBuf, String)> {
    let mut refs = vec![];
    let projects = h.join("Projects");
    let mut roots = vec![projects.clone()];
    if let Some(p) =
        project.filter(|p| p.starts_with(h) && !p.starts_with(&projects) && *p != h && real(p))
    {
        roots.push(p.into())
    }
    for root in roots {
        for entry in walkdir::WalkDir::new(root)
            .same_file_system(true)
            .into_iter()
            .filter_entry(|e| {
                let n = e.file_name().to_string_lossy();
                !e.file_type().is_dir()
                    || (!n.starts_with('.')
                        && !matches!(
                            n.as_ref(),
                            "node_modules"
                                | "build"
                                | "target"
                                | "Pods"
                                | "Library"
                                | "DeviceFS"
                                | "dist"
                        ))
            })
            .flatten()
        {
            if entry.file_type().is_file()
                && matches!(
                    entry.file_name().to_str(),
                    Some(
                        "rust-toolchain"
                            | "rust-toolchain.toml"
                            | "gradle-wrapper.properties"
                            | "build.gradle"
                            | "build.gradle.kts"
                            | "gradle.properties"
                            | "libs.versions.toml"
                            | "local.properties"
                    )
                )
                && entry.metadata().is_ok_and(|m| m.len() < 512000)
            {
                if let Ok(value) = fs::read_to_string(entry.path()) {
                    refs.push((entry.into_path(), value))
                }
            }
        }
    }
    refs
}
fn android(h: &Path, refs: &[(PathBuf, String)], items: &mut Vec<Item>) {
    let root = h.join("Library/Android/sdk");
    let tools = root.join("cmdline-tools");
    let sdk = std::iter::once("latest".to_string())
        .chain(names(&tools))
        .map(|v| tools.join(v).join("bin/sdkmanager"))
        .find(|p| p.is_file());
    let avds = h.join(".android/avd");
    let mut images = vec![];
    for api in names(&root.join("system-images")) {
        for vendor in names(&root.join("system-images").join(&api)) {
            for arch in names(&root.join("system-images").join(&api).join(&vendor)) {
                images.push(format!("system-images/{api}/{vendor}/{arch}"))
            }
        }
    }
    for rel in images.into_iter().chain(
        names(&root.join("ndk"))
            .into_iter()
            .map(|n| format!("ndk/{n}")),
    ) {
        let dir = root.join(&rel);
        if !rel.split('/').all(safe) || !real(&dir) || !dir.join("source.properties").is_file() {
            continue;
        }
        let package = rel.replace('/', ";");
        let used = if let Some(v) = rel.strip_prefix("ndk/") {
            refs.iter()
                .filter(|(_, s)| s.contains(v))
                .map(|(p, _)| p.display().to_string())
                .collect::<Vec<_>>()
        } else {
            names(&avds)
                .into_iter()
                .filter(|n| {
                    n.ends_with(".avd")
                        && fs::read_to_string(avds.join(n).join("config.ini"))
                            .map_or(true, |s| s.contains(&rel))
                })
                .collect()
        };
        let arg = format!("--sdk_root={}", root.display());
        items.push(if used.is_empty(){Item::info(&package,dir,"Uninstalls this SDK package. Verify custom AVD locations, CI and project pins first. Does not remove AVD data.").calls(sdk.clone(),&[],&[&arg,"--uninstall",&package])}
      else{Item::info(&package,dir,format!("Protected. Referenced by {}",used.join(", ")))});
    }
    let d = h.join(".gradle/wrapper/dists");
    for name in names(&d) {
        if !safe(&name)
            || !name.starts_with("gradle-")
            || !(name.ends_with("-bin") || name.ends_with("-all"))
        {
            continue;
        }
        let used = refs
            .iter()
            .filter(|(_, s)| s.contains(&name))
            .map(|(p, _)| p.display().to_string())
            .collect::<Vec<_>>();
        let path = d.join(&name);
        items.push(if used.is_empty(){Item::info(name,path,"Moves this wrapper distribution to Trash. Stop Gradle first. Projects outside the scan may download it again.").trash()}else{Item::info(name,path,format!("Protected by {}",used.join(", ")))});
    }
}
fn is_crate_cache(dir: &Path) -> bool {
    if !real(dir) {
        return false;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut found = false;
    for entry in entries {
        let Ok(file) = entry else { return false };
        if !file.file_type().is_ok_and(|t| t.is_file())
            || file.path().extension().is_none_or(|e| e != "crate")
        {
            return false;
        }
        found = true;
    }
    found
}
fn rust(h: &Path, refs: &[(PathBuf, String)], items: &mut Vec<Item>) {
    let archives = h.join(".cargo/registry/cache");
    for name in names(&archives) {
        let dir = archives.join(&name);
        if is_crate_cache(&dir) {
            items.push(Item::info(format!("Cargo downloads · {name}"),dir,
                "Moves downloaded .crate archives to Trash. Stop Cargo first. Offline builds may fail until you download dependencies again. Registry sources, tools and credentials stay.").trash());
        }
    }
    let Some(b) = bin(h, "rustup") else { return };
    let list = Call::new(&b, &["toolchain", "list"]).run(h);
    let overrides = Call::new(&b, &["override", "list"]).run(h);
    let root = h.join(".rustup/toolchains");
    for name in names(&root) {
        let short = name.split('-').next().unwrap_or("");
        let mut reasons = vec![];
        if !safe(&name)
            || !list
                .as_ref()
                .is_ok_and(|s| s.lines().any(|l| l.trim() == name))
        {
            reasons.push("active, default or unknown status".into())
        }
        if !overrides.as_ref().is_ok_and(|s| !s.contains(short)) {
            reasons.push("possible rustup override".into())
        }
        for (p, value) in refs {
            if p.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .starts_with("rust-toolchain")
                && value.contains(short)
            {
                reasons.push(p.display().to_string())
            }
        }
        let path = root.join(&name);
        if !reasons.is_empty() {
            items.push(Item::info(
                name,
                path,
                format!("Protected by {}", reasons.join(", ")),
            ))
        } else {
            items.push(Item::info(&name,path,"Uninstalls this toolchain and its components. Check pins outside scanned projects and CI.").calls(Some(b.clone()),&[],&["toolchain","uninstall",&name]))
        }
    }
}
fn packages(h: &Path, items: &mut Vec<Item>) {
    let hf = h.join(".cache/huggingface/hub");
    let snapshots: usize = names(&hf)
        .iter()
        .map(|n| names(&hf.join(n).join("snapshots")).len())
        .sum();
    let cache = hf.to_string_lossy();
    items.push(Item::info(format!("Hugging Face · {snapshots} snapshots"),hf.clone(),"Prunes detached revisions. Check pinned hashes used offline. Shared blobs are managed by hf.").calls(bin(h,"hf"),&["cache","prune","--cache-dir",&cache,"--dry-run"],&["cache","prune","--cache-dir",&cache,"--yes"]));
    items.push(Item::info("Conda archives",h.join("miniconda3/pkgs"),"All configured package caches. Only compressed downloads are removed. Environments and extracted packages stay.").calls(bin(h,"conda"),&["clean","--tarballs","--dry-run","--json"],&["clean","--tarballs","--yes"]));
    let pip = h.join("Library/Caches/pip");
    let p = pip.to_string_lossy();
    items.push(
        Item::info(
            "pip downloads",
            pip.clone(),
            "Clears HTTP and wheel caches for the displayed pip. Virtual environments stay.",
        )
        .calls(
            bin(h, "pip3"),
            &["--cache-dir", &p, "cache", "info"],
            &["--cache-dir", &p, "cache", "purge"],
        ),
    );
    for (kind, path, note) in [
        (
            "http-cache",
            "Library/Caches/NuGet/v3-cache",
            "Removes previously downloaded HTTP responses.",
        ),
        (
            "global-packages",
            ".nuget/packages",
            "All restored packages will need to be restored again, including private feeds.",
        ),
    ] {
        items.push(
            Item::info(format!("NuGet · {kind}"), h.join(path), note).calls(
                bin(h, "dotnet"),
                &["nuget", "locals", kind, "--list"],
                &["nuget", "locals", kind, "--clear"],
            ),
        );
    }
}
fn system(h: &Path, items: &mut Vec<Item>) {
    items.push(Item::info("Homebrew cleanup",h.join("Library/Caches/Homebrew"),"Includes outdated downloads AND old installed versions across Homebrew. Inspect both before confirming.").calls(bin(h,"brew"),&["cleanup","--dry-run"],&["cleanup"]));
    if let Some(b) = bin(h, "docker") {
        let context = if std::env::var_os("DOCKER_CONTEXT").is_some()
            || std::env::var_os("DOCKER_HOST").is_some()
        {
            String::new()
        } else {
            Call::new(
                &b,
                &[
                    "context",
                    "inspect",
                    "--format",
                    "{{.Endpoints.docker.Host}}",
                ],
            )
            .run(h)
            .unwrap_or_default()
        };
        let host = context.trim();
        let socket = h.join(".docker/run/docker.sock");
        if host == "unix:///var/run/docker.sock" || host == format!("unix://{}", socket.display()) {
            items.push(Item::info("Docker · local builder",PathBuf::new(),"Only unused build cache older than seven days. Retains 10 GB of cache. Volumes stay. Preview includes other Docker data.").calls(Some(b),&["--host",host,"system","df"],&["--host",host,"builder","prune","--filter","until=168h","--keep-storage","10GB","--force"]));
        } else {
            items.push(Item::info(
                "Docker",
                PathBuf::new(),
                "No recognized local context. Remote builders are protected.",
            ))
        }
    }
    if let Some(b) = bin(h, "go") {
        for (label, flag, key, note) in [
            (
                "Test results",
                "-testcache",
                "GOCACHE",
                "Expires test results. Occupancy includes all build files.",
            ),
            (
                "Build cache",
                "-cache",
                "GOCACHE",
                "Includes test results. The next build will be slower.",
            ),
            (
                "Module downloads",
                "-modcache",
                "GOMODCACHE",
                "All downloaded modules, including private dependencies, must be fetched again.",
            ),
        ] {
            let dir = Call::new(&b, &["env", key]).run(h).unwrap_or_default();
            let path = PathBuf::from(dir.trim());
            if (path == h.join("Library/Caches/go-build")
                || path == h.join(".cache/go-build")
                || path == h.join("go/pkg/mod"))
                && real(&path)
            {
                items.push(Item::info(format!("Go · {label}"), path, note).calls(
                    Some(b.clone()),
                    &["env", key],
                    &["clean", flag],
                ))
            }
        }
    }
}
fn projects(h: &Path, project: Option<&Path>, items: &mut Vec<Item>) {
    let browsers = h.join("Library/Caches/ms-playwright");
    let links = fs::read_dir(browsers.join(".links"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| fs::read_to_string(e.path()).ok())
        .collect::<Vec<_>>();
    for name in names(&browsers) {
        items.push(Item::info(name.clone(),browsers.join(name),format!("Shared browser. Registered clients in this store: {}. Use the owning Playwright installation to uninstall.",links.join(", "))));
    }
    if let Some(b) = bin(h, "playwright") {
        items.push(Item::info("Playwright · current installation",browsers.clone(),"Uninstalls browsers for this Playwright installation only. Other registered installations retain shared browsers.").calls(Some(b),&["install","--list"],&["uninstall"]));
    }
    if let Some(p) =
        project.filter(|p| p.starts_with(h) && real(p) && p.join("Package.swift").is_file())
    {
        let build = p.join(".build");
        for arch in names(&build)
            .into_iter()
            .filter(|n| n.contains("apple-macos") || n.contains("linux-"))
        {
            for mode in ["debug", "release"] {
                let target = build.join(&arch).join(mode);
                if real(&target) && target.join("description.json").is_file() {
                    items.push(Item::info(format!("SwiftPM · {arch} · {mode}"),target,"Moves build products to Trash. Stop builds first. No manifests are executed. Checkouts stay.").trash());
                }
            }
        }
    }
}
fn inventory(
    group: &str,
    h: &Path,
    project: Option<&Path>,
    refs: &[(PathBuf, String)],
) -> Result<Vec<Item>, String> {
    let mut items = vec![];
    match group {
        "apple" => apple(h, &mut items),
        "devices" => simulators(h, &mut items)?,
        "android" => android(h, refs, &mut items),
        "rust" => rust(h, refs, &mut items),
        "packages" => packages(h, &mut items),
        "system" => system(h, &mut items),
        "projects" => projects(h, project, &mut items),
        _ => return Err("Unknown group".into()),
    }
    Ok(items)
}
fn home() -> Result<PathBuf, String> {
    std::env::home_dir()
        .and_then(|p| p.canonicalize().ok())
        .ok_or_else(|| "Home directory unavailable".into())
}
// Read project pins once for the Android + Rust batch. A removal always
// obtains fresh pins independently of this display snapshot.
fn pins(groups: &[String], h: &Path, project: Option<&Path>) -> Vec<(PathBuf, String)> {
    if groups
        .iter()
        .any(|g| matches!(g.as_str(), "rust" | "android"))
    {
        references(h, project)
    } else {
        vec![]
    }
}
#[tauri::command]
pub async fn tool_inventory(
    groups: Vec<String>,
    project: Option<PathBuf>,
) -> Result<std::collections::BTreeMap<String, Vec<Item>>, String> {
    let token = ScanToken::current();
    tauri::async_runtime::spawn_blocking(move || {
        let h = home()?;
        let project = project.as_deref();
        let refs = pins(&groups, &h, project);
        let mut result = std::collections::BTreeMap::new();
        let mut sizes = std::collections::HashMap::new();
        let stop = || token.is_cancelled();
        for group in groups {
            if stop() {
                return Err(SCAN_STOPPED.to_owned());
            }
            let mut items = inventory(&group, &h, project, &refs)?;
            items.retain(|i| {
                i.path.as_os_str().is_empty() || (i.path.starts_with(&h) && real(&i.path))
            });
            for item in &mut items {
                if !item.path.as_os_str().is_empty() {
                    let bytes = *sizes
                        .entry(item.path.clone())
                        .or_insert_with(|| scan_until(&item.path, &stop).size.allocated);
                    item.bytes = Some(bytes);
                }
                if stop() {
                    return Err(SCAN_STOPPED.to_owned());
                }
            }
            result.insert(group, items);
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[tauri::command]
pub async fn tool_action(
    group: String,
    project: Option<PathBuf>,
    id: String,
    preview: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "Another operation is running")?;
        let h = home()?;
        let refs = pins(std::slice::from_ref(&group), &h, project.as_deref());
        let item = inventory(&group, &h, project.as_deref(), &refs)?
            .into_iter()
            .find(|i| {
                i.id == id
                    && (i.path.as_os_str().is_empty() || (i.path.starts_with(&h) && real(&i.path)))
            })
            .ok_or("Target changed. Refresh first.")?;
        let call =
            if preview { item.check } else { item.apply }.ok_or("This action is unavailable")?;
        if preview {
            if let Some(note) = cocoapods_reset_risk(&call, &h) {
                return Ok(note);
            }
        }
        let space = || {
            crate::disk_space::disk_space_for(&h, &crate::tray::read_volumes())
                .ok()
                .map(|s| s.available_bytes)
        };
        let before = space();
        let output = call.run(&h)?;
        let delta = if preview {
            String::new()
        } else {
            before
                .zip(space())
                .map(|(a, b)| {
                    format!(
                        "Home volume free space change, including other processes: {:+.1} MiB\n",
                        (b as f64 - a as f64) / 1048576.
                    )
                })
                .unwrap_or_default()
        };
        Ok(format!(
            "{delta}{}",
            output.chars().take(64000).collect::<String>()
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "read-only check of installed developer tools"]
    fn report_installed_tools() {
        for batch in [
            vec!["projects"],
            vec!["packages"],
            vec!["apple"],
            vec!["system"],
            vec!["android", "rust"],
            vec!["devices"],
        ] {
            let start = Instant::now();
            let groups = batch.iter().map(|g| g.to_string()).collect();
            match tauri::async_runtime::block_on(tool_inventory(groups, None)) {
                Ok(results) => {
                    for (group, items) in results {
                        eprintln!(
                            "{group}: {} detected, {} actions, {:.2}s",
                            items.len(),
                            items.iter().filter(|i| i.apply.is_some()).count(),
                            start.elapsed().as_secs_f64()
                        );
                    }
                }
                Err(message) => panic!("{batch:?}: {message}"),
            }
        }
    }

    #[test]
    fn package_methods_are_fixed_and_independent() {
        let h = Path::new("/nonexistent");
        let entries = inventory("packages", h, None, &[]).unwrap();
        assert_eq!(entries.len(), 5);
        assert_ne!(entries[3].id, entries[4].id);
        assert!(inventory("rm", h, None, &[]).is_err());
        assert!(!safe("../bad") && !safe("--flag") && !safe("api;other"));
    }
    #[test]
    fn cargo_archives_must_be_only_regular_crate_files() {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("dc-archives-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        assert!(!is_crate_cache(&dir));
        fs::write(dir.join("test.crate"), "abc").unwrap();
        assert!(is_crate_cache(&dir));
        fs::write(dir.join("notes.txt"), "keep").unwrap();
        assert!(!is_crate_cache(&dir));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn protects_referenced_ndk_and_excludes_symlinks() {
        let h = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("dc-sdk-{}", std::process::id()));
        fs::create_dir(&h).unwrap();
        let root = h.join("Library/Android/sdk/ndk/25.1");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("source.properties"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.with_file_name("25.2")).unwrap();
        let mut rows = vec![];
        android(
            &h,
            &[("build.gradle".into(), "ndkVersion '25.1'".into())],
            &mut rows,
        );
        fs::remove_dir_all(&h).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].apply.is_none() && rows[0].note.contains("build.gradle"));
    }

    #[cfg(unix)]
    #[test]
    fn cocoapods_preview_is_skipped_when_it_would_reset_the_cache() {
        use std::os::unix::fs::PermissionsExt;
        let h = std::env::temp_dir().join(format!("pods-reset-{}", std::process::id()));
        let pods = h.join("Library/Caches/CocoaPods/Pods");
        fs::create_dir_all(&pods).unwrap();
        let pod = h.join("pod");
        fs::write(&pod, "#!/bin/sh\necho 1.17.0\n").unwrap();
        fs::set_permissions(&pod, fs::Permissions::from_mode(0o755)).unwrap();
        let list = Call::new(&pod, &["cache", "list"]);

        fs::write(pods.join("VERSION"), "1.16.2").unwrap();
        assert!(cocoapods_reset_risk(&list, &h).is_some_and(|n| n.contains("1.16.2")));
        fs::remove_file(pods.join("VERSION")).unwrap();
        assert!(cocoapods_reset_risk(&list, &h).is_some());
        fs::write(pods.join("VERSION"), "1.17.0\n").unwrap();
        assert!(cocoapods_reset_risk(&list, &h).is_none());
        let other = Call::new(Path::new("/usr/bin/true"), &[]);
        assert!(cocoapods_reset_risk(&other, &h).is_none());
        fs::remove_dir_all(&h).unwrap();
    }
}
