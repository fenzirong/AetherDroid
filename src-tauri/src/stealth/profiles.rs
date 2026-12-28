//! 预设真实机型指纹模板与硬件标识符生成器。
//!
//! 所有标识符（IMEI / MAC / 序列号 / Android ID）均在本地使用操作系统熵源
//! 随机生成，不依赖网络服务，也不会复用真实设备的标识符。

use rand::Rng;

use crate::models::{DeviceProfileTemplate, StealthConfig};

/// 未识别的 profile id 回退到的模板 id。
const FALLBACK_PROFILE_ID: &str = "pixel_8_pro";

/// 序列号字符集：去掉容易混淆的 `I` / `O`，不含小写字母。
const SERIAL_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";

/// 序列号中不允许出现的占位符/模拟器特征串（小写比较）。
const SERIAL_PLACEHOLDER_MARKERS: &[&str] = &[
    "unknown",
    "emulator",
    "generic",
    "default",
    "0123456789abcdef",
    "00000000",
];

/// 内部构造宏，避免八个模板字面量中重复的字段名。
macro_rules! template {
    (
        id: $id:expr, display_name: $display_name:expr, android_version: $android_version:expr,
        manufacturer: $manufacturer:expr, brand: $brand:expr, model: $model:expr,
        device: $device:expr, board: $board:expr, fingerprint: $fingerprint:expr,
        bios_vendor: $bios_vendor:expr, bios_version: $bios_version:expr,
        tac_prefix: $tac_prefix:expr, oui_prefix: $oui_prefix:expr
    ) => {
        DeviceProfileTemplate {
            id: $id.to_string(),
            display_name: $display_name.to_string(),
            android_version: $android_version.to_string(),
            manufacturer: $manufacturer.to_string(),
            brand: $brand.to_string(),
            model: $model.to_string(),
            device: $device.to_string(),
            board: $board.to_string(),
            fingerprint: $fingerprint.to_string(),
            bios_vendor: $bios_vendor.to_string(),
            bios_version: $bios_version.to_string(),
            tac_prefix: $tac_prefix.to_string(),
            oui_prefix: $oui_prefix.to_string(),
        }
    };
}

/// 返回内置的全部旗舰机型指纹模板。
///
/// 每次调用都会返回一份全新的 `Vec`，调用方可以安全地修改返回值。
pub fn list_templates() -> Vec<DeviceProfileTemplate> {
    vec![
        template! {
            id: "pixel_8_pro",
            display_name: "Google Pixel 8 Pro",
            android_version: "Android 14",
            manufacturer: "Google",
            brand: "google",
            model: "Pixel 8 Pro",
            device: "husky",
            board: "husky",
            fingerprint: "google/husky/husky:14/AP2A.240805.005/12025142:user/release-keys",
            bios_vendor: "Google",
            bios_version: "14/AP2A.240805.005",
            tac_prefix: "35194438",
            oui_prefix: "3C:28:6D"
        },
        template! {
            id: "galaxy_s24_ultra",
            display_name: "Samsung Galaxy S24 Ultra",
            android_version: "Android 14",
            manufacturer: "Samsung",
            brand: "samsung",
            model: "SM-S928B",
            device: "e3q",
            board: "e3q",
            fingerprint: "samsung/e3qxxx/e3q:14/UP1A.231005.007/S928BXXU1AXBA:user/release-keys",
            bios_vendor: "Samsung",
            bios_version: "14/UP1A.231005.007",
            tac_prefix: "35362737",
            oui_prefix: "5C:0A:5B"
        },
        template! {
            id: "xiaomi_14_pro",
            display_name: "Xiaomi 14 Pro",
            android_version: "Android 14",
            manufacturer: "Xiaomi",
            brand: "Xiaomi",
            model: "23116PN5BC",
            device: "shennong",
            board: "pineapple",
            fingerprint: "Xiaomi/shennong/shennong:14/UKQ1.230804.001/OS1.0.6.0.UNBCNXM:user/release-keys",
            bios_vendor: "Xiaomi",
            bios_version: "14/UKQ1.230804.001",
            tac_prefix: "86671604",
            oui_prefix: "64:CC:2E"
        },
        template! {
            id: "oneplus_12",
            display_name: "OnePlus 12",
            android_version: "Android 14",
            manufacturer: "OnePlus",
            brand: "OnePlus",
            model: "CPH2581",
            device: "OP5A3F",
            board: "pineapple",
            fingerprint: "OnePlus/CPH2581/OP5A3F:14/UKQ1.231003.002/1714625460000:user/release-keys",
            bios_vendor: "OnePlus",
            bios_version: "14/UKQ1.231003.002",
            tac_prefix: "86562304",
            oui_prefix: "94:65:2D"
        },
        template! {
            id: "rog_phone_8",
            display_name: "ASUS ROG Phone 8",
            android_version: "Android 14",
            manufacturer: "asus",
            brand: "asus",
            model: "AI2401",
            device: "ASUS_AI2401",
            board: "pineapple",
            fingerprint: "asus/WW_AI2401/ASUS_AI2401:14/UKQ1.231003.002/38.2610.2610.147:user/release-keys",
            bios_vendor: "ASUS",
            bios_version: "14/UKQ1.231003.002",
            tac_prefix: "35256007",
            oui_prefix: "2C:FD:A1"
        },
        template! {
            id: "pixel_9_pro",
            display_name: "Google Pixel 9 Pro",
            android_version: "Android 15",
            manufacturer: "Google",
            brand: "google",
            model: "Pixel 9 Pro",
            device: "caiman",
            board: "caiman",
            fingerprint: "google/caiman/caiman:15/AP3A.241105.007/12072557:user/release-keys",
            bios_vendor: "Google",
            bios_version: "15/AP3A.241105.007",
            tac_prefix: "35884009",
            oui_prefix: "3C:28:6D"
        },
        template! {
            id: "vivo_x100_ultra",
            display_name: "vivo X100 Ultra",
            android_version: "Android 14",
            manufacturer: "vivo",
            brand: "vivo",
            model: "V2366GA",
            device: "PD2366",
            board: "pineapple",
            fingerprint: "vivo/V2366GA/PD2366:14/UP1A.231005.007/compiler260313233035:user/release-keys",
            bios_vendor: "vivo",
            bios_version: "14/UP1A.231005.007",
            tac_prefix: "86408906",
            oui_prefix: "F0:5C:77"
        },
        template! {
            id: "honor_magic6_pro",
            display_name: "HONOR Magic6 Pro",
            android_version: "Android 14",
            manufacturer: "HONOR",
            brand: "HONOR",
            model: "BVL-AN16",
            device: "HNBVL",
            board: "pineapple",
            fingerprint: "HONOR/BVL-AN16/HNBVL:14/HONORBVL-AN16/8.0.0.156:user/release-keys",
            bios_vendor: "HONOR",
            bios_version: "14/HONORBVL-AN16",
            tac_prefix: "86421606",
            oui_prefix: "C0:84:7A"
        },
    ]
}

/// 按 id 查找模板（忽略首尾空白与大小写）。
pub fn find_template(profile_id: &str) -> Option<DeviceProfileTemplate> {
    let key = profile_id.trim().to_ascii_lowercase();
    if key.is_empty() {
        return None;
    }
    list_templates().into_iter().find(|t| t.id == key)
}

/// 回退模板：`pixel_8_pro`；若内置列表被意外清空则取第一项。
fn fallback_template() -> DeviceProfileTemplate {
    find_template(FALLBACK_PROFILE_ID)
        .or_else(|| list_templates().into_iter().next())
        .expect("profiles::list_templates() 必须至少包含一个内置模板")
}

/// 计算 14 位 IMEI 载荷的 Luhn 校验位。
///
/// 按 IMEI 规范：对 15 位号码从右向左数，偶数位（即 14 位载荷中下标为奇数的
/// 数字，从左数第 2、4、…、14 位）加倍，若加倍后大于 9 则减 9，最后取补数。
fn luhn_check_digit(payload14: &[u8]) -> u8 {
    let mut sum: u32 = 0;
    for (idx, &digit) in payload14.iter().enumerate() {
        let d = u32::from(digit);
        let mut v = if idx % 2 == 1 { d * 2 } else { d };
        if v > 9 {
            v -= 9;
        }
        sum += v;
    }
    ((10 - (sum % 10)) % 10) as u8
}

/// 生成一个 15 位、通过 Luhn 校验的 IMEI。
///
/// * `tac_prefix`：8 位 TAC 前缀（也接受更长/更短的数字串，仅保留前 14 位数字）。
/// * 若前缀不足 14 位，剩余位用随机数字补齐；前缀为空时整段随机生成（首位非零）。
pub fn generate_luhn_imei(tac_prefix: &str) -> String {
    let mut rng = rand::thread_rng();
    generate_luhn_imei_with_rng(tac_prefix, &mut rng)
}

fn generate_luhn_imei_with_rng<R: Rng + ?Sized>(tac_prefix: &str, rng: &mut R) -> String {
    let digits: Vec<u8> = tac_prefix
        .bytes()
        .filter(|b| b.is_ascii_digit())
        .map(|b| b - b'0')
        .take(14)
        .collect();

    let mut payload: Vec<u8> = digits;
    if payload.is_empty() {
        // 没有任何有效前缀时，首位取 1..=9，避免生成前导零的 IMEI
        payload.push(rng.gen_range(1..=9));
    }
    while payload.len() < 14 {
        payload.push(rng.gen_range(0..=9));
    }

    let check = luhn_check_digit(&payload);
    let mut imei = String::with_capacity(15);
    for d in payload {
        imei.push((b'0' + d) as char);
    }
    imei.push((b'0' + check) as char);
    imei
}

/// 校验一个仅由数字组成的字符串是否满足 Luhn 校验（非数字字符直接判为无效）。
pub fn is_valid_luhn(number: &str) -> bool {
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let digits: Vec<u8> = number.bytes().map(|b| b - b'0').collect();
    let len = digits.len();
    let mut sum: u32 = 0;
    for (idx, &digit) in digits.iter().enumerate() {
        // 从右往左数，第 2、4、… 位加倍（对 15 位 IMEI 即从左数第 2、4、…、14 位）
        let from_right = len - 1 - idx;
        let mut v = u32::from(digit);
        if from_right % 2 == 1 {
            v *= 2;
            if v > 9 {
                v -= 9;
            }
        }
        sum += v;
    }
    sum % 10 == 0
}

/// 生成一个单播（unicast）MAC 地址，格式为 `XX:XX:XX:XX:XX:XX`。
///
/// * `oui_prefix`：厂商 OUI（如 `"3C:28:6D"`、`"3C-28-6D"` 或 `"3C286D"`）。
/// * 若前缀不足 3 字节，则生成随机本地管理单播地址（首字节置本地管理位、清组播位）。
/// * 无论前缀如何，首字节的组播位（I/G bit）都会被清零，保证结果是单播地址。
pub fn generate_mac_address(oui_prefix: &str) -> String {
    let mut rng = rand::thread_rng();
    generate_mac_address_with_rng(oui_prefix, &mut rng)
}

fn generate_mac_address_with_rng<R: Rng + ?Sized>(oui_prefix: &str, rng: &mut R) -> String {
    let hex: Vec<u8> = oui_prefix
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .filter_map(|c| c.to_digit(16).map(|d| d as u8))
        .collect();

    let mut octets: Vec<u8> = Vec::with_capacity(6);
    if hex.len() >= 6 {
        for chunk in hex[..6].chunks(2) {
            octets.push((chunk[0] << 4) | chunk[1]);
        }
        // 清除组播位，确保是单播 MAC
        octets[0] &= 0xFE;
    } else {
        // 没有可用的 OUI：生成随机本地管理单播地址
        let first = (rng.gen::<u8>() & 0xFE) | 0x02;
        octets.push(first);
    }
    while octets.len() < 6 {
        octets.push(rng.gen::<u8>());
    }

    octets
        .iter()
        .map(|b| format!("{:02X}", b))
        .collect::<Vec<String>>()
        .join(":")
}

/// 生成随机字母数字串（大写，去掉易混淆字符）。
fn random_alnum<R: Rng + ?Sized>(rng: &mut R, len: usize) -> String {
    let mut out = String::with_capacity(len);
    for _ in 0..len {
        let idx = rng.gen_range(0..SERIAL_ALPHABET.len());
        out.push(SERIAL_ALPHABET[idx] as char);
    }
    out
}

/// 按机型生成格式逼真的序列号（长度/前缀接近对应厂商的真实序列号）。
fn generate_serial(template: &DeviceProfileTemplate, rng: &mut impl Rng) -> String {
    match template.id.as_str() {
        // Samsung：R + 10 位字母数字
        "galaxy_s24_ultra" => format!("R{}", random_alnum(rng, 10)),
        // ASUS：14 位字母数字，首位为数字
        "rog_phone_8" => {
            let first = rng.gen_range(1..=9);
            format!("{}{}", first, random_alnum(rng, 13))
        }
        // Google Pixel：14 位字母数字
        "pixel_8_pro" | "pixel_9_pro" => format!("2A{}", random_alnum(rng, 12)),
        // Xiaomi / OnePlus：12 位字母数字
        "xiaomi_14_pro" | "oneplus_12" => random_alnum(rng, 12),
        _ => random_alnum(rng, 13),
    }
}

/// 生成 16 位小写十六进制 Android ID。
fn generate_android_id_with_rng<R: Rng + ?Sized>(rng: &mut R) -> String {
    let mut value: u64 = rng.gen();
    if value == 0 {
        value = 1;
    }
    format!("{:016x}", value)
}

/// 针对指定模板生成一份默认开启全部隐匿开关的 `StealthConfig`。
///
/// 若 `profile_id` 无法识别，回退到 `pixel_8_pro` 模板。
pub fn generate_stealth_config(profile_id: &str) -> StealthConfig {
    let template = find_template(profile_id).unwrap_or_else(fallback_template);
    let mut rng = rand::thread_rng();

    let serial_number = generate_serial(&template, &mut rng);
    let imei = generate_luhn_imei_with_rng(&template.tac_prefix, &mut rng);
    let android_id = generate_android_id_with_rng(&mut rng);
    let mac_address = generate_mac_address_with_rng(&template.oui_prefix, &mut rng);

    StealthConfig {
        profile_id: template.id.clone(),
        manufacturer: template.manufacturer,
        brand: template.brand,
        model: template.model,
        device: template.device,
        board: template.board,
        fingerprint: template.fingerprint,
        serial_number,
        imei,
        android_id,
        mac_address,
        bios_vendor: template.bios_vendor,
        bios_version: template.bios_version,
        // 所有隐匿开关默认开启
        hide_hypervisor_cpuid: true,
        inject_smbios: true,
        mask_qemu_devices: true,
        spoof_sensors_and_battery: true,
        disable_adb_debug_props: true,
        enable_resetprop_script: true,
    }
}

/// 重新生成配置中的设备标识符（IMEI / 序列号 / Android ID / MAC）。
///
/// 生成规则取自 `config.profile_id` 对应的模板；若模板不存在，则尽量沿用
/// 现有 IMEI 的 TAC 前缀与 MAC 的 OUI 前缀，保证机型风格不变。
pub fn randomize_identifiers(config: &mut StealthConfig) {
    let template = find_template(&config.profile_id);
    let mut rng = rand::thread_rng();

    let tac_prefix: String = match &template {
        Some(t) => t.tac_prefix.clone(),
        None => {
            let digits: String = config
                .imei
                .chars()
                .filter(|c| c.is_ascii_digit())
                .take(8)
                .collect();
            if digits.len() == 8 {
                digits
            } else {
                String::new()
            }
        }
    };

    let oui_prefix: String = match &template {
        Some(t) => t.oui_prefix.clone(),
        None => {
            let hex: String = config
                .mac_address
                .chars()
                .filter(|c| c.is_ascii_hexdigit())
                .take(6)
                .collect();
            if hex.len() == 6 {
                hex
            } else {
                String::new()
            }
        }
    };

    // 生成新值，并确保与旧值不同（随机空间很大，最多重试几次即可）
    let mut new_imei = generate_luhn_imei_with_rng(&tac_prefix, &mut rng);
    for _ in 0..4 {
        if new_imei != config.imei {
            break;
        }
        new_imei = generate_luhn_imei_with_rng(&tac_prefix, &mut rng);
    }

    let mut new_android_id = generate_android_id_with_rng(&mut rng);
    for _ in 0..4 {
        if new_android_id != config.android_id {
            break;
        }
        new_android_id = generate_android_id_with_rng(&mut rng);
    }

    let mut new_mac = generate_mac_address_with_rng(&oui_prefix, &mut rng);
    for _ in 0..4 {
        if new_mac != config.mac_address {
            break;
        }
        new_mac = generate_mac_address_with_rng(&oui_prefix, &mut rng);
    }

    let mut new_serial = match &template {
        Some(t) => generate_serial(t, &mut rng),
        None => random_alnum(&mut rng, 13),
    };
    for _ in 0..4 {
        if new_serial != config.serial_number {
            break;
        }
        new_serial = match &template {
            Some(t) => generate_serial(t, &mut rng),
            None => random_alnum(&mut rng, 13),
        };
    }

    config.imei = new_imei;
    config.serial_number = new_serial;
    config.android_id = new_android_id;
    config.mac_address = new_mac;
}

/// 判断序列号是否像一个真实的出厂序列号（供审计模块复用）。
pub(crate) fn is_plausible_serial(serial: &str) -> bool {
    let s = serial.trim();
    if !(8..=20).contains(&s.len()) {
        return false;
    }
    if !s.chars().all(|c| c.is_ascii_alphanumeric()) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    if SERIAL_PLACEHOLDER_MARKERS.iter().any(|m| lower.contains(m)) {
        return false;
    }
    // 必须同时包含字母与数字，排除 "12345678" / "abcdefgh" 之类的占位值
    let has_digit = s.chars().any(|c| c.is_ascii_digit());
    let has_alpha = s.chars().any(|c| c.is_ascii_alphabetic());
    has_digit && has_alpha
}

/// 判断 MAC 是否为合法的单播地址（`XX:XX:XX:XX:XX:XX`，首字节 I/G 位为 0 且非全零）。
pub(crate) fn is_valid_unicast_mac(mac: &str) -> bool {
    let parts: Vec<&str> = mac.trim().split(':').collect();
    if parts.len() != 6 {
        return false;
    }
    if !parts
        .iter()
        .all(|p| p.len() == 2 && p.chars().all(|c| c.is_ascii_hexdigit()))
    {
        return false;
    }
    let octets: Vec<u8> = parts
        .iter()
        .filter_map(|p| u8::from_str_radix(p, 16).ok())
        .collect();
    if octets.len() != 6 {
        return false;
    }
    if octets.iter().all(|&b| b == 0) {
        return false;
    }
    octets[0] & 0x01 == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn assert_valid_imei(imei: &str, expected_prefix: Option<&str>) {
        assert_eq!(imei.len(), 15, "IMEI 必须是 15 位: {imei}");
        assert!(
            imei.bytes().all(|b| b.is_ascii_digit()),
            "IMEI 只能包含数字: {imei}"
        );
        assert!(is_valid_luhn(imei), "IMEI 未通过 Luhn 校验: {imei}");
        if let Some(prefix) = expected_prefix {
            assert!(
                imei.starts_with(prefix),
                "IMEI {imei} 未保留 TAC 前缀 {prefix}"
            );
        }
    }

    fn assert_valid_mac(mac: &str, expected_oui: Option<&str>) {
        let parts: Vec<&str> = mac.split(':').collect();
        assert_eq!(parts.len(), 6, "MAC 必须是 6 段: {mac}");
        assert!(parts
            .iter()
            .all(|p| p.len() == 2 && p.chars().all(|c| c.is_ascii_hexdigit())));
        let first = u8::from_str_radix(parts[0], 16).unwrap();
        assert_eq!(first & 0x01, 0, "MAC 首字节组播位必须为 0（单播）: {mac}");
        if let Some(oui) = expected_oui {
            assert!(mac.starts_with(oui), "MAC {mac} 未保留 OUI 前缀 {oui}");
            assert_eq!(&mac[..8], oui);
        }
    }

    #[test]
    fn templates_include_required_flagships() {
        let templates = list_templates();
        assert_eq!(templates.len(), 8);
        let ids: Vec<&str> = templates.iter().map(|t| t.id.as_str()).collect();
        for required in [
            "pixel_8_pro",
            "galaxy_s24_ultra",
            "xiaomi_14_pro",
            "oneplus_12",
            "rog_phone_8",
            "pixel_9_pro",
            "vivo_x100_ultra",
            "honor_magic6_pro",
        ] {
            assert!(ids.contains(&required), "缺少模板 {required}");
        }
        // id 不重复
        let unique: HashSet<&str> = ids.iter().copied().collect();
        assert_eq!(unique.len(), ids.len());

        for t in &templates {
            assert!(!t.display_name.is_empty());
            assert!(
                t.android_version.contains("Android 14") || t.android_version.contains("Android 15"),
                "{} Android 版本异常: {}",
                t.id,
                t.android_version
            );
            assert!(!t.manufacturer.is_empty());
            assert!(!t.brand.is_empty());
            assert!(!t.model.is_empty());
            assert!(!t.device.is_empty());
            assert!(!t.board.is_empty());
            assert!(!t.bios_vendor.is_empty());
            assert!(!t.bios_version.is_empty());

            // TAC 必须是 8 位数字，OUI 必须是 3 字节十六进制
            assert_eq!(t.tac_prefix.len(), 8, "{} TAC 长度错误", t.id);
            assert!(t.tac_prefix.bytes().all(|b| b.is_ascii_digit()));
            let oui_parts: Vec<&str> = t.oui_prefix.split(':').collect();
            assert_eq!(oui_parts.len(), 3, "{} OUI 格式错误", t.id);
            assert!(oui_parts
                .iter()
                .all(|p| p.len() == 2 && p.chars().all(|c| c.is_ascii_hexdigit())));

            // fingerprint 结构：brand/product/device:version/id/incremental:type/tags
            let segments: Vec<&str> = t.fingerprint.split(':').collect();
            assert_eq!(segments.len(), 3, "{} fingerprint 段数错误", t.id);
            let head: Vec<&str> = segments[0].split('/').collect();
            assert_eq!(head.len(), 3, "{} fingerprint 头部结构错误", t.id);
            assert_eq!(head[0], t.brand, "{} fingerprint 品牌不一致", t.id);
            assert_eq!(head[2], t.device, "{} fingerprint 设备代号不一致", t.id);
            assert!(t.fingerprint.ends_with(":user/release-keys"), "{}", t.id);
        }
    }

    #[test]
    fn v030_flagship_templates_match_spec() {
        let pixel = find_template("pixel_9_pro").expect("pixel_9_pro 应存在");
        assert_eq!(pixel.display_name, "Google Pixel 9 Pro");
        assert_eq!(pixel.android_version, "Android 15");
        assert_eq!(pixel.manufacturer, "Google");
        assert_eq!(pixel.brand, "google");
        assert_eq!(pixel.model, "Pixel 9 Pro");
        assert_eq!(pixel.device, "caiman");
        assert_eq!(pixel.board, "caiman");

        let vivo = find_template("vivo_x100_ultra").expect("vivo_x100_ultra 应存在");
        assert_eq!(vivo.display_name, "vivo X100 Ultra");
        assert_eq!(vivo.android_version, "Android 14");
        assert_eq!(vivo.manufacturer, "vivo");
        assert_eq!(vivo.brand, "vivo");
        assert_eq!(vivo.model, "V2366GA");
        assert_eq!(vivo.device, "PD2366");
        assert_eq!(vivo.board, "pineapple");

        let honor = find_template("honor_magic6_pro").expect("honor_magic6_pro 应存在");
        assert_eq!(honor.display_name, "HONOR Magic6 Pro");
        assert_eq!(honor.android_version, "Android 14");
        assert_eq!(honor.manufacturer, "HONOR");
        assert_eq!(honor.brand, "HONOR");
        assert_eq!(honor.model, "BVL-AN16");
        assert_eq!(honor.device, "HNBVL");
        assert_eq!(honor.board, "pineapple");

        // 新增模板生成的配置也应完整可用
        for id in ["pixel_9_pro", "vivo_x100_ultra", "honor_magic6_pro"] {
            let cfg = generate_stealth_config(id);
            assert_eq!(cfg.profile_id, id);
            assert_valid_imei(&cfg.imei, None);
            assert_valid_mac(&cfg.mac_address, None);
            assert!(is_plausible_serial(&cfg.serial_number));
        }
        let pixel_cfg = generate_stealth_config("pixel_9_pro");
        assert!(pixel_cfg.serial_number.starts_with("2A"));
        assert_eq!(pixel_cfg.serial_number.len(), 14);
    }

    #[test]
    fn find_template_matches_case_insensitively_and_trims() {
        let t = find_template("pixel_8_pro").expect("pixel_8_pro 应存在");
        assert_eq!(t.display_name, "Google Pixel 8 Pro");

        let t2 = find_template("  GALAXY_S24_ULTRA ").expect("大小写与空白应被忽略");
        assert_eq!(t2.id, "galaxy_s24_ultra");

        assert!(find_template("").is_none());
        assert!(find_template("   ").is_none());
        assert!(find_template("nokia_3310").is_none());

        for t in list_templates() {
            let found = find_template(&t.id).expect("列表中的 id 必须可查到");
            assert_eq!(found.id, t.id);
            assert_eq!(found.fingerprint, t.fingerprint);
        }
    }

    #[test]
    fn luhn_imei_valid_with_tac_prefix() {
        for t in list_templates() {
            for _ in 0..50 {
                let imei = generate_luhn_imei(&t.tac_prefix);
                assert_valid_imei(&imei, Some(&t.tac_prefix));
            }
        }
    }

    #[test]
    fn luhn_imei_handles_odd_prefixes() {
        // 空前缀：完全随机，但依然合法且首位非零
        for _ in 0..50 {
            let imei = generate_luhn_imei("");
            assert_valid_imei(&imei, None);
            assert_ne!(imei.as_bytes()[0], b'0');
        }
        // 含分隔符/字母的前缀
        let imei = generate_luhn_imei("35-19 44ab38");
        assert_valid_imei(&imei, Some("35194438"));
        // 过长前缀：截断到 14 位
        let imei = generate_luhn_imei("123456789012345678");
        assert_valid_imei(&imei, Some("12345678901234"));
        // 短前缀：保留前缀并补齐
        let imei = generate_luhn_imei("1234");
        assert_valid_imei(&imei, Some("1234"));
    }

    #[test]
    fn luhn_known_vectors() {
        // 公开的 IMEI 测试向量
        assert!(is_valid_luhn("490154203237518"));
        assert!(!is_valid_luhn("490154203237519"));
        assert!(is_valid_luhn("356938035643809"));
        // 非数字 / 空串直接无效
        assert!(!is_valid_luhn(""));
        assert!(!is_valid_luhn("49015420323751X"));
        // 生成器的结果全部有效
        for _ in 0..200 {
            let imei = generate_luhn_imei("35693803");
            assert!(is_valid_luhn(&imei));
        }
    }

    #[test]
    fn mac_address_is_unicast_and_keeps_oui() {
        for t in list_templates() {
            let expected_oui = t.oui_prefix.to_ascii_uppercase();
            for _ in 0..30 {
                let mac = generate_mac_address(&t.oui_prefix);
                assert_valid_mac(&mac, Some(&expected_oui));
            }
        }
    }

    #[test]
    fn mac_address_accepts_various_prefix_formats() {
        for prefix in ["3C:28:6D", "3c-28-6d", "3C286D", "3c 28 6d"] {
            let mac = generate_mac_address(prefix);
            assert_valid_mac(&mac, Some("3C:28:6D"));
        }
        // 组播位置位的 OUI：应被清除
        let mac = generate_mac_address("01:00:5E");
        assert_valid_mac(&mac, Some("00:00:5E"));
        // 非法/过短前缀：随机本地管理单播地址
        for prefix in ["", "zz", "3C:28"] {
            for _ in 0..20 {
                let mac = generate_mac_address(prefix);
                let parts: Vec<&str> = mac.split(':').collect();
                assert_eq!(parts.len(), 6);
                let first = u8::from_str_radix(parts[0], 16).unwrap();
                assert_eq!(first & 0x01, 0, "必须为单播: {mac}");
                assert_ne!(first & 0x02, 0, "随机 OUI 应设置本地管理位: {mac}");
            }
        }
    }

    #[test]
    fn identifiers_are_not_constant() {
        let imeis: HashSet<String> = (0..200).map(|_| generate_luhn_imei("35194438")).collect();
        assert!(
            imeis.len() > 180,
            "IMEI 随机性不足: 仅 {} 个不同值",
            imeis.len()
        );

        let macs: HashSet<String> = (0..200).map(|_| generate_mac_address("3C:28:6D")).collect();
        assert!(
            macs.len() > 180,
            "MAC 随机性不足: 仅 {} 个不同值",
            macs.len()
        );
    }

    #[test]
    fn stealth_config_enables_every_switch_and_matches_template() {
        for t in list_templates() {
            let cfg = generate_stealth_config(&t.id);
            assert_eq!(cfg.profile_id, t.id);
            assert_eq!(cfg.manufacturer, t.manufacturer);
            assert_eq!(cfg.brand, t.brand);
            assert_eq!(cfg.model, t.model);
            assert_eq!(cfg.device, t.device);
            assert_eq!(cfg.board, t.board);
            assert_eq!(cfg.fingerprint, t.fingerprint);
            assert_eq!(cfg.bios_vendor, t.bios_vendor);
            assert_eq!(cfg.bios_version, t.bios_version);

            assert!(cfg.hide_hypervisor_cpuid);
            assert!(cfg.inject_smbios);
            assert!(cfg.mask_qemu_devices);
            assert!(cfg.spoof_sensors_and_battery);
            assert!(cfg.disable_adb_debug_props);
            assert!(cfg.enable_resetprop_script);

            assert_valid_imei(&cfg.imei, Some(&t.tac_prefix));
            assert_valid_mac(&cfg.mac_address, Some(&t.oui_prefix.to_ascii_uppercase()));

            assert_eq!(cfg.android_id.len(), 16);
            assert!(cfg
                .android_id
                .chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
            assert_ne!(cfg.android_id, "0000000000000000");
            assert!(
                is_plausible_serial(&cfg.serial_number),
                "序列号不逼真: {}",
                cfg.serial_number
            );
        }
    }

    #[test]
    fn stealth_config_unknown_profile_falls_back_to_pixel() {
        let cfg = generate_stealth_config("does_not_exist");
        assert_eq!(cfg.profile_id, "pixel_8_pro");
        assert_eq!(cfg.model, "Pixel 8 Pro");
        assert!(cfg.imei.starts_with("35194438"));
        assert!(cfg.mac_address.starts_with("3C:28:6D"));

        let empty = generate_stealth_config("");
        assert_eq!(empty.profile_id, "pixel_8_pro");
    }

    #[test]
    fn randomize_identifiers_changes_all_four_fields_and_keeps_validity() {
        let mut cfg = generate_stealth_config("galaxy_s24_ultra");
        let old_imei = cfg.imei.clone();
        let old_serial = cfg.serial_number.clone();
        let old_android_id = cfg.android_id.clone();
        let old_mac = cfg.mac_address.clone();

        randomize_identifiers(&mut cfg);

        assert_ne!(cfg.imei, old_imei);
        assert_ne!(cfg.serial_number, old_serial);
        assert_ne!(cfg.android_id, old_android_id);
        assert_ne!(cfg.mac_address, old_mac);

        // 仍然遵循模板的 TAC / OUI，且所有校验保持通过
        assert_valid_imei(&cfg.imei, Some("35362737"));
        assert_valid_mac(&cfg.mac_address, Some("5C:0A:5B"));
        assert!(cfg.serial_number.starts_with('R'));
        assert!(is_plausible_serial(&cfg.serial_number));
        assert_eq!(cfg.android_id.len(), 16);
        // 非标识符字段保持不变
        assert_eq!(cfg.model, "SM-S928B");
        assert_eq!(cfg.profile_id, "galaxy_s24_ultra");
        assert!(cfg.hide_hypervisor_cpuid);
    }

    #[test]
    fn randomize_identifiers_works_for_unknown_profile() {
        let mut cfg = generate_stealth_config("pixel_8_pro");
        cfg.profile_id = "unknown_profile".to_string();
        let old_imei = cfg.imei.clone();
        let old_mac = cfg.mac_address.clone();

        randomize_identifiers(&mut cfg);

        // 未知模板时沿用现有 IMEI 的 TAC 与 MAC 的 OUI
        assert_valid_imei(&cfg.imei, Some(&old_imei[..8]));
        assert_valid_mac(&cfg.mac_address, Some(&old_mac[..8]));
        assert_ne!(cfg.imei, old_imei);
        assert_ne!(cfg.mac_address, old_mac);
    }

    #[test]
    fn serial_and_mac_validation_helpers() {
        assert!(is_plausible_serial("2A211FDH3000ABC"));
        assert!(is_plausible_serial("R5CT12345AB"));
        assert!(!is_plausible_serial(""));
        assert!(!is_plausible_serial("unknown"));
        assert!(!is_plausible_serial("0123456789ABCDEF"));
        assert!(!is_plausible_serial("12345678"));
        assert!(!is_plausible_serial("ABCDEFGH"));
        assert!(!is_plausible_serial("EMULATOR1234"));

        assert!(is_valid_unicast_mac("3C:28:6D:11:22:33"));
        assert!(is_valid_unicast_mac("00:1A:2B:3C:4D:5E"));
        assert!(!is_valid_unicast_mac("01:00:5E:11:22:33")); // 组播
        assert!(!is_valid_unicast_mac("FF:FF:FF:FF:FF:FF"));
        assert!(!is_valid_unicast_mac("00:00:00:00:00:00"));
        assert!(!is_valid_unicast_mac("3C:28:6D:11:22")); // 段数不足
        assert!(!is_valid_unicast_mac("3C-28-6D-11-22-33")); // 分隔符错误
        assert!(!is_valid_unicast_mac("ZZ:28:6D:11:22:33"));
    }
}
