use std::env;
#[cfg(windows)]
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::{Command, Stdio};

use crate::models::ActionResult;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 安装过程中允许的磁盘容量下界（GiB）。
#[cfg(windows)]
const MIN_DISK_SIZE_GB: u32 = 4;
/// 安装过程中允许的磁盘容量上界（GiB），防止误建超大动态磁盘。
#[cfg(windows)]
const MAX_DISK_SIZE_GB: u32 = 256;
/// `qemu-img create` 属于短命元数据操作，超时避免异常进程卡住 Tauri 命令线程。
#[cfg(windows)]
const QEMU_IMG_TIMEOUT_SECS: u64 = 90;

struct WingetPackage {
    id: &'static str,
    display_name: &'static str,
}

fn winget_package_for(tool_id: &str) -> Option<WingetPackage> {
    match tool_id.trim() {
        "qemu" => Some(WingetPackage {
            id: "SoftwareFreedomConservancy.QEMU",
            display_name: "QEMU",
        }),
        "adb" => Some(WingetPackage {
            id: "Google.PlatformTools",
            display_name: "ADB (Android SDK Platform-Tools)",
        }),
        "scrcpy" => Some(WingetPackage {
            id: "Genymobile.scrcpy",
            display_name: "scrcpy",
        }),
        _ => None,
    }
}

/// 内置工具安装器当前只面向 Windows 的 `winget`，在其他平台上给出可照做的手动指引。
#[cfg(not(windows))]
pub fn install_runtime_tool(tool_id: &str) -> Result<ActionResult, String> {
    let package = winget_package_for(tool_id).ok_or_else(|| {
        format!(
            "不支持的工具标识：{}。可选值：qemu、adb、scrcpy。",
            tool_id.trim()
        )
    })?;

    Err(format!(
        "当前平台（{}）不是 Windows，无法自动安装 {}。请在系统终端中通过发行版包管理器手动安装，例如：sudo apt install qemu-system-x86 android-tools-adb scrcpy。",
        env::consts::OS,
        package.display_name
    ))
}

/// 通过 `winget` 安装 AetherDroid 依赖的运行时工具，并返回可直接展示的中文结果。
///
/// 命令固定为 `winget install --id <pkg> -e --accept-package-agreements
/// --accept-source-agreements`，全程隐藏控制台窗口。`winget` 不存在时会把手动
/// 安装命令放进 `ActionResult.details`，方便用户复制后在终端执行。
#[cfg(windows)]
pub fn install_runtime_tool(tool_id: &str) -> Result<ActionResult, String> {
    let package = winget_package_for(tool_id).ok_or_else(|| {
        format!(
            "不支持的工具标识：{}。可选值：qemu、adb、scrcpy。",
            tool_id.trim()
        )
    })?;

    let manual_command = format!(
        "winget install --id {} -e --accept-package-agreements --accept-source-agreements",
        package.id
    );

    let mut command = Command::new("winget");
    command
        .arg("install")
        .arg("--id")
        .arg(package.id)
        .arg("-e")
        .arg("--accept-package-agreements")
        .arg("--accept-source-agreements")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);

    let output = match command.output() {
        Ok(output) => output,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let details = format!(
                "未检测到 winget（Windows 程序包管理器）。请以管理员身份打开 PowerShell 或 Windows 终端，手动执行以下命令：\n{}\n若系统缺少 winget，请先在 Microsoft Store 安装或更新“应用安装程序（App Installer）”。",
                manual_command
            );
            return Ok(ActionResult {
                ok: false,
                message: format!(
                    "未找到 winget，无法自动安装 {}。请按 details 中的手动命令操作。",
                    package.display_name
                ),
                details: Some(details),
            });
        }
        Err(error) => {
            return Err(format!(
                "启动 winget 安装 {} 失败：{}。可手动执行：{}",
                package.display_name, error, manual_command
            ));
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => format!("{}\n{}", stdout, stderr),
        (false, true) => stdout.clone(),
        (true, false) => stderr.clone(),
        (true, true) => String::new(),
    };

    if output.status.success() {
        return Ok(ActionResult {
            ok: true,
            message: format!("{} 已通过 winget 安装完成。", package.display_name),
            details: Some(if combined.is_empty() {
                format!("命令：{}", manual_command)
            } else {
                format!("命令：{}\n{}", manual_command, combined)
            }),
        });
    }

    let exit_note = output
        .status
        .code()
        .map(|code| format!("退出码 {}", code))
        .unwrap_or_else(|| "进程被系统终止".to_string());
    let raw_detail = if combined.is_empty() {
        "winget 未返回错误详情".to_string()
    } else {
        combined
    };
    Ok(ActionResult {
        ok: false,
        message: format!(
            "winget 安装 {} 未成功（{}）。请查看 details 中的输出，或手动执行安装命令。",
            package.display_name, exit_note
        ),
        details: Some(format!("命令：{}\n{}", manual_command, raw_detail)),
    })
}

#[cfg(windows)]
fn canonical_candidate(path: &Path) -> Option<PathBuf> {
    if path.is_file() {
        Some(path.to_path_buf())
    } else {
        None
    }
}

/// 解析 `qemu-img`：优先 `qemu_bin_hint` 同目录，其次 `C:\Program Files\qemu`，最后 PATH。
#[cfg(windows)]
fn resolve_qemu_img(qemu_bin_hint: &str) -> Option<PathBuf> {
    let hint = qemu_bin_hint.trim();
    if !hint.is_empty() {
        let hint_path = Path::new(hint);
        // 用户填写的可能是 qemu-system-x86_64.exe，也可能是其所在目录。
        let hint_dir = if hint_path.is_dir() {
            Some(hint_path.to_path_buf())
        } else {
            hint_path.parent().map(Path::to_path_buf)
        };
        if let Some(dir) = hint_dir {
            let sibling = dir.join("qemu-img.exe");
            if let Some(found) = canonical_candidate(&sibling) {
                return Some(found);
            }
            // 某些 QEMU 发行包把 qemu-img 放在 bin 或 libexec 子目录。
            for subdir in ["bin", "libexec"] {
                if let Some(found) = canonical_candidate(&dir.join(subdir).join("qemu-img.exe")) {
                    return Some(found);
                }
            }
        }
    }

    let standard = Path::new(r"C:\Program Files\qemu\qemu-img.exe");
    if let Some(found) = canonical_candidate(standard) {
        return Some(found);
    }

    if let Some(path_value) = env::var_os("PATH") {
        for dir in env::split_paths(&path_value) {
            if let Some(found) = canonical_candidate(&dir.join("qemu-img.exe")) {
                return Some(found);
            }
        }
    }

    None
}

/// 校验磁盘目标路径并补齐父目录，防止把镜像创建到不存在的目录里。
#[cfg(windows)]
fn prepare_disk_target(disk_path: &str) -> Result<PathBuf, String> {
    let trimmed = disk_path.trim();
    if trimmed.is_empty() {
        return Err("磁盘文件路径不能为空，请指定一个 .qcow2 输出路径。".to_string());
    }

    let target = PathBuf::from(trimmed);
    if target.is_dir() {
        return Err(format!(
            "磁盘路径指向了已有目录：{}。请改为完整的 .qcow2 文件路径。",
            target.display()
        ));
    }
    if target.exists() {
        return Err(format!(
            "目标文件已存在：{}。为避免覆盖现有虚拟磁盘，请更换文件名或先手动备份。",
            target.display()
        ));
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|error| {
                format!(
                    "创建磁盘父目录失败（{}）：{}",
                    parent.display(),
                    error
                )
            })?;
        }
    }
    Ok(target)
}

#[cfg(windows)]
fn wait_with_timeout(
    child: &mut std::process::Child,
    timeout_secs: u64,
) -> Result<std::process::ExitStatus, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(timeout_secs);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "qemu-img 在 {} 秒内未完成，已终止进程。请检查磁盘所在分区是否可写、空间是否充足。",
                    timeout_secs
                ));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("等待 qemu-img 进程状态失败：{}", error));
            }
        }
    }
}

/// 使用 `qemu-img` 创建 qcow2 动态虚拟磁盘，返回带可直接展示的中文结果。
///
/// 同目录 / 标准安装目录 / PATH 中找不到 `qemu-img.exe`，或者命令失败时，错误信息中会
/// 附上等价的手动命令，用户可在终端直接重试。
#[cfg(windows)]
pub fn create_qcow2_disk(
    qemu_bin_hint: &str,
    disk_path: &str,
    size_gb: u32,
) -> Result<ActionResult, String> {
    let manual_command = format!(
        "qemu-img create -f qcow2 \"{}\" {}G",
        disk_path.trim(),
        size_gb
    );

    if !(MIN_DISK_SIZE_GB..=MAX_DISK_SIZE_GB).contains(&size_gb) {
        return Err(format!(
            "虚拟磁盘容量 {} GB 不允许：不在有效范围（{}–{} GB）内。请调整容量后重试。",
            size_gb, MIN_DISK_SIZE_GB, MAX_DISK_SIZE_GB
        ));
    }

    let target = prepare_disk_target(disk_path)?;
    let size_spec = format!("{}G", size_gb);
    let target_arg = target.to_string_lossy().into_owned();

    let qemu_img = resolve_qemu_img(qemu_bin_hint).ok_or_else(|| {
        format!(
            "未找到 qemu-img.exe（已检查 QEMU 同目录、C:\\Program Files\\qemu 与 PATH）。请先通过“安装 QEMU”完成安装，或在终端手动执行：{}",
            manual_command
        )
    })?;

    let mut command = Command::new(&qemu_img);
    command
        .arg("create")
        .arg("-f")
        .arg("qcow2")
        .arg(&target_arg)
        .arg(&size_spec)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);

    let mut child = command.spawn().map_err(|error| {
        format!(
            "启动 qemu-img 失败（{}）：{}。可手动执行：{}",
            qemu_img.display(),
            error,
            manual_command
        )
    })?;

    let status = match wait_with_timeout(&mut child, QEMU_IMG_TIMEOUT_SECS) {
        Ok(status) => status,
        Err(error) => {
            let _ = std::fs::remove_file(&target);
            return Err(error);
        }
    };

    let output = child.wait_with_output().map_err(|error| {
        format!(
            "读取 qemu-img 输出失败：{}。请检查 {} 是否已生成。",
            error,
            target.display()
        )
    })?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => format!("{}\n{}", stdout, stderr),
        (false, true) => stdout.clone(),
        (true, false) => stderr.clone(),
        (true, true) => String::new(),
    };

    if status.success() && target.is_file() {
        let details = format!(
            "文件：{}\n格式：qcow2（动态分配）\n容量：{} GB\n命令：{} {}\n{}",
            target.display(),
            size_gb,
            qemu_img.display(),
            ["create", "-f", "qcow2", target_arg.as_str(), size_spec.as_str()].join(" "),
            combined
        );
        return Ok(ActionResult {
            ok: true,
            message: format!("已创建 {} GB 的 qcow2 虚拟磁盘：{}", size_gb, target.display()),
            details: Some(details.trim_end().to_string()),
        });
    }

    // 失败时清掉可能残留的半个镜像文件，避免后续误当成可用磁盘。
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    Err(format!(
        "创建虚拟磁盘失败（{}）：{}。可手动执行：{}",
        target.display(),
        if combined.is_empty() {
            format!("qemu-img 退出码 {:?}", status.code())
        } else {
            combined
        },
        manual_command
    ))
}

#[cfg(not(windows))]
pub fn create_qcow2_disk(
    _qemu_bin_hint: &str,
    _disk_path: &str,
    _size_gb: u32,
) -> Result<ActionResult, String> {
    Err(format!(
        "当前平台（{}）不是 Windows，AetherDroid 的 qcow2 磁盘创建仅支持 Windows 下的 qemu-img.exe。",
        env::consts::OS
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winget_mapping_matches_expected_ids() {
        assert_eq!(
            winget_package_for("qemu").map(|p| p.id),
            Some("SoftwareFreedomConservancy.QEMU")
        );
        assert_eq!(
            winget_package_for("adb").map(|p| p.id),
            Some("Google.PlatformTools")
        );
        assert_eq!(
            winget_package_for("scrcpy").map(|p| p.id),
            Some("Genymobile.scrcpy")
        );
        assert!(winget_package_for("unknown").is_none());
        assert!(winget_package_for("  ").is_none());
    }

    #[test]
    #[cfg(windows)]
    fn disk_size_bounds_are_checked_before_any_filesystem_work() {
        for bad in [0, 1, 3, 257, u32::MAX] {
            let err = create_qcow2_disk("", "C:\\should-not-be-created.qcow2", bad)
                .expect_err("out-of-range capacity must be rejected");
            assert!(err.contains("不允许"), "unexpected message: {}", err);
        }
    }

    #[test]
    #[cfg(windows)]
    fn empty_disk_path_is_rejected() {
        let err = create_qcow2_disk("", "   ", 16).expect_err("empty path must be rejected");
        assert!(err.contains("不能为空"), "unexpected message: {}", err);
    }

    #[test]
    #[cfg(windows)]
    fn existing_directory_cannot_be_used_as_disk_file() {
        let dir = env::temp_dir();
        let err = create_qcow2_disk(
            "",
            &dir.to_string_lossy(),
            16,
        )
        .expect_err("directory path must be rejected");
        assert!(err.contains("已有目录"), "unexpected message: {}", err);
    }

    #[test]
    #[cfg(windows)]
    fn prepare_disk_target_creates_parent_and_refuses_overwrite() {
        let root = env::temp_dir().join(format!("aether-disk-test-{}", uuid::Uuid::new_v4()));
        let target = root.join("nested").join("data.qcow2");
        let prepared = prepare_disk_target(&target.to_string_lossy()).expect("prepare target");
        assert_eq!(prepared, target);
        assert!(target.parent().expect("parent").is_dir());
        std::fs::write(&target, b"keep").expect("seed existing image");
        let err = prepare_disk_target(&target.to_string_lossy())
            .expect_err("existing file must not be overwritten");
        assert!(err.contains("已存在"));
        assert_eq!(std::fs::read(&target).expect("existing file readable"), b"keep");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn install_unknown_tool_is_rejected_before_spawning_anything() {
        let err = install_runtime_tool("not-a-tool").expect_err("unknown tool id must be rejected");
        assert!(err.contains("不支持的工具标识"));
    }
}
