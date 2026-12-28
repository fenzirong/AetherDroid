import { useEffect, useState } from "react";
import { Camera, Cpu, Loader2, MemoryStick, Menu } from "lucide-react";
import type {
  AndroidInstance,
  EnvironmentStatus,
  HostTelemetry,
} from "../types/aether";
import { cn, formatMemory, type NavTab } from "../lib/utils";
import { api, isTauriRuntime, pickFolder } from "../lib/api";

const TAB_META: Record<NavTab, { title: string; subtitle: string }> = {
  dashboard: {
    title: "仪表盘",
    subtitle: "掌控虚拟设备运行状态与隐身健康度",
  },
  apps: {
    title: "应用管理",
    subtitle: "安装、查看并管理实例内的 Android 应用",
  },
  stealth: {
    title: "隐身实验室",
    subtitle: "设备指纹随机化、反检测审计与诊断包导出",
  },
  instances: {
    title: "实例队列",
    subtitle: "创建并编排 QEMU / WSA 虚拟设备实例",
  },
  settings: {
    title: "运行设置",
    subtitle: "检测本地工具链并调整引擎与投屏参数",
  },
};

export interface TopBarProps {
  activeTab: NavTab;
  env: EnvironmentStatus | null;
  telemetry: HostTelemetry | null;
  onMenuClick: () => void;
  /** 可选：由调用方注入当前实例；缺省时在点击截图时从配置中解析。 */
  activeInstance?: AndroidInstance | null;
}

export function TopBar({
  activeTab,
  env,
  telemetry,
  onMenuClick,
  activeInstance = null,
}: TopBarProps) {
  const meta = TAB_META[activeTab];
  const whpxReady = env?.whpxAvailable === true;
  const cpuPercent =
    telemetry === null ? null : Math.min(100, Math.max(0, Math.round(telemetry.cpuUsagePercent)));
  const memoryUsed = telemetry === null ? "--" : formatMemory(telemetry.memoryUsedMb);
  const memoryTotal =
    telemetry === null ? "--" : formatMemory(telemetry.memoryTotalMb);
  const runningCount = telemetry?.runningInstances ?? 0;

  const [capturing, setCapturing] = useState(false);
  const [shotStatus, setShotStatus] = useState<{
    tone: "success" | "error" | "info";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!shotStatus) return;
    const timer = window.setTimeout(() => setShotStatus(null), 4600);
    return () => window.clearTimeout(timer);
  }, [shotStatus]);

  const handleCapture = async () => {
    if (capturing) return;
    setCapturing(true);
    setShotStatus(null);
    try {
      let target = activeInstance;
      if (!target) {
        const config = await api.getAppConfig();
        target =
          config.instances.find(
            (item) => item.id === config.activeInstanceId,
          ) ?? null;
      }
      if (!target) {
        setShotStatus({
          tone: "info",
          text: "请先选择或创建一个 Android 实例",
        });
        return;
      }
      if (!isTauriRuntime()) {
        setShotStatus({
          tone: "info",
          text: "浏览器预览不支持保存本地截图，请在桌面端使用",
        });
        return;
      }
      const dir = await pickFolder();
      if (!dir) return;
      const result = await api.captureInstanceScreenshot(target.id, dir);
      setShotStatus({
        tone: result.ok ? "success" : "error",
        text: result.message || (result.ok ? "实例截图已保存" : "截图失败"),
      });
    } catch (error) {
      setShotStatus({
        tone: "error",
        text:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "截图失败，请稍后重试",
      });
    } finally {
      setCapturing(false);
    }
  };

  return (
    <header className="relative z-30 flex h-[72px] shrink-0 items-center gap-3 border-b border-white/[0.06] bg-zinc-950/70 px-4 backdrop-blur-2xl sm:px-6 lg:px-8">
      <button
        type="button"
        onClick={onMenuClick}
        aria-label="打开导航菜单"
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 lg:hidden"
      >
        <Menu className="h-4 w-4" aria-hidden="true" />
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="hidden text-[11px] font-medium text-zinc-600 sm:inline">
            AetherDroid
          </span>
          <span className="hidden text-zinc-700 sm:inline" aria-hidden="true">
            /
          </span>
          <h1 className="truncate text-[17px] font-semibold tracking-tight text-zinc-50 sm:text-lg">
            {meta.title}
          </h1>
        </div>
        <p className="hidden truncate text-[11px] leading-4 text-zinc-500 sm:block">
          {meta.subtitle}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {/* One-click screenshot */}
        <button
          type="button"
          onClick={() => void handleCapture()}
          disabled={capturing}
          aria-label="一键截图"
          title="选择保存目录并截取当前实例画面"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 disabled:pointer-events-none disabled:opacity-60"
        >
          {capturing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" aria-hidden="true" />
          ) : (
            <Camera className="h-3.5 w-3.5 text-indigo-300" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">一键截图</span>
        </button>
        {shotStatus && (
          <span
            role={shotStatus.tone === "error" ? "alert" : "status"}
            title={shotStatus.text}
            className={cn(
              "hidden max-w-[200px] truncate rounded-full border px-2 py-1 text-[11px] font-medium md:inline-block",
              shotStatus.tone === "success" &&
                "border-emerald-400/20 bg-emerald-400/[0.08] text-emerald-300",
              shotStatus.tone === "error" &&
                "border-rose-400/25 bg-rose-500/[0.09] text-rose-300",
              shotStatus.tone === "info" &&
                "border-white/10 bg-white/[0.04] text-zinc-300",
            )}
          >
            {shotStatus.text}
          </span>
        )}

        {/* WHPX readiness */}
        <div
          title={env?.whpxHint ?? "正在检测硬件虚拟化能力"}
          className={cn(
            "hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium md:inline-flex",
            env === null
              ? "border-white/10 bg-white/[0.03] text-zinc-400"
              : whpxReady
                ? "border-emerald-400/15 bg-emerald-400/[0.06] text-emerald-300"
                : "border-amber-400/20 bg-amber-400/[0.06] text-amber-300",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              env === null && "animate-pulse bg-zinc-500",
              env !== null &&
                (whpxReady
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                  : "bg-amber-400"),
            )}
          />
          {env === null
            ? "环境检测中"
            : whpxReady
              ? "WHPX 加速就绪"
              : "WHPX 不可用"}
        </div>

        {/* Telemetry cluster */}
        <div
          className="hidden items-center gap-3 rounded-xl border border-white/[0.07] bg-zinc-900/60 px-3 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.035)] sm:flex"
          aria-label="宿主机遥测"
        >
          <div
            className="flex items-center gap-1.5"
            title="宿主机 CPU 使用率"
          >
            <Cpu className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
            <span className="text-[10px] uppercase tracking-wider text-zinc-500">
              CPU
            </span>
            <span className="w-9 text-right font-mono text-[11px] text-zinc-200">
              {cpuPercent === null ? "--" : `${cpuPercent}%`}
            </span>
          </div>

          <span className="h-3 w-px bg-white/10" aria-hidden="true" />

          <div
            className="flex items-center gap-1.5"
            title={`宿主机内存：${memoryUsed} / ${memoryTotal}`}
          >
            <MemoryStick
              className="h-3.5 w-3.5 text-emerald-400"
              aria-hidden="true"
            />
            <span className="font-mono text-[11px] text-zinc-200">
              {memoryUsed}
              <span className="text-zinc-600"> / {memoryTotal}</span>
            </span>
          </div>

          <span className="h-3 w-px bg-white/10" aria-hidden="true" />

          <div
            className="flex items-center gap-1.5"
            title="当前运行的实例数量"
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                runningCount > 0
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                  : "bg-zinc-600",
              )}
            />
            <span className="text-[11px] text-zinc-400">
              <span className="font-mono text-zinc-200">{runningCount}</span>{" "}
              运行中
            </span>
          </div>
        </div>

        {/* Compact mobile telemetry */}
        <div
          className="flex items-center gap-1.5 rounded-lg border border-white/[0.07] bg-zinc-900/60 px-2 py-1.5 font-mono text-[11px] text-zinc-200 sm:hidden"
          title="宿主机 CPU 使用率"
        >
          <Cpu className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
          {cpuPercent === null ? "--" : `${cpuPercent}%`}
        </div>
      </div>
    </header>
  );
}
