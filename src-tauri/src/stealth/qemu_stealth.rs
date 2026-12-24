//! QEMU 启动参数构建：在启动 Android 实例时注入反检测伪装参数。
//!
//! 输出的参数列表始终以「成对 token」形式给出（例如 `-accel` + 值），
//! 便于直接传给 `std::process::Command`，也可由 [`format_command_preview`]
//! 拼成用于界面展示的命令行字符串。

use crate::models::{AndroidInstance, GpuBackend, StealthConfig};

/// 镜像路径为空时在参数/预览中使用的占位符。
pub const ANDROID_IMAGE_PLACEHOLDER: &str = "<ANDROID_IMAGE_PATH>";

/// 未指定 qemu 可执行文件时的默认名称。
const DEFAULT_QEMU_BIN: &str = "qemu-system-x86_64";

/// 隐藏 Hypervisor CPUID 时使用的 CPU 特性串。
const CPU_HIDE_HYPERVISOR: &str = "max,-hypervisor,kvm=off,hv_vendor_id=GenuineIntel";
/// 不隐藏 Hypervisor CPUID 时的 CPU 特性串。
const CPU_VISIBLE_HYPERVISOR: &str = "max";

fn push_pair(args: &mut Vec<String>, flag: &str, value: &str) {
    args.push(flag.to_string());
    args.push(value.to_string());
}

/// 构建完整的 QEMU 启动参数（不含 qemu 可执行文件本身）。
///
/// 参数顺序：加速器 → 机型/CPU → 内存/SMP → 显示/GPU → 磁盘 → 网络/ADB →
/// SMBIOS → 设备伪装。
pub fn build_qemu_args(instance: &AndroidInstance, use_whpx: bool) -> Vec<String> {
    let stealth = &instance.stealth;
    let mut args: Vec<String> = Vec::with_capacity(48);

    // ---- 1. 硬件加速：WHPX 或 TCG 多线程 -----------------------------------
    push_pair(
        &mut args,
        "-accel",
        if use_whpx {
            "whpx,kernel-irqchip=off"
        } else {
            "tcg,thread=multi"
        },
    );

    // ---- 2. 机型与 CPU：隐藏 Hypervisor CPUID 位 ---------------------------
    push_pair(&mut args, "-machine", "q35");
    push_pair(
        &mut args,
        "-cpu",
        if stealth.hide_hypervisor_cpuid {
            CPU_HIDE_HYPERVISOR
        } else {
            CPU_VISIBLE_HYPERVISOR
        },
    );

    // ---- 3. 内存与 vCPU -----------------------------------------------------
    push_pair(&mut args, "-m", &instance.memory_mb.to_string());
    push_pair(&mut args, "-smp", &instance.cpu_cores.to_string());

    // ---- 4. 显示 / GPU 后端映射 --------------------------------------------
    let width = instance.width.max(1);
    let height = instance.height.max(1);
    match instance.gpu_backend {
        // ANGLE：通过 SDL 的 OpenGL 上下文提供硬件加速，来宾侧走 virgl + ANGLE 转译层
        GpuBackend::Angle => {
            push_pair(&mut args, "-display", "sdl,gl=on");
            push_pair(
                &mut args,
                "-device",
                &format!("virtio-vga-gl,xres={width},yres={height}"),
            );
        }
        // Vulkan：virgl 之上启用 Venus（Vulkan over virtio-gpu）
        GpuBackend::Vulkan => {
            push_pair(&mut args, "-display", "sdl,gl=on");
            push_pair(
                &mut args,
                "-device",
                &format!("virtio-vga-gl,venus=true,xres={width},yres={height}"),
            );
        }
        // 原生 OpenGL：virgl（virtio-gpu-gl）直通
        GpuBackend::Opengl => {
            push_pair(&mut args, "-display", "sdl,gl=on");
            push_pair(
                &mut args,
                "-device",
                &format!("virtio-vga-gl,xres={width},yres={height}"),
            );
        }
        // SwiftShader：宿主机不启用 GL，由来宾侧软件光栅化（SwiftShader）完成渲染
        GpuBackend::Swiftshader => {
            push_pair(&mut args, "-display", "sdl,gl=off");
            push_pair(
                &mut args,
                "-device",
                &format!("virtio-vga,xres={width},yres={height}"),
            );
        }
    }

    // ---- 5. 磁盘 / 镜像文件 ------------------------------------------------
    let image_path = instance.image_path.trim();
    if image_path.is_empty() {
        push_pair(
            &mut args,
            "-drive",
            &format!("file={ANDROID_IMAGE_PLACEHOLDER},if=virtio,format=qcow2"),
        );
    } else if image_path.to_ascii_lowercase().ends_with(".iso") {
        // ISO 镜像以光驱方式挂载并从光驱引导
        push_pair(&mut args, "-cdrom", image_path);
        push_pair(&mut args, "-boot", "d");
    } else {
        push_pair(
            &mut args,
            "-drive",
            &format!("file={image_path},if=virtio,format=qcow2"),
        );
    }

    // ---- 6. 用户态网络 + ADB 端口转发 --------------------------------------
    push_pair(
        &mut args,
        "-netdev",
        &format!(
            "user,id=net0,hostfwd=tcp:127.0.0.1:{}-:5555",
            instance.adb_port
        ),
    );
    let mac = stealth.mac_address.trim();
    let net_device = if mac.is_empty() {
        "virtio-net-pci,netdev=net0".to_string()
    } else {
        format!("virtio-net-pci,netdev=net0,mac={mac}")
    };
    push_pair(&mut args, "-device", &net_device);

    // ---- 7. SMBIOS / DMI 注入（type 0/1/2/3） ------------------------------
    if stealth.inject_smbios {
        let vendor = smbios_value(&stealth.bios_vendor);
        let version = smbios_value(&stealth.bios_version);
        let manufacturer = smbios_value(&stealth.manufacturer);
        let product = smbios_value(&stealth.model);
        let serial = smbios_value(&stealth.serial_number);
        let uuid = deterministic_smbios_uuid(stealth);

        push_pair(
            &mut args,
            "-smbios",
            &format!("type=0,vendor={vendor},version={version}"),
        );
        push_pair(
            &mut args,
            "-smbios",
            &format!(
                "type=1,manufacturer={manufacturer},product={product},serial={serial},uuid={uuid}"
            ),
        );
        push_pair(
            &mut args,
            "-smbios",
            &format!("type=2,manufacturer={manufacturer},product={product}"),
        );
        push_pair(
            &mut args,
            "-smbios",
            &format!("type=3,manufacturer={manufacturer}"),
        );
    }

    // ---- 8. 设备伪装：避免暴露 QEMU 默认的 USB/音频设备品牌串 --------------
    if stealth.mask_qemu_devices {
        // 输入：virtio input 设备，来宾侧显示为通用 Virtio 输入设备，
        // 避免出现 "QEMU USB Tablet" / "QEMU USB Keyboard" 这类 USB 描述符。
        push_pair(&mut args, "-device", "virtio-tablet-pci,id=tablet0");
        push_pair(&mut args, "-device", "virtio-keyboard-pci,id=keyboard0");
        // 音频：Intel HDA 控制器 + SDL 后端，避免 "QEMU Audio" / "QEMU HDA"。
        push_pair(&mut args, "-audiodev", "sdl,id=audio0");
        push_pair(&mut args, "-device", "intel-hda,id=hda0");
        push_pair(
            &mut args,
            "-device",
            "hda-duplex,bus=hda0.0,audiodev=audio0",
        );
    } else {
        // 未开启伪装时沿用 QEMU 通用 USB 平板，便于调试输入。
        push_pair(&mut args, "-device", "usb-tablet,id=tablet0");
    }

    args
}

/// 把 QEMU 参数拼成可直接阅读/复制的命令行预览。
///
/// * `qemu_bin` 为空时回退为 `qemu-system-x86_64`。
/// * 含空白或 cmd.exe 特殊字符的 token 会被双引号包裹；其余保持原样，
///   保证带占位符（如 `<ANDROID_IMAGE_PATH>`）的预览依然可读。
pub fn format_command_preview(
    qemu_bin: &str,
    instance: &AndroidInstance,
    use_whpx: bool,
) -> String {
    let bin = qemu_bin.trim();
    let bin = if bin.is_empty() {
        DEFAULT_QEMU_BIN
    } else {
        bin
    };

    let mut parts: Vec<String> = Vec::with_capacity(1 + 48);
    parts.push(quote_preview_token(bin));
    for arg in build_qemu_args(instance, use_whpx) {
        parts.push(quote_preview_token(&arg));
    }
    parts.join(" ")
}

/// 预览用的 token 引用：仅在必要时加双引号（空串、空白、cmd 元字符）。
fn quote_preview_token(token: &str) -> String {
    let needs_quotes = token.is_empty()
        || token.chars().any(|c| {
            c.is_whitespace()
                || matches!(
                    c,
                    '"' | '\'' | '&' | '|' | '<' | '>' | '(' | ')' | ';' | '^' | '%'
                )
        });
    if needs_quotes {
        format!("\"{}\"", token.replace('"', "\\\""))
    } else {
        token.to_string()
    }
}

/// 清洗 SMBIOS 字段值：QEMU 的 `-smbios` 以逗号分隔键值对，字段值中不能出现逗号。
fn smbios_value(raw: &str) -> String {
    raw.trim()
        .chars()
        .map(|c| match c {
            ',' | '\n' | '\r' => ' ',
            other => other,
        })
        .collect()
}

/// 依据设备指纹生成稳定的 SMBIOS type 1 UUID（同一配置每次生成结果一致）。
///
/// 算法为 FNV-1a 128-bit（正反两遍混合提高雪崩效应），并把版本位/变体位
/// 置为 RFC 4122 的 v4 形态，确保 QEMU 能将其解析为合法 UUID。
fn deterministic_smbios_uuid(stealth: &StealthConfig) -> String {
    const FNV_OFFSET_BASIS: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const FNV_PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;

    let seed = format!(
        "{}|{}|{}|{}|{}|{}|{}",
        stealth.manufacturer,
        stealth.brand,
        stealth.model,
        stealth.device,
        stealth.serial_number,
        stealth.bios_vendor,
        stealth.bios_version
    );

    let mut hash = FNV_OFFSET_BASIS;
    for b in seed.as_bytes() {
        hash ^= u128::from(*b);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    for b in seed.as_bytes().iter().rev() {
        hash ^= u128::from(*b);
        hash = hash.wrapping_mul(FNV_PRIME);
    }

    let mut bytes = hash.to_be_bytes();
    // RFC 4122：版本 4（随机 UUID 形态），变体 10xx
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    let hex: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EngineBackend, InstanceStatus};
    use crate::stealth::profiles::generate_stealth_config;

    /// 构造一个测试用实例：Pixel 8 Pro + 1080x2400 + 4096MB / 4 核 + ANGLE。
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
            image_path: "D:/images/android-14-x86_64.qcow2".to_string(),
            adb_port: 5555,
            stealth: generate_stealth_config("pixel_8_pro"),
            pid: None,
            last_started_at: None,
        }
    }

    /// 取某个 flag 后面的第一个值。
    fn value_after<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
        args.iter()
            .position(|a| a == flag)
            .and_then(|i| args.get(i + 1))
            .map(|s| s.as_str())
    }

    /// 取某个 flag 后面出现的所有值（用于 `-device` / `-smbios` 这类可重复参数）。
    fn values_after<'a>(args: &'a [String], flag: &str) -> Vec<&'a str> {
        args.windows(2)
            .filter(|w| w[0] == flag)
            .map(|w| w[1].as_str())
            .collect()
    }

    #[test]
    fn whpx_acceleration_is_selected() {
        let args = build_qemu_args(&test_instance(), true);
        assert_eq!(value_after(&args, "-accel"), Some("whpx,kernel-irqchip=off"));
        assert!(!args.iter().any(|a| a.contains("tcg")));
    }

    #[test]
    fn tcg_acceleration_is_selected_when_whpx_disabled() {
        let args = build_qemu_args(&test_instance(), false);
        assert_eq!(value_after(&args, "-accel"), Some("tcg,thread=multi"));
        assert!(!args.iter().any(|a| a.contains("whpx")));
    }

    #[test]
    fn machine_and_cpu_hide_hypervisor() {
        let args = build_qemu_args(&test_instance(), true);
        assert_eq!(value_after(&args, "-machine"), Some("q35"));

        let cpu = value_after(&args, "-cpu").expect("必须包含 -cpu");
        assert_eq!(cpu, "max,-hypervisor,kvm=off,hv_vendor_id=GenuineIntel");
        assert!(cpu.contains("-hypervisor"));
        assert!(cpu.contains("hv_vendor_id=GenuineIntel"));
        assert!(!cpu.contains("+hypervisor"));
    }

    #[test]
    fn cpu_is_plain_max_when_cpuid_hiding_disabled() {
        let mut inst = test_instance();
        inst.stealth.hide_hypervisor_cpuid = false;
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-cpu"), Some("max"));
        assert!(!args.iter().any(|a| a.contains("-hypervisor")));
    }

    #[test]
    fn memory_and_smp_follow_instance() {
        let mut inst = test_instance();
        inst.memory_mb = 8192;
        inst.cpu_cores = 8;
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-m"), Some("8192"));
        assert_eq!(value_after(&args, "-smp"), Some("8"));

        // 默认实例为 4096 MB / 4 核
        let args = build_qemu_args(&test_instance(), true);
        assert_eq!(value_after(&args, "-m"), Some("4096"));
        assert_eq!(value_after(&args, "-smp"), Some("4"));
    }

    #[test]
    fn gpu_backends_map_to_expected_display_stack() {
        // ANGLE
        let mut inst = test_instance();
        inst.gpu_backend = GpuBackend::Angle;
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-display"), Some("sdl,gl=on"));
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-vga-gl,xres=1080,yres=2400"));

        // Vulkan → Venus
        inst.gpu_backend = GpuBackend::Vulkan;
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-display"), Some("sdl,gl=on"));
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-vga-gl,venus=true,xres=1080,yres=2400"));

        // OpenGL → virgl
        inst.gpu_backend = GpuBackend::Opengl;
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-display"), Some("sdl,gl=on"));
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-vga-gl,xres=1080,yres=2400"));

        // SwiftShader → 软件渲染，宿主机不启用 GL
        inst.gpu_backend = GpuBackend::Swiftshader;
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-display"), Some("sdl,gl=off"));
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-vga,xres=1080,yres=2400"));
        assert!(!args.iter().any(|a| a.contains("gl=on")));
        assert!(!args.iter().any(|a| a.contains("virtio-vga-gl")));

        // 分辨率跟随实例
        inst.gpu_backend = GpuBackend::Angle;
        inst.width = 1440;
        inst.height = 3200;
        let args = build_qemu_args(&inst, true);
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-vga-gl,xres=1440,yres=3200"));
    }

    #[test]
    fn qcow2_image_uses_virtio_drive() {
        let inst = test_instance();
        let args = build_qemu_args(&inst, true);
        assert_eq!(
            value_after(&args, "-drive"),
            Some("file=D:/images/android-14-x86_64.qcow2,if=virtio,format=qcow2")
        );
        assert!(!args.iter().any(|a| a == "-cdrom"));
        assert!(!args.iter().any(|a| a.contains(ANDROID_IMAGE_PLACEHOLDER)));
    }

    #[test]
    fn iso_image_uses_cdrom() {
        let mut inst = test_instance();
        inst.image_path = "D:/images/android-14-x86_64.iso".to_string();
        let args = build_qemu_args(&inst, true);
        assert_eq!(
            value_after(&args, "-cdrom"),
            Some("D:/images/android-14-x86_64.iso")
        );
        assert_eq!(value_after(&args, "-boot"), Some("d"));
        assert!(!args.iter().any(|a| a == "-drive"));

        // 扩展名大小写不敏感
        inst.image_path = "D:/images/ANDROID.ISO".to_string();
        let args = build_qemu_args(&inst, true);
        assert_eq!(value_after(&args, "-cdrom"), Some("D:/images/ANDROID.ISO"));
    }

    #[test]
    fn empty_image_path_uses_placeholder() {
        let mut inst = test_instance();
        inst.image_path = String::new();
        let args = build_qemu_args(&inst, true);
        let drive = value_after(&args, "-drive").expect("必须包含默认 -drive");
        assert_eq!(drive, "file=<ANDROID_IMAGE_PATH>,if=virtio,format=qcow2");
        let preview = format_command_preview("qemu-system-x86_64", &inst, true);
        assert!(preview.contains("<ANDROID_IMAGE_PATH>"));

        // 纯空白同样视为空
        inst.image_path = "   ".to_string();
        let args = build_qemu_args(&inst, true);
        assert_eq!(
            value_after(&args, "-drive"),
            Some("file=<ANDROID_IMAGE_PATH>,if=virtio,format=qcow2")
        );
    }

    #[test]
    fn network_forwards_adb_port_with_stealth_mac() {
        let mut inst = test_instance();
        inst.adb_port = 5561;
        inst.stealth.mac_address = "3C:28:6D:AA:BB:CC".to_string();
        let args = build_qemu_args(&inst, true);

        assert_eq!(
            value_after(&args, "-netdev"),
            Some("user,id=net0,hostfwd=tcp:127.0.0.1:5561-:5555")
        );
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-net-pci,netdev=net0,mac=3C:28:6D:AA:BB:CC"));
    }

    #[test]
    fn network_device_omits_mac_when_empty() {
        let mut inst = test_instance();
        inst.stealth.mac_address = "  ".to_string();
        let args = build_qemu_args(&inst, true);
        assert!(values_after(&args, "-device")
            .iter()
            .any(|d| *d == "virtio-net-pci,netdev=net0"));
        assert!(!args.iter().any(|a| a.contains("mac=")));
    }

    #[test]
    fn smbios_is_injected_with_profile_values() {
        let mut inst = test_instance();
        inst.stealth.manufacturer = "Google".to_string();
        inst.stealth.model = "Pixel 8 Pro".to_string();
        inst.stealth.serial_number = "2A211FDH3000ABC".to_string();
        inst.stealth.bios_vendor = "Google".to_string();
        inst.stealth.bios_version = "14/AP2A.240805.005".to_string();
        inst.stealth.inject_smbios = true;

        let args = build_qemu_args(&inst, true);
        let smbios = values_after(&args, "-smbios");
        assert_eq!(smbios.len(), 4, "应注入 type 0/1/2/3 共 4 条 SMBIOS 记录");

        assert_eq!(
            smbios[0],
            "type=0,vendor=Google,version=14/AP2A.240805.005"
        );
        assert!(smbios[1].starts_with(
            "type=1,manufacturer=Google,product=Pixel 8 Pro,serial=2A211FDH3000ABC,uuid="
        ));
        assert_eq!(smbios[2], "type=2,manufacturer=Google,product=Pixel 8 Pro");
        assert_eq!(smbios[3], "type=3,manufacturer=Google");

        // UUID 必须是合法形态（8-4-4-4-12 十六进制，版本 4、变体 8/9/a/b）
        let uuid = smbios[1].rsplit("uuid=").next().unwrap();
        assert_eq!(uuid.len(), 36);
        let parts: Vec<&str> = uuid.split('-').collect();
        assert_eq!(
            parts.iter().map(|p| p.len()).collect::<Vec<_>>(),
            vec![8, 4, 4, 4, 12]
        );
        assert!(uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
        assert!(uuid.chars().all(|c| !c.is_ascii_uppercase()));
        assert_eq!(&uuid[14..15], "4", "UUID 版本位应为 4");
        assert!(
            matches!(&uuid[19..20], "8" | "9" | "a" | "b"),
            "UUID 变体位错误"
        );

        // 相同配置 → UUID 稳定；修改序列号 → UUID 变化
        let args2 = build_qemu_args(&inst, true);
        assert_eq!(values_after(&args2, "-smbios"), smbios);
        inst.stealth.serial_number = "2A211FDH3000ABD".to_string();
        let args3 = build_qemu_args(&inst, true);
        let smbios3 = values_after(&args3, "-smbios");
        assert_ne!(smbios3[1], smbios[1]);
    }

    #[test]
    fn smbios_is_omitted_when_disabled() {
        let mut inst = test_instance();
        inst.stealth.inject_smbios = false;
        let args = build_qemu_args(&inst, true);
        assert!(!args.iter().any(|a| a == "-smbios"));
        assert!(!args.iter().any(|a| a.starts_with("type=")));
    }

    #[test]
    fn smbios_values_strip_commas_to_keep_command_valid() {
        let mut inst = test_instance();
        inst.stealth.model = "Pixel, 8 Pro".to_string();
        let args = build_qemu_args(&inst, true);
        let smbios = values_after(&args, "-smbios");
        assert!(smbios[1].contains("product=Pixel  8 Pro"));
        // 每条 SMBIOS 记录的键值对数量保持稳定
        for entry in &smbios {
            assert!(entry.starts_with("type="));
        }
    }

    #[test]
    fn device_masking_enabled_avoids_qemu_branding() {
        let mut inst = test_instance();
        inst.stealth.mask_qemu_devices = true;
        let args = build_qemu_args(&inst, true);
        let devices = values_after(&args, "-device");

        // 输入与音频设备使用非 QEMU 品牌的替代设备
        assert!(devices.iter().any(|d| d.starts_with("virtio-tablet-pci")));
        assert!(devices.iter().any(|d| d.starts_with("virtio-keyboard-pci")));
        assert!(devices.iter().any(|d| d.starts_with("intel-hda")));
        assert!(devices.iter().any(|d| d.starts_with("hda-duplex")));
        assert_eq!(value_after(&args, "-audiodev"), Some("sdl,id=audio0"));

        // 不得出现 QEMU 默认的 USB 平板/键盘等品牌串
        let joined = args.join(" ").to_ascii_lowercase();
        assert!(!joined.contains("usb-tablet"));
        assert!(!joined.contains("usb-kbd"));
        assert!(!joined.contains("qemu usb"));
        assert!(!joined.contains("qemu audio"));
    }

    #[test]
    fn device_masking_disabled_uses_default_input_only() {
        let mut inst = test_instance();
        inst.stealth.mask_qemu_devices = false;
        let args = build_qemu_args(&inst, true);
        let devices = values_after(&args, "-device");

        assert!(devices.iter().any(|d| d.starts_with("usb-tablet")));
        assert!(!devices.iter().any(|d| d.starts_with("virtio-tablet")));
        assert!(!devices.iter().any(|d| d.starts_with("intel-hda")));
        assert!(!args.iter().any(|a| a == "-audiodev"));
    }

    #[test]
    fn args_are_balanced_flag_value_pairs() {
        let args = build_qemu_args(&test_instance(), true);
        assert_eq!(args.len() % 2, 0, "参数必须成对出现");
        assert!(args.iter().step_by(2).all(|a| a.starts_with('-')));
        assert!(args.iter().skip(1).step_by(2).all(|a| !a.is_empty()));
    }

    #[test]
    fn command_preview_joins_and_quotes_tokens() {
        let inst = test_instance();

        // 无空格的二进制名：保持原样
        let preview = format_command_preview("qemu-system-x86_64", &inst, true);
        assert!(preview.starts_with("qemu-system-x86_64 -accel whpx,kernel-irqchip=off"));
        assert!(preview.contains("-machine q35"));
        assert!(preview.contains("-netdev user,id=net0,hostfwd=tcp:127.0.0.1:5555-:5555"));
        assert!(preview
            .contains("-drive file=D:/images/android-14-x86_64.qcow2,if=virtio,format=qcow2"));
        assert!(!preview.contains("\"qemu-system-x86_64\""));
        assert!(preview.contains("\"type=1,manufacturer=Google,product=Pixel 8 Pro,"));

        // 含空格的路径：双引号包裹
        let preview = format_command_preview(
            "C:\\Program Files\\qemu\\qemu-system-x86_64.exe",
            &inst,
            false,
        );
        assert!(preview.starts_with(
            "\"C:\\Program Files\\qemu\\qemu-system-x86_64.exe\" -accel tcg,thread=multi"
        ));
        assert!(preview.contains("-accel tcg,thread=multi"));
        assert!(!preview.contains("whpx"));

        // 空二进制名回退默认值
        let preview = format_command_preview("   ", &inst, true);
        assert!(preview.starts_with("qemu-system-x86_64 "));
    }

    #[test]
    fn command_preview_uses_placeholder_for_empty_image() {
        let mut inst = test_instance();
        inst.image_path = String::new();
        let preview = format_command_preview("qemu-system-x86_64", &inst, true);
        assert!(preview.contains("file=<ANDROID_IMAGE_PATH>,if=virtio,format=qcow2"));
        // 占位符被双引号包裹，避免 cmd 将 < > 解释为重定向
        assert!(preview.contains("\"file=<ANDROID_IMAGE_PATH>,if=virtio,format=qcow2\""));
    }
}
