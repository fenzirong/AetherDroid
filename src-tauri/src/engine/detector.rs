use std::env;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::models::{
    EnvironmentStatus, RecommendedImage, RuntimeSettings, RuntimeToolStatus,
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// 创建子进程时不弹出额外的控制台窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const QEMU_EXE: &str = "qemu-system-x86_64.exe";
pub const ADB_EXE: &str = "adb.exe";
pub const SCRCPY_EXE: &str = "scrcpy.exe";

pub const QEMU_COMMON_PATHS: &[&str] = &[
    r"C:\Program Files\qemu\qemu-system-x86_64.exe",
    r"C:\msys64\ucrt64\bin\qemu-system-x86_64.exe",
    r"C:\msys64\mingw64\bin\qemu-system-x86_64.exe",
];

pub const ADB_COMMON_PATHS: &[&str] = &[
    r"%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe",
    r"C:\platform-tools\adb.exe",
];

pub const SCRCPY_COMMON_PATHS: &[&str] = &[
    r"C:\scrcpy\scrcpy.exe",
    r"%LOCALAPPDATA%\scrcpy\scrcpy.exe",
];

pub const WSA_COMMON_PATHS: &[&str] = &[
    r"%LOCALAPPDATA%\Microsoft\WindowsApps\WsaClient.exe",
];

const WHPX_HINT_MISSING: &str = "未检测到 Windows 虚拟机监控程序平台 (WHPX)。请以管理员身份打开 PowerShell 运行 `dism /online /enable-feature /featurename:HypervisorPlatform /all /norestart`，或在“启用或关闭 Windows 功能”中勾选“Windows 虚拟机监控程序平台”，然后重启电脑。";
const WHPX_HINT_AVAILABLE: &str = "已检测到 Windows 虚拟机监控程序平台 (WHPX)，QEMU 可使用硬件加速运行 Android 实例。";

/// 展开路径中的 `%VAR%` 环境变量。
fn expand_env_vars(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = String::with_capacity(input.len());
    let mut index = 0;

    while index < chars.len() {
        if chars[index] == '%' {
            if let Some(end_offset) = chars[index + 1..].iter().position(|c| *c == '%') {
                let end = index + 1 + end_offset;
                let name: String = chars[index + 1..end].iter().collect();
                if !name.is_empty() {
                    if let Ok(value) = env::var(&name) {
                        output.push_str(&value);
                        index = end + 1;
                        continue;
                    }
                }
            }
        }
        output.push(chars[index]);
        index += 1;
    }

    output
}

fn existing_file_string(path: &Path) -> Option<String> {
    if path.is_file() {
        Some(path.to_string_lossy().into_owned())
    } else {
        None
    }
}

/// 按“用户自定义路径 → PATH → 常见安装路径”的顺序解析可执行文件。
///
/// `custom_path` 可以是可执行文件本身，也可以是其所在目录；常见路径支持
/// `%LOCALAPPDATA%` 之类的 Windows 环境变量占位符。
pub fn resolve_binary(custom_path: &str, exe_name: &str, common_paths: &[&str]) -> Option<String> {
    let trimmed_custom = custom_path.trim();
    if !trimmed_custom.is_empty() {
        let expanded = expand_env_vars(trimmed_custom);
        let custom = Path::new(&expanded);
        if let Some(found) = existing_file_string(custom) {
            return Some(found);
        }
        if custom.is_dir() {
            if let Some(found) = existing_file_string(&custom.join(exe_name)) {
                return Some(found);
            }
        }
    }

    if let Some(path_value) = env::var_os("PATH") {
        for directory in env::split_paths(&path_value) {
            if let Some(found) = existing_file_string(&directory.join(exe_name)) {
                return Some(found);
            }
        }
    }

    for common in common_paths {
        let expanded = expand_env_vars(common);
        let candidate = Path::new(&expanded);
        if let Some(found) = existing_file_string(candidate) {
            return Some(found);
        }
        if candidate.is_dir() {
            if let Some(found) = existing_file_string(&candidate.join(exe_name)) {
                return Some(found);
            }
        }
    }

    None
}

/// 运行一个短命的版本探测命令，带两秒超时，避免异常二进制卡住环境检测。
fn probe_version(binary: &str, args: &[&str]) -> Option<String> {
    let mut command = Command::new(binary);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut child = command.spawn().ok()?;
    let started = Instant::now();
    let mut exited = false;

    while started.elapsed() < Duration::from_millis(2_000) {
        match child.try_wait() {
            Ok(Some(_)) => {
                exited = true;
                break;
            }
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }

    if !exited {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }

    let output = child.wait_with_output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let text = if stdout.is_empty() { stderr } else { stdout };

    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            let mut value = line.to_string();
            if value.chars().count() > 200 {
                value = value.chars().take(200).collect();
            }
            value
        })
}

fn build_tool_status(
    name: &str,
    _binary: &str,
    version_args: &[&str],
    custom_path: &str,
    exe_name: &str,
    common_paths: &[&str],
    download_url: &str,
    description: &str,
) -> RuntimeToolStatus {
    let resolved = resolve_binary(custom_path, exe_name, common_paths);
    let version = resolved
        .as_deref()
        .and_then(|path| probe_version(path, version_args));

    RuntimeToolStatus {
        name: name.to_string(),
        detected: resolved.is_some(),
        path: resolved,
        version,
        download_url: download_url.to_string(),
        description: description.to_string(),
    }
}

#[cfg(windows)]
fn detect_whpx() -> bool {
    let system_root = env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
    system_root
        .join("System32")
        .join("WinHvPlatform.dll")
        .is_file()
}

#[cfg(not(windows))]
fn detect_whpx() -> bool {
    false
}

#[cfg(windows)]
fn detect_os_version() -> String {
    probe_version("cmd.exe", &["/C", "ver"]).unwrap_or_else(|| {
        format!("Windows ({})", env::consts::ARCH)
    })
}

#[cfg(not(windows))]
fn detect_os_version() -> String {
    format!("{} ({})", env::consts::OS, env::consts::ARCH)
}

fn recommended_images() -> Vec<RecommendedImage> {
    vec![
        RecommendedImage {
            id: "blissos-16".to_string(),
            name: "BlissOS 16".to_string(),
            android_version: "Android 13 / 14".to_string(),
            architecture: "x86_64".to_string(),
            description:
                "基于 AOSP 的开源 PC 安卓系统，支持 x86_64、WHPX 虚拟化与多种 GPU 渲染后端，适合作为 QEMU 桌面镜像。"
                    .to_string(),
            homepage_url: "https://blissos.org/".to_string(),
        },
        RecommendedImage {
            id: "android-x86".to_string(),
            name: "Android-x86".to_string(),
            android_version: "Android 9 / 11 / 13".to_string(),
            architecture: "x86_64".to_string(),
            description:
                "历史悠久的开源 Android x86 移植项目，提供轻量级 x86_64 镜像，适合在 QEMU 中运行较旧版本的 Android。"
                    .to_string(),
            homepage_url: "https://www.android-x86.org/".to_string(),
        },
        RecommendedImage {
            id: "wsabuilds".to_string(),
            name: "MagiskOnWSALocal / WSABuilds".to_string(),
            android_version: "Android 13 (WSA)".to_string(),
            architecture: "x86_64".to_string(),
            description:
                "Windows Subsystem for Android 的开源构建与 Magisk 集成参考方案，可作为 WSA 实验后端的镜像来源。"
                    .to_string(),
            homepage_url: "https://github.com/MustardChef/WSABuilds".to_string(),
        },
    ]
}

/// 检测宿主机操作系统、WHPX、QEMU、ADB、scrcpy 与 WSA 环境。
///
/// 所有探测均为快速、非交互式操作，不会弹出控制台窗口。
pub fn detect_environment(settings: &RuntimeSettings) -> EnvironmentStatus {
    let whpx_available = detect_whpx();

    let qemu = build_tool_status(
        "QEMU",
        QEMU_EXE,
        &["--version"],
        &settings.qemu_path,
        QEMU_EXE,
        QEMU_COMMON_PATHS,
        "https://www.qemu.org/download/#windows",
        "QEMU 系统模拟器（qemu-system-x86_64.exe），负责在 WHPX 加速下运行 Android 镜像。",
    );

    let adb = build_tool_status(
        "ADB",
        ADB_EXE,
        &["version"],
        &settings.adb_path,
        ADB_EXE,
        ADB_COMMON_PATHS,
        "https://developer.android.com/tools/releases/platform-tools",
        "Android 调试桥（adb.exe），用于连接实例、管理应用与读取系统属性。",
    );

    let scrcpy = build_tool_status(
        "scrcpy",
        SCRCPY_EXE,
        &["--version"],
        &settings.scrcpy_path,
        SCRCPY_EXE,
        SCRCPY_COMMON_PATHS,
        "https://github.com/Genymobile/scrcpy/releases",
        "scrcpy 投屏与控制工具（scrcpy.exe），用于低延迟显示并操作 Android 画面。",
    );

    let wsa_detected = resolve_binary("", "WsaClient.exe", WSA_COMMON_PATHS).is_some();

    EnvironmentStatus {
        os_version: detect_os_version(),
        whpx_available,
        whpx_hint: if whpx_available {
            WHPX_HINT_AVAILABLE.to_string()
        } else {
            WHPX_HINT_MISSING.to_string()
        },
        qemu,
        adb,
        scrcpy,
        wsa_detected,
        recommended_images: recommended_images(),
    }
}
