use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_MEMORY_LINES: usize = 1000;
const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MB

struct LoggerState {
    log_path: PathBuf,
    recent: VecDeque<String>,
}

static LOGGER: OnceLock<Mutex<LoggerState>> = OnceLock::new();

fn resolve_log_path() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Logs")
                .join("GitMerged")
                .join("gitmerged.log");
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local_app_data)
                .join("GitMerged")
                .join("logs")
                .join("gitmerged.log");
        }
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("GitMerged")
                .join("logs")
                .join("gitmerged.log");
        }
    }

    std::env::temp_dir().join("gitmerged.log")
}

fn format_timestamp() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = now.as_secs();
    let millis = now.subsec_millis();

    // Format as UTC ISO-like timestamp without extra dependencies
    let days = (total_secs / 86400) as i64;
    let rem = total_secs % 86400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Civil date from days since 1970-01-01 (Howard Hinnant algorithm)
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z")
}

fn ensure_logger() -> &'static Mutex<LoggerState> {
    LOGGER.get_or_init(|| {
        let log_path = resolve_log_path();
        if let Some(parent) = log_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Rotate if file is already larger than MAX_LOG_FILE_BYTES
        if let Ok(meta) = fs::metadata(&log_path) {
            if meta.len() > MAX_LOG_FILE_BYTES {
                let backup = log_path.with_extension("log.old");
                let _ = fs::rename(&log_path, backup);
            }
        }
        Mutex::new(LoggerState {
            log_path,
            recent: VecDeque::with_capacity(MAX_MEMORY_LINES),
        })
    })
}

fn write_line(level: &str, tag: &str, msg: &str) {
    let ts = format_timestamp();
    let line = format!("[{ts}] [{level}] [{tag}] {msg}");

    eprintln!("{line}");

    if let Ok(mut guard) = ensure_logger().lock() {
        if guard.recent.len() >= MAX_MEMORY_LINES {
            guard.recent.pop_front();
        }
        guard.recent.push_back(line.clone());

        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&guard.log_path)
        {
            let _ = writeln!(file, "{line}");
        }
    }
}

pub fn info(tag: &str, msg: impl AsRef<str>) {
    write_line("INFO", tag, msg.as_ref());
}

#[allow(dead_code)]
pub fn warn(tag: &str, msg: impl AsRef<str>) {
    write_line("WARN", tag, msg.as_ref());
}

pub fn error(tag: &str, msg: impl AsRef<str>) {
    write_line("ERROR", tag, msg.as_ref());
}

pub fn get_log_path() -> String {
    ensure_logger()
        .lock()
        .map(|g| g.log_path.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn get_recent_logs() -> Vec<String> {
    ensure_logger()
        .lock()
        .map(|g| g.recent.iter().cloned().collect())
        .unwrap_or_default()
}

pub fn clear_logs() -> Result<(), String> {
    let mut guard = ensure_logger()
        .lock()
        .map_err(|_| "Logger lock poisoned".to_string())?;
    guard.recent.clear();
    fs::write(&guard.log_path, "").map_err(|e| format!("Failed to clear log file: {e}"))?;
    Ok(())
}

fn probe_cmd(program: &str, args: &[&str]) -> String {
    match Command::new(program).args(args).output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let text = if !stdout.is_empty() { stdout } else { stderr };
            format!("ok(status={}): {}", out.status, text)
        }
        Err(e) => format!("err: {e}"),
    }
}

pub fn init() {
    let path = get_log_path();
    info(
        "app",
        format!(
            "=== GitMerged started (os={}, arch={}, log_file={}) ===",
            std::env::consts::OS,
            std::env::consts::ARCH,
            path
        ),
    );

    for key in [
        "PATH",
        "HOME",
        "USER",
        "SSH_AUTH_SOCK",
        "GIT_SSH",
        "GIT_SSH_COMMAND",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
    ] {
        if let Ok(val) = std::env::var(key) {
            info("env", format!("{key}={val}"));
        }
    }

    info("probe", format!("git --version => {}", probe_cmd("git", &["--version"])));
    info("probe", format!("ssh -V => {}", probe_cmd("ssh", &["-V"])));
    #[cfg(not(target_os = "windows"))]
    {
        info("probe", format!("which git => {}", probe_cmd("which", &["git"])));
        info("probe", format!("which ssh => {}", probe_cmd("which", &["ssh"])));
    }
}
