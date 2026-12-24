//! 配置持久化：读写应用总配置 `AppConfig`。
//!
//! 配置文件默认位于系统配置目录下的 `AetherDroid/config.json`；
//! 当操作系统不提供配置目录时，退化到当前工作目录的 `./aether-droid-config.json`。

use std::fs;
use std::io::Write;
use std::path::PathBuf;

use crate::models::{
    AndroidInstance, AppConfig, EngineBackend, GpuBackend, InstanceStatus, RuntimeSettings,
};
use crate::stealth::profiles;

/// 首次启动时内置默认实例的固定 id。
pub const DEFAULT_INSTANCE_ID: &str = "inst-pixel8pro-default";

/// 默认实例使用的机型指纹模板 id。
const DEFAULT_PROFILE_ID: &str = "pixel_8_pro";

/// 返回配置文件路径。
///
/// 优先使用系统配置目录：`<config_dir>/AetherDroid/config.json`；
/// 无法获取配置目录时退化到 `./aether-droid-config.json`。
pub fn config_path() -> PathBuf {
    match dirs::config_dir() {
        Some(dir) => dir.join("AetherDroid").join("config.json"),
        None => PathBuf::from("./aether-droid-config.json"),
    }
}

/// 构造一份开箱即用的默认配置：包含一台已配好隐匿指纹的 Pixel 8 Pro 实例。
///
/// 每次调用都会重新生成一份随机设备标识符（IMEI / MAC / 序列号 / Android ID）。
pub fn default_config() -> AppConfig {
    let instance = AndroidInstance {
        id: DEFAULT_INSTANCE_ID.to_string(),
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
        stealth: profiles::generate_stealth_config(DEFAULT_PROFILE_ID),
        pid: None,
        last_started_at: None,
    };

    AppConfig {
        settings: RuntimeSettings::default(),
        instances: vec![instance],
        active_instance_id: Some(DEFAULT_INSTANCE_ID.to_string()),
    }
}

/// 读取配置；文件缺失或内容无法解析时回退到 [`default_config`]。
pub fn load_config() -> AppConfig {
    let path = config_path();
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(_) => return default_config(),
    };

    match serde_json::from_str::<AppConfig>(&raw) {
        Ok(config) => config,
        Err(error) => {
            eprintln!(
                "[AetherDroid] 配置文件解析失败（{}）：{}；已回退到默认配置。",
                path.display(),
                error
            );
            default_config()
        }
    }
}

/// 保存配置：先写入同目录临时文件再原子替换，避免写入中途中断导致配置损坏。
pub fn save_config(config: &AppConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|error| {
                format!("创建配置目录失败（{}）：{}", parent.display(), error)
            })?;
        }
    }

    let json = serde_json::to_string_pretty(config)
        .map_err(|error| format!("序列化配置失败：{}", error))?;

    // 临时文件与目标文件位于同一目录，保证 rename 是同一卷内的原子操作。
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config.json".to_string());
    let tmp_path = path.with_file_name(format!(".{}.{}.tmp", file_name, uuid::Uuid::new_v4()));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "写入配置文件失败（{}）：{}",
            tmp_path.display(),
            error
        ));
    }

    match fs::rename(&tmp_path, &path) {
        Ok(()) => Ok(()),
        Err(rename_error) => {
            // Windows 上目标文件被其他句柄短暂占用时 rename 可能失败，退回直接覆盖写入。
            let _ = fs::remove_file(&tmp_path);
            fs::write(&path, json.as_bytes()).map_err(|write_error| {
                format!(
                    "保存配置失败（{}）：{}（原子替换失败：{}）",
                    path.display(),
                    write_error,
                    rename_error
                )
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_contains_one_ready_to_use_pixel_instance() {
        let config = default_config();

        assert_eq!(config.instances.len(), 1);
        assert_eq!(
            config.active_instance_id.as_deref(),
            Some("inst-pixel8pro-default")
        );

        let instance = &config.instances[0];
        assert_eq!(instance.id, "inst-pixel8pro-default");
        assert_eq!(instance.name, "Pixel 8 Pro · 主力隐匿机");
        assert_eq!(instance.backend, EngineBackend::QemuWhpx);
        assert_eq!(instance.status, InstanceStatus::Stopped);
        assert_eq!(instance.cpu_cores, 4);
        assert_eq!(instance.memory_mb, 4096);
        assert_eq!(instance.width, 1080);
        assert_eq!(instance.height, 2400);
        assert_eq!(instance.dpi, 420);
        assert_eq!(instance.fps, 90);
        assert_eq!(instance.gpu_backend, GpuBackend::Angle);
        assert_eq!(instance.image_path, "");
        assert_eq!(instance.adb_port, 5555);
        assert_eq!(instance.stealth.profile_id, "pixel_8_pro");
        assert_eq!(instance.stealth.model, "Pixel 8 Pro");
        assert!(instance.pid.is_none());
        assert!(instance.last_started_at.is_none());

        // 设置项回退到 RuntimeSettings::default()
        assert_eq!(config.settings.qemu_path, "");
        assert_eq!(config.settings.adb_path, "");
        assert_eq!(config.settings.scrcpy_path, "");
        assert_eq!(config.settings.default_image_dir, "");
        assert!(!config.settings.enable_wsa_experimental);
        assert_eq!(config.settings.scrcpy_max_fps, 90);
        assert_eq!(config.settings.scrcpy_bit_rate, "16M");
    }

    #[test]
    fn config_path_uses_config_dir_or_local_fallback() {
        let path = config_path();
        if dirs::config_dir().is_some() {
            assert!(path.ends_with(PathBuf::from("AetherDroid").join("config.json")));
        } else {
            assert_eq!(path, PathBuf::from("./aether-droid-config.json"));
        }
    }
}
