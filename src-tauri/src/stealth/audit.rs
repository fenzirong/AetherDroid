//! 环境隐匿体检（Stealth Audit）与 resetprop 脚本生成。
//!
//! [`evaluate_stealth`] 从 8 个维度评估一台 Android 实例的隐匿程度：
//!
//! 1. Hypervisor CPUID
//! 2. SMBIOS DMI
//! 3. Device Fingerprint
//! 4. QEMU Device Masking
//! 5. IMEI/MAC/Serial Uniqueness
//! 6. Sensors & Battery
//! 7. ADB Debug Props
//! 8. Resetprop Readiness
//!
//! 若调用方提供了 `live_props`（来自 ADB `getprop` 的实时属性），审计会额外
//! 检查 `ro.kernel.qemu` / `ro.build.tags` / `ro.debuggable` / `ro.product.model` /
//! `ro.hardware`，把任何仍可被应用探测到的模拟器或调试特征标记出来。

use std::collections::HashMap;

use crate::models::{AndroidInstance, StealthAuditItem, StealthAuditReport, StealthConfig};
use crate::stealth::profiles;
use crate::stealth::qemu_stealth;

// ---------------------------------------------------------------------------
// 权重（合计 100）：每个体检项按权重计分，pass=满分、warn=一半、fail=0。
// ---------------------------------------------------------------------------

const WEIGHT_HYPERVISOR_CPUID: u32 = 18;
const WEIGHT_SMBIOS_DMI: u32 = 12;
const WEIGHT_DEVICE_FINGERPRINT: u32 = 14;
const WEIGHT_QEMU_DEVICE_MASKING: u32 = 12;
const WEIGHT_IDENTIFIER_UNIQUENESS: u32 = 12;
const WEIGHT_SENSORS_BATTERY: u32 = 8;
const WEIGHT_ADB_DEBUG_PROPS: u32 = 8;
const WEIGHT_RESETPROP_READINESS: u32 = 16;

/// 隐藏 Hypervisor CPUID 时 QEMU `-cpu` 的期望值（与 `qemu_stealth` 保持一致）。
const EXPECTED_CPU_ARGS: &str = "max,-hypervisor,kvm=off,hv_vendor_id=GenuineIntel";

const EXPECTED_HARDWARE: &str = "qcom";
const EXPECTED_BUILD_TAGS: &str = "release-keys";
const EXPECTED_DEBUGGABLE: &str = "0";

// 实时 ADB 属性键。
const PROP_KERNEL_QEMU: &str = "ro.kernel.qemu";
const PROP_BUILD_TAGS: &str = "ro.build.tags";
const PROP_DEBUGGABLE: &str = "ro.debuggable";
const PROP_PRODUCT_MODEL: &str = "ro.product.model";
const PROP_HARDWARE: &str = "ro.hardware";

/// 一旦出现在 `ro.hardware` 中即视为模拟器硬件泄露的特征串（小写比较）。
const EMULATOR_HARDWARE_MARKERS: &[&str] = &[
    "qemu",
    "goldfish",
    "ranchu",
    "vbox",
    "virtual",
    "emulator",
    "vsoc",
    "cutf",
];

/// 一旦出现在 build fingerprint 中即视为模拟器/调试构建的特征串（小写比较）。
const EMULATOR_FINGERPRINT_MARKERS: &[&str] = &[
    "emulator",
    "sdk_gphone",
    "sdk_phone",
    "qemu",
    "goldfish",
    "ranchu",
    "vbox",
    "generic_x86",
    "test-keys",
    "dev-keys",
];

// ---------------------------------------------------------------------------
// resetprop 脚本生成
// ---------------------------------------------------------------------------

/// 把任意值转成 POSIX shell 安全 token：仅含安全字符时原样输出，否则单引号包裹。
fn shell_quote(value: &str) -> String {
    let safe = !value.is_empty()
        && value.chars().all(|ch| {
            ch.is_ascii_alphanumeric()
                || matches!(ch, '.' | '_' | '-' | '/' | ':' | '@' | '+' | '=' | ',')
        });
    if safe {
        value.to_string()
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

/// 生成一份 Magisk / resetprop 隐匿脚本（可直接作为模块的 `service.sh` 使用）。
///
/// 脚本以 `#!/system/bin/sh` 开头，仅使用 resetprop 与 dumpsys：
/// * 无条件写入设备身份（manufacturer / brand / model / device / board /
///   fingerprint / serialno）、构建状态（release-keys / user / 0 / 1）与反模拟器
///   属性（ro.kernel.qemu=0、ro.boot.qemu=0、ro.hardware=qcom）；
/// * 深度伪装 Bootloader 与分区属性：verifiedbootstate=green、flash.locked=1、
///   vbmeta.device_state=locked、warranty_bit=0，并把 system / vendor / odm 的
///   构建指纹与 vendor 的 model / manufacturer 统一为设备模板值；
/// * 当 `stealth.disable_adb_debug_props` 为 true 时，追加
///   persist.sys.usb.config=none 与 init.svc.adbd=stopped，并在注释中说明
///   关闭 ADB 调试通道的注意事项；
/// * 当 `stealth.spoof_sensors_and_battery` 为 true 时，额外通过 `dumpsys battery`
///   固定电量 78%、不接 AC/USB 电源、温度 31.5℃。
pub fn generate_resetprop_script(stealth: &StealthConfig) -> String {
    let profile_label = sanitized_profile_label(stealth);

    let mut lines: Vec<String> = Vec::new();

    lines.push("#!/system/bin/sh".to_string());
    lines.push("# ============================================================================".to_string());
    lines.push("# AetherDroid · Magisk resetprop 隐匿脚本（service.sh 兼容）".to_string());
    lines.push(format!("# 机型模板：{profile_label}"));
    lines.push("#".to_string());
    lines.push("# 用法：".to_string());
    lines.push("#   1. 作为 Magisk / KernelSU / APatch 模块的 service.sh 使用：".to_string());
    lines.push("#      /data/adb/modules/<模块目录>/service.sh，并 chmod 755 service.sh；".to_string());
    lines.push("#   2. 或在已 root 的实例上手动执行：sh service.sh".to_string());
    lines.push("#".to_string());
    lines.push("# 说明：".to_string());
    lines.push("#   - 仅通过 resetprop 重写内存中的系统属性，不修改 /system 分区；".to_string());
    lines.push("#   - 作为模块 service.sh 时，每次开机都会自动重新执行；".to_string());
    lines.push("#   - 单项属性写入失败不会中断后续指令，脚本末尾统一 exit 0。".to_string());
    lines.push("# ============================================================================".to_string());
    lines.push(String::new());

    lines.push("# 等待系统启动完成：service.sh 在 late_start 阶段运行，boot_completed 可能尚未置 1。".to_string());
    lines.push("i=0".to_string());
    lines.push(
        "while [ \"$(getprop sys.boot_completed 2>/dev/null)\" != \"1\" ] && [ \"$i\" -lt 60 ]; do"
            .to_string(),
    );
    lines.push("  sleep 1".to_string());
    lines.push("  i=$((i + 1))".to_string());
    lines.push("done".to_string());
    lines.push(String::new());

    lines.push("# 定位 resetprop：优先 PATH，其次 Magisk / KernelSU / APatch 的默认目录。".to_string());
    lines.push("if ! command -v resetprop >/dev/null 2>&1; then".to_string());
    lines.push("  for resetprop_dir in /data/adb/magisk /data/adb/ksu/bin /data/adb/ap/bin; do".to_string());
    lines.push("    if [ -x \"$resetprop_dir/resetprop\" ]; then".to_string());
    lines.push("      PATH=\"$resetprop_dir:$PATH\"".to_string());
    lines.push("      export PATH".to_string());
    lines.push("      break".to_string());
    lines.push("    fi".to_string());
    lines.push("  done".to_string());
    lines.push("fi".to_string());
    lines.push("if ! command -v resetprop >/dev/null 2>&1; then".to_string());
    lines.push("  echo \"[AetherDroid] resetprop not found; install and enable Magisk / KernelSU / APatch first.\" >&2".to_string());
    lines.push("  exit 1".to_string());
    lines.push("fi".to_string());
    lines.push(String::new());

    // ---- 1. 设备身份 --------------------------------------------------------
    lines.push("# ---- 1. 设备身份：制造商 / 品牌 / 型号 / 设备代号 / 主板 / 构建指纹 / 序列号 ----".to_string());
    lines.push(format!(
        "resetprop ro.product.manufacturer {}",
        shell_quote(stealth.manufacturer.trim())
    ));
    lines.push(format!(
        "resetprop ro.product.brand {}",
        shell_quote(stealth.brand.trim())
    ));
    lines.push(format!(
        "resetprop ro.product.model {}",
        shell_quote(stealth.model.trim())
    ));
    lines.push(format!(
        "resetprop ro.product.device {}",
        shell_quote(stealth.device.trim())
    ));
    lines.push(format!(
        "resetprop ro.product.board {}",
        shell_quote(stealth.board.trim())
    ));
    lines.push(format!(
        "resetprop ro.build.fingerprint {}",
        shell_quote(stealth.fingerprint.trim())
    ));
    lines.push(format!(
        "resetprop ro.serialno {}",
        shell_quote(stealth.serial_number.trim())
    ));
    lines.push(String::new());

    // ---- 2. 构建状态 --------------------------------------------------------
    lines.push("# ---- 2. 构建状态：把构建标记收敛为正式版（user / release-keys）----".to_string());
    lines.push("resetprop ro.build.tags release-keys".to_string());
    lines.push("resetprop ro.build.type user".to_string());
    lines.push("resetprop ro.debuggable 0".to_string());
    lines.push("resetprop ro.secure 1".to_string());
    lines.push(String::new());

    // ---- 3. 反模拟器属性 ----------------------------------------------------
    lines.push("# ---- 3. 反模拟器：清除 QEMU 内核标记，并把硬件平台伪装为高通 ----".to_string());
    lines.push("resetprop ro.kernel.qemu 0".to_string());
    lines.push("resetprop ro.boot.qemu 0".to_string());
    lines.push(format!("resetprop ro.hardware {EXPECTED_HARDWARE}"));
    lines.push(String::new());

    // ---- 4. 深度 Bootloader / 分区属性 --------------------------------------
    lines.push("# ---- 4. Bootloader / 分区指纹：已验证启动、锁定引导、无保修篡改位 ----".to_string());
    lines.push("resetprop ro.boot.verifiedbootstate green".to_string());
    lines.push("resetprop ro.boot.flash.locked 1".to_string());
    lines.push("resetprop ro.boot.vbmeta.device_state locked".to_string());
    lines.push("resetprop ro.boot.warranty_bit 0".to_string());
    lines.push(format!(
        "resetprop ro.system.build.fingerprint {}",
        shell_quote(stealth.fingerprint.trim())
    ));
    lines.push(format!(
        "resetprop ro.vendor.build.fingerprint {}",
        shell_quote(stealth.fingerprint.trim())
    ));
    lines.push(format!(
        "resetprop ro.odm.build.fingerprint {}",
        shell_quote(stealth.fingerprint.trim())
    ));
    lines.push(format!(
        "resetprop ro.product.vendor.model {}",
        shell_quote(stealth.model.trim())
    ));
    lines.push(format!(
        "resetprop ro.product.vendor.manufacturer {}",
        shell_quote(stealth.manufacturer.trim())
    ));
    lines.push(String::new());

    // ---- 5. ADB 调试通道收敛（可选） ----------------------------------------
    if stealth.disable_adb_debug_props {
        lines.push("# ---- 5. ADB 调试通道收敛：USB 配置置为 none，并将 adbd 状态标为 stopped ----".to_string());
        lines.push("# 安全提示：仅在确认不需要 ADB / scrcpy 在线调试的实例上启用；".to_string());
        lines.push("# persist.sys.usb.config=none 会让后续启动不再启用 USB 调试，需要调试时请重新开启 USB 调试。".to_string());
        lines.push("# 注：init.svc.adbd 是由 init 维护的状态属性，resetprop 只改写其读数、不会终止 adbd 进程，".to_string());
        lines.push("#     部分系统版本可能拒绝改写或在启动完成后将其复位。".to_string());
        lines.push("resetprop persist.sys.usb.config none".to_string());
        lines.push("resetprop init.svc.adbd stopped".to_string());
        lines.push(String::new());
    }

    // ---- 6. 传感器与电池（可选） --------------------------------------------
    if stealth.spoof_sensors_and_battery {
        lines.push("# ---- 6. 传感器与电池：固定电量 78%、温度 31.5℃，且不接 AC / USB 电源 ----".to_string());
        lines.push("dumpsys battery set level 78".to_string());
        lines.push("dumpsys battery set ac 0".to_string());
        lines.push("dumpsys battery set usb 0".to_string());
        lines.push("dumpsys battery set temp 315".to_string());
        lines.push(String::new());
    }

    lines.push("echo \"[AetherDroid] resetprop stealth properties applied.\"".to_string());
    lines.push("exit 0".to_string());

    lines.join("\n") + "\n"
}

/// 将 `profile_id` 归一化为只含安全字符的注释标签（仅用于脚本文档头）。
fn sanitized_profile_label(stealth: &StealthConfig) -> String {
    let label: String = stealth
        .profile_id
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if label.is_empty() {
        "custom".to_string()
    } else {
        label
    }
}

/// 生成 Magisk `post-fs-data.sh` 早期启动脚本。
///
/// post-fs-data 阶段在 Zygote 与 Android 系统服务启动之前运行，因此脚本不做
/// 开机完成轮询，而是直接写入引导状态、反模拟器标记与核心设备身份属性，
/// 让系统服务在初始化时即读到一致的伪装值：
/// * `ro.boot.verifiedbootstate=green`、`ro.boot.flash.locked=1`、
///   `ro.boot.vbmeta.device_state=locked`；
/// * `ro.kernel.qemu=0`、`ro.boot.qemu=0`；
/// * `ro.product.model`（来自 `stealth.model`）与 `ro.build.fingerprint`
///   （来自 `stealth.fingerprint`）。
pub fn generate_post_fs_data_script(stealth: &crate::models::StealthConfig) -> String {
    let profile_label = sanitized_profile_label(stealth);
    let mut lines: Vec<String> = Vec::new();

    lines.push("#!/system/bin/sh".to_string());
    lines.push("# ============================================================================".to_string());
    lines.push("# AetherDroid · Magisk post-fs-data 早期启动隐匿脚本".to_string());
    lines.push(format!("# 机型模板：{profile_label}"));
    lines.push("#".to_string());
    lines.push("# 用法：".to_string());
    lines.push("#   1. 作为 Magisk / KernelSU / APatch 模块的 post-fs-data.sh 使用：".to_string());
    lines.push("#      /data/adb/modules/<模块目录>/post-fs-data.sh，并 chmod 755 post-fs-data.sh；".to_string());
    lines.push("#   2. 该脚本在 post-fs-data 阶段运行，早于 Zygote 与 Android 系统服务启动。".to_string());
    lines.push("#".to_string());
    lines.push("# 说明：".to_string());
    lines.push("#   - 在系统服务启动前直接写入早期启动属性，不做开机完成轮询；".to_string());
    lines.push("#   - 仅通过 resetprop 重写系统属性，不修改 /system 分区；".to_string());
    lines.push("#   - 单项属性写入失败不会中断后续指令，脚本末尾统一 exit 0。".to_string());
    lines.push("# ============================================================================".to_string());
    lines.push(String::new());

    lines.push("# 定位 resetprop：优先 PATH，其次 Magisk / KernelSU / APatch 的默认目录。".to_string());
    lines.push("if ! command -v resetprop >/dev/null 2>&1; then".to_string());
    lines.push("  for resetprop_dir in /data/adb/magisk /data/adb/ksu/bin /data/adb/ap/bin; do".to_string());
    lines.push("    if [ -x \"$resetprop_dir/resetprop\" ]; then".to_string());
    lines.push("      PATH=\"$resetprop_dir:$PATH\"".to_string());
    lines.push("      export PATH".to_string());
    lines.push("      break".to_string());
    lines.push("    fi".to_string());
    lines.push("  done".to_string());
    lines.push("fi".to_string());
    lines.push("if ! command -v resetprop >/dev/null 2>&1; then".to_string());
    lines.push("  echo \"[AetherDroid] resetprop not found; install and enable Magisk / KernelSU / APatch first.\" >&2".to_string());
    lines.push("  exit 1".to_string());
    lines.push("fi".to_string());
    lines.push(String::new());

    // ---- 1. 早期 Bootloader 状态 --------------------------------------------
    lines.push("# ---- 1. Bootloader 状态：已验证启动（green）/ 引导已锁定 / 无保修篡改位 ----".to_string());
    lines.push("resetprop ro.boot.verifiedbootstate green".to_string());
    lines.push("resetprop ro.boot.flash.locked 1".to_string());
    lines.push("resetprop ro.boot.vbmeta.device_state locked".to_string());
    lines.push(String::new());

    // ---- 2. 反模拟器标记 ----------------------------------------------------
    lines.push("# ---- 2. 反模拟器：在 Android 服务启动前清除 QEMU 内核与引导标记 ----".to_string());
    lines.push("resetprop ro.kernel.qemu 0".to_string());
    lines.push("resetprop ro.boot.qemu 0".to_string());
    lines.push(String::new());

    // ---- 3. 核心设备身份 ----------------------------------------------------
    lines.push("# ---- 3. 核心设备身份：型号与构建指纹（来自 StealthConfig）----".to_string());
    lines.push(format!(
        "resetprop ro.product.model {}",
        shell_quote(stealth.model.trim())
    ));
    lines.push(format!(
        "resetprop ro.build.fingerprint {}",
        shell_quote(stealth.fingerprint.trim())
    ));
    lines.push(String::new());

    lines.push("echo \"[AetherDroid] post-fs-data early boot stealth properties applied.\"".to_string());
    lines.push("exit 0".to_string());

    lines.join("\n") + "\n"
}

/// 生成 Magisk 模块的 `system.prop` 纯 `key=value` 属性文件。
///
/// 输出只包含设备身份（manufacturer / brand / model / device / board /
/// fingerprint）与正式版构建状态（release-keys / user / 0 / 1），取值直接来自
/// `StealthConfig`，与所选机型模板保持一致。文件不含注释、shell 转义或空行，
/// 每个属性独占一行；取值中的空白会被归一化，防止换行注入额外属性。
pub fn generate_system_prop(stealth: &crate::models::StealthConfig) -> String {
    let entries: [(&str, &str); 10] = [
        ("ro.product.manufacturer", stealth.manufacturer.as_str()),
        ("ro.product.brand", stealth.brand.as_str()),
        ("ro.product.model", stealth.model.as_str()),
        ("ro.product.device", stealth.device.as_str()),
        ("ro.product.board", stealth.board.as_str()),
        ("ro.build.fingerprint", stealth.fingerprint.as_str()),
        ("ro.build.tags", "release-keys"),
        ("ro.build.type", "user"),
        ("ro.debuggable", "0"),
        ("ro.secure", "1"),
    ];

    let lines: Vec<String> = entries
        .into_iter()
        .map(|(key, value)| format!("{key}={}", single_line_prop_value(value)))
        .collect();
    lines.join("\n") + "\n"
}

/// 归一化 `system.prop` 的取值：把任意连续空白（含 CR/LF 与 Unicode 行分隔符）
/// 折叠为单个空格并去掉首尾空白，保证单个属性只占一行。
fn single_line_prop_value(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

fn status_rank(status: &str) -> u8 {
    match status {
        "pass" => 0,
        "warn" => 1,
        _ => 2,
    }
}

/// 两个状态取更差的一个（fail > warn > pass）。
fn worst<'a>(a: &'a str, b: &'a str) -> &'a str {
    if status_rank(a) >= status_rank(b) {
        a
    } else {
        b
    }
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    let lower = haystack.to_ascii_lowercase();
    needles.iter().any(|needle| lower.contains(needle))
}

#[allow(clippy::too_many_arguments)]
fn make_item(
    id: &str,
    category: &str,
    title: &str,
    status: &str,
    current_value: String,
    expected_value: &str,
    remediation: &str,
    weight: u32,
) -> StealthAuditItem {
    StealthAuditItem {
        id: id.to_string(),
        category: category.to_string(),
        title: title.to_string(),
        status: status.to_string(),
        current_value,
        expected_value: expected_value.to_string(),
        remediation: remediation.to_string(),
        weight,
    }
}

/// 按权重计算 0..=100 的整数得分。
fn compute_score(items: &[StealthAuditItem]) -> u32 {
    let total: u32 = items.iter().map(|item| item.weight).sum();
    if total == 0 {
        return 0;
    }
    let earned: u32 = items
        .iter()
        .map(|item| match item.status.as_str() {
            "pass" => item.weight * 100,
            "warn" => item.weight * 50,
            _ => 0,
        })
        .sum();
    ((earned + total / 2) / total).min(100)
}

/// 得分 → 等级：S≥92、A≥80、B≥65、C≥50、D<50。
pub fn grade_for_score(score: u32) -> &'static str {
    match score {
        92..=100 => "S",
        80..=91 => "A",
        65..=79 => "B",
        50..=64 => "C",
        _ => "D",
    }
}

// ---------------------------------------------------------------------------
// 8 个体检维度
// ---------------------------------------------------------------------------

/// 1. Hypervisor CPUID：QEMU 启动参数是否隐藏虚拟化 CPUID 位。
fn audit_hypervisor_cpuid(stealth: &StealthConfig) -> StealthAuditItem {
    let (status, current_value) = if stealth.hide_hypervisor_cpuid {
        ("pass", format!("-cpu {EXPECTED_CPU_ARGS}"))
    } else {
        ("fail", "-cpu max（未隐藏 Hypervisor CPUID 位）".to_string())
    };

    make_item(
        "hypervisor_cpuid",
        "Hypervisor CPUID",
        "Hypervisor CPUID 位隐藏",
        status,
        current_value,
        &format!("-cpu {EXPECTED_CPU_ARGS}"),
        "开启“隐藏 Hypervisor CPUID”，让 QEMU 以 -hypervisor 与 kvm=off 启动，避免 CPUID 暴露虚拟化特征。",
        WEIGHT_HYPERVISOR_CPUID,
    )
}

/// 2. SMBIOS DMI：是否注入与真机一致的 type 0/1/2/3 SMBIOS 记录。
fn audit_smbios_dmi(stealth: &StealthConfig) -> StealthAuditItem {
    let fields = [
        ("bios_vendor", stealth.bios_vendor.as_str()),
        ("bios_version", stealth.bios_version.as_str()),
        ("manufacturer", stealth.manufacturer.as_str()),
        ("model", stealth.model.as_str()),
        ("serial_number", stealth.serial_number.as_str()),
    ];
    let missing: Vec<&str> = fields
        .into_iter()
        .filter(|(_, value)| value.trim().is_empty())
        .map(|(key, _)| key)
        .collect();

    let status = if !stealth.inject_smbios {
        "fail"
    } else if missing.is_empty() {
        "pass"
    } else {
        "warn"
    };

    let current_value = if !stealth.inject_smbios {
        "未注入 SMBIOS（启动参数缺少 -smbios）".to_string()
    } else if missing.is_empty() {
        format!(
            "type 0/1/2/3 · vendor={} · version={} · product={} · serial={}",
            stealth.bios_vendor, stealth.bios_version, stealth.model, stealth.serial_number
        )
    } else {
        format!("SMBIOS 注入已开启，但字段为空：{}", missing.join(" / "))
    };

    make_item(
        "smbios_dmi",
        "SMBIOS DMI",
        "SMBIOS / DMI 注入",
        status,
        current_value,
        "注入 SMBIOS type 0/1/2/3，且 bios_vendor / bios_version / manufacturer / model / serial 均非空",
        "开启“SMBIOS / DMI 注入”，并确保 BIOS 厂商、BIOS 版本、制造商、机型与序列号均非空。",
        WEIGHT_SMBIOS_DMI,
    )
}

/// 3. Device Fingerprint：指纹字段是否完整、自洽，且与机型模板一致。
///
/// 若提供了 `live_props`，还会比对运行实例的 `ro.product.model`。
fn audit_device_fingerprint(
    stealth: &StealthConfig,
    live_props: Option<&HashMap<String, String>>,
) -> StealthAuditItem {
    let required = [
        ("manufacturer", stealth.manufacturer.as_str()),
        ("brand", stealth.brand.as_str()),
        ("model", stealth.model.as_str()),
        ("device", stealth.device.as_str()),
        ("board", stealth.board.as_str()),
        ("fingerprint", stealth.fingerprint.as_str()),
    ];
    let empty: Vec<&str> = required
        .into_iter()
        .filter(|(_, value)| value.trim().is_empty())
        .map(|(key, _)| key)
        .collect();

    let mut status = "pass";
    let mut issues: Vec<String> = Vec::new();

    if !empty.is_empty() {
        status = "fail";
        issues.push(format!("字段为空：{}", empty.join("、")));
    }

    let fingerprint = stealth.fingerprint.trim();
    if !fingerprint.is_empty() {
        if !fingerprint.ends_with(":user/release-keys") {
            status = worst(status, "fail");
            issues.push("fingerprint 未以 :user/release-keys 结尾".to_string());
        }
        if contains_any(fingerprint, EMULATOR_FINGERPRINT_MARKERS) {
            status = worst(status, "fail");
            issues.push("fingerprint 含模拟器/调试构建特征".to_string());
        }
    }

    match profiles::find_template(&stealth.profile_id) {
        Some(template) => {
            let mismatched: Vec<&str> = [
                (
                    "manufacturer",
                    stealth.manufacturer.as_str(),
                    template.manufacturer.as_str(),
                ),
                ("brand", stealth.brand.as_str(), template.brand.as_str()),
                ("model", stealth.model.as_str(), template.model.as_str()),
                ("device", stealth.device.as_str(), template.device.as_str()),
                ("board", stealth.board.as_str(), template.board.as_str()),
                (
                    "fingerprint",
                    stealth.fingerprint.as_str(),
                    template.fingerprint.as_str(),
                ),
            ]
            .into_iter()
            .filter(|(_, actual, expected)| actual.trim() != expected.trim())
            .map(|(field, _, _)| field)
            .collect();

            if !mismatched.is_empty() {
                status = worst(status, "warn");
                issues.push(format!(
                    "与模板 {} 不一致：{}",
                    template.id,
                    mismatched.join("、")
                ));
            }
        }
        None => {
            status = worst(status, "warn");
            issues.push(format!("profile_id `{}` 不在内置模板中", stealth.profile_id));
        }
    }

    let mut current_value = format!(
        "model={} · device={} · fingerprint={}",
        stealth.model, stealth.device, fingerprint
    );
    if !issues.is_empty() {
        current_value.push_str(&format!(" · {}", issues.join("；")));
    }

    // 实时 ADB：运行实例的 ro.product.model 必须与配置一致。
    if let Some(props) = live_props {
        match props.get(PROP_PRODUCT_MODEL).map(|value| value.trim()) {
            Some(actual) if !actual.is_empty() => {
                if actual == stealth.model.trim() {
                    current_value.push_str(&format!(" · ADB model={actual}（一致）"));
                } else {
                    status = worst(status, "fail");
                    current_value.push_str(&format!(
                        " · ADB model={actual}（与配置 {} 不一致）",
                        stealth.model
                    ));
                }
            }
            _ => {
                status = worst(status, "warn");
                current_value.push_str(" · ADB ro.product.model 未获取");
            }
        }
    }

    make_item(
        "device_fingerprint",
        "Device Fingerprint",
        "设备指纹一致性",
        status,
        current_value,
        "fingerprint 以 :user/release-keys 结尾，且 manufacturer / brand / model / device / board 与 profile_id 对应模板一致",
        "重新选择预设机型模板，或点击“一键随机化”同步刷新指纹字段；运行实例需重启后才会重新读取构建指纹。",
        WEIGHT_DEVICE_FINGERPRINT,
    )
}

/// 4. QEMU Device Masking：启动参数是否替换 QEMU 品牌设备，以及实时属性是否仍泄露 QEMU。
fn audit_qemu_device_masking(
    stealth: &StealthConfig,
    live_props: Option<&HashMap<String, String>>,
) -> StealthAuditItem {
    let mut status = if stealth.mask_qemu_devices {
        "pass"
    } else {
        "fail"
    };
    let mut current_value = if stealth.mask_qemu_devices {
        "virtio-tablet-pci / virtio-keyboard-pci / intel-hda（已遮蔽 QEMU 品牌设备）".to_string()
    } else {
        "usb-tablet（保留 QEMU 默认输入设备品牌）".to_string()
    };

    if let Some(props) = live_props {
        match props.get(PROP_KERNEL_QEMU).map(|value| value.trim()) {
            Some("0") => current_value.push_str(" · ADB ro.kernel.qemu=0"),
            Some(value) if !value.is_empty() => {
                status = worst(status, "fail");
                current_value.push_str(&format!(" · ADB ro.kernel.qemu={value}（QEMU 特征泄露）"));
            }
            _ => {
                status = worst(status, "warn");
                current_value.push_str(" · ADB ro.kernel.qemu 未获取");
            }
        }

        match props.get(PROP_HARDWARE).map(|value| value.trim()) {
            Some(value) if !value.is_empty() => {
                if contains_any(value, EMULATOR_HARDWARE_MARKERS) {
                    status = worst(status, "fail");
                    current_value
                        .push_str(&format!(" · ADB ro.hardware={value}（模拟器硬件特征）"));
                } else if value == EXPECTED_HARDWARE {
                    current_value.push_str(&format!(" · ADB ro.hardware={value}"));
                } else {
                    status = worst(status, "warn");
                    current_value.push_str(&format!(
                        " · ADB ro.hardware={value}（与脚本目标 {EXPECTED_HARDWARE} 不一致）"
                    ));
                }
            }
            _ => {
                status = worst(status, "warn");
                current_value.push_str(" · ADB ro.hardware 未获取");
            }
        }
    }

    make_item(
        "qemu_device_masking",
        "QEMU Device Masking",
        "QEMU 设备与硬件特征遮蔽",
        status,
        current_value,
        "启动参数以 virtio-tablet-pci / virtio-keyboard-pci / intel-hda 替换 QEMU 品牌设备，且 ro.kernel.qemu=0、ro.hardware=qcom",
        "开启“QEMU 设备伪装”，并应用 resetprop 脚本修正 ro.kernel.qemu 与 ro.hardware。",
        WEIGHT_QEMU_DEVICE_MASKING,
    )
}

/// 5. IMEI/MAC/Serial Uniqueness：标识符格式是否合法、逼真，并与机型模板前缀一致。
fn audit_identifier_uniqueness(stealth: &StealthConfig) -> StealthAuditItem {
    let template = profiles::find_template(&stealth.profile_id);
    let mut status = "pass";
    let mut notes: Vec<String> = Vec::new();

    // ---- IMEI：15 位数字 + Luhn 校验 + TAC 与模板一致 ----
    let imei = stealth.imei.trim();
    let imei_len_ok = imei.len() == 15;
    let imei_luhn_ok = profiles::is_valid_luhn(imei);
    let imei_tac_ok = match &template {
        Some(t) if !t.tac_prefix.is_empty() => imei.starts_with(&t.tac_prefix),
        _ => true,
    };
    if !imei_len_ok || !imei_luhn_ok {
        status = worst(status, "fail");
        notes.push(if !imei_len_ok {
            "IMEI 不是 15 位数字".to_string()
        } else {
            "IMEI 未通过 Luhn 校验".to_string()
        });
    } else if !imei_tac_ok {
        status = worst(status, "warn");
        notes.push("IMEI TAC 前缀与机型模板不一致".to_string());
    }

    // ---- MAC：合法单播地址 + OUI 与模板一致 ----
    let mac = stealth.mac_address.trim();
    let mac_valid = profiles::is_valid_unicast_mac(mac);
    let mac_oui_ok = match &template {
        Some(t) if !t.oui_prefix.is_empty() => mac
            .to_ascii_uppercase()
            .starts_with(&t.oui_prefix.to_ascii_uppercase()),
        _ => true,
    };
    if !mac_valid {
        status = worst(status, "fail");
        notes.push("MAC 不是合法的单播地址".to_string());
    } else if !mac_oui_ok {
        status = worst(status, "warn");
        notes.push("MAC OUI 前缀与机型模板不一致".to_string());
    }

    // ---- 序列号：长度/字符集合理，且不含占位符 ----
    let serial = stealth.serial_number.trim();
    let serial_ok = profiles::is_plausible_serial(serial);
    if !serial_ok {
        status = worst(status, "fail");
        notes.push("序列号为空、过短或含占位符".to_string());
    }

    // ---- Android ID：16 位小写十六进制且非全零 ----
    let android_id = stealth.android_id.trim();
    let android_id_ok = android_id.len() == 16
        && android_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        && android_id != "0000000000000000";
    if !android_id_ok {
        status = worst(status, "fail");
        notes.push("Android ID 不是合法的 16 位小写十六进制值".to_string());
    }

    let imei_label = if imei_len_ok && imei_luhn_ok {
        if template.is_some() {
            if imei_tac_ok {
                "Luhn 有效，TAC 与模板一致"
            } else {
                "Luhn 有效，TAC 偏离模板"
            }
        } else {
            "Luhn 有效"
        }
    } else {
        "无效"
    };
    let mac_label = if mac_valid {
        if template.is_some() {
            if mac_oui_ok {
                "单播，OUI 与模板一致"
            } else {
                "单播，OUI 偏离模板"
            }
        } else {
            "单播"
        }
    } else {
        "无效"
    };
    let serial_label = if serial_ok { "格式逼真" } else { "占位/无效" };

    let mut current_value = format!(
        "IMEI {imei}（{imei_label}）· MAC {mac}（{mac_label}）· Serial {serial}（{serial_label}）· Android ID {android_id}"
    );
    if !notes.is_empty() {
        current_value.push_str(&format!(" · {}", notes.join("；")));
    }

    make_item(
        "identifier_uniqueness",
        "IMEI/MAC/Serial Uniqueness",
        "设备标识符唯一性与格式",
        status,
        current_value,
        "15 位且通过 Luhn 校验的 IMEI（保留模板 TAC）、单播 MAC（保留模板 OUI）、格式逼真的序列号、16 位小写十六进制 Android ID",
        "点击“一键随机化”重新生成 IMEI / MAC / 序列号 / Android ID，并确认 profile_id 与机型模板匹配。",
        WEIGHT_IDENTIFIER_UNIQUENESS,
    )
}

/// 6. Sensors & Battery：是否启用电池/传感器读数伪装。
fn audit_sensors_battery(stealth: &StealthConfig) -> StealthAuditItem {
    if stealth.spoof_sensors_and_battery {
        make_item(
            "sensors_battery",
            "Sensors & Battery",
            "传感器与电池伪装",
            "pass",
            "dumpsys battery set level 78 / ac 0 / usb 0 / temp 315（电量 78%，未接电源，31.5℃）"
                .to_string(),
            "dumpsys battery set level 78 / ac 0 / usb 0 / temp 315",
            "无需处理；该伪装由 resetprop 脚本中的 dumpsys battery 指令完成。",
            WEIGHT_SENSORS_BATTERY,
        )
    } else {
        make_item(
            "sensors_battery",
            "Sensors & Battery",
            "传感器与电池伪装",
            "fail",
            "未伪装电池/传感器（保留 QEMU 虚拟电池读数）".to_string(),
            "dumpsys battery set level 78 / ac 0 / usb 0 / temp 315",
            "开启“传感器与电池伪装”，resetprop 脚本会追加 dumpsys battery set 指令。",
            WEIGHT_SENSORS_BATTERY,
        )
    }
}

/// 7. ADB Debug Props：调试构建属性是否收敛为正式版。
///
/// 若提供了 `live_props`，检查 `ro.build.tags` 与 `ro.debuggable` 的实时值。
fn audit_adb_debug_props(
    stealth: &StealthConfig,
    live_props: Option<&HashMap<String, String>>,
) -> StealthAuditItem {
    let mut status = if stealth.disable_adb_debug_props {
        "pass"
    } else {
        "fail"
    };
    let mut current_value = if stealth.disable_adb_debug_props {
        "ro.build.tags=release-keys · ro.build.type=user · ro.debuggable=0 · ro.secure=1".to_string()
    } else {
        "未启用调试属性收敛（可能保留 userdebug / test-keys 特征）".to_string()
    };

    if let Some(props) = live_props {
        match props.get(PROP_BUILD_TAGS).map(|value| value.trim()) {
            Some(value) if !value.is_empty() => {
                if value == EXPECTED_BUILD_TAGS {
                    current_value.push_str(&format!(" · ADB ro.build.tags={value}"));
                } else {
                    status = worst(status, "fail");
                    current_value
                        .push_str(&format!(" · ADB ro.build.tags={value}（调试构建特征泄露）"));
                }
            }
            _ => {
                status = worst(status, "warn");
                current_value.push_str(" · ADB ro.build.tags 未获取");
            }
        }

        match props.get(PROP_DEBUGGABLE).map(|value| value.trim()) {
            Some(value) if !value.is_empty() => {
                if value == EXPECTED_DEBUGGABLE {
                    current_value.push_str(&format!(" · ADB ro.debuggable={value}"));
                } else {
                    status = worst(status, "fail");
                    current_value.push_str(&format!(
                        " · ADB ro.debuggable={value}（可调试标记泄露）"
                    ));
                }
            }
            _ => {
                status = worst(status, "warn");
                current_value.push_str(" · ADB ro.debuggable 未获取");
            }
        }
    }

    make_item(
        "adb_debug_props",
        "ADB Debug Props",
        "ADB 调试属性收敛",
        status,
        current_value,
        "ro.build.tags=release-keys、ro.build.type=user、ro.debuggable=0、ro.secure=1",
        "开启“禁用 ADB 调试属性”，并应用 resetprop 脚本把 ro.build.tags 设为 release-keys、ro.debuggable 设为 0。",
        WEIGHT_ADB_DEBUG_PROPS,
    )
}

/// 8. Resetprop Readiness：resetprop 脚本是否启用、覆盖全部关键属性，以及在运行实例上是否已生效。
fn audit_resetprop_readiness(
    stealth: &StealthConfig,
    script: &str,
    live_props: Option<&HashMap<String, String>>,
) -> StealthAuditItem {
    // 脚本必须覆盖的 14 个关键属性。
    let required_props = [
        "ro.product.manufacturer",
        "ro.product.brand",
        "ro.product.model",
        "ro.product.device",
        "ro.product.board",
        "ro.build.fingerprint",
        "ro.serialno",
        "ro.build.tags",
        "ro.build.type",
        "ro.debuggable",
        "ro.secure",
        "ro.kernel.qemu",
        "ro.boot.qemu",
        "ro.hardware",
    ];
    let missing: Vec<&str> = required_props
        .into_iter()
        .filter(|key| !script.contains(format!("resetprop {key} ").as_str()))
        .collect();

    let mut status = "pass";
    let mut notes: Vec<String> = Vec::new();

    if !stealth.enable_resetprop_script {
        status = "fail";
        notes.push("enable_resetprop_script 开关已关闭".to_string());
    }
    if !missing.is_empty() {
        status = worst(status, "fail");
        notes.push(format!("脚本缺少属性：{}", missing.join("、")));
    }

    let mut current_value = if notes.is_empty() {
        format!(
            "resetprop 脚本已就绪：覆盖 {} 项关键属性 + {} 条电池指令",
            required_props.len(),
            if stealth.spoof_sensors_and_battery { 4 } else { 0 }
        )
    } else {
        notes.join("；")
    };

    // 实时 ADB：检查 5 个关键属性是否已经与脚本目标一致。
    if let Some(props) = live_props {
        let targets: [(&str, &str); 5] = [
            (PROP_KERNEL_QEMU, "0"),
            (PROP_BUILD_TAGS, EXPECTED_BUILD_TAGS),
            (PROP_DEBUGGABLE, EXPECTED_DEBUGGABLE),
            (PROP_HARDWARE, EXPECTED_HARDWARE),
            (PROP_PRODUCT_MODEL, stealth.model.trim()),
        ];

        let mut deviations: Vec<String> = Vec::new();
        let mut unknown: Vec<&str> = Vec::new();
        for (key, target) in targets {
            match props.get(key).map(|value| value.trim()) {
                Some(actual) if !actual.is_empty() => {
                    if actual != target {
                        deviations.push(format!("{key}={actual}"));
                    }
                }
                _ => unknown.push(key),
            }
        }

        if !deviations.is_empty() {
            status = worst(status, "warn");
            current_value.push_str(&format!(
                " · 运行实例尚未生效：{}（可点击“应用隐匿脚本”或重启后重试）",
                deviations.join("、")
            ));
        } else if !unknown.is_empty() {
            status = worst(status, "warn");
            current_value.push_str(&format!(" · 未能读取：{}", unknown.join("、")));
        } else if stealth.enable_resetprop_script {
            current_value.push_str(" · 运行实例的 5 项关键属性均已生效");
        }
    }

    make_item(
        "resetprop_readiness",
        "Resetprop Readiness",
        "Resetprop 脚本就绪与生效状态",
        status,
        current_value,
        "enable_resetprop_script=true，脚本覆盖 14 项关键属性，且运行实例的 ro.kernel.qemu / ro.build.tags / ro.debuggable / ro.hardware / ro.product.model 与目标一致",
        "开启“启用 resetprop 脚本”，并在实例运行后点击“应用隐匿脚本”，或导出为 Magisk 模块的 service.sh。",
        WEIGHT_RESETPROP_READINESS,
    )
}

// ---------------------------------------------------------------------------
// 体检入口
// ---------------------------------------------------------------------------

/// 评估一台 Android 实例的隐匿程度，返回包含 8 个体检项、加权得分、等级、
/// resetprop 脚本与 QEMU 命令预览的完整报告。
///
/// * `qemu_bin`：QEMU 可执行文件路径（仅用于生成命令预览）。
/// * `live_props`：可选的实时 ADB 属性表；为 `Some` 时会标记任何仍存在的
///   模拟器或调试泄露，并把 `live_adb_checked` 置为 true。
pub fn evaluate_stealth(
    instance: &AndroidInstance,
    qemu_bin: &str,
    live_props: Option<&HashMap<String, String>>,
) -> StealthAuditReport {
    let stealth = &instance.stealth;
    let resetprop_script = generate_resetprop_script(stealth);

    let items = vec![
        audit_hypervisor_cpuid(stealth),
        audit_smbios_dmi(stealth),
        audit_device_fingerprint(stealth, live_props),
        audit_qemu_device_masking(stealth, live_props),
        audit_identifier_uniqueness(stealth),
        audit_sensors_battery(stealth),
        audit_adb_debug_props(stealth, live_props),
        audit_resetprop_readiness(stealth, &resetprop_script, live_props),
    ];

    let score = compute_score(&items);
    let grade = grade_for_score(score).to_string();
    let qemu_command_preview = qemu_stealth::format_command_preview(qemu_bin, instance, true);

    StealthAuditReport {
        instance_id: instance.id.clone(),
        score,
        grade,
        live_adb_checked: live_props.is_some(),
        checked_at: chrono::Local::now().to_rfc3339(),
        items,
        resetprop_script,
        qemu_command_preview,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EngineBackend, GpuBackend, InstanceStatus};
    use crate::stealth::profiles::generate_stealth_config;

    /// 构造一个默认全开的 Pixel 8 Pro 测试实例。
    fn test_instance() -> AndroidInstance {
        AndroidInstance {
            id: "inst-test-001".to_string(),
            name: "Pixel 8 Pro · 主力隐匿机".to_string(),
            backend: EngineBackend::QemuWhpx,
            status: InstanceStatus::Stopped,
            cpu_cores: 4,
            memory_mb: 4096,
            width: 1080,
            height: 2400,
            dpi: 420,
            fps: 90,
            gpu_backend: GpuBackend::Angle,
            image_path: String::new(),
            adb_port: 5555,
            stealth: generate_stealth_config("pixel_8_pro"),
            pid: None,
            last_started_at: None,
        }
    }

    /// 一份“运行中且已正确伪装”的实时 ADB 属性表。
    fn clean_live_props(instance: &AndroidInstance) -> HashMap<String, String> {
        HashMap::from([
            ("ro.kernel.qemu".to_string(), "0".to_string()),
            ("ro.build.tags".to_string(), "release-keys".to_string()),
            ("ro.debuggable".to_string(), "0".to_string()),
            (
                "ro.product.model".to_string(),
                instance.stealth.model.clone(),
            ),
            ("ro.hardware".to_string(), "qcom".to_string()),
        ])
    }

    fn item<'a>(report: &'a StealthAuditReport, id: &str) -> &'a StealthAuditItem {
        report
            .items
            .iter()
            .find(|item| item.id == id)
            .unwrap_or_else(|| panic!("报告缺少体检项：{id}"))
    }

    // -----------------------------------------------------------------------
    // resetprop 脚本
    // -----------------------------------------------------------------------

    #[test]
    fn resetprop_script_sets_all_required_properties() {
        let stealth = generate_stealth_config("pixel_8_pro");
        let script = generate_resetprop_script(&stealth);

        assert!(script.starts_with("#!/system/bin/sh\n"));
        assert!(script.ends_with('\n'));
        assert!(!script.contains('\r'), "脚本必须使用 LF 换行");

        let expected = [
            ("ro.product.manufacturer", stealth.manufacturer.as_str()),
            ("ro.product.brand", stealth.brand.as_str()),
            ("ro.product.model", stealth.model.as_str()),
            ("ro.product.device", stealth.device.as_str()),
            ("ro.product.board", stealth.board.as_str()),
            ("ro.build.fingerprint", stealth.fingerprint.as_str()),
            ("ro.serialno", stealth.serial_number.as_str()),
            ("ro.build.tags", "release-keys"),
            ("ro.build.type", "user"),
            ("ro.debuggable", "0"),
            ("ro.secure", "1"),
            ("ro.kernel.qemu", "0"),
            ("ro.boot.qemu", "0"),
            ("ro.hardware", "qcom"),
        ];
        for (key, value) in expected {
            let line = format!("resetprop {key} {}", shell_quote(value));
            assert!(
                script.lines().any(|candidate| candidate == line),
                "缺少脚本行：{line}\n完整脚本：\n{script}"
            );
        }

        for battery in [
            "dumpsys battery set level 78",
            "dumpsys battery set ac 0",
            "dumpsys battery set usb 0",
            "dumpsys battery set temp 315",
        ] {
            assert!(
                script.lines().any(|candidate| candidate == battery),
                "缺少电池指令：{battery}"
            );
        }

        // 注释应包含模板 id，且不包含错误的 QEMU 取值
        assert!(script.contains("# 机型模板：pixel_8_pro"));
        assert!(!script.contains("ro.kernel.qemu=1"));
    }

    #[test]
    fn resetprop_script_omits_battery_commands_when_spoof_disabled() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.spoof_sensors_and_battery = false;

        let script = generate_resetprop_script(&stealth);

        assert!(
            !script.contains("dumpsys battery"),
            "关闭电池伪装后不应出现 dumpsys battery 指令"
        );
        // 其余属性仍然写入
        assert!(script.lines().any(|line| line == "resetprop ro.kernel.qemu 0"));
        assert!(script.lines().any(|line| line == "resetprop ro.hardware qcom"));
        assert!(script
            .lines()
            .any(|line| line == "resetprop ro.product.model 'Pixel 8 Pro'"));
    }

    #[test]
    fn resetprop_script_quotes_shell_metacharacters() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.model = "Pixel 8 Pro; touch /tmp/pwned".to_string();
        stealth.brand = "o'neil".to_string();

        let script = generate_resetprop_script(&stealth);

        assert!(script
            .lines()
            .any(|line| line == "resetprop ro.product.model 'Pixel 8 Pro; touch /tmp/pwned'"));
        assert!(script
            .lines()
            .any(|line| line == "resetprop ro.product.brand 'o'\\''neil'"));
        assert!(!script.lines().any(|line| line.trim() == "touch /tmp/pwned"));
    }

    #[test]
    fn shell_quote_keeps_safe_tokens_and_quotes_everything_else() {
        assert_eq!(shell_quote("Pixel 8 Pro"), "'Pixel 8 Pro'");
        assert_eq!(
            shell_quote("google/husky/husky:14/AP2A.240805.005/12025142:user/release-keys"),
            "google/husky/husky:14/AP2A.240805.005/12025142:user/release-keys"
        );
        assert_eq!(shell_quote(""), "''");
        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
        assert_eq!(shell_quote("$(reboot)"), "'$(reboot)'");
    }

    // -----------------------------------------------------------------------
    // v2：resetprop 深度 Bootloader / 分区属性
    // -----------------------------------------------------------------------

    #[test]
    fn resetprop_script_covers_deep_bootloader_and_partition_props() {
        let stealth = generate_stealth_config("pixel_8_pro");
        let script = generate_resetprop_script(&stealth);

        let expected = [
            ("ro.boot.verifiedbootstate", "green".to_string()),
            ("ro.boot.flash.locked", "1".to_string()),
            ("ro.boot.vbmeta.device_state", "locked".to_string()),
            ("ro.boot.warranty_bit", "0".to_string()),
            (
                "ro.system.build.fingerprint",
                stealth.fingerprint.clone(),
            ),
            (
                "ro.vendor.build.fingerprint",
                stealth.fingerprint.clone(),
            ),
            ("ro.odm.build.fingerprint", stealth.fingerprint.clone()),
            ("ro.product.vendor.model", stealth.model.clone()),
            (
                "ro.product.vendor.manufacturer",
                stealth.manufacturer.clone(),
            ),
        ];
        for (key, value) in expected {
            let line = format!("resetprop {key} {}", shell_quote(value.trim()));
            assert!(
                script.lines().any(|candidate| candidate == line),
                "缺少深度隐匿脚本行：{line}\n完整脚本：\n{script}"
            );
        }

        // 原有 14 项关键属性仍全部保留。
        for key in [
            "ro.product.manufacturer",
            "ro.product.brand",
            "ro.product.model",
            "ro.product.device",
            "ro.product.board",
            "ro.build.fingerprint",
            "ro.serialno",
            "ro.build.tags",
            "ro.build.type",
            "ro.debuggable",
            "ro.secure",
            "ro.kernel.qemu",
            "ro.boot.qemu",
            "ro.hardware",
        ] {
            assert!(
                script.contains(format!("resetprop {key} ").as_str()),
                "缺少原有属性：{key}"
            );
        }
    }

    #[test]
    fn resetprop_script_adds_adb_debug_props_when_enabled_with_safe_note() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.disable_adb_debug_props = true;

        let script = generate_resetprop_script(&stealth);

        for line in [
            "resetprop persist.sys.usb.config none",
            "resetprop init.svc.adbd stopped",
        ] {
            assert!(
                script.lines().any(|candidate| candidate == line),
                "启用 disable_adb_debug_props 时应包含：{line}"
            );
        }
        // 安全提示以注释形式出现，且说明关闭 ADB 的风险与 init 状态属性的语义。
        assert!(script
            .lines()
            .any(|line| line.starts_with("# 安全提示：") && line.contains("ADB")));
        assert!(script
            .lines()
            .any(|line| line.starts_with("# 注：") && line.contains("init.svc.adbd")));
        assert!(script.lines().any(|line| line == "exit 0"));
        assert!(script.ends_with("exit 0\n"));
    }

    #[test]
    fn resetprop_script_omits_adb_debug_props_when_disabled() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.disable_adb_debug_props = false;

        let script = generate_resetprop_script(&stealth);

        assert!(
            !script.contains("persist.sys.usb.config"),
            "关闭 disable_adb_debug_props 后不应出现 persist.sys.usb.config"
        );
        assert!(
            !script.contains("init.svc.adbd"),
            "关闭 disable_adb_debug_props 后不应出现 init.svc.adbd"
        );
        // 深度 Bootloader 属性与电池伪装不受该开关影响。
        assert!(script
            .lines()
            .any(|line| line == "resetprop ro.boot.verifiedbootstate green"));
        assert!(script
            .lines()
            .any(|line| line == "resetprop ro.boot.warranty_bit 0"));
        assert!(script.contains("dumpsys battery set level 78"));
    }

    // -----------------------------------------------------------------------
    // v2：post-fs-data.sh 早期启动脚本
    // -----------------------------------------------------------------------

    #[test]
    fn post_fs_data_script_sets_early_boot_properties() {
        let stealth = generate_stealth_config("pixel_8_pro");
        let script = generate_post_fs_data_script(&stealth);

        assert!(script.starts_with("#!/system/bin/sh\n"));
        assert!(script.ends_with("exit 0\n"));
        assert!(!script.contains('\r'), "脚本必须使用 LF 换行");
        assert!(script.contains("# 机型模板：pixel_8_pro"));

        let expected = [
            ("ro.boot.verifiedbootstate", "green".to_string()),
            ("ro.boot.flash.locked", "1".to_string()),
            ("ro.boot.vbmeta.device_state", "locked".to_string()),
            ("ro.kernel.qemu", "0".to_string()),
            ("ro.boot.qemu", "0".to_string()),
            ("ro.product.model", stealth.model.clone()),
            ("ro.build.fingerprint", stealth.fingerprint.clone()),
        ];
        for (key, value) in expected {
            let line = format!("resetprop {key} {}", shell_quote(value.trim()));
            assert!(
                script.lines().any(|candidate| candidate == line),
                "post-fs-data 脚本缺少：{line}\n完整脚本：\n{script}"
            );
        }

        // 取值来自传入的 StealthConfig，而不是写死的 Pixel 8 Pro。
        let s24 = generate_stealth_config("galaxy_s24_ultra");
        let s24_script = generate_post_fs_data_script(&s24);
        assert!(s24_script
            .lines()
            .any(|line| line == "resetprop ro.product.model SM-S928B"));
        assert!(s24_script
            .lines()
            .any(|line| line == format!("resetprop ro.build.fingerprint {}", s24.fingerprint)));
        assert!(!s24_script.contains("Pixel 8 Pro"));

        // 早期启动阶段不等待 boot_completed，也不触碰电池 dumpsys。
        assert!(!script.contains("sys.boot_completed"));
        assert!(!script.contains("sleep"));
        assert!(!script.contains("dumpsys"));
        assert!(script.contains("exit 1"), "resetprop 缺失时应显式报错退出");
    }

    #[test]
    fn post_fs_data_script_quotes_shell_metacharacters() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.model = "Pixel 8 Pro; touch /tmp/pwned".to_string();
        stealth.fingerprint = "google/husky/husky:14/$(reboot):user/release-keys".to_string();

        let script = generate_post_fs_data_script(&stealth);

        assert!(script
            .lines()
            .any(|line| line == "resetprop ro.product.model 'Pixel 8 Pro; touch /tmp/pwned'"));
        assert!(script.lines().any(|line| {
            line == "resetprop ro.build.fingerprint 'google/husky/husky:14/$(reboot):user/release-keys'"
        }));
        assert!(!script.lines().any(|line| line.trim() == "touch /tmp/pwned"));
    }

    #[test]
    fn post_fs_data_script_sanitizes_profile_label_comment() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.profile_id = String::new();
        assert!(generate_post_fs_data_script(&stealth).contains("# 机型模板：custom"));

        stealth.profile_id = "x; rm -rf /".to_string();
        let script = generate_post_fs_data_script(&stealth);
        assert!(script.contains("# 机型模板：x__rm_-rf__"));
        assert!(!script.lines().any(|line| line.contains("rm -rf /")));
    }

    // -----------------------------------------------------------------------
    // v2：system.prop 属性文件
    // -----------------------------------------------------------------------

    #[test]
    fn system_prop_matches_device_profile_and_build_state() {
        let stealth = generate_stealth_config("pixel_8_pro");
        let prop = generate_system_prop(&stealth);

        assert!(prop.ends_with('\n'));
        assert!(!prop.contains('\r'));
        assert!(!prop.contains('#'), "system.prop 不应含注释行");

        let lines: Vec<&str> = prop.lines().collect();
        assert_eq!(lines.len(), 10, "应恰好输出 10 个属性");

        let pairs: HashMap<&str, &str> = lines
            .iter()
            .map(|line| {
                let (key, value) = line
                    .split_once('=')
                    .unwrap_or_else(|| panic!("system.prop 行缺少 '='：{line}"));
                assert!(!key.is_empty() && !value.is_empty(), "空 key/value：{line}");
                assert!(
                    key.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '.' || ch == '_'),
                    "非法属性名：{key}"
                );
                (key, value)
            })
            .collect();
        assert_eq!(pairs.len(), 10, "属性名不得重复");

        let expected = [
            ("ro.product.manufacturer", stealth.manufacturer.as_str()),
            ("ro.product.brand", stealth.brand.as_str()),
            ("ro.product.model", stealth.model.as_str()),
            ("ro.product.device", stealth.device.as_str()),
            ("ro.product.board", stealth.board.as_str()),
            ("ro.build.fingerprint", stealth.fingerprint.as_str()),
            ("ro.build.tags", "release-keys"),
            ("ro.build.type", "user"),
            ("ro.debuggable", "0"),
            ("ro.secure", "1"),
        ];
        for (key, value) in expected {
            assert_eq!(pairs.get(key), Some(&value), "system.prop 取值不符：{key}");
        }
        assert!(pairs["ro.build.fingerprint"].ends_with(":user/release-keys"));

        // 与另一机型模板联动：输出应随 StealthConfig 变化。
        let s24 = generate_stealth_config("galaxy_s24_ultra");
        let s24_prop = generate_system_prop(&s24);
        assert!(s24_prop.lines().any(|line| line == "ro.product.model=SM-S928B"));
        assert!(s24_prop
            .lines()
            .any(|line| line == format!("ro.build.fingerprint={}", s24.fingerprint)));
        assert!(s24_prop.lines().any(|line| line == "ro.product.manufacturer=Samsung"));
        assert!(!s24_prop.contains("Pixel 8 Pro"));
    }

    #[test]
    fn system_prop_keeps_one_key_per_line_for_whitespace_values() {
        let mut stealth = generate_stealth_config("pixel_8_pro");
        stealth.model = "  Pixel 8 Pro \r\nro.debuggable=1  ".to_string();
        stealth.board = "husky\u{2028}extra".to_string();

        let prop = generate_system_prop(&stealth);
        let lines: Vec<&str> = prop.lines().collect();

        assert_eq!(lines.len(), 10, "空白与换行不得注入额外属性行");
        assert!(lines.contains(&"ro.product.model=Pixel 8 Pro ro.debuggable=1"));
        assert!(!lines.contains(&"ro.debuggable=1"), "注入的调试属性不得独立成行");
        let debug_lines: Vec<&str> = lines
            .iter()
            .copied()
            .filter(|line| line.starts_with("ro.debuggable="))
            .collect();
        assert_eq!(debug_lines, vec!["ro.debuggable=0"]);
        assert!(lines.contains(&"ro.product.board=husky extra"));
        assert!(prop.ends_with('\n'));
        assert!(!prop.contains('\r'));
    }

    // -----------------------------------------------------------------------
    // 体检：静态配置
    // -----------------------------------------------------------------------

    #[test]
    fn fully_configured_instance_scores_s_with_eight_dimensions() {
        let instance = test_instance();
        let report = evaluate_stealth(&instance, "qemu-system-x86_64", None);

        assert_eq!(report.instance_id, "inst-test-001");
        assert_eq!(report.items.len(), 8);
        assert_eq!(report.score, 100);
        assert_eq!(report.grade, "S");
        assert!(!report.live_adb_checked);
        assert!(chrono::DateTime::parse_from_rfc3339(&report.checked_at).is_ok());
        assert_eq!(
            report.resetprop_script,
            generate_resetprop_script(&instance.stealth)
        );
        assert!(report
            .resetprop_script
            .lines()
            .any(|line| line == "resetprop ro.product.model 'Pixel 8 Pro'"));

        assert!(report
            .qemu_command_preview
            .starts_with("qemu-system-x86_64 -accel whpx,kernel-irqchip=off"));
        assert!(report.qemu_command_preview.contains("-machine q35"));
        assert!(report
            .qemu_command_preview
            .contains("-cpu max,-hypervisor,kvm=off,hv_vendor_id=GenuineIntel"));

        let total_weight: u32 = report.items.iter().map(|item| item.weight).sum();
        assert_eq!(total_weight, 100);

        let mut ids: Vec<&str> = report.items.iter().map(|item| item.id.as_str()).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 8, "8 个体检项的 id 必须唯一");

        for item in &report.items {
            assert_eq!(item.status, "pass", "默认配置应全部通过：{}", item.id);
            assert!(!item.category.is_empty());
            assert!(!item.title.is_empty());
            assert!(!item.current_value.is_empty());
            assert!(!item.expected_value.is_empty());
            assert!(!item.remediation.is_empty());
            assert!(item.weight > 0);
        }
    }

    #[test]
    fn disabled_switches_fail_their_dimensions() {
        let mut instance = test_instance();
        instance.stealth.hide_hypervisor_cpuid = false;
        instance.stealth.inject_smbios = false;
        instance.stealth.mask_qemu_devices = false;
        instance.stealth.spoof_sensors_and_battery = false;
        instance.stealth.disable_adb_debug_props = false;
        instance.stealth.enable_resetprop_script = false;

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", None);

        for id in [
            "hypervisor_cpuid",
            "smbios_dmi",
            "qemu_device_masking",
            "sensors_battery",
            "adb_debug_props",
            "resetprop_readiness",
        ] {
            assert_eq!(item(&report, id).status, "fail", "{id} 应判为 fail");
        }
        assert_eq!(item(&report, "device_fingerprint").status, "pass");
        assert_eq!(item(&report, "identifier_uniqueness").status, "pass");

        // 仅保留 fingerprint(14) + identifier(12) 两项满分
        assert_eq!(report.score, 26);
        assert_eq!(report.grade, "D");
    }

    #[test]
    fn qemu_command_preview_forces_whpx_flag() {
        let instance = test_instance();
        let report = evaluate_stealth(
            &instance,
            "C:\\Program Files\\qemu\\qemu-system-x86_64.exe",
            None,
        );

        assert!(report.qemu_command_preview.starts_with(
            "\"C:\\Program Files\\qemu\\qemu-system-x86_64.exe\" -accel whpx,kernel-irqchip=off"
        ));
        assert!(!report.qemu_command_preview.contains("tcg"));
    }

    #[test]
    fn invalid_identifiers_fail_uniqueness_dimension() {
        let mut instance = test_instance();
        instance.stealth.imei = "12345".to_string();
        instance.stealth.mac_address = "01:00:5E:11:22:33".to_string(); // 组播地址
        instance.stealth.serial_number = "unknown".to_string();
        instance.stealth.android_id = "0000000000000000".to_string();

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", None);
        let identifier = item(&report, "identifier_uniqueness");

        assert_eq!(identifier.status, "fail");
        assert!(identifier.current_value.contains("IMEI 不是 15 位数字"));
        assert!(identifier.current_value.contains("MAC 不是合法的单播地址"));
        assert!(identifier.current_value.contains("序列号"));
        assert!(identifier.current_value.contains("Android ID"));

        // identifier 权重 12 全部失分 → 88 分，仍为 A
        assert_eq!(report.score, 88);
        assert_eq!(report.grade, "A");
    }

    #[test]
    fn emulator_fingerprint_is_rejected() {
        let mut instance = test_instance();
        instance.stealth.fingerprint =
            "google/sdk_gphone64_x86_64/emu64xa:14/UE1A.230829.036/123:userdebug/dev-keys"
                .to_string();

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", None);
        let fingerprint = item(&report, "device_fingerprint");

        assert_eq!(fingerprint.status, "fail");
        assert!(fingerprint.current_value.contains("模拟器/调试构建特征"));
        assert!(report.score < 100);
    }

    #[test]
    fn custom_profile_mismatch_is_warned_not_failed() {
        let mut instance = test_instance();
        instance.stealth.profile_id = "custom_profile".to_string();

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", None);
        let fingerprint = item(&report, "device_fingerprint");

        assert_eq!(fingerprint.status, "warn");
        assert!(fingerprint.current_value.contains("custom_profile"));

        // fingerprint 权重 14，warn 计一半 → 失 7 分
        assert_eq!(report.score, 93);
        assert_eq!(report.grade, "S");
    }

    #[test]
    fn smbios_with_missing_fields_is_warned() {
        let mut instance = test_instance();
        instance.stealth.bios_version = String::new();

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", None);
        let smbios = item(&report, "smbios_dmi");

        assert_eq!(smbios.status, "warn");
        assert!(smbios.current_value.contains("bios_version"));
    }

    // -----------------------------------------------------------------------
    // 体检：实时 ADB 属性
    // -----------------------------------------------------------------------

    #[test]
    fn clean_live_props_keep_full_score() {
        let instance = test_instance();
        let props = clean_live_props(&instance);

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", Some(&props));

        assert!(report.live_adb_checked);
        assert_eq!(report.score, 100);
        assert_eq!(report.grade, "S");

        let qemu = item(&report, "qemu_device_masking");
        assert_eq!(qemu.status, "pass");
        assert!(qemu.current_value.contains("ro.kernel.qemu=0"));
        assert!(qemu.current_value.contains("ro.hardware=qcom"));

        let fingerprint = item(&report, "device_fingerprint");
        assert_eq!(fingerprint.status, "pass");
        assert!(fingerprint
            .current_value
            .contains("ADB model=Pixel 8 Pro（一致）"));

        let adb = item(&report, "adb_debug_props");
        assert_eq!(adb.status, "pass");
        assert!(adb.current_value.contains("ro.build.tags=release-keys"));
        assert!(adb.current_value.contains("ro.debuggable=0"));

        let resetprop = item(&report, "resetprop_readiness");
        assert_eq!(resetprop.status, "pass");
        assert!(resetprop.current_value.contains("5 项关键属性均已生效"));
    }

    #[test]
    fn live_qemu_leaks_are_flagged() {
        let instance = test_instance();
        let mut props = clean_live_props(&instance);
        props.insert("ro.kernel.qemu".to_string(), "1".to_string());
        props.insert("ro.hardware".to_string(), "goldfish".to_string());

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", Some(&props));

        assert!(report.live_adb_checked);
        let qemu = item(&report, "qemu_device_masking");
        assert_eq!(qemu.status, "fail");
        assert!(qemu.current_value.contains("ro.kernel.qemu=1"));
        assert!(qemu.current_value.contains("ro.hardware=goldfish"));

        // 其余维度不受影响
        assert_eq!(item(&report, "adb_debug_props").status, "pass");
        assert_eq!(item(&report, "device_fingerprint").status, "pass");

        // qemu 失 12 分；resetprop readiness 因属性未生效记 warn，再失 8 分
        assert_eq!(report.score, 80);
        assert_eq!(report.grade, "A");
    }

    #[test]
    fn live_debug_build_leaks_are_flagged() {
        let instance = test_instance();
        let mut props = clean_live_props(&instance);
        props.insert("ro.build.tags".to_string(), "test-keys".to_string());
        props.insert("ro.debuggable".to_string(), "1".to_string());

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", Some(&props));
        let adb = item(&report, "adb_debug_props");

        assert_eq!(adb.status, "fail");
        assert!(adb.current_value.contains("ro.build.tags=test-keys"));
        assert!(adb.current_value.contains("ro.debuggable=1"));

        // adb 失 8 分 + resetprop readiness warn 失 8 分 → 84 分（A）
        assert_eq!(report.score, 84);
        assert_eq!(report.grade, "A");
    }

    #[test]
    fn live_model_mismatch_is_flagged() {
        let instance = test_instance();
        let mut props = clean_live_props(&instance);
        props.insert("ro.product.model".to_string(), "Nexus 5X".to_string());

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", Some(&props));
        let fingerprint = item(&report, "device_fingerprint");

        assert_eq!(fingerprint.status, "fail");
        assert!(fingerprint.current_value.contains("ADB model=Nexus 5X"));
        assert!(fingerprint.current_value.contains("Pixel 8 Pro"));

        // fingerprint 失 14 分 + resetprop readiness warn 失 8 分 → 78 分（B）
        assert_eq!(report.score, 78);
        assert_eq!(report.grade, "B");
    }

    #[test]
    fn missing_live_prop_keys_are_warned() {
        let instance = test_instance();
        // 只上报 ro.kernel.qemu，其余属性未知
        let props = HashMap::from([("ro.kernel.qemu".to_string(), "0".to_string())]);

        let report = evaluate_stealth(&instance, "qemu-system-x86_64", Some(&props));

        assert!(report.live_adb_checked);
        assert_eq!(item(&report, "device_fingerprint").status, "warn");
        assert_eq!(item(&report, "qemu_device_masking").status, "warn");
        assert_eq!(item(&report, "adb_debug_props").status, "warn");
        assert_eq!(item(&report, "resetprop_readiness").status, "warn");
        assert!(item(&report, "resetprop_readiness")
            .current_value
            .contains("未能读取"));

        // hyper 18 + smbios 12 + fp 7 + qemu 6 + ident 12 + sensors 8 + adb 4 + resetprop 8 = 75
        assert_eq!(report.score, 75);
        assert_eq!(report.grade, "B");
    }

    // -----------------------------------------------------------------------
    // 评分与等级
    // -----------------------------------------------------------------------

    #[test]
    fn grade_thresholds_match_spec() {
        assert_eq!(grade_for_score(100), "S");
        assert_eq!(grade_for_score(92), "S");
        assert_eq!(grade_for_score(91), "A");
        assert_eq!(grade_for_score(80), "A");
        assert_eq!(grade_for_score(79), "B");
        assert_eq!(grade_for_score(65), "B");
        assert_eq!(grade_for_score(64), "C");
        assert_eq!(grade_for_score(50), "C");
        assert_eq!(grade_for_score(49), "D");
        assert_eq!(grade_for_score(0), "D");
    }

    #[test]
    fn weighted_score_uses_pass_half_warn_and_zero_fail() {
        let make = |id: &str, status: &str, weight: u32| StealthAuditItem {
            id: id.to_string(),
            category: String::new(),
            title: String::new(),
            status: status.to_string(),
            current_value: String::new(),
            expected_value: String::new(),
            remediation: String::new(),
            weight,
        };

        let all_pass = vec![make("a", "pass", 60), make("b", "pass", 40)];
        assert_eq!(compute_score(&all_pass), 100);

        let all_warn = vec![make("a", "warn", 60), make("b", "warn", 40)];
        assert_eq!(compute_score(&all_warn), 50);

        let mixed = vec![
            make("a", "pass", 60),
            make("b", "warn", 20),
            make("c", "fail", 20),
        ];
        assert_eq!(compute_score(&mixed), 70);

        assert_eq!(compute_score(&[]), 0);
    }

    #[test]
    fn worst_selects_the_more_severe_status() {
        assert_eq!(worst("pass", "warn"), "warn");
        assert_eq!(worst("warn", "pass"), "warn");
        assert_eq!(worst("warn", "fail"), "fail");
        assert_eq!(worst("fail", "warn"), "fail");
        assert_eq!(worst("pass", "pass"), "pass");
    }
}
