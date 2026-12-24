pub mod engine;
pub mod models;
pub mod stealth;
pub mod storage;

use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use tauri::State;

use crate::engine::adb;
use crate::engine::detector::{
    self, resolve_binary, ADB_COMMON_PATHS, ADB_EXE, QEMU_COMMON_PATHS, QEMU_EXE,
    SCRCPY_COMMON_PATHS, SCRCPY_EXE,
};
use crate::engine::qemu::ProcessManager;
use crate::engine::telemetry::TelemetryCollector;
use crate::models::{
    ActionResult, AndroidAppInfo, AndroidInstance, AppConfig, CreateInstanceRequest,
    DeviceProfileTemplate, EngineBackend, EnvironmentStatus, HostTelemetry, InstanceStatus,
    RuntimeSettings, StealthAuditReport,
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
    *guard = next.clone();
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
    let mut normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    if !normalized.starts_with("#!") {
        normalized = format!("#!/system/bin/sh\n{}", normalized);
    }
    if !normalized.ends_with('\n') {
        normalized.push('\n');
    }
    normalized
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
pub fn get_app_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    Ok(lock_config(state.inner()).clone())
}

#[tauri::command]
pub fn save_runtime_settings(
    state: State<'_, AppState>,
    settings: RuntimeSettings,
) -> Result<AppConfig, String> {
    let mut guard = lock_config(state.inner());
    let mut next = guard.clone();
    next.settings = settings;
    commit_config(&mut guard, next)
}

#[tauri::command]
pub fn detect_environment(state: State<'_, AppState>) -> EnvironmentStatus {
    let settings = lock_config(state.inner()).settings.clone();
    detector::detect_environment(&settings)
}

#[tauri::command]
pub fn get_host_telemetry(state: State<'_, AppState>) -> HostTelemetry {
    let running_instances = state.processes.running_count();
    state.telemetry.collect(running_instances)
}

#[tauri::command]
pub fn list_device_profiles() -> Vec<DeviceProfileTemplate> {
    crate::stealth::profiles::list_templates()
}

#[tauri::command]
pub fn create_instance(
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
pub fn update_instance(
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
pub fn delete_instance(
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
pub fn set_active_instance(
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
pub fn randomize_instance_stealth(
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
pub fn start_instance(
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
pub fn stop_instance(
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
pub fn launch_scrcpy(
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
pub fn list_installed_apps(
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
pub fn install_apk(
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
pub fn uninstall_app(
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
pub fn run_stealth_audit(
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
pub fn apply_stealth_script(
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
pub fn export_stealth_bundle(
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

    Ok(ActionResult {
        ok: true,
        message: format!("隐匿模块已导出到 {}", module_dir.display()),
        details: Some(format!(
            "{}\n{}\n{}\n目录：{}",
            module_prop_path.display(),
            service_script_path.display(),
            launch_bat_path.display(),
            module_dir.display()
        )),
    })
}

#[tauri::command]
pub fn get_instance_logs(state: State<'_, AppState>, instance_id: String) -> Vec<String> {
    state.processes.get_logs(&instance_id)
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
            get_instance_logs
        ])
        .run(tauri::generate_context!())
        .expect("error while running AetherDroid");
}
