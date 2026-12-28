pub mod engine;
pub mod models;
pub mod stealth;
pub mod storage;

use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use tauri::State;

use crate::engine::{adb, snapshot};
use crate::engine::detector::{
    self, resolve_binary, ADB_COMMON_PATHS, ADB_EXE, QEMU_COMMON_PATHS, QEMU_EXE, SCRCPY_COMMON_PATHS,
    SCRCPY_EXE,
};
use crate::engine::installer;
use crate::engine::qemu::ProcessManager;
use crate::engine::telemetry::TelemetryCollector;
use crate::models::{
    ActionResult, AndroidAppInfo, AndroidInstance, AppConfig, CreateInstanceRequest,
    DeviceProfileTemplate, EngineBackend, EnvironmentStatus, HostTelemetry, InstanceStatus,
    RuntimeSettings, ScrcpyLaunchRequest, SnapshotInfo, StealthAuditReport,
    StealthScriptsPreview,
};

/// 全局应用状态：持久化配置、QEMU 进程表与宿主机遥测采集器。
pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub processes: ProcessManager,
    pub telemetry: TelemetryCollector,
}

impl AppState {
    pub fn new() -> Self {
        let config = storage::load_config();
        Self {
            config: Mutex::new(config),
            processes: ProcessManager::new(),
            telemetry: TelemetryCollector::new(),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

fn lock_config(state: &AppState) -> MutexGuard<'_, AppConfig> {
    state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn find_instance_index(config: &AppConfig, instance_id: &str) -> Result<usize, String> {
    config
        .instances
        .iter()
        .position(|instance| instance.id == instance_id)
        .ok_or_else(|| format!("未找到实例：{}，请刷新实例列表后重试。", instance_id))
}

fn find_instance(config: &AppConfig, instance_id: &str) -> Result<AndroidInstance, String> {
    let index = find_instance_index(config, instance_id)?;
    Ok(config.instances[index].clone())
}

/// 先落盘再更新内存，避免磁盘写入失败时内存与持久化配置不一致。
fn commit_config(
    guard: &mut MutexGuard<'_, AppConfig>,
    next: AppConfig,
) -> Result<AppConfig, String> {
    storage::save_config(&next)?;
    **guard = next.clone();
    Ok(next)
}

fn validate_instance_values(
    name: &str,
    cpu_cores: u32,
    memory_mb: u32,
    width: u32,
    height: u32,
    dpi: u32,
    fps: u32,
) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("实例名称不能为空，请输入一个便于识别的名称。".to_string());
    }
    if cpu_cores == 0 || cpu_cores > 64 {
        return Err("CPU 核心数必须在 1 到 64 之间。".to_string());
    }
    if memory_mb < 128 {
        return Err("实例内存不能少于 128 MB，建议至少分配 2048 MB。".to_string());
    }
    if width == 0 || height == 0 {
        return Err("屏幕分辨率必须大于 0。".to_string());
    }
    if dpi == 0 {
        return Err("屏幕 DPI 必须大于 0。".to_string());
    }
    if fps == 0 || fps > 240 {
        return Err("帧率必须在 1 到 240 之间。".to_string());
    }
    Ok(())
}

fn allocate_adb_port(instances: &[AndroidInstance]) -> u16 {
    let mut candidate: u32 = 5555;
    while candidate <= 65_535 {
        let port = candidate as u16;
        if !instances.iter().any(|instance| instance.adb_port == port) {
            return port;
        }
        candidate += 2;
    }
    5555
}

fn resolve_qemu_path(settings: &RuntimeSettings) -> Option<String> {
    resolve_binary(&settings.qemu_path, QEMU_EXE, QEMU_COMMON_PATHS)
}

fn resolve_qemu_hint(settings: &RuntimeSettings) -> String {
    resolve_qemu_path(settings)
        .or_else(|| {
            let configured = settings.qemu_path.trim();
            (!configured.is_empty()).then(|| configured.to_string())
        })
        .unwrap_or_else(|| QEMU_EXE.to_string())
}

fn resolve_adb_path(settings: &RuntimeSettings) -> Option<String> {
    resolve_binary(&settings.adb_path, ADB_EXE, ADB_COMMON_PATHS)
}

fn resolve_scrcpy_path(settings: &RuntimeSettings) -> Option<String> {
    resolve_binary(&settings.scrcpy_path, SCRCPY_EXE, SCRCPY_COMMON_PATHS)
}

fn require_adb_path(settings: &RuntimeSettings) -> Result<String, String> {
    resolve_adb_path(settings).ok_or_else(|| {
        "未检测到 adb.exe。请安装 Android SDK Platform-Tools，或在“设置”中配置 ADB 路径。"
            .to_string()
    })
}

fn require_scrcpy_path(settings: &RuntimeSettings) -> Result<String, String> {
    resolve_scrcpy_path(settings).ok_or_else(|| {
        "未检测到 scrcpy.exe。请安装 scrcpy，或在“设置”中配置 scrcpy 路径。".to_string()
    })
}

fn sanitize_single_line(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|ch| if ch == '\n' || ch == '\r' { ' ' } else { ch })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn module_id_for(instance_id: &str) -> String {
    let mut cleaned = String::new();
    for ch in instance_id.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.' {
            cleaned.push(ch.to_ascii_lowercase());
        } else if ch.is_whitespace() {
            cleaned.push('_');
        }
    }
    if cleaned.is_empty() {
        "aether_stealth_module".to_string()
    } else {
        format!("aether_stealth_{}", cleaned)
    }
}

fn build_module_prop(instance: &AndroidInstance) -> String {
    let name = sanitize_single_line(
        &format!("AetherDroid Stealth - {}", instance.name),
        "AetherDroid Stealth",
    );
    let description = sanitize_single_line(
        &format!(
            "Resetprop stealth module generated by AetherDroid for {}",
            instance.name
        ),
        "Resetprop stealth module generated by AetherDroid",
    );

    format!(
        "id={}\nname={}\nversion=v1.0.0\nversionCode=1\nauthor=AetherDroid\ndescription={}\n",
        module_id_for(&instance.id),
        name,
        description
    )
}

fn build_service_script(instance: &AndroidInstance) -> String {
    let raw = crate::stealth::audit::generate_resetprop_script(&instance.stealth);
    normalize_shell_script(raw)
}

fn normalize_shell_script(raw: String) -> String {
    let mut normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    if !normalized.starts_with("#!") {
        normalized = format!("#!/system/bin/sh\n{}", normalized);
    }
    if !normalized.ends_with('\n') {
        normalized.push('\n');
    }
    normalized
}

/// post-fs-data.sh 在 /data 挂载后、Zygote 启动前运行，只做属性伪装；
/// 统一换行并补 shebang，避免 Windows 侧导出的 CRLF 导致 Magisk 执行异常。
fn build_post_fs_data_script(instance: &AndroidInstance) -> String {
    normalize_shell_script(crate::stealth::audit::generate_post_fs_data_script(
        &instance.stealth,
    ))
}

/// system.prop 由 Magisk 的 resetprop 在属性加载阶段读取；去掉 BOM/回车并保证末尾换行。
fn build_system_prop(instance: &AndroidInstance) -> String {
    let mut normalized = crate::stealth::audit::generate_system_prop(&instance.stealth)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if normalized.starts_with('\u{feff}') {
        normalized = normalized.trim_start_matches('\u{feff}').to_string();
    }
    if !normalized.ends_with('\n') {
        normalized.push('\n');
    }
    normalized
}

/// 导出模块的安装说明：覆盖 Magisk/Zygisk 启用、Shamiko 隐藏 root、
/// PlayIntegrityFix 修复完整性判定三条主线，并标注各文件应由哪个阶段加载。
fn build_bundle_readme(instance: &AndroidInstance) -> String {
    format!(
        "AetherDroid 隐匿模块安装说明 (v0.2.0)\r\n\
         适用实例：{}（ID: {}）\r\n\
         \r\n\
         一、先决条件：设备需已安装并激活 Magisk（推荐 v27+，启用 Zygisk）。\r\n\
         二、将本目录整体压缩为 aether-stealth-module.zip（压缩包内顶层应直接是 module.prop），\r\n\
             然后通过 Magisk App 的“模块 → 从本地安装”刷入，或写入 /data/adb/modules/。\r\n\
         三、模块文件分工：\r\n\
           - module.prop     ：模块身份与版本信息，供 Magisk 识别。\r\n\
           - service.sh      ：开机 late_start 阶段执行 resetprop 脚本，修正机型指纹与调试属性。\r\n\
           - post-fs-data.sh ：在 /data 挂载后、Zygote 启动前尽快设置未挂载阶段的属性。\r\n\
           - system.prop     ：随模块在属性加载阶段由 resetprop 读取的键值对集合。\r\n\
           - qemu-launch.bat ：Windows 侧 QEMU/WHPX 启动脚本，不属于设备端模块内容，保留供宿主机使用。\r\n\
         四、Shamiko 工作流：在 Magisk 中安装 Shamiko 模块（LSPosed 官方渠道），保持“遵守排除列表”\r\n\
             处于关闭状态（即白名单模式），在 Magisk 的“配置排除列表”中仅勾选需要隐藏 root 的检测类应用；\r\n\
             重启后 Shamiko 会按排除列表卸载 Zygote 与 Su 相关挂载，从而降低被检测应用发现 root/注入的风险。\r\n\
         五、PlayIntegrityFix 工作流：安装 PlayIntegrityFix（或 PlayIntegrityFork 等维护分支）模块，\r\n\
             重启后打开 Google Play 服务/商店确认设备完整性（Play Integrity）不再返回 MEETS_BASIC_INTEGRITY 失败；\r\n\
             若目标应用属于 Google Play 签名校验，请保证设备已登录有效账号且系统时间正确，并避免同时安装会改写\r\n\
             GSF/Build 指纹的冲突模块。PlayIntegrityFix 仅修复完整性框架，不替代 Shamiko 的 root 隐藏。\r\n\
         六、刷入任一新模块后需完整重启设备，再用 AetherDroid 的“隐匿体检”或 adb shell getprop 复核：\r\n\
             ro.product.model、ro.build.fingerprint、ro.build.tags、ro.debuggable、ro.kernel.qemu 等项。\r\n\
         七、若检测仍不通过，请逐项关闭最近新增的 Magisk 模块做二分排查，并优先确认 Zygisk 与 Shamiko 版本匹配。\r\n",
        sanitize_single_line(&instance.name, "Android"),
        sanitize_single_line(&instance.id, "unknown"),
    )
}

fn build_qemu_launch_bat(qemu_command: &str) -> String {
    let command = qemu_command
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_string();
    [
        "@echo off",
        "chcp 65001 >nul",
        "title AetherDroid QEMU Launcher",
        "rem Generated by AetherDroid. Edit the instance inside AetherDroid and re-export if needed.",
        &command,
    ]
    .join("\r\n")
        + "\r\n"
}

#[tauri::command]
fn get_app_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    Ok(lock_config(state.inner()).clone())
}

#[tauri::command]
fn save_runtime_settings(
    state: State<'_, AppState>,
    settings: RuntimeSettings,
) -> Result<AppConfig, String> {
    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    next.settings = settings;
    commit_config(&mut guard, next)
}

#[tauri::command]
fn detect_environment(state: State<'_, AppState>) -> EnvironmentStatus {
    let settings = lock_config(state.inner()).settings.clone();
    detector::detect_environment(&settings)
}

#[tauri::command]
fn get_host_telemetry(state: State<'_, AppState>) -> HostTelemetry {
    let running_instances = state.processes.running_count();
    state.telemetry.collect(running_instances)
}

#[tauri::command]
fn list_device_profiles() -> Vec<DeviceProfileTemplate> {
    crate::stealth::profiles::list_templates()
}

#[tauri::command]
fn create_instance(
    state: State<'_, AppState>,
    request: CreateInstanceRequest,
) -> Result<AppConfig, String> {
    validate_instance_values(
        &request.name,
        request.cpu_cores,
        request.memory_mb,
        request.width,
        request.height,
        request.dpi,
        request.fps,
    )?;

    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    let adb_port = allocate_adb_port(&next.instances);
    let stealth = crate::stealth::profiles::generate_stealth_config(&request.profile_id);
    let id = uuid::Uuid::new_v4().to_string();

    next.instances.push(AndroidInstance {
        id: id.clone(),
        name: request.name.trim().to_string(),
        backend: request.backend,
        status: InstanceStatus::Stopped,
        cpu_cores: request.cpu_cores,
        memory_mb: request.memory_mb,
        width: request.width,
        height: request.height,
        dpi: request.dpi,
        fps: request.fps,
        gpu_backend: request.gpu_backend,
        image_path: request.image_path.trim().to_string(),
        adb_port,
        stealth,
        pid: None,
        last_started_at: None,
    });

    if next.active_instance_id.is_none() {
        next.active_instance_id = Some(id);
    }

    commit_config(&mut guard, next)
}

#[tauri::command]
fn update_instance(
    state: State<'_, AppState>,
    instance: AndroidInstance,
) -> Result<AppConfig, String> {
    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    let index = find_instance_index(&next, &instance.id)?;
    let existing = next.instances[index].clone();

    validate_instance_values(
        &instance.name,
        instance.cpu_cores,
        instance.memory_mb,
        instance.width,
        instance.height,
        instance.dpi,
        instance.fps,
    )?;

    let mut updated = instance;
    updated.name = updated.name.trim().to_string();
    updated.image_path = updated.image_path.trim().to_string();
    if updated.adb_port == 0 {
        updated.adb_port = existing.adb_port;
    }
    // 运行态字段由后端进程管理器维护，不接受前端覆盖。
    updated.status = existing.status.clone();
    updated.pid = existing.pid;
    updated.last_started_at = existing.last_started_at.clone();
    if matches!(
        existing.status,
        InstanceStatus::Running | InstanceStatus::Starting
    ) {
        updated.adb_port = existing.adb_port;
    }

    if next
        .instances
        .iter()
        .enumerate()
        .any(|(other_index, other)| other_index != index && other.adb_port == updated.adb_port)
    {
        return Err(format!(
            "ADB 端口 {} 已被其他实例占用，请为当前实例选择其他端口。",
            updated.adb_port
        ));
    }

    next.instances[index] = updated;
    commit_config(&mut guard, next)
}

#[tauri::command]
fn delete_instance(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<AppConfig, String> {
    {
        let guard = lock_config(state.inner());
        find_instance_index(&guard, &instance_id)?;
    }

    // 删除前先终止对应 QEMU 进程，避免留下孤儿虚拟机。
    state.processes.stop_instance(&instance_id)?;

    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    if let Some(index) = next
        .instances
        .iter()
        .position(|instance| instance.id == instance_id)
    {
        next.instances.remove(index);
    }
    if next.active_instance_id.as_deref() == Some(instance_id.as_str()) {
        next.active_instance_id = next.instances.first().map(|instance| instance.id.clone());
    }

    commit_config(&mut guard, next)
}

#[tauri::command]
fn set_active_instance(
    state: State<'_, AppState>,
    instance_id: Option<String>,
) -> Result<AppConfig, String> {
    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    let normalized = instance_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    match normalized {
        Some(id) => {
            if !next.instances.iter().any(|instance| instance.id == id) {
                return Err(format!("未找到实例：{}，无法设为当前实例。", id));
            }
            next.active_instance_id = Some(id);
        }
        None => {
            next.active_instance_id = None;
        }
    }

    commit_config(&mut guard, next)
}

#[tauri::command]
fn randomize_instance_stealth(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<AppConfig, String> {
    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    let index = find_instance_index(&next, &instance_id)?;
    crate::stealth::profiles::randomize_identifiers(&mut next.instances[index].stealth);
    commit_config(&mut guard, next)
}

#[tauri::command]
fn start_instance(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ActionResult, String> {
    let settings = {
        let guard = lock_config(state.inner());
        find_instance(&guard, &instance_id)?;
        guard.settings.clone()
    };

    let instance = {
        let guard = lock_config(state.inner());
        find_instance(&guard, &instance_id)?
    };

    if instance.backend == EngineBackend::Wsa {
        return Err(
            "当前实例使用 WSA 后端，AetherDroid 的进程管理仅支持 QEMU/WHPX。请在 Windows 设置中手动启动 Windows 安卓子系统，或新建 QEMU WHPX 实例。"
                .to_string(),
        );
    }

    let qemu_bin = resolve_qemu_path(&settings).ok_or_else(|| {
        "未检测到 qemu-system-x86_64.exe。请安装 QEMU，或在“设置”中配置 qemu-system-x86_64.exe 的路径。"
            .to_string()
    })?;

    let environment = detector::detect_environment(&settings);
    let use_whpx = environment.whpx_available;

    // 先持久化 Starting 状态，再启动进程。
    {
        let mut guard = lock_config(state.inner());
        let mut next = guard.clone();
        if let Ok(index) = find_instance_index(&next, &instance_id) {
            next.instances[index].status = InstanceStatus::Starting;
            next.instances[index].pid = None;
        }
        commit_config(&mut guard, next)?;
    }

    let preview = crate::stealth::qemu_stealth::format_command_preview(
        &qemu_bin, &instance, use_whpx,
    );

    match state
        .processes
        .start_instance(&instance, &qemu_bin, use_whpx)
    {
        Ok(pid) => {
            {
                let mut guard = lock_config(state.inner());
                let mut next = guard.clone();
                if let Ok(index) = find_instance_index(&next, &instance_id) {
                    next.instances[index].status = InstanceStatus::Running;
                    next.instances[index].pid = Some(pid);
                    next.instances[index].last_started_at =
                        Some(chrono::Local::now().to_rfc3339());
                }
                commit_config(&mut guard, next)?;
            }

            Ok(ActionResult {
                ok: true,
                message: format!("实例“{}”已启动（PID {}）", instance.name, pid),
                details: Some(preview),
            })
        }
        Err(error) => {
            {
                let mut guard = lock_config(state.inner());
                let mut next = guard.clone();
                if let Ok(index) = find_instance_index(&next, &instance_id) {
                    next.instances[index].status = InstanceStatus::Error;
                    next.instances[index].pid = None;
                }
                let _ = commit_config(&mut guard, next);
            }
            Err(error)
        }
    }
}

#[tauri::command]
fn stop_instance(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ActionResult, String> {
    let name = {
        let guard = lock_config(state.inner());
        find_instance(&guard, &instance_id)?.name
    };

    let stopped = state.processes.stop_instance(&instance_id)?;

    {
        let mut guard = lock_config(state.inner());
        let mut next = guard.clone();
        if let Ok(index) = find_instance_index(&next, &instance_id) {
            next.instances[index].status = InstanceStatus::Stopped;
            next.instances[index].pid = None;
        }
        commit_config(&mut guard, next)?;
    }

    Ok(ActionResult {
        ok: true,
        message: if stopped {
            format!("实例“{}”已停止", name)
        } else {
            format!("实例“{}”当前未在运行", name)
        },
        details: None,
    })
}

#[tauri::command]
fn launch_scrcpy(
    state: State<'_, AppState>,
    instance_id: String,
    package_name: Option<String>,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };

    let scrcpy_bin = require_scrcpy_path(&settings)?;
    let adb_path = resolve_adb_path(&settings);
    if let Some(adb_bin) = adb_path.as_deref() {
        adb::connect_adb(adb_bin, instance.adb_port)?;
    }

    let package = package_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let title = format!("AetherDroid - {}", instance.name);

    let message = adb::launch_scrcpy(
        &scrcpy_bin,
        adb_path.as_deref(),
        instance.adb_port,
        settings.scrcpy_max_fps,
        &settings.scrcpy_bit_rate,
        &title,
        package.as_deref(),
    )?;
    state
        .processes
        .append_log(&instance.id, format!("[aetherdroid] {}", message));

    Ok(ActionResult {
        ok: true,
        message,
        details: Some(format!("设备：127.0.0.1:{}", instance.adb_port)),
    })
}

#[tauri::command]
fn list_installed_apps(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<Vec<AndroidAppInfo>, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;
    adb::list_packages(&adb_bin, instance.adb_port)
}

#[tauri::command]
fn install_apk(
    state: State<'_, AppState>,
    instance_id: String,
    apk_path: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;
    let output = adb::install_apk(&adb_bin, instance.adb_port, &apk_path)?;
    state.processes.append_log(
        &instance.id,
        format!("[aetherdroid] APK 安装完成：{}", apk_path),
    );

    Ok(ActionResult {
        ok: true,
        message: format!("APK 已安装到实例“{}”", instance.name),
        details: Some(output),
    })
}

#[tauri::command]
fn uninstall_app(
    state: State<'_, AppState>,
    instance_id: String,
    package_name: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;
    let output = adb::uninstall_app(&adb_bin, instance.adb_port, &package_name)?;
    state.processes.append_log(
        &instance.id,
        format!("[aetherdroid] 已卸载应用：{}", package_name.trim()),
    );

    Ok(ActionResult {
        ok: true,
        message: format!("已从实例“{}”卸载 {}", instance.name, package_name.trim()),
        details: Some(output),
    })
}

#[tauri::command]
fn run_stealth_audit(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<StealthAuditReport, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };

    let qemu_bin =
        resolve_qemu_path(&settings).unwrap_or_else(|| QEMU_EXE.to_string());
    let mut live_props = None;

    if state.processes.is_running(&instance.id) {
        if let Some(adb_bin) = resolve_adb_path(&settings) {
            // 即使连接失败也继续读取；属性读取失败时审计自动退化为静态检查。
            let _ = adb::connect_adb(&adb_bin, instance.adb_port);
            live_props = adb::read_live_stealth_props(&adb_bin, instance.adb_port);
        }
    }

    Ok(crate::stealth::audit::evaluate_stealth(
        &instance,
        &qemu_bin,
        live_props.as_ref(),
    ))
}

#[tauri::command]
fn apply_stealth_script(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;

    let script = crate::stealth::audit::generate_resetprop_script(&instance.stealth);
    let output = adb::apply_resetprop_via_adb(&adb_bin, instance.adb_port, &script)?;
    state.processes.append_log(
        &instance.id,
        "[aetherdroid] resetprop 隐匿脚本已通过 ADB 执行".to_string(),
    );

    Ok(ActionResult {
        ok: true,
        message: format!("隐匿脚本已应用到实例“{}”", instance.name),
        details: Some(output),
    })
}

#[tauri::command]
fn export_stealth_bundle(
    state: State<'_, AppState>,
    instance_id: String,
    target_dir: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };

    let target_dir = target_dir.trim();
    if target_dir.is_empty() {
        return Err("请选择导出目录后再导出隐匿模块。".to_string());
    }

    let module_dir: PathBuf = PathBuf::from(target_dir).join("aether-stealth-module");
    fs::create_dir_all(&module_dir).map_err(|error| {
        format!(
            "创建导出目录失败（{}）：{}",
            module_dir.display(),
            error
        )
    })?;

    let qemu_bin =
        resolve_qemu_path(&settings).unwrap_or_else(|| QEMU_EXE.to_string());
    let whpx_available =
        instance.backend == EngineBackend::QemuWhpx && detector::detect_environment(&settings).whpx_available;
    let qemu_command = crate::stealth::qemu_stealth::format_command_preview(
        &qemu_bin,
        &instance,
        whpx_available,
    );

    let module_prop = build_module_prop(&instance);
    let service_script = build_service_script(&instance);
    let launch_bat = build_qemu_launch_bat(&qemu_command);
    let post_fs_data = build_post_fs_data_script(&instance);
    let system_prop = build_system_prop(&instance);
    let readme = build_bundle_readme(&instance);

    let module_prop_path = module_dir.join("module.prop");
    fs::write(&module_prop_path, module_prop.as_bytes()).map_err(|error| {
        format!(
            "写入 module.prop 失败（{}）：{}",
            module_prop_path.display(),
            error
        )
    })?;

    let service_script_path = module_dir.join("service.sh");
    fs::write(&service_script_path, service_script.as_bytes()).map_err(|error| {
        format!(
            "写入 service.sh 失败（{}）：{}",
            service_script_path.display(),
            error
        )
    })?;

    let launch_bat_path = module_dir.join("qemu-launch.bat");
    fs::write(&launch_bat_path, launch_bat.as_bytes()).map_err(|error| {
        format!(
            "写入 qemu-launch.bat 失败（{}）：{}",
            launch_bat_path.display(),
            error
        )
    })?;

    let post_fs_data_path = module_dir.join("post-fs-data.sh");
    fs::write(&post_fs_data_path, post_fs_data.as_bytes()).map_err(|error| {
        format!(
            "写入 post-fs-data.sh 失败（{}）：{}",
            post_fs_data_path.display(),
            error
        )
    })?;

    let system_prop_path = module_dir.join("system.prop");
    fs::write(&system_prop_path, system_prop.as_bytes()).map_err(|error| {
        format!(
            "写入 system.prop 失败（{}）：{}",
            system_prop_path.display(),
            error
        )
    })?;

    let readme_path = module_dir.join("README-INSTALL.txt");
    fs::write(&readme_path, readme.as_bytes()).map_err(|error| {
        format!(
            "写入 README-INSTALL.txt 失败（{}）：{}",
            readme_path.display(),
            error
        )
    })?;

    Ok(ActionResult {
        ok: true,
        message: format!("隐匿模块已导出到 {}", module_dir.display()),
        details: Some(format!(
            "{}\n{}\n{}\n{}\n{}\n{}\n目录：{}",
            module_prop_path.display(),
            service_script_path.display(),
            launch_bat_path.display(),
            post_fs_data_path.display(),
            system_prop_path.display(),
            readme_path.display(),
            module_dir.display()
        )),
    })
}

#[tauri::command]
fn install_runtime_tool(tool_id: String) -> Result<ActionResult, String> {
    installer::install_runtime_tool(&tool_id)
}

#[tauri::command]
fn create_qcow2_disk(
    state: State<'_, AppState>,
    disk_path: String,
    size_gb: u32,
) -> Result<ActionResult, String> {
    let settings = lock_config(state.inner()).settings.clone();
    let qemu_hint = resolve_qemu_path(&settings)
        .or_else(|| {
            let configured = settings.qemu_path.trim();
            (!configured.is_empty()).then(|| configured.to_string())
        })
        .unwrap_or_else(|| QEMU_EXE.to_string());
    installer::create_qcow2_disk(&qemu_hint, &disk_path, size_gb)
}

#[tauri::command]
fn simulate_realistic_battery(
    state: State<'_, AppState>,
    instance_id: String,
    level: u32,
    charging: bool,
    temp_tenths: u32,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::simulate_realistic_battery(&adb_bin, instance.adb_port, level, charging, temp_tenths)
        .map(|output| ActionResult {
            ok: true,
            message: format!("已为实例“{}”模拟拟真电池状态", instance.name),
            details: Some(output),
        })
        .map_err(|error| format!("实例“{}”：{}", instance.name, error))
}

#[tauri::command]
fn launch_scrcpy_advanced(
    state: State<'_, AppState>,
    req: ScrcpyLaunchRequest,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &req.instance_id)?;
        (instance, guard.settings.clone())
    };
    let scrcpy_bin = require_scrcpy_path(&settings)?;
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;

    let package = req
        .package_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let title = format!("AetherDroid - {}", instance.name);
    let max_fps = req.max_fps.unwrap_or(settings.scrcpy_max_fps);
    let bit_rate = req
        .bit_rate
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(settings.scrcpy_bit_rate.as_str());

    let message = adb::launch_scrcpy_advanced(
        &scrcpy_bin,
        Some(adb_bin.as_str()),
        instance.adb_port,
        &title,
        max_fps,
        bit_rate,
        package.as_deref(),
        req.always_on_top,
        req.borderless,
        req.stay_awake,
    )?;
    state
        .processes
        .append_log(&instance.id, format!("[aetherdroid] {}", message));

    Ok(ActionResult {
        ok: true,
        message,
        details: Some(format!(
            "设备：127.0.0.1:{}｜置顶={}｜无边框={}｜常亮={}",
            instance.adb_port, req.always_on_top, req.borderless, req.stay_awake
        )),
    })
}

#[tauri::command]
fn get_instance_logs(state: State<'_, AppState>, instance_id: String) -> Vec<String> {
    state.processes.get_logs(&instance_id)
}

#[tauri::command]
fn clone_instance(
    state: State<'_, AppState>,
    instance_id: String,
    new_name: String,
) -> Result<AndroidInstance, String> {
    let trimmed_name = new_name.trim();
    if trimmed_name.is_empty() {
        return Err("实例名称不能为空，请输入一个便于识别的名称。".to_string());
    }

    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    let source_index = find_instance_index(&next, &instance_id)?;
    let mut cloned = next.instances[source_index].clone();

    validate_instance_values(
        trimmed_name,
        cloned.cpu_cores,
        cloned.memory_mb,
        cloned.width,
        cloned.height,
        cloned.dpi,
        cloned.fps,
    )?;

    cloned.id = format!("inst-{}", uuid::Uuid::new_v4());
    cloned.name = trimmed_name.to_string();
    cloned.adb_port = allocate_adb_port(&next.instances);
    cloned.status = InstanceStatus::Stopped;
    cloned.pid = None;
    cloned.last_started_at = None;
    crate::stealth::profiles::randomize_identifiers(&mut cloned.stealth);

    next.instances.push(cloned.clone());
    commit_config(&mut guard, next)?;
    Ok(cloned)
}

#[tauri::command]
fn list_instance_snapshots(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<Vec<SnapshotInfo>, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let qemu_bin_hint = resolve_qemu_hint(&settings);
    snapshot::list_snapshots(&qemu_bin_hint, &instance.image_path)
}

#[tauri::command]
fn create_instance_snapshot(
    state: State<'_, AppState>,
    instance_id: String,
    tag: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let qemu_bin_hint = resolve_qemu_hint(&settings);
    snapshot::create_snapshot(&qemu_bin_hint, &instance.image_path, &tag)
}

#[tauri::command]
fn restore_instance_snapshot(
    state: State<'_, AppState>,
    instance_id: String,
    tag: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };

    if matches!(
        &instance.status,
        InstanceStatus::Running | InstanceStatus::Starting
    ) || state.processes.is_running(&instance.id)
    {
        return Err(format!(
            "实例“{}”当前正在运行，无法恢复快照。请先停止实例后再重试。",
            instance.name
        ));
    }

    let qemu_bin_hint = resolve_qemu_hint(&settings);
    snapshot::restore_snapshot(&qemu_bin_hint, &instance.image_path, &tag)
}

#[tauri::command]
fn delete_instance_snapshot(
    state: State<'_, AppState>,
    instance_id: String,
    tag: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let qemu_bin_hint = resolve_qemu_hint(&settings);
    snapshot::delete_snapshot(&qemu_bin_hint, &instance.image_path, &tag)
}

#[tauri::command]
fn push_file_to_instance(
    state: State<'_, AppState>,
    instance_id: String,
    local_path: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;
    let output = adb::push_file_to_device(
        &adb_bin,
        instance.adb_port,
        &local_path,
        "/sdcard/Download/",
    )?;
    state.processes.append_log(
        &instance.id,
        format!(
            "[aetherdroid] 已推送文件到 /sdcard/Download/：{}",
            local_path.trim()
        ),
    );

    Ok(ActionResult {
        ok: true,
        message: format!(
            "文件已推送到实例“{}”的 /sdcard/Download/ 目录",
            instance.name
        ),
        details: Some(output),
    })
}

#[tauri::command]
fn capture_instance_screenshot(
    state: State<'_, AppState>,
    instance_id: String,
    target_dir: String,
) -> Result<ActionResult, String> {
    let (instance, settings) = {
        let guard = lock_config(state.inner());
        let instance = find_instance(&guard, &instance_id)?;
        (instance, guard.settings.clone())
    };
    let adb_bin = require_adb_path(&settings)?;
    adb::connect_adb(&adb_bin, instance.adb_port)?;
    let saved_path = adb::capture_screenshot(&adb_bin, instance.adb_port, &target_dir)?;
    state.processes.append_log(
        &instance.id,
        format!("[aetherdroid] 截图已保存：{}", saved_path),
    );

    Ok(ActionResult {
        ok: true,
        message: format!("实例“{}”的截图已保存：{}", instance.name, saved_path),
        details: Some(saved_path),
    })
}

#[tauri::command]
fn get_stealth_scripts_preview(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<StealthScriptsPreview, String> {
    let instance = {
        let guard = lock_config(state.inner());
        find_instance(&guard, &instance_id)?
    };
    let service_sh = crate::stealth::audit::generate_resetprop_script(&instance.stealth);
    let post_fs_data_sh =
        crate::stealth::audit::generate_post_fs_data_script(&instance.stealth);
    let system_prop = crate::stealth::audit::generate_system_prop(&instance.stealth);

    Ok(StealthScriptsPreview {
        service_sh,
        post_fs_data_sh,
        system_prop,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            get_app_config,
            save_runtime_settings,
            detect_environment,
            get_host_telemetry,
            list_device_profiles,
            create_instance,
            update_instance,
            delete_instance,
            set_active_instance,
            randomize_instance_stealth,
            start_instance,
            stop_instance,
            launch_scrcpy,
            list_installed_apps,
            install_apk,
            uninstall_app,
            run_stealth_audit,
            apply_stealth_script,
            export_stealth_bundle,
            install_runtime_tool,
            create_qcow2_disk,
            simulate_realistic_battery,
            launch_scrcpy_advanced,
            get_instance_logs,
            clone_instance,
            list_instance_snapshots,
            create_instance_snapshot,
            restore_instance_snapshot,
            delete_instance_snapshot,
            push_file_to_instance,
            capture_instance_screenshot,
            get_stealth_scripts_preview
        ])
        .run(tauri::generate_context!())
        .expect("error while running AetherDroid");
}
