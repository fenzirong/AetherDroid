use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use crate::models::AndroidInstance;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 每个实例最多保留的日志行数。
const MAX_LOG_LINES: usize = 200;

fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn push_log(logs: &Mutex<HashMap<String, Vec<String>>>, instance_id: &str, line: String) {
    let mut guard = lock_or_recover(logs);
    let entry = guard.entry(instance_id.to_string()).or_default();
    entry.push(line);
    if entry.len() > MAX_LOG_LINES {
        let excess = entry.len() - MAX_LOG_LINES;
        entry.drain(0..excess);
    }
}

fn spawn_log_reader<R: Read + Send + 'static>(
    reader: R,
    instance_id: String,
    logs: Arc<Mutex<HashMap<String, Vec<String>>>>,
    stream_name: &'static str,
) {
    thread::spawn(move || {
        let buffered = BufReader::new(reader);
        for line in buffered.lines() {
            match line {
                Ok(text) => {
                    let text = text.trim_end().to_string();
                    if !text.is_empty() {
                        push_log(
                            &logs,
                            &instance_id,
                            format!("[{}] {}", stream_name, text),
                        );
                    }
                }
                Err(_) => break,
            }
        }
    });
}

/// 管理 QEMU 子进程及其输出日志。
pub struct ProcessManager {
    processes: Arc<Mutex<HashMap<String, Child>>>,
    logs: Arc<Mutex<HashMap<String, Vec<String>>>>,
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            processes: Arc::new(Mutex::new(HashMap::new())),
            logs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 启动实例对应的 QEMU 进程，返回子进程 PID。
    pub fn start_instance(
        &self,
        instance: &AndroidInstance,
        qemu_bin: &str,
        use_whpx: bool,
    ) -> Result<u32, String> {
        let qemu_bin = qemu_bin.trim();
        if qemu_bin.is_empty() {
            return Err(
                "QEMU 可执行文件路径为空，请先在“设置”中配置 qemu-system-x86_64.exe 的路径。"
                    .to_string(),
            );
        }
        if !Path::new(qemu_bin).is_file() {
            return Err(format!(
                "未找到 QEMU 可执行文件：{}。请确认 QEMU 已安装，或在“设置”中重新选择 qemu-system-x86_64.exe。",
                qemu_bin
            ));
        }

        let image_path = instance.image_path.trim();
        if image_path.is_empty() {
            return Err(format!(
                "实例“{}”尚未配置 Android 镜像路径，请先选择镜像文件后再启动。",
                instance.name
            ));
        }
        if !Path::new(image_path).is_file() {
            return Err(format!(
                "实例镜像文件不存在：{}。请检查镜像路径是否正确，或重新下载并选择 Android 镜像。",
                image_path
            ));
        }

        // 先清理已退出但仍留在表中的旧子进程，并阻止重复启动。
        {
            let mut processes = lock_or_recover(&self.processes);
            let mut already_running = false;

            if let Some(child) = processes.get_mut(&instance.id) {
                match child.try_wait() {
                    Ok(None) => already_running = true,
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }

            if already_running {
                return Err(format!("实例“{}”已在运行中，请先停止后再重新启动。", instance.name));
            }
            processes.remove(&instance.id);
        }

        let args = crate::stealth::qemu_stealth::build_qemu_args(instance, use_whpx);
        let mut command = Command::new(qemu_bin);
        command
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);

        let mut child = command.spawn().map_err(|error| {
            format!(
                "启动 QEMU 失败（{}）：{}。请检查 QEMU 安装、镜像路径以及 WHPX 加速是否可用。",
                qemu_bin, error
            )
        })?;

        let pid = child.id();

        {
            let mut logs = lock_or_recover(&self.logs);
            logs.insert(instance.id.clone(), Vec::new());
        }
        self.append_log(
            &instance.id,
            format!(
                "[aetherdroid] 启动实例“{}”（PID {}），WHPX={}",
                instance.name, pid, use_whpx
            ),
        );
        self.append_log(
            &instance.id,
            format!("[aetherdroid] QEMU: {} {}", qemu_bin, args.join(" ")),
        );

        if let Some(stdout) = child.stdout.take() {
            spawn_log_reader(
                stdout,
                instance.id.clone(),
                Arc::clone(&self.logs),
                "stdout",
            );
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_reader(
                stderr,
                instance.id.clone(),
                Arc::clone(&self.logs),
                "stderr",
            );
        }

        {
            let mut processes = lock_or_recover(&self.processes);
            processes.insert(instance.id.clone(), child);
        }

        Ok(pid)
    }

    /// 停止实例对应的 QEMU 进程。返回 `true` 表示确实终止了一个运行中的进程。
    pub fn stop_instance(&self, instance_id: &str) -> Result<bool, String> {
        let child = {
            let mut processes = lock_or_recover(&self.processes);
            processes.remove(instance_id)
        };

        let Some(mut child) = child else {
            return Ok(false);
        };

        match child.try_wait() {
            Ok(Some(_)) => return Ok(false),
            Ok(None) => {}
            Err(error) => {
                return Err(format!("检查实例进程状态失败：{}", error));
            }
        }

        match child.kill() {
            Ok(()) => {
                child
                    .wait()
                    .map_err(|error| format!("等待 QEMU 进程退出失败：{}", error))?;
                self.append_log(
                    instance_id,
                    format!("[aetherdroid] 已停止实例进程（PID {}）", child.id()),
                );
                Ok(true)
            }
            Err(error) => {
                // 进程可能恰好在 try_wait 与 kill 之间自行退出。
                match child.try_wait() {
                    Ok(Some(_)) => Ok(false),
                    _ => {
                        let _ = child.wait();
                        Err(format!("停止 QEMU 进程失败：{}", error))
                    }
                }
            }
        }
    }

    /// 判断实例进程是否仍在运行；同时清理已经退出的进程句柄。
    pub fn is_running(&self, instance_id: &str) -> bool {
        let mut processes = lock_or_recover(&self.processes);
        let mut remove = false;

        let running = if let Some(child) = processes.get_mut(instance_id) {
            match child.try_wait() {
                Ok(None) => true,
                _ => {
                    remove = true;
                    false
                }
            }
        } else {
            false
        };

        if remove {
            processes.remove(instance_id);
        }

        running
    }

    /// 返回当前仍在运行的实例数量。
    pub fn running_count(&self) -> u32 {
        let mut processes = lock_or_recover(&self.processes);
        let mut dead_ids = Vec::new();
        let mut count = 0u32;

        for (instance_id, child) in processes.iter_mut() {
            match child.try_wait() {
                Ok(None) => count += 1,
                _ => dead_ids.push(instance_id.clone()),
            }
        }

        for instance_id in dead_ids {
            processes.remove(&instance_id);
        }

        count
    }

    /// 读取指定实例的日志快照（最多 200 行）。
    pub fn get_logs(&self, instance_id: &str) -> Vec<String> {
        let logs = lock_or_recover(&self.logs);
        logs.get(instance_id).cloned().unwrap_or_default()
    }

    /// 追加一行日志，超出 200 行时丢弃最旧的行。
    pub fn append_log(&self, instance_id: &str, line: String) {
        push_log(&self.logs, instance_id, line);
    }
}

impl Default for ProcessManager {
    fn default() -> Self {
        Self::new()
    }
}
