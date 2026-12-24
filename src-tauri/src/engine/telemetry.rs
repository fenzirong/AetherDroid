use std::sync::{Mutex, MutexGuard};

use sysinfo::System;

use crate::models::HostTelemetry;

/// 宿主机 CPU / 内存实时遥测采集器。
pub struct TelemetryCollector {
    system: Mutex<System>,
}

impl TelemetryCollector {
    pub fn new() -> Self {
        Self {
            system: Mutex::new(System::new_all()),
        }
    }

    fn lock_system(&self) -> MutexGuard<'_, System> {
        self.system
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 刷新并采集当前宿主机资源占用，附带当前运行中的实例数量。
    pub fn collect(&self, running_instances: u32) -> HostTelemetry {
        let mut system = self.lock_system();
        system.refresh_cpu_usage();
        system.refresh_memory();

        let cpu_usage_percent = system.global_cpu_usage().clamp(0.0, 100.0);
        let memory_used_mb = system.used_memory() / (1024 * 1024);
        let memory_total_mb = system.total_memory() / (1024 * 1024);

        HostTelemetry {
            cpu_usage_percent,
            memory_used_mb,
            memory_total_mb,
            running_instances,
            timestamp: chrono::Local::now().to_rfc3339(),
        }
    }
}

impl Default for TelemetryCollector {
    fn default() -> Self {
        Self::new()
    }
}
