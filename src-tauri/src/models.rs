use serde::{Deserialize, Serialize};

/// 底层 Android 运行引擎类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EngineBackend {
    QemuWhpx,
    Wsa,
}

/// 实例运行状态
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InstanceStatus {
    Stopped,
    Starting,
    Running,
    Error,
}

/// 图形渲染后端
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GpuBackend {
    Angle,
    Vulkan,
    Opengl,
    Swiftshader,
}

/// 设备指纹与虚拟环境隐匿配置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StealthConfig {
    pub profile_id: String,
    pub manufacturer: String,
    pub brand: String,
    pub model: String,
    pub device: String,
    pub board: String,
    pub fingerprint: String,
    pub serial_number: String,
    pub imei: String,
    pub android_id: String,
    pub mac_address: String,
    pub bios_vendor: String,
    pub bios_version: String,
    pub hide_hypervisor_cpuid: bool,
    pub inject_smbios: bool,
    pub mask_qemu_devices: bool,
    pub spoof_sensors_and_battery: bool,
    pub disable_adb_debug_props: bool,
    pub enable_resetprop_script: bool,
}

/// 安卓虚拟实例定义
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidInstance {
    pub id: String,
    pub name: String,
    pub backend: EngineBackend,
    pub status: InstanceStatus,
    pub cpu_cores: u32,
    pub memory_mb: u32,
    pub width: u32,
    pub height: u32,
    pub dpi: u32,
    pub fps: u32,
    pub gpu_backend: GpuBackend,
    pub image_path: String,
    pub adb_port: u16,
    pub stealth: StealthConfig,
    pub pid: Option<u32>,
    pub last_started_at: Option<String>,
}

/// 预设真实机型指纹模板
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceProfileTemplate {
    pub id: String,
    pub display_name: String,
    pub android_version: String,
    pub manufacturer: String,
    pub brand: String,
    pub model: String,
    pub device: String,
    pub board: String,
    pub fingerprint: String,
    pub bios_vendor: String,
    pub bios_version: String,
    pub tac_prefix: String,
    pub oui_prefix: String,
}

/// 环境隐匿体检单项结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StealthAuditItem {
    pub id: String,
    pub category: String,
    pub title: String,
    pub status: String, // "pass" | "warn" | "fail"
    pub current_value: String,
    pub expected_value: String,
    pub remediation: String,
    pub weight: u32,
}

/// 环境隐匿体检完整报告
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StealthAuditReport {
    pub instance_id: String,
    pub score: u32,
    pub grade: String, // "S" | "A" | "B" | "C" | "D"
    pub live_adb_checked: bool,
    pub checked_at: String,
    pub items: Vec<StealthAuditItem>,
    pub resetprop_script: String,
    pub qemu_command_preview: String,
}

/// 已安装的 Android 应用信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidAppInfo {
    pub package_name: String,
    pub label: String,
    pub version_name: String,
    pub is_system: bool,
    pub accent_color: String,
}

/// 单个外部开源工具检测状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeToolStatus {
    pub name: String,
    pub detected: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub download_url: String,
    pub description: String,
}

/// 宿主机环境与开源组件检测结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentStatus {
    pub os_version: String,
    pub whpx_available: bool,
    pub whpx_hint: String,
    pub qemu: RuntimeToolStatus,
    pub adb: RuntimeToolStatus,
    pub scrcpy: RuntimeToolStatus,
    pub wsa_detected: bool,
    pub recommended_images: Vec<RecommendedImage>,
}

/// 推荐的开源 Android 镜像源
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecommendedImage {
    pub id: String,
    pub name: String,
    pub android_version: String,
    pub architecture: String,
    pub description: String,
    pub homepage_url: String,
}

/// 宿主机实时资源遥测
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostTelemetry {
    pub cpu_usage_percent: f32,
    pub memory_used_mb: u64,
    pub memory_total_mb: u64,
    pub running_instances: u32,
    pub timestamp: String,
}

/// 运行时工具与全局偏好设置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSettings {
    pub qemu_path: String,
    pub adb_path: String,
    pub scrcpy_path: String,
    pub default_image_dir: String,
    pub enable_wsa_experimental: bool,
    pub scrcpy_max_fps: u32,
    pub scrcpy_bit_rate: String,
}

impl Default for RuntimeSettings {
    fn default() -> Self {
        Self {
            qemu_path: String::new(),
            adb_path: String::new(),
            scrcpy_path: String::new(),
            default_image_dir: String::new(),
            enable_wsa_experimental: false,
            scrcpy_max_fps: 90,
            scrcpy_bit_rate: "16M".to_string(),
        }
    }
}

/// 持久化总配置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub settings: RuntimeSettings,
    pub instances: Vec<AndroidInstance>,
    pub active_instance_id: Option<String>,
}

/// 创建实例请求载荷
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInstanceRequest {
    pub name: String,
    pub backend: EngineBackend,
    pub cpu_cores: u32,
    pub memory_mb: u32,
    pub width: u32,
    pub height: u32,
    pub dpi: u32,
    pub fps: u32,
    pub gpu_backend: GpuBackend,
    pub image_path: String,
    pub profile_id: String,
}

/// 操作结果通用返回
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub ok: bool,
    pub message: String,
    pub details: Option<String>,
}

/// 高阶 scrcpy 流畅投屏启动参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrcpyLaunchRequest {
    pub instance_id: String,
    pub package_name: Option<String>,
    pub always_on_top: bool,
    pub borderless: bool,
    pub stay_awake: bool,
    pub max_fps: Option<u32>,
    pub bit_rate: Option<String>,
}

/// QCOW2 磁盘快照条目
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    pub id: String,
    pub tag: String,
    pub vm_size: String,
    pub date: String,
}

/// 隐匿实验室完整 Magisk 脚本预览
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StealthScriptsPreview {
    pub service_sh: String,
    pub post_fs_data_sh: String,
    pub system_prop: String,
}


