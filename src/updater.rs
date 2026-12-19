//! ChipCAD GitHub Releases one-click auto-updater (CC-126).
//!
//! GET  /api/update/check[?force=1]  -> compares CARGO_PKG_VERSION with the latest GitHub release
//! POST /api/update/install          -> downloads + stages the latest Windows zip and hands off to a
//!                                      detached helper script that swaps the files and relaunches.
//!
//! No extra crates: HTTPS is done with the system curl (bundled with Windows 10 1803+ and Linux),
//! and zip extraction uses PowerShell Expand-Archive on Windows / unzip on Linux.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tiny_http::{Method, Request, Response};

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const LATEST_API: &str = "https://api.github.com/repos/chippybrown/chipcad/releases/latest";
const RELEASES_PAGE: &str = "https://github.com/chippybrown/chipcad/releases/latest";
const CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const CHECK_TIMEOUT_SECS: u64 = 8;
const DOWNLOAD_TIMEOUT_SECS: u64 = 600;

#[derive(Clone, Debug, Default, Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_name: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub checked_at: u64,
    pub error: Option<String>,
    pub supported: bool,
}

static CACHE: Mutex<Option<(Instant, UpdateInfo)>> = Mutex::new(None);
static INSTALL_LOCK: Mutex<()> = Mutex::new(());

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Parse "v1.2.3" / "1.2.3" / "1.2" into a (major, minor, patch) tuple. Pre-release/build suffixes are ignored.
pub fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let t = s.trim();
    let t = t.strip_prefix('v').or_else(|| t.strip_prefix('V')).unwrap_or(t);
    let core = t.split(|c| c == '-' || c == '+').next().unwrap_or("");
    if core.is_empty() {
        return None;
    }
    let mut parts = core.split('.');
    let mut next = || -> Option<u64> {
        match parts.next() {
            Some(p) => p.trim().parse::<u64>().ok(),
            None => Some(0),
        }
    };
    let a = next()?;
    let b = next()?;
    let c = next()?;
    if parts.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

/// True if latest is strictly newer than current.
pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

/// Only download release assets hosted by this repository on GitHub.
pub fn url_allowed(url: &str) -> bool {
    if url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\' || c == '"') {
        return false;
    }
    const GH: &str = "https://github.com/chippybrown/chipcad/";
    const OBJ: &str = "https://objects.githubusercontent.com/";
    (url.starts_with(GH) && url.len() > GH.len()) || (url.starts_with(OBJ) && url.len() > OBJ.len())
}

fn install_supported() -> bool {
    // The published release asset is the Windows x64 zip.
    cfg!(windows)
}

fn curl_bin() -> &'static str {
    if cfg!(windows) { "curl.exe" } else { "curl" }
}

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

fn user_agent() -> String {
    format!("ChipCAD/{CURRENT_VERSION}")
}

/// GET a URL with curl, returning the body bytes (or writing them to out_file).
fn curl_fetch(url: &str, timeout: u64, out_file: Option<&Path>) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(curl_bin());
    cmd.args([
        "--silent",
        "--show-error",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-time",
        &timeout.to_string(),
        "--user-agent",
        &user_agent(),
        "-H",
        "Accept: application/vnd.github+json",
    ]);
    if let Some(p) = out_file {
        cmd.arg("--output").arg(p);
    }
    cmd.arg(url);
    hide_window(&mut cmd);
    let out = cmd.output().map_err(|e| format!("Could not run curl: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { format!("Download failed ({})", out.status) } else { err });
    }
    Ok(out.stdout)
}

fn pick_asset(assets: &[serde_json::Value]) -> Option<(String, String, Option<u64>)> {
    let mut fallback = None;
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let url = a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or("");
        let size = a.get("size").and_then(|v| v.as_u64());
        let lname = name.to_ascii_lowercase();
        if lname.ends_with(".zip") && lname.contains("windows") {
            if lname.contains("x64") || lname.contains("x86_64") {
                return Some((name.to_string(), url.to_string(), size));
            }
            if fallback.is_none() {
                fallback = Some((name.to_string(), url.to_string(), size));
            }
        }
    }
    fallback
}

fn fetch_latest() -> UpdateInfo {
    let mut info = UpdateInfo {
        current_version: CURRENT_VERSION.to_string(),
        checked_at: now_secs(),
        release_url: Some(RELEASES_PAGE.to_string()),
        supported: install_supported(),
        ..Default::default()
    };
    let body = match curl_fetch(LATEST_API, CHECK_TIMEOUT_SECS, None) {
        Ok(b) => b,
        Err(e) => {
            info.error = Some(format!("Could not reach GitHub: {e}"));
            return info;
        }
    };
    let v: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            info.error = Some(format!("Unexpected response from GitHub: {e}"));
            return info;
        }
    };
    let tag = v.get("tag_name").and_then(|t| t.as_str()).unwrap_or("").trim().to_string();
    if tag.is_empty() {
        info.error = Some("GitHub returned no release tag".into());
        return info;
    }
    let latest = tag.strip_prefix('v').or_else(|| tag.strip_prefix('V')).unwrap_or(&tag).to_string();
    info.update_available = is_newer(&latest, CURRENT_VERSION);
    info.latest_version = Some(latest);
    info.release_name = v.get("name").and_then(|n| n.as_str()).map(|s| s.to_string());
    info.release_notes = v.get("body").and_then(|n| n.as_str()).map(|s| s.to_string());
    if let Some(u) = v.get("html_url").and_then(|n| n.as_str()) {
        if u.starts_with("https://github.com/chippybrown/chipcad/") {
            info.release_url = Some(u.to_string());
        }
    }
    let assets = v.get("assets").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    if let Some((n, u, s)) = pick_asset(&assets) {
        info.asset_name = Some(n);
        info.asset_url = Some(u);
        info.asset_size = s;
    }
    info
}

pub fn check(force: bool) -> UpdateInfo {
    if !force {
        if let Ok(c) = CACHE.lock() {
            if let Some((at, info)) = c.as_ref() {
                if at.elapsed() < CACHE_TTL {
                    return info.clone();
                }
            }
        }
    }
    let info = fetch_latest();
    // Only cache successful answers so a brief offline moment doesn't stick for 5 minutes.
    if info.error.is_none() {
        if let Ok(mut c) = CACHE.lock() {
            *c = Some((Instant::now(), info.clone()));
        }
    }
    info
}

fn strip_unc(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

fn exe_dir() -> Result<(PathBuf, PathBuf), String> {
    let exe = std::env::current_exe().map_err(|e| format!("Cannot locate chipcad executable: {e}"))?;
    let exe = fs::canonicalize(&exe).unwrap_or(exe);
    let dir = exe.parent().map(|p| p.to_path_buf()).ok_or("Executable has no parent folder")?;
    Ok((strip_unc(exe), strip_unc(dir)))
}

/// Folder the running server serves the UI from (the --web-dir argument), else <exe dir>/web.
fn target_web_dir(exe_dir: &Path) -> PathBuf {
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--web-dir" {
            if let Some(v) = args.next() {
                let p = PathBuf::from(v);
                let abs = if p.is_absolute() { p } else { std::env::current_dir().map(|c| c.join(&p)).unwrap_or(p) };
                return strip_unc(fs::canonicalize(&abs).unwrap_or(abs));
            }
        }
    }
    exe_dir.join("web")
}

/// CLI args to relaunch with: the same ones, plus --no-open (the existing browser tab reloads itself).
fn relaunch_args() -> Vec<String> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if !args.iter().any(|a| a == "--no-open") {
        args.push("--no-open".to_string());
    }
    args
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn find_payload(root: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    let exe_name = if cfg!(windows) { "chipcad.exe" } else { "chipcad" };
    let mut candidates = vec![root.to_path_buf()];
    if let Ok(rd) = fs::read_dir(root) {
        for e in rd.flatten() {
            if e.path().is_dir() {
                candidates.push(e.path());
            }
        }
    }
    for c in candidates {
        let exe = c.join(exe_name);
        if exe.is_file() {
            let web = c.join("web");
            return Some((exe, if web.is_dir() { Some(web) } else { None }));
        }
    }
    None
}

fn extract_zip(zip: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| format!("Cannot create {}: {e}", dest.display()))?;
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]).arg(format!(
            "Expand-Archive -LiteralPath {} -DestinationPath {} -Force",
            ps_quote(&zip.to_string_lossy()),
            ps_quote(&dest.to_string_lossy())
        ));
        c
    } else {
        let mut c = Command::new("unzip");
        c.arg("-q").arg("-o").arg(zip).arg("-d").arg(dest);
        c
    };
    hide_window(&mut cmd);
    let out = cmd.output().map_err(|e| format!("Could not run unzip tool: {e}"))?;
    if !out.status.success() {
        return Err(format!("Could not extract update zip: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(())
}

fn remove_any(p: &Path) {
    if p.is_dir() {
        let _ = fs::remove_dir_all(p);
    } else if p.exists() {
        let _ = fs::remove_file(p);
    }
}

fn copy_dir(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Cannot create {}: {e}", dst.display()))?;
    for e in fs::read_dir(src).map_err(|e| format!("Cannot read {}: {e}", src.display()))? {
        let e = e.map_err(|e| e.to_string())?;
        let from = e.path();
        let to = dst.join(e.file_name());
        if from.is_dir() {
            copy_dir(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| format!("Cannot copy {}: {e}", from.display()))?;
        }
    }
    Ok(())
}

struct Staged {
    script: PathBuf,
    version: String,
}

fn stage_update() -> Result<Staged, String> {
    let info = fetch_latest();
    if let Some(e) = info.error {
        return Err(e);
    }
    let latest = info.latest_version.clone().unwrap_or_default();
    if !info.update_available {
        return Err(format!("ChipCAD {CURRENT_VERSION} is already up to date"));
    }
    let url = info.asset_url.clone().ok_or("The latest release has no Windows zip download")?;
    if !url_allowed(&url) {
        return Err("Refusing to download update from an unexpected address".into());
    }
    let (exe, dir) = exe_dir()?;
    let web_dir = target_web_dir(&dir);
    let work = dir.join("_chipcad_update_tmp");
    remove_any(&work);
    fs::create_dir_all(&work).map_err(|e| format!("Cannot create update folder {}: {e}", work.display()))?;
    let zip_path = work.join("release.zip");
    curl_fetch(&url, DOWNLOAD_TIMEOUT_SECS, Some(&zip_path)).map_err(|e| format!("Download failed: {e}"))?;
    let meta = fs::metadata(&zip_path).map_err(|e| format!("Downloaded file missing: {e}"))?;
    if meta.len() < 1024 {
        return Err("Downloaded update is too small to be valid".into());
    }
    if let Some(sz) = info.asset_size {
        if sz != meta.len() {
            return Err(format!("Downloaded update size mismatch ({} vs {sz} bytes)", meta.len()));
        }
    }
    let extract = work.join("extract");
    extract_zip(&zip_path, &extract)?;
    let (new_exe, new_web) = find_payload(&extract).ok_or("The update zip does not contain chipcad.exe")?;

    let exe_name = exe.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "chipcad.exe".into());
    let staged_exe = dir.join(format!("{exe_name}.new"));
    remove_any(&staged_exe);
    fs::copy(&new_exe, &staged_exe).map_err(|e| format!("Cannot stage new chipcad.exe: {e}"))?;

    let web_name = web_dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "web".into());
    let web_new = web_dir.with_file_name(format!("{web_name}.new"));
    let have_web = if let Some(w) = new_web {
        remove_any(&web_new);
        copy_dir(&w, &web_new)?;
        true
    } else {
        false
    };

    // Other top-level files shipped in the zip (README, launchers) are refreshed too.
    let payload_root = new_exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| extract.clone());
    let mut extras: Vec<(PathBuf, PathBuf)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&payload_root) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            let lname = name.to_ascii_lowercase();
            if p.is_file() && lname != "chipcad.exe" && lname != "chipcad" && !lname.starts_with("_chipcad_update") {
                let staged = dir.join(format!("{name}.new"));
                if fs::copy(&p, &staged).is_ok() {
                    extras.push((staged, dir.join(&name)));
                }
            }
        }
    }

    let pid = std::process::id();
    let args = relaunch_args();
    let cwd = std::env::current_dir().unwrap_or_else(|_| dir.clone());
    let script = if cfg!(windows) {
        let p = dir.join("_chipcad_update.ps1");
        fs::write(&p, windows_script(pid, &exe, &staged_exe, &web_dir, &web_new, have_web, &extras, &args, &cwd, &work))
            .map_err(|e| format!("Cannot write updater script: {e}"))?;
        p
    } else {
        let p = dir.join("_chipcad_update.sh");
        fs::write(&p, linux_script(pid, &exe, &staged_exe, &web_dir, &web_new, have_web, &extras, &args, &cwd, &work))
            .map_err(|e| format!("Cannot write updater script: {e}"))?;
        p
    };
    Ok(Staged { script, version: latest })
}

#[allow(clippy::too_many_arguments)]
fn windows_script(
    pid: u32,
    exe: &Path,
    exe_new: &Path,
    web: &Path,
    web_new: &Path,
    have_web: bool,
    extras: &[(PathBuf, PathBuf)],
    args: &[String],
    cwd: &Path,
    work: &Path,
) -> String {
    let s = |p: &Path| ps_quote(&p.to_string_lossy());
    let mut o = String::new();
    o.push_str("# ChipCAD one-click updater (auto-generated, deletes itself)\n$ErrorActionPreference = 'Continue'\n");
    o.push_str(&format!("$OldPid = {pid}\n"));
    o.push_str(&format!("$Exe = {}\n$ExeNew = {}\n", s(exe), s(exe_new)));
    o.push_str(&format!("$Web = {}\n$WebNew = {}\n$HaveWeb = ${}\n", s(web), s(web_new), if have_web { "true" } else { "false" }));
    o.push_str(&format!("$Work = {}\n$Cwd = {}\n", s(work), s(cwd)));
    o.push_str(&format!("$Log = {}\n", s(&work.with_file_name("_chipcad_update.log"))));
    let arglist = args
        .iter()
        .map(|a| if a.contains(' ') { ps_quote(&format!("\"{a}\"")) } else { ps_quote(a) })
        .collect::<Vec<_>>()
        .join(", ");
    o.push_str(&format!("$RelaunchArgs = @({arglist})\n"));
    let mut body = String::from(r####"
function Log($m) { try { Add-Content -LiteralPath $Log -Value ("{0}  {1}" -f (Get-Date -Format s), $m) } catch {} }
Log "Updater started; waiting for ChipCAD pid $OldPid to exit"
$deadline = (Get-Date).AddSeconds(15)
while ((Get-Process -Id $OldPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 250 }
if (Get-Process -Id $OldPid -ErrorAction SilentlyContinue) { Log "Old process still running after 15s; stopping it"; Stop-Process -Id $OldPid -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 800 }

function Move-WithRetry($from, $to) {
  for ($i = 0; $i -lt 20; $i++) {
    try { Move-Item -LiteralPath $from -Destination $to -Force -ErrorAction Stop; return $true } catch { Start-Sleep -Milliseconds 300 }
  }
  return $false
}

$ok = $true
if (Test-Path -LiteralPath $ExeNew) {
  $bak = "$Exe.bak"
  Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue
  if (-not (Move-WithRetry $Exe $bak)) {
    try { Copy-Item -LiteralPath $Exe -Destination $bak -Force -ErrorAction Stop } catch {}
  }
  if (Test-Path -LiteralPath $Exe) {
    try { Copy-Item -LiteralPath $ExeNew -Destination $Exe -Force -ErrorAction Stop; Remove-Item -LiteralPath $ExeNew -Force -ErrorAction SilentlyContinue; Log "Replaced chipcad.exe" }
    catch { Log "FAILED to replace chipcad.exe: $_"; $ok = $false }
  } else {
    if (Move-WithRetry $ExeNew $Exe) { Log "Replaced chipcad.exe" } else { Log "FAILED to move new exe into place"; $ok = $false }
  }
  if (-not $ok -and -not (Test-Path -LiteralPath $Exe) -and (Test-Path -LiteralPath $bak)) { Move-Item -LiteralPath $bak -Destination $Exe -Force }
}

if ($HaveWeb -and (Test-Path -LiteralPath $WebNew)) {
  $webBak = "$Web.bak"
  if (Test-Path -LiteralPath $Web) {
    Remove-Item -LiteralPath $webBak -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Move-WithRetry $Web $webBak)) { Log "Could not move old web folder aside" }
  }
  if (Move-WithRetry $WebNew $Web) { Log "Replaced web folder" }
  else {
    Log "FAILED to replace web folder; restoring backup"
    if ((-not (Test-Path -LiteralPath $Web)) -and (Test-Path -LiteralPath $webBak)) { Move-Item -LiteralPath $webBak -Destination $Web -Force }
  }
}

__EXTRAS__

try {
  if ($RelaunchArgs.Count -gt 0) { Start-Process -FilePath $Exe -ArgumentList $RelaunchArgs -WorkingDirectory $Cwd -WindowStyle Minimized }
  else { Start-Process -FilePath $Exe -WorkingDirectory $Cwd -WindowStyle Minimized }
  Log "Relaunched ChipCAD"
} catch { Log "FAILED to relaunch: $_" }

Start-Sleep -Seconds 2
Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
"####);
    let mut lines = String::new();
    for (a, b) in extras {
        lines.push_str(&format!("if (Test-Path -LiteralPath {a}) {{ Move-Item -LiteralPath {a} -Destination {b} -Force -ErrorAction SilentlyContinue }}\n", a = s(a), b = s(b)));
    }
    o.push_str(&body.replace("__EXTRAS__", lines.trim_end()));
    o
}

#[allow(clippy::too_many_arguments)]
fn linux_script(
    pid: u32,
    exe: &Path,
    exe_new: &Path,
    web: &Path,
    web_new: &Path,
    have_web: bool,
    extras: &[(PathBuf, PathBuf)],
    args: &[String],
    cwd: &Path,
    work: &Path,
) -> String {
    let s = |p: &Path| sh_quote(&p.to_string_lossy());
    let mut o = String::from("#!/bin/sh\n# ChipCAD one-click updater (auto-generated, deletes itself)\n");
    o.push_str(&format!("i=0\nwhile kill -0 {pid} 2>/dev/null && [ $i -lt 60 ]; do sleep 0.25; i=$((i+1)); done\n"));
    o.push_str(&format!("if [ -f {n} ]; then cp -f {e} {e}.bak 2>/dev/null; mv -f {n} {e} && chmod +x {e}; fi\n", n = s(exe_new), e = s(exe)));
    if have_web {
        o.push_str(&format!("if [ -d {n} ]; then rm -rf {w}.bak; [ -d {w} ] && mv {w} {w}.bak; mv {n} {w}; fi\n", n = s(web_new), w = s(web)));
    }
    for (a, b) in extras {
        o.push_str(&format!("[ -f {} ] && mv -f {} {}\n", s(a), s(a), s(b)));
    }
    let arglist = args.iter().map(|a| sh_quote(a)).collect::<Vec<_>>().join(" ");
    o.push_str(&format!("cd {} && nohup {} {} >/dev/null 2>&1 &\n", s(cwd), s(exe), arglist));
    o.push_str(&format!("sleep 2\nrm -rf {}\nrm -f \"$0\"\n", s(work)));
    o
}

fn spawn_helper(script: &Path, dir: &Path) -> Result<(), String> {
    if cfg!(windows) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("powershell.exe");
            cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"])
                .arg(script)
                .current_dir(dir);
            // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP: hidden and detached from our console.
            cmd.creation_flags(0x0800_0000 | 0x0000_0200);
            cmd.spawn().map_err(|e| format!("Could not start updater script: {e}"))?;
        }
        #[cfg(not(windows))]
        {
            let _ = (script, dir);
        }
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let mut cmd = Command::new("sh");
            cmd.arg(script).current_dir(dir);
            cmd.process_group(0);
            cmd.spawn().map_err(|e| format!("Could not start updater script: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            let _ = (script, dir);
        }
    }
    Ok(())
}

fn query_flag(query: &str, key: &str) -> bool {
    query.split('&').any(|p| p == key || p == format!("{key}=1") || p == format!("{key}=true"))
}

pub fn handle(req: &mut Request, method: &Method, path: &str, query: &str) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
    let _ = req;
    match (method, path) {
        (Method::Get, "/api/update/check") => {
            let info = check(query_flag(query, "force"));
            Some(crate::json_ok(&info))
        }
        (Method::Post, "/api/update/install") => {
            if !install_supported() {
                return Some(crate::json_err(400, "One-click install is only available in the Windows build. Download the latest release from GitHub instead."));
            }
            let _guard = match INSTALL_LOCK.try_lock() {
                Ok(g) => g,
                Err(_) => return Some(crate::json_err(409, "An update is already in progress")),
            };
            match stage_update() {
                Ok(st) => {
                    let dir = match exe_dir() {
                        Ok((_, d)) => d,
                        Err(e) => return Some(crate::json_err(500, e)),
                    };
                    if let Err(e) = spawn_helper(&st.script, &dir) {
                        return Some(crate::json_err(500, e));
                    }
                    std::thread::spawn(|| {
                        std::thread::sleep(Duration::from_millis(700));
                        std::process::exit(0);
                    });
                    Some(crate::json_ok(&serde_json::json!({ "ok": true, "updating_to": st.version, "restarting": true })))
                }
                Err(e) => Some(crate::json_err(500, e)),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_versions() {
        assert_eq!(parse_version("0.1.40"), Some((0, 1, 40)));
        assert_eq!(parse_version("v0.1.40"), Some((0, 1, 40)));
        assert_eq!(parse_version("V1.2"), Some((1, 2, 0)));
        assert_eq!(parse_version("0.2.0-beta.1"), Some((0, 2, 0)));
        assert_eq!(parse_version("abc"), None);
        assert_eq!(parse_version("1.2.3.4"), None);
    }

    #[test]
    fn compares_versions() {
        assert!(is_newer("0.1.40", "0.1.39"));
        assert!(!is_newer("0.1.40", "0.1.40"));
        assert!(is_newer("0.2.0", "0.1.40"));
        assert!(is_newer("v0.1.41", "0.1.40"));
        assert!(!is_newer("0.1.39", "0.1.40"));
        assert!(is_newer("0.10.0", "0.9.9"));
        assert!(!is_newer("garbage", "0.1.40"));
    }

    #[test]
    fn validates_download_urls() {
        assert!(url_allowed("https://github.com/chippybrown/chipcad/releases/download/v0.1.40/ChipCAD-v0.1.40-windows-x64.zip"));
        assert!(url_allowed("https://objects.githubusercontent.com/github-production-release-asset/abc"));
        assert!(!url_allowed("https://github.com/evil/chipcad/releases/download/x.zip"));
        assert!(!url_allowed("https://github.com/chippybrown/chipcad"));
        assert!(!url_allowed("http://github.com/chippybrown/chipcad/releases/download/x.zip"));
        assert!(!url_allowed("https://github.com/chippybrown/chipcad/releases/download/x.zip --output y"));
        assert!(!url_allowed("https://example.com/chipcad.zip"));
    }

    #[test]
    fn picks_windows_zip() {
        let assets = vec![
            serde_json::json!({"name": "chipcad-linux-x86_64", "browser_download_url": "https://github.com/chippybrown/chipcad/a"}),
            serde_json::json!({"name": "ChipCAD-v0.1.40-windows-x64.zip", "browser_download_url": "https://github.com/chippybrown/chipcad/releases/download/v0.1.40/ChipCAD-v0.1.40-windows-x64.zip", "size": 123}),
        ];
        let (n, _, s) = pick_asset(&assets).unwrap();
        assert_eq!(n, "ChipCAD-v0.1.40-windows-x64.zip");
        assert_eq!(s, Some(123));
    }

    #[test]
    fn relaunch_keeps_args_and_adds_no_open() {
        let a = relaunch_args();
        assert!(a.iter().any(|x| x == "--no-open"));
        assert_eq!(a.iter().filter(|x| *x == "--no-open").count(), 1);
    }
}
