//! QCOW2 磁盘快照管理。
//!
//! 通过 QEMU 自带的 `qemu-img.exe` 对 `.qcow2` 磁盘镜像执行快照的列举、创建、
//! 恢复与删除。所有子进程在 Windows 上均以 `CREATE_NO_WINDOW` 启动，避免弹出
//! 额外的控制台窗口。

use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use crate::models::{ActionResult, SnapshotInfo};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// 创建子进程时不弹出额外的控制台窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// qemu-img 可执行文件名。
const QEMU_IMG_EXE: &str = "qemu-img.exe";

/// 常见 QEMU 安装目录下的 qemu-img 路径。
const QEMU_IMG_COMMON_PATHS: &[&str] = &[
    r"C:\Program Files\qemu\qemu-img.exe",
    r"C:\msys64\ucrt64\bin\qemu-img.exe",
    r"C:\msys64\mingw64\bin\qemu-img.exe",
];

/// 快照标签最大长度。
const MAX_TAG_LEN: usize = 64;

/// 解析 `qemu-img.exe` 的完整路径。
///
/// 查找顺序：
/// 1. `qemu_bin_hint` 本身（若它指向 `qemu-img.exe`）、它所在目录、或与它同级的
///    `qemu-img.exe`（通常 `qemu_bin_hint` 是 `qemu-system-x86_64.exe` 的路径）；
/// 2. 常见安装路径（如 `C:\Program Files\qemu\qemu-img.exe`）；
/// 3. 环境变量 `PATH` 中的各个目录。
fn resolve_qemu_img(qemu_bin_hint: &str) -> Result<PathBuf, String> {
    let hint = qemu_bin_hint.trim().trim_matches('"');
    if !hint.is_empty() {
        let hint_path = Path::new(hint);
        if hint_path.is_file() {
            let file_name = hint_path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            if file_name.eq_ignore_ascii_case(QEMU_IMG_EXE) {
                return Ok(hint_path.to_path_buf());
            }
            if let Some(parent) = hint_path.parent() {
                let candidate = parent.join(QEMU_IMG_EXE);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        } else if hint_path.is_dir() {
            let candidate = hint_path.join(QEMU_IMG_EXE);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    for common in QEMU_IMG_COMMON_PATHS {
        let candidate = Path::new(common);
        if candidate.is_file() {
            return Ok(candidate.to_path_buf());
        }
    }

    if let Some(path_value) = env::var_os("PATH") {
        for directory in env::split_paths(&path_value) {
            let candidate = directory.join(QEMU_IMG_EXE);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    Err(format!(
        "未找到 {}。它通常与 qemu-system-x86_64.exe 位于同一目录，请安装 QEMU 或在“设置”中配置 QEMU 路径。",
        QEMU_IMG_EXE
    ))
}

/// 校验快照标签：非空、长度 1..=64、仅允许 ASCII 字母/数字以及 `-`、`_`、`.`。
///
/// 额外拒绝以 `-` 开头的标签，避免被 `qemu-img` 误解析为命令行选项。
fn validate_tag(tag: &str) -> Result<(), String> {
    if tag.is_empty() {
        return Err("快照标签不能为空。".to_string());
    }
    if tag.chars().count() > MAX_TAG_LEN {
        return Err(format!(
            "快照标签长度必须在 1 到 {} 个字符之间，当前为 {} 个字符。",
            MAX_TAG_LEN,
            tag.chars().count()
        ));
    }
    if !tag
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err(format!(
            "快照标签“{}”包含非法字符：只能使用 ASCII 字母、数字以及 '-'、'_'、'.'，不能包含空格或中文。",
            tag
        ));
    }
    if tag.starts_with('-') {
        return Err(format!(
            "快照标签“{}”不能以 '-' 开头，以免被 qemu-img 误判为命令行选项。",
            tag
        ));
    }
    Ok(())
}

/// 校验磁盘镜像路径：非空、文件存在、且扩展名为 `.qcow2`（不区分大小写）。
fn validate_disk_path(disk_path: &str) -> Result<String, String> {
    let trimmed = disk_path.trim();
    if trimmed.is_empty() {
        return Err("磁盘镜像路径不能为空，请先选择 .qcow2 磁盘镜像文件。".to_string());
    }

    let path = Path::new(trimmed);
    if !path.is_file() {
        return Err(format!(
            "磁盘镜像文件不存在：{}。请检查实例的磁盘路径是否正确。",
            trimmed
        ));
    }

    let is_qcow2 = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("qcow2"))
        .unwrap_or(false);
    if !is_qcow2 {
        return Err(format!(
            "磁盘镜像“{}”不是 QCOW2 格式：ISO 光盘镜像或 raw 裸磁盘不支持 QCOW2 快照，请先将磁盘转换为 .qcow2 格式后再使用快照功能。",
            trimmed
        ));
    }

    Ok(trimmed.to_string())
}

/// 运行一次 qemu-img 子进程并收集输出（不弹出控制台窗口）。
fn run_qemu_img(qemu_bin_hint: &str, args: &[&str]) -> Result<Output, String> {
    let exe = resolve_qemu_img(qemu_bin_hint)?;
    let mut command = Command::new(&exe);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    command
        .output()
        .map_err(|error| format!("执行 qemu-img 失败（{}）：{}", exe.display(), error))
}

/// 从失败的 qemu-img 输出中提取可读的错误描述。
fn describe_failure(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !stderr.is_empty() {
        return stderr;
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !stdout.is_empty() {
        return stdout;
    }
    match output.status.code() {
        Some(code) => format!("qemu-img 退出码 {}", code),
        None => "qemu-img 被异常终止".to_string(),
    }
}

/// 构造一次成功操作的结果；若 qemu-img 有输出则放入 details。
fn action_success(message: String, disk_path: &str, output: &Output) -> ActionResult {
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let details = if !stdout.is_empty() {
        Some(stdout)
    } else if !stderr.is_empty() {
        Some(stderr)
    } else {
        Some(format!("磁盘镜像：{}", disk_path))
    };

    ActionResult {
        ok: true,
        message,
        details,
    }
}

/// 判断一个 token 是否形如 `YYYY-MM-DD`。
fn is_date_token(token: &str) -> bool {
    let bytes = token.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(idx, b)| idx == 4 || idx == 7 || b.is_ascii_digit())
}

/// 判断一个 token 是否形如 `HH:MM:SS`（或带毫秒的 `HH:MM:SS.mmm`）。
fn is_time_token(token: &str) -> bool {
    let bytes = token.as_bytes();
    if bytes.len() < 8 {
        return false;
    }
    let colon_positions = [2usize, 5usize];
    bytes.iter().enumerate().all(|(idx, b)| {
        if colon_positions.contains(&idx) {
            *b == b':'
        } else {
            b.is_ascii_digit() || *b == b'.'
        }
    })
}

/// 解析 `qemu-img snapshot -l <disk>` 的标准输出表格。
///
/// 真实输出形如：
///
/// ```text
/// Snapshot list:
/// ID        TAG                 VM SIZE                DATE       VM CLOCK     ICOUNT
/// 1         clean-boot                0 B 2024-05-01 10:12:33   00:00:00.000          0
/// 2         after_setup           1.2 GiB 2024-05-02 09:01:02   00:00:05.123          0
/// ```
///
/// 兼容旧版本 QEMU（无 `ICOUNT` 列、VM SIZE 单位可能为 `0 B` / `512 KiB` /
/// `1.2 GiB` 或纯数字）的输出。表头、`Snapshot list:` 以及无法识别的行会被跳过。
pub fn parse_snapshot_list_output(output: &str) -> Vec<SnapshotInfo> {
    let mut snapshots = Vec::new();

    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("Snapshot list") || line.starts_with("ID") {
            continue;
        }

        let tokens: Vec<&str> = line.split_whitespace().collect();
        // 至少需要：ID、TAG、VM SIZE、DATE
        if tokens.len() < 4 {
            continue;
        }

        let id = tokens[0];
        if !id.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let tag = tokens[1];

        // 从第 3 个字段开始寻找日期 `YYYY-MM-DD`，它之前的内容都属于 VM SIZE。
        let Some(date_idx) = tokens[2..]
            .iter()
            .position(|token| is_date_token(token))
            .map(|offset| offset + 2)
        else {
            continue;
        };

        let vm_size = tokens[2..date_idx].join(" ");
        let date = if date_idx + 1 < tokens.len() && is_time_token(tokens[date_idx + 1]) {
            format!("{} {}", tokens[date_idx], tokens[date_idx + 1])
        } else {
            tokens[date_idx].to_string()
        };

        snapshots.push(SnapshotInfo {
            id: id.to_string(),
            tag: tag.to_string(),
            vm_size,
            date,
        });
    }

    snapshots
}

/// 列出指定 QCOW2 磁盘上的全部快照。
pub fn list_snapshots(
    qemu_bin_hint: &str,
    disk_path: &str,
) -> Result<Vec<SnapshotInfo>, String> {
    let disk = validate_disk_path(disk_path)?;
    let output = run_qemu_img(qemu_bin_hint, &["snapshot", "-l", &disk])?;
    if !output.status.success() {
        return Err(format!(
            "读取快照列表失败：{}",
            describe_failure(&output)
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_snapshot_list_output(&stdout))
}

/// 在 QCOW2 磁盘上创建一个新快照（`qemu-img snapshot -c <tag> <disk>`）。
pub fn create_snapshot(
    qemu_bin_hint: &str,
    disk_path: &str,
    tag: &str,
) -> Result<ActionResult, String> {
    validate_tag(tag)?;
    let disk = validate_disk_path(disk_path)?;
    let output = run_qemu_img(qemu_bin_hint, &["snapshot", "-c", tag, &disk])?;
    if !output.status.success() {
        return Err(format!(
            "创建快照“{}”失败：{}",
            tag,
            describe_failure(&output)
        ));
    }

    Ok(action_success(
        format!("快照“{}”创建成功。", tag),
        &disk,
        &output,
    ))
}

/// 将 QCOW2 磁盘恢复到指定快照（`qemu-img snapshot -a <tag> <disk>`）。
pub fn restore_snapshot(
    qemu_bin_hint: &str,
    disk_path: &str,
    tag: &str,
) -> Result<ActionResult, String> {
    validate_tag(tag)?;
    let disk = validate_disk_path(disk_path)?;
    let output = run_qemu_img(qemu_bin_hint, &["snapshot", "-a", tag, &disk])?;
    if !output.status.success() {
        return Err(format!(
            "恢复快照“{}”失败：{}",
            tag,
            describe_failure(&output)
        ));
    }

    Ok(action_success(
        format!("已恢复到快照“{}”。", tag),
        &disk,
        &output,
    ))
}

/// 删除 QCOW2 磁盘上的指定快照（`qemu-img snapshot -d <tag> <disk>`）。
pub fn delete_snapshot(
    qemu_bin_hint: &str,
    disk_path: &str,
    tag: &str,
) -> Result<ActionResult, String> {
    validate_tag(tag)?;
    let disk = validate_disk_path(disk_path)?;
    let output = run_qemu_img(qemu_bin_hint, &["snapshot", "-d", tag, &disk])?;
    if !output.status.success() {
        return Err(format!(
            "删除快照“{}”失败：{}",
            tag,
            describe_failure(&output)
        ));
    }

    Ok(action_success(
        format!("快照“{}”已删除。", tag),
        &disk,
        &output,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tag_validation_accepts_well_formed_tags() {
        assert!(validate_tag("clean").is_ok());
        assert!(validate_tag("snap_1").is_ok());
        assert!(validate_tag("nightly-2024.05.01").is_ok());
        assert!(validate_tag("A1._-z").is_ok());
        // 恰好 64 个字符
        let max_len = "a".repeat(64);
        assert_eq!(max_len.len(), 64);
        assert!(validate_tag(&max_len).is_ok());
        // 数字开头
        assert!(validate_tag("0").is_ok());
    }

    #[test]
    fn tag_validation_rejects_bad_tags() {
        assert!(validate_tag("").is_err());
        assert!(validate_tag(&"a".repeat(65)).is_err());
        assert!(validate_tag("has space").is_err());
        assert!(validate_tag(" leading").is_err());
        assert!(validate_tag("trailing ").is_err());
        assert!(validate_tag("中文标签").is_err());
        assert!(validate_tag("a/b").is_err());
        assert!(validate_tag("bad;tag").is_err());
        assert!(validate_tag("tag$").is_err());
        assert!(validate_tag("line\nbreak").is_err());
        assert!(validate_tag("-leading-dash").is_err());
        // 中文错误提示可读
        let err = validate_tag("").unwrap_err();
        assert!(err.contains("不能为空"));
        let err = validate_tag("has space").unwrap_err();
        assert!(err.contains("非法字符"));
    }

    #[test]
    fn disk_path_validation_rejects_missing_or_non_qcow2() {
        assert!(validate_disk_path("").is_err());

        // 临时目录下不存在的 qcow2 文件：应提示不存在
        let missing = std::env::temp_dir().join("aetherdroid_snapshot_missing_test.qcow2");
        let err = validate_disk_path(&missing.to_string_lossy()).unwrap_err();
        assert!(err.contains("不存在"), "unexpected error: {err}");

        // 创建一个真实的非 qcow2 文件：应提示不支持快照
        let iso = std::env::temp_dir().join("aetherdroid_snapshot_test.iso");
        std::fs::write(&iso, b"not a qcow2 image").expect("写入临时 iso 文件失败");
        let err = validate_disk_path(&iso.to_string_lossy()).unwrap_err();
        assert!(
            err.contains("QCOW2") && err.contains("不支持"),
            "unexpected error: {err}"
        );

        // 同一文件改名为 .qcow2 后应通过校验
        let qcow2 = std::env::temp_dir().join("aetherdroid_snapshot_test.qcow2");
        std::fs::rename(&iso, &qcow2).expect("重命名临时文件失败");
        assert!(validate_disk_path(&qcow2.to_string_lossy()).is_ok());

        let _ = std::fs::remove_file(&qcow2);
    }

    #[test]
    fn parses_real_qemu_img_snapshot_list_output_with_icount() {
        let output = "\
Snapshot list:
ID        TAG                 VM SIZE                DATE       VM CLOCK     ICOUNT
1         clean-boot                0 B 2024-05-01 10:12:33   00:00:00.000          0
2         after_setup           1.2 GiB 2024-05-02 09:01:02   00:00:05.123          0
3         before-flash          512 MiB 2024-05-03 18:45:59   00:01:02.500          0
";
        let list = parse_snapshot_list_output(output);
        assert_eq!(list.len(), 3);

        assert_eq!(list[0].id, "1");
        assert_eq!(list[0].tag, "clean-boot");
        assert_eq!(list[0].vm_size, "0 B");
        assert_eq!(list[0].date, "2024-05-01 10:12:33");

        assert_eq!(list[1].id, "2");
        assert_eq!(list[1].tag, "after_setup");
        assert_eq!(list[1].vm_size, "1.2 GiB");
        assert_eq!(list[1].date, "2024-05-02 09:01:02");

        assert_eq!(list[2].tag, "before-flash");
        assert_eq!(list[2].vm_size, "512 MiB");
        assert_eq!(list[2].date, "2024-05-03 18:45:59");
    }

    #[test]
    fn parses_older_qemu_output_without_icount() {
        let output = "\
Snapshot list:
ID        TAG                 VM SIZE                DATE       VM CLOCK
1         snap1                     0 2024-01-01 12:00:00   00:00:00.000
2         base.snap_1          64 MiB 2024-01-02 08:30:15   00:00:01.250
";
        let list = parse_snapshot_list_output(output);
        assert_eq!(list.len(), 2);
        // 注意：SnapshotInfo 未派生 PartialEq，因此逐字段比较。
        assert_eq!(list[0].id, "1");
        assert_eq!(list[0].tag, "snap1");
        assert_eq!(list[0].vm_size, "0");
        assert_eq!(list[0].date, "2024-01-01 12:00:00");
        assert_eq!(list[1].id, "2");
        assert_eq!(list[1].tag, "base.snap_1");
        assert_eq!(list[1].vm_size, "64 MiB");
        assert_eq!(list[1].date, "2024-01-02 08:30:15");
    }

    #[test]
    fn parses_empty_and_noisy_output() {
        // 没有任何快照时 qemu-img 只输出表头
        let empty = "\
Snapshot list:
ID        TAG                 VM SIZE                DATE       VM CLOCK     ICOUNT
";
        assert!(parse_snapshot_list_output(empty).is_empty());
        assert!(parse_snapshot_list_output("").is_empty());

        // 夹杂日志/乱码行时只保留合法数据行
        let noisy = "\
qemu-img: warning: something harmless
Snapshot list:
ID        TAG                 VM SIZE                DATE       VM CLOCK
not-a-row
x         tag                       0 B 2024-01-01 12:00:00   00:00:00.000
1         good                      0 B 2024-01-01 12:00:00   00:00:00.000
";
        let list = parse_snapshot_list_output(noisy);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].tag, "good");
    }
}
