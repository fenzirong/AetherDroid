use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::engine::detector::{
    resolve_binary, ADB_COMMON_PATHS, ADB_EXE, SCRCPY_COMMON_PATHS, SCRCPY_EXE,
};
use crate::models::AndroidAppInfo;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const ADB_DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);
const ADB_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const ADB_INSTALL_TIMEOUT: Duration = Duration::from_secs(180);
const ADB_UNINSTALL_TIMEOUT: Duration = Duration::from_secs(30);
const ADB_PROP_TIMEOUT: Duration = Duration::from_secs(8);
const ADB_TRANSFER_TIMEOUT: Duration = Duration::from_secs(180);
const ADB_SCREENSHOT_TIMEOUT: Duration = Duration::from_secs(30);

const STEALTH_PROP_KEYS: &[&str] = &[
    "ro.kernel.qemu",
    "ro.build.tags",
    "ro.debuggable",
    "ro.product.model",
    "ro.hardware",
    "ro.build.fingerprint",
];

const KNOWN_LABELS: &[(&str, &str)] = &[
    ("com.android.chrome", "Chrome"),
    ("com.android.vending", "Google Play"),
    ("com.google.android.youtube", "YouTube"),
    ("com.google.android.gms", "Google Play 服务"),
    ("com.tencent.mm", "微信"),
    ("com.tencent.mobileqq", "QQ"),
    ("com.eg.android.AlipayGphone", "支付宝"),
    ("com.taobao.taobao", "淘宝"),
    ("com.jingdong.app.mall", "京东"),
    ("com.ss.android.ugc.aweme", "抖音"),
    ("com.sina.weibo", "微博"),
    ("com.zhihu.android", "知乎"),
    ("com.bilibili.app.in", "哔哩哔哩"),
    ("com.xingin.xhs", "小红书"),
    ("com.alibaba.android.rimet", "钉钉"),
    ("com.tencent.tmgp.sgame", "王者荣耀"),
    ("com.miHoYo.Yuanshen", "原神"),
    ("com.spotify.music", "Spotify"),
    ("com.whatsapp", "WhatsApp"),
    ("org.telegram.messenger", "Telegram"),
    ("com.instagram.android", "Instagram"),
    ("com.facebook.katana", "Facebook"),
    ("com.twitter.android", "X"),
    ("com.netflix.mediaclient", "Netflix"),
];

const ACCENT_PALETTE: &[&str] = &[
    "#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6",
];

struct CommandOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

struct RawCommandOutput {
    success: bool,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

impl CommandOutput {
    fn combined(&self) -> String {
        let stdout = self.stdout.trim();
        let stderr = self.stderr.trim();
        match (stdout.is_empty(), stderr.is_empty()) {
            (false, false) => format!("{}\n{}", stdout, stderr),
            (false, true) => stdout.to_string(),
            (true, false) => stderr.to_string(),
            (true, true) => String::new(),
        }
    }
}

/// 运行外部命令，异步读取 stdout/stderr 并支持超时终止，避免阻塞或管道死锁。
fn run_command_raw<S: AsRef<OsStr>>(
    program: &str,
    args: &[S],
    timeout: Duration,
) -> Result<RawCommandOutput, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut child = command
        .spawn()
        .map_err(|error| format!("无法执行 {}：{}", program, error))?;

    let stdout_handle = child.stdout.take().map(|mut stdout| {
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = stdout.read_to_end(&mut buffer);
            buffer
        })
    });
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = stderr.read_to_end(&mut buffer);
            buffer
        })
    });

    let started = Instant::now();
    let mut status = None;

    while started.elapsed() < timeout {
        match child.try_wait() {
            Ok(Some(exit_status)) => {
                status = Some(exit_status);
                break;
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("等待 {} 进程状态失败：{}", program, error));
            }
        }
    }

    let Some(status) = status else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!(
            "执行 {} 超时（{} 秒），请确认设备已启动并可通过 ADB 访问。",
            program,
            timeout.as_secs()
        ));
    };

    let _ = child.wait();
    let stdout = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    Ok(RawCommandOutput {
        success: status.success(),
        stdout,
        stderr,
    })
}

fn run_command<S: AsRef<OsStr>>(
    program: &str,
    args: &[S],
    timeout: Duration,
) -> Result<CommandOutput, String> {
    let output = run_command_raw(program, args, timeout)?;
    Ok(CommandOutput {
        success: output.success,
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

fn resolve_tool_bin(
    bin: &str,
    exe_name: &str,
    common_paths: &[&str],
    label: &str,
) -> Result<String, String> {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return Err(format!(
            "{} 路径为空，请先在“设置”中配置 {}。",
            label, exe_name
        ));
    }

    if Path::new(trimmed).is_file() {
        return Ok(trimmed.to_string());
    }

    // 允许只传命令名（例如 "adb"），此时尝试通过 PATH 与常见路径解析。
    if !trimmed.contains('\\') && !trimmed.contains('/') {
        if let Some(found) = resolve_binary("", exe_name, common_paths) {
            return Ok(found);
        }
    }

    Err(format!(
        "未找到 {} 可执行文件：{}。请确认已安装并在“设置”中配置正确路径。",
        label, trimmed
    ))
}

fn resolve_adb(adb_bin: &str) -> Result<String, String> {
    resolve_tool_bin(adb_bin, ADB_EXE, ADB_COMMON_PATHS, "ADB")
}

fn resolve_scrcpy(scrcpy_bin: &str) -> Result<String, String> {
    resolve_tool_bin(scrcpy_bin, SCRCPY_EXE, SCRCPY_COMMON_PATHS, "scrcpy")
}

fn serial_for(port: u16) -> String {
    format!("127.0.0.1:{}", port)
}

fn run_adb(adb_bin: &str, args: &[&str], timeout: Duration) -> Result<CommandOutput, String> {
    let adb = resolve_adb(adb_bin)?;
    run_command(&adb, args, timeout)
}

fn display_label(package_name: &str) -> String {
    if let Some((_, label)) = KNOWN_LABELS
        .iter()
        .find(|(known_package, _)| *known_package == package_name)
    {
        return (*label).to_string();
    }

    let leaf = package_name.rsplit('.').next().unwrap_or(package_name);
    let chars: Vec<char> = leaf.chars().collect();
    let mut spaced = String::new();

    for (index, ch) in chars.iter().copied().enumerate() {
        if ch == '_' || ch == '-' {
            spaced.push(' ');
            continue;
        }
        if index > 0 && ch.is_uppercase() {
            let previous = chars[index - 1];
            if previous.is_lowercase() || previous.is_ascii_digit() {
                spaced.push(' ');
            }
        }
        spaced.push(ch);
    }

    let label = spaced
        .split_whitespace()
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ");

    if label.is_empty() {
        package_name.to_string()
    } else {
        label
    }
}

fn accent_color(package_name: &str) -> String {
    // FNV-1a：同一包名始终得到同一颜色。
    let mut hash: u32 = 2_166_136_261;
    for byte in package_name.as_bytes() {
        hash ^= *byte as u32;
        hash = hash.wrapping_mul(16_777_619);
    }
    ACCENT_PALETTE[(hash as usize) % ACCENT_PALETTE.len()].to_string()
}

fn parse_package_list(output: &str) -> Vec<AndroidAppInfo> {
    let mut seen = HashSet::new();
    let mut apps = Vec::new();

    for line in output.lines() {
        let Some(package_name) = line.trim().strip_prefix("package:") else {
            continue;
        };
        let package_name = package_name.trim();
        if package_name.is_empty()
            || package_name.chars().any(char::is_whitespace)
            || !seen.insert(package_name.to_string())
        {
            continue;
        }

        apps.push(AndroidAppInfo {
            package_name: package_name.to_string(),
            label: display_label(package_name),
            version_name: String::new(),
            is_system: false,
            accent_color: accent_color(package_name),
        });
    }

    apps.sort_by(|left, right| {
        left.label
            .to_lowercase()
            .cmp(&right.label.to_lowercase())
            .then_with(|| left.package_name.cmp(&right.package_name))
    });
    apps
}

/// 通过 `adb connect` 连接实例的本地 ADB 端口。
pub fn connect_adb(adb_bin: &str, port: u16) -> Result<String, String> {
    let serial = serial_for(port);
    let output = run_adb(adb_bin, &["connect", serial.as_str()], ADB_CONNECT_TIMEOUT)?;
    let text = output.combined();
    let lower = text.to_lowercase();

    let connected = lower.contains("connected to") || lower.contains("already connected");
    let failed = lower.contains("failed")
        || lower.contains("cannot")
        || lower.contains("unable")
        || lower.contains("refused");

    if connected && !failed {
        Ok(if text.is_empty() {
            format!("已连接 {}", serial)
        } else {
            text
        })
    } else {
        let detail = if text.is_empty() {
            if output.success {
                "adb 未返回连接结果".to_string()
            } else {
                "adb 命令执行失败".to_string()
            }
        } else {
            text
        };
        Err(format!("连接 Android 设备 {} 失败：{}", serial, detail))
    }
}

/// 列出实例内已安装的第三方应用包。
pub fn list_packages(adb_bin: &str, port: u16) -> Result<Vec<AndroidAppInfo>, String> {
    let serial = serial_for(port);
    let output = run_adb(
        adb_bin,
        &["-s", serial.as_str(), "shell", "pm", "list", "packages", "-3"],
        ADB_DEFAULT_TIMEOUT,
    )?;

    if !output.success {
        let text = output.combined();
        return Err(format!(
            "读取已安装应用列表失败：{}",
            if text.is_empty() {
                "adb shell pm list packages 执行失败".to_string()
            } else {
                text
            }
        ));
    }

    Ok(parse_package_list(&output.stdout))
}

/// 通过 ADB 安装（或覆盖安装）APK。
pub fn install_apk(adb_bin: &str, port: u16, apk_path: &str) -> Result<String, String> {
    let apk_path = apk_path.trim();
    if apk_path.is_empty() {
        return Err("APK 文件路径为空，请先选择要安装的 APK 文件。".to_string());
    }
    if !Path::new(apk_path).is_file() {
        return Err(format!(
            "APK 文件不存在：{}。请检查文件路径后重试。",
            apk_path
        ));
    }

    let serial = serial_for(port);
    let output = run_adb(
        adb_bin,
        &["-s", serial.as_str(), "install", "-r", apk_path],
        ADB_INSTALL_TIMEOUT,
    )?;
    let text = output.combined();
    let lower = text.to_lowercase();

    if output.success && lower.contains("success") && !lower.contains("failure") {
        Ok(if text.is_empty() {
            "Success".to_string()
        } else {
            text
        })
    } else {
        Err(format!(
            "APK 安装失败：{}",
            if text.is_empty() {
                "adb install 未返回结果".to_string()
            } else {
                text
            }
        ))
    }
}

/// 通过 ADB 将宿主机上的单个文件推送到设备指定目录。
pub fn push_file_to_device(
    adb_bin: &str,
    port: u16,
    local_path: &str,
    remote_dir: &str,
) -> Result<String, String> {
    let local_path = local_path.trim();
    if local_path.is_empty() {
        return Err("待推送文件路径为空，请先选择要推送的文件。".to_string());
    }
    if !Path::new(local_path).is_file() {
        return Err(format!(
            "待推送文件不存在或不是普通文件：{}。请检查文件路径后重试。",
            local_path
        ));
    }

    let remote_dir = remote_dir.trim();
    if remote_dir.is_empty() {
        return Err("设备目标目录为空，请先指定推送目录。".to_string());
    }

    let serial = serial_for(port);
    let output = run_adb(
        adb_bin,
        &["-s", serial.as_str(), "push", local_path, remote_dir],
        ADB_TRANSFER_TIMEOUT,
    )?;
    let text = output.combined();

    if output.success {
        Ok(format!(
            "文件已推送到设备 {}：{} -> {}{}",
            serial,
            local_path,
            remote_dir,
            if text.is_empty() {
                String::new()
            } else {
                format!("（{}）", text)
            }
        ))
    } else {
        Err(format!(
            "推送文件到设备 {} 失败：{}",
            serial,
            if text.is_empty() {
                "adb push 未返回结果".to_string()
            } else {
                text
            }
        ))
    }
}

/// 通过 `adb exec-out screencap -p` 捕获设备屏幕并保存为 PNG 文件。
pub fn capture_screenshot(
    adb_bin: &str,
    port: u16,
    target_dir: &str,
) -> Result<String, String> {
    let target_dir = target_dir.trim();
    if target_dir.is_empty() {
        return Err("截图保存目录为空，请先选择要保存截图的目录。".to_string());
    }

    fs::create_dir_all(target_dir).map_err(|error| {
        format!(
            "创建截图保存目录失败（{}）：{}",
            target_dir, error
        )
    })?;

    let adb = resolve_adb(adb_bin)?;
    let serial = serial_for(port);
    let output = run_command_raw(
        &adb,
        &["-s", serial.as_str(), "exec-out", "screencap", "-p"],
        ADB_SCREENSHOT_TIMEOUT,
    )?;

    if !output.success {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = match (stderr.trim().is_empty(), stdout.trim().is_empty()) {
            (false, _) => stderr.trim().to_string(),
            (true, false) => stdout.trim().to_string(),
            (true, true) => "adb exec-out screencap 未返回结果".to_string(),
        };
        return Err(format!("捕获设备 {} 截图失败：{}", serial, detail));
    }

    if output.stdout.is_empty()
        || !output.stdout.starts_with(&[0x89, 0x50, 0x4E, 0x47])
    {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let suffix = if stderr.trim().is_empty() {
            String::new()
        } else {
            format!("（{}）", stderr.trim())
        };
        return Err(format!(
            "捕获设备 {} 截图失败：返回数据不是有效的 PNG 图像{}",
            serial, suffix
        ));
    }

    let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let saved_path = Path::new(target_dir).join(format!(
        "aether-screenshot-{}.png",
        timestamp
    ));
    fs::write(&saved_path, &output.stdout).map_err(|error| {
        format!(
            "保存设备 {} 的截图失败（{}）：{}",
            serial,
            saved_path.display(),
            error
        )
    })?;

    Ok(saved_path.to_string_lossy().into_owned())
}

/// 通过 ADB 卸载指定包名的应用。
pub fn uninstall_app(adb_bin: &str, port: u16, package_name: &str) -> Result<String, String> {
    let package_name = package_name.trim();
    if package_name.is_empty() {
        return Err("应用包名不能为空。".to_string());
    }
    if package_name.chars().any(char::is_whitespace) {
        return Err(format!("应用包名格式无效：{}", package_name));
    }

    let serial = serial_for(port);
    let output = run_adb(
        adb_bin,
        &["-s", serial.as_str(), "uninstall", package_name],
        ADB_UNINSTALL_TIMEOUT,
    )?;
    let text = output.combined();

    if output.success && text.to_lowercase().contains("success") {
        Ok(if text.is_empty() {
            "Success".to_string()
        } else {
            text
        })
    } else {
        Err(format!(
            "卸载应用 {} 失败：{}",
            package_name,
            if text.is_empty() {
                "adb uninstall 未返回结果".to_string()
            } else {
                text
            }
        ))
    }
}

/// 读取宿主机视角下正在运行实例的关键隐匿属性。
///
/// 任一属性读取失败（例如 ADB 未连接）时返回 `None`，由审计逻辑降级为静态检查。
pub fn read_live_stealth_props(adb_bin: &str, port: u16) -> Option<HashMap<String, String>> {
    let adb = resolve_adb(adb_bin).ok()?;
    let serial = serial_for(port);
    let mut properties = HashMap::new();

    for &key in STEALTH_PROP_KEYS {
        let output = run_command(
            &adb,
            &["-s", serial.as_str(), "shell", "getprop", key],
            ADB_PROP_TIMEOUT,
        )
        .ok()?;
        if !output.success {
            return None;
        }
        properties.insert(
            (*key).to_string(),
            output.stdout.trim().trim_end_matches('\r').to_string(),
        );
    }

    Some(properties)
}

/// 将 resetprop 脚本推送到 Android 实例并尝试通过 root / Magisk 执行。
pub fn apply_resetprop_via_adb(
    adb_bin: &str,
    port: u16,
    script: &str,
) -> Result<String, String> {
    let adb = resolve_adb(adb_bin)?;
    if script.trim().is_empty() {
        return Err("resetprop 脚本内容为空，无法执行。".to_string());
    }

    let temp_path = std::env::temp_dir().join(format!(
        "aether_stealth_{}.sh",
        uuid::Uuid::new_v4()
    ));
    let normalized = script.replace("\r\n", "\n").replace('\r', "\n");
    fs::write(&temp_path, normalized.as_bytes()).map_err(|error| {
        format!(
            "写入临时 resetprop 脚本失败（{}）：{}",
            temp_path.display(),
            error
        )
    })?;

    let serial = serial_for(port);
    let temp_path_string = temp_path.to_string_lossy().into_owned();

    let result = (|| -> Result<String, String> {
        let push = run_command(
            &adb,
            &[
                "-s",
                serial.as_str(),
                "push",
                temp_path_string.as_str(),
                "/data/local/tmp/aether_stealth.sh",
            ],
            ADB_DEFAULT_TIMEOUT,
        )?;
        if !push.success {
            let text = push.combined();
            return Err(format!(
                "推送隐匿脚本到设备失败：{}",
                if text.is_empty() {
                    "adb push 未返回结果".to_string()
                } else {
                    text
                }
            ));
        }

        let command_line = "sh /data/local/tmp/aether_stealth.sh";
        let attempts: Vec<Vec<&str>> = vec![
            vec!["-s", serial.as_str(), "shell", "su", "-c", command_line],
            vec![
                "-s",
                serial.as_str(),
                "shell",
                "magisk",
                "su",
                "-c",
                command_line,
            ],
        ];
        let mut last_error = String::new();

        for args in attempts {
            let attempt = run_command(&adb, &args, ADB_DEFAULT_TIMEOUT);

            match attempt {
                Ok(output) if output.success => {
                    let text = output.combined();
                    return Ok(if text.is_empty() {
                        "resetprop 脚本已通过 root 权限执行".to_string()
                    } else {
                        text
                    });
                }
                Ok(output) => {
                    let text = output.combined();
                    if !text.is_empty() {
                        last_error = text;
                    }
                }
                Err(error) => {
                    last_error = error;
                }
            }
        }

        let detail = if last_error.is_empty() {
            "su 命令未成功执行".to_string()
        } else {
            last_error
        };
        Err(format!(
            "隐匿脚本已推送到 /data/local/tmp/aether_stealth.sh，但执行失败：未检测到可用的 root / Magisk 权限。请在 Android 实例中启用 Magisk 并授予 root 权限后重试，或将导出的 Magisk 模块放入模块目录。详情：{}",
            detail
        ))
    })();

    let _ = fs::remove_file(&temp_path);
    result
}

/// 以分离进程方式启动 scrcpy 投屏窗口；如指定包名则先通过 ADB monkey 启动应用。
pub fn launch_scrcpy(
    scrcpy_bin: &str,
    adb_bin: Option<&str>,
    port: u16,
    max_fps: u32,
    bit_rate: &str,
    window_title: &str,
    package_name: Option<&str>,
) -> Result<String, String> {
    let scrcpy = resolve_scrcpy(scrcpy_bin)?;
    let serial = serial_for(port);

    if let Some(package_name) = package_name.map(str::trim).filter(|name| !name.is_empty()) {
        let adb = match adb_bin.map(str::trim).filter(|path| !path.is_empty()) {
            Some(path) => resolve_adb(path)?,
            None => resolve_adb("adb").unwrap_or_else(|_| "adb".to_string()),
        };
        let output = run_command(
            &adb,
            &[
                "-s",
                serial.as_str(),
                "shell",
                "monkey",
                "-p",
                package_name,
                "-c",
                "android.intent.category.LAUNCHER",
                "1",
            ],
            ADB_DEFAULT_TIMEOUT,
        )?;
        let text = output.combined();
        let lower = text.to_lowercase();
        if !output.success
            || lower.contains("no activities found")
            || lower.contains("monkey aborted")
        {
            return Err(format!(
                "启动应用 {} 失败：{}",
                package_name,
                if text.is_empty() {
                    "monkey 未返回结果".to_string()
                } else {
                    text
                }
            ));
        }
    }

    let fps = max_fps.max(1);
    let bit_rate = if bit_rate.trim().is_empty() {
        "16M"
    } else {
        bit_rate.trim()
    };
    let title = if window_title.trim().is_empty() {
        "AetherDroid"
    } else {
        window_title.trim()
    };

    let mut command = Command::new(&scrcpy);
    command
        .arg("--serial")
        .arg(&serial)
        .arg("--max-fps")
        .arg(fps.to_string())
        .arg("--video-bit-rate")
        .arg(bit_rate)
        .arg("--window-title")
        .arg(title)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    // 不等待子进程：scrcpy 窗口由独立进程托管，应用退出后仍可继续使用。
    command.spawn().map_err(|error| {
        format!(
            "启动 scrcpy 失败（{}）：{}。请确认 scrcpy 版本与 ADB 连接正常。",
            scrcpy, error
        )
    })?;

    Ok(format!("scrcpy 已启动，设备 {}", serial))
}

/// 以拟真参数覆盖 Android 实例的电池状态，供模拟传感器/电池隐匿场景使用。
///
/// 电量限制在 5–100%，温度（单位 0.1°C）限制在 20.0–45.0°C；依次执行
/// `set level`、`set temp`、`set ac`、`set usb` 与 `set status`。任意一步失败
/// 都会返回带中文说明的错误。`charging == false` 时 status 为 3（放电）。
pub fn simulate_realistic_battery(
    adb_bin: &str,
    port: u16,
    level: u32,
    charging: bool,
    temp_tenths: u32,
) -> Result<String, String> {
    let adb = resolve_adb(adb_bin)?;
    let serial = serial_for(port);
    let clamped_level = level.clamp(5, 100);
    let clamped_temp = temp_tenths.clamp(200, 450);
    let ac = if charging { "1" } else { "0" };
    let status = if charging { "2" } else { "3" };
    let level_str = clamped_level.to_string();
    let temp_str = clamped_temp.to_string();

    let steps: Vec<(&str, Vec<&str>)> = vec![
        ("level", vec!["shell", "dumpsys", "battery", "set", "level", level_str.as_str()]),
        ("temp", vec!["shell", "dumpsys", "battery", "set", "temp", temp_str.as_str()]),
        ("ac", vec!["shell", "dumpsys", "battery", "set", "ac", ac]),
        ("usb", vec!["shell", "dumpsys", "battery", "set", "usb", "0"]),
        ("status", vec!["shell", "dumpsys", "battery", "set", "status", status]),
    ];

    for (name, shell_args) in &steps {
        let mut args: Vec<&str> = Vec::with_capacity(shell_args.len() + 3);
        args.push("-s");
        args.push(serial.as_str());
        args.extend(shell_args.iter().copied());
        let output = run_command(&adb, &args, ADB_DEFAULT_TIMEOUT)?;
        if !output.success {
            let text = output.combined();
            return Err(format!(
                "模拟电池状态失败（set {}）：{}",
                name,
                if text.is_empty() {
                    format!("adb shell dumpsys battery set {} 执行失败", name)
                } else {
                    text
                }
            ));
        }
        let text = output.combined();
        if !text.is_empty() && text.to_lowercase().contains("exception") {
            return Err(format!("模拟电池状态失败（set {}）：{}", name, text));
        }
    }

    Ok(format!(
        "已为设备 {} 应用拟真电池状态：电量 {}%，温度 {:.1}°C，{}，AC={}，USB=0，status={}",
        serial,
        clamped_level,
        clamped_temp as f32 / 10.0,
        if charging { "充电中" } else { "放电中" },
        ac,
        status
    ))
}

/// 进阶版 scrcpy 启动：可附加置顶/无边框/常亮参数，且按需先用 ADB monkey 拉起应用。
///
/// 与基础版一致，在 ADB 相关步骤失败时立即返回错误；scrcpy 本身以分离进程启动，
/// 不等待其退出。当 `package_name` 非空时，无论 `adb_bin` 是否为 `Some` 都按同样
/// 规则解析 adb；真正启动前先完成 monkey 调用，确保画面出现时目标应用已在前台。
pub fn launch_scrcpy_advanced(
    scrcpy_bin: &str,
    adb_bin: Option<&str>,
    port: u16,
    window_title: &str,
    max_fps: u32,
    bit_rate: &str,
    package_name: Option<&str>,
    always_on_top: bool,
    borderless: bool,
    stay_awake: bool,
) -> Result<String, String> {
    let scrcpy = resolve_scrcpy(scrcpy_bin)?;
    let serial = serial_for(port);

    if let Some(package_name) = package_name.map(str::trim).filter(|name| !name.is_empty()) {
        if package_name.chars().any(char::is_whitespace) {
            return Err(format!("应用包名格式无效：{}", package_name));
        }
        let adb = match adb_bin.map(str::trim).filter(|path| !path.is_empty()) {
            Some(path) => resolve_adb(path)?,
            None => resolve_adb("adb").unwrap_or_else(|_| "adb".to_string()),
        };
        let output = run_command(
            &adb,
            &[
                "-s",
                serial.as_str(),
                "shell",
                "monkey",
                "-p",
                package_name,
                "-c",
                "android.intent.category.LAUNCHER",
                "1",
            ],
            ADB_DEFAULT_TIMEOUT,
        )?;
        let text = output.combined();
        let lower = text.to_lowercase();
        if !output.success
            || lower.contains("no activities found")
            || lower.contains("monkey aborted")
            || lower.contains("abort")
        {
            return Err(format!(
                "启动应用 {} 失败：{}",
                package_name,
                if text.is_empty() {
                    "monkey 未返回结果".to_string()
                } else {
                    text
                }
            ));
        }
    }

    let fps = max_fps.max(1);
    let bit_rate = if bit_rate.trim().is_empty() {
        "16M"
    } else {
        bit_rate.trim()
    };
    let title = if window_title.trim().is_empty() {
        "AetherDroid"
    } else {
        window_title.trim()
    };

    let mut command = Command::new(&scrcpy);
    command
        .arg("--serial")
        .arg(&serial)
        .arg("--max-fps")
        .arg(fps.to_string())
        .arg("--video-bit-rate")
        .arg(bit_rate)
        .arg("--window-title")
        .arg(title)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if always_on_top {
        command.arg("--always-on-top");
    }
    if borderless {
        command.arg("--window-borderless");
    }
    if stay_awake {
        command.arg("--stay-awake");
    }

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut extras: Vec<&str> = Vec::new();
    if always_on_top {
        extras.push("--always-on-top");
    }
    if borderless {
        extras.push("--window-borderless");
    }
    if stay_awake {
        extras.push("--stay-awake");
    }

    command.spawn().map_err(|error| {
        format!(
            "启动 scrcpy 失败（{}）：{}。请确认 scrcpy 版本与 ADB 连接正常。",
            scrcpy, error
        )
    })?;

    Ok(format!(
        "scrcpy 已启动，设备 {}，max-fps={}，bit-rate={}，附加参数：{}",
        serial,
        fps,
        bit_rate,
        if extras.is_empty() {
            "无".to_string()
        } else {
            extras.join(" ")
        }
    ))
}
