import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleStop,
  Copy,
  Cpu,
  Gauge,
  Info,
  Layers,
  Loader2,
  MonitorPlay,
  Play,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Smartphone,
  Terminal,
  TriangleAlert,
  Upload,
  Usb,
  XCircle,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  AndroidInstance,
  EnvironmentStatus,
  HostTelemetry,
  InstanceStatus,
  StealthAuditReport,
} from "../types/aether";
import { cn, formatMemory, gradeColor, type NavTab } from "../lib/utils";
import { api, isTauriRuntime, pickFile } from "../lib/api";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ProgressBar,
} from "../components/ui/Primitives";

const WHPX_ENABLE_COMMAND =
  "Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -NoRestart";

interface DashboardPageProps {
  instance: AndroidInstance | null;
  env: EnvironmentStatus | null;
  telemetry: HostTelemetry | null;
  audit: StealthAuditReport | null;
  logs: string[];
  onStart: () => void;
  onStop: () => void;
  onLaunchScrcpy: () => void;
  onRefreshLogs: () => void;
  onNavigate: (tab: NavTab) => void;
  busyAction: string | null;
}

const STATUS_META: Record<
  InstanceStatus,
  { label: string; dot: string; badge: string }
> = {
  stopped: {
    label: "已停止",
    dot: "bg-slate-500",
    badge: "border-slate-500/30 bg-slate-500/10 text-slate-300",
  },
  starting: {
    label: "启动中",
    dot: "animate-pulse bg-amber-400",
    badge: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  },
  running: {
    label: "运行中",
    dot: "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]",
    badge: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
  },
  error: {
    label: "异常",
    dot: "bg-rose-400",
    badge: "border-rose-400/30 bg-rose-400/10 text-rose-300",
  },
};

function MetricCard({
  icon: Icon,
  title,
  glow,
  children,
}: {
  icon: LucideIcon;
  title: string;
  glow: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="group relative overflow-hidden border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.28)] backdrop-blur-xl transition-colors duration-300 hover:border-white/[0.13]">
      <div
        className={cn(
          "pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full opacity-50 blur-3xl transition-opacity duration-300 group-hover:opacity-90",
          glow,
        )}
      />
      <CardContent className="relative p-5">
        <div className="flex items-start justify-between gap-3">
          <p className="pt-1 text-xs font-medium tracking-wide text-slate-400">
            {title}
          </p>
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.04] text-slate-300">
            <Icon className="h-4 w-4" />
          </div>
        </div>
        <div className="mt-2.5">{children}</div>
      </CardContent>
    </Card>
  );
}

function logLineClass(line: string): string {
  const lower = line.toLowerCase();
  if (
    lower.includes("error") ||
    lower.includes("fail") ||
    lower.includes("fatal") ||
    lower.includes("错误")
  ) {
    return "text-rose-300";
  }
  if (lower.includes("warn") || lower.includes("警告")) {
    return "text-amber-200";
  }
  if (
    lower.includes("success") ||
    lower.includes("ready") ||
    lower.includes("ok ") ||
    lower.includes("成功") ||
    lower.includes("已就绪")
  ) {
    return "text-emerald-300";
  }
  return "text-slate-300";
}

export function DashboardPage({
  instance,
  env,
  telemetry,
  audit,
  logs,
  onStart,
  onStop,
  onLaunchScrcpy,
  onRefreshLogs,
  onNavigate,
  busyAction,
}: DashboardPageProps) {
  const logRef = useRef<HTMLDivElement | null>(null);
  const [pushing, setPushing] = useState(false);
  const [whpxCopied, setWhpxCopied] = useState(false);
  const [quickStatus, setQuickStatus] = useState<{
    tone: "success" | "error" | "info";
    text: string;
  } | null>(null);

  useEffect(() => {
    const node = logRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [logs]);

  useEffect(() => {
    if (!quickStatus) return;
    const timer = window.setTimeout(() => setQuickStatus(null), 4800);
    return () => window.clearTimeout(timer);
  }, [quickStatus]);

  useEffect(() => {
    if (!whpxCopied) return;
    const timer = window.setTimeout(() => setWhpxCopied(false), 2400);
    return () => window.clearTimeout(timer);
  }, [whpxCopied]);

  const isWorking = busyAction !== null;
  const busyIs = (...keys: string[]) => {
    if (!busyAction) return false;
    const action = busyAction.toLowerCase();
    return keys.some((key) => action.includes(key));
  };

  const status = STATUS_META[instance?.status ?? "stopped"];
  const canStart =
    !!instance &&
    (instance.status === "stopped" || instance.status === "error") &&
    !isWorking;
  const canStop =
    !!instance &&
    (instance.status === "running" || instance.status === "starting") &&
    !isWorking;
  const canLaunchScrcpy =
    !!instance && instance.status === "running" && !isWorking;
  const canPushFile =
    !!instance && instance.status === "running" && !isWorking && !pushing;

  const handlePushFile = async () => {
    if (!instance || pushing) return;
    if (instance.status !== "running") {
      setQuickStatus({
        tone: "info",
        text: "实例尚未运行，请先启动后再推送文件。",
      });
      return;
    }
    if (!isTauriRuntime()) {
      setQuickStatus({
        tone: "info",
        text: "浏览器预览不支持读取本地文件，请在桌面端使用文件推送。",
      });
      return;
    }
    setPushing(true);
    setQuickStatus(null);
    try {
      const filePath = await pickFile([
        { name: "All Files", extensions: ["*"] },
      ]);
      if (!filePath) return;
      const result = await api.pushFileToInstance(instance.id, filePath);
      setQuickStatus({
        tone: result.ok ? "success" : "error",
        text: result.message || (result.ok ? "文件已推送到安卓设备" : "推送文件失败"),
      });
    } catch (error) {
      setQuickStatus({
        tone: "error",
        text:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "推送文件失败，请稍后重试",
      });
    } finally {
      setPushing(false);
    }
  };

  const handleCopyWhpxCommand = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(WHPX_ENABLE_COMMAND);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = WHPX_ENABLE_COMMAND;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        const copiedByFallback = document.execCommand("copy");
        document.body.removeChild(textarea);
        if (!copiedByFallback) {
          throw new Error("当前环境不支持写入剪贴板，请手动复制命令");
        }
      }
      setWhpxCopied(true);
      setQuickStatus({
        tone: "success",
        text: "已复制启用 WHPX 命令，请以管理员身份在 PowerShell 中运行并重启电脑。",
      });
    } catch (error) {
      setWhpxCopied(false);
      setQuickStatus({
        tone: "error",
        text:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "复制命令失败，请手动选择命令文本复制",
      });
    }
  };

  const gradeTone = gradeColor(audit?.grade ?? "D");
  const gradeIsCssColor = /^(#|rgba?\(|hsla?\()/.test(gradeTone);

  const coreReadiness = useMemo(() => {
    if (!env) return [];
    return [
      { key: "QEMU", ready: env.qemu.detected },
      { key: "ADB", ready: env.adb.detected },
      { key: "scrcpy", ready: env.scrcpy.detected },
      { key: "WHPX", ready: env.whpxAvailable },
    ];
  }, [env]);
  const readyCount = coreReadiness.filter((item) => item.ready).length;

  const checklist = useMemo<
    Array<{
      key: string;
      name: string;
      detail: string;
      hint: string;
      icon: LucideIcon;
      state: "ready" | "missing" | "optional";
    }>
  >(() => {
    if (!env) return [];
    return [
      {
        key: "qemu",
        name: "QEMU 虚拟化引擎",
        detail: env.qemu.version ?? "未检测到可执行文件",
        hint: "承载实例的 CPU、内存与设备模拟",
        icon: Cpu,
        state: env.qemu.detected ? "ready" : "missing",
      },
      {
        key: "adb",
        name: "ADB 调试桥",
        detail: env.adb.version ?? "未检测到可执行文件",
        hint: "应用管理、脚本下发与实时体检",
        icon: Usb,
        state: env.adb.detected ? "ready" : "missing",
      },
      {
        key: "scrcpy",
        name: "scrcpy 投屏引擎",
        detail: env.scrcpy.version ?? "未检测到可执行文件",
        hint: "低延迟窗口投屏与键鼠控制",
        icon: MonitorPlay,
        state: env.scrcpy.detected ? "ready" : "missing",
      },
      {
        key: "whpx",
        name: "WHPX 硬件加速",
        detail: env.whpxAvailable
          ? "Windows Hypervisor Platform 已启用"
          : "未启用，实例性能可能受限",
        hint: env.whpxHint || "在 Windows 可选功能中启用虚拟机平台",
        icon: Zap,
        state: env.whpxAvailable ? "ready" : "missing",
      },
      {
        key: "wsa",
        name: "WSA 实验后端",
        detail: env.wsaDetected
          ? "已检测到 Windows Subsystem for Android"
          : "未安装；不影响 QEMU + WHPX 主后端",
        hint: "仅在实例选择 WSA 后端时需要",
        icon: Layers,
        state: env.wsaDetected ? "ready" : "optional",
      },
    ];
  }, [env]);

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-5 pb-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-blue-400 shadow-[0_0_10px_rgba(96,165,250,0.9)]" />
            <span className="text-[11px] font-medium tracking-[0.2em] text-slate-500">
              CONTROL CENTER
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            控制台
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            AetherDroid 本地运行总览，集中掌握实例、隐匿评分与宿主机状态。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge className="border-white/[0.08] bg-white/[0.04] text-slate-300">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400" />
            本地运行
          </Badge>
          {audit && (
            <Badge className="border-white/[0.08] bg-white/[0.04] text-slate-300">
              隐匿体检 {audit.checkedAt}
            </Badge>
          )}
        </div>
      </header>

      {env && !env.whpxAvailable && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <TriangleAlert
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-300"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-xs font-medium text-amber-100">
                WHPX 硬件加速尚未启用
              </p>
              <p className="mt-0.5 text-[11px] leading-5 text-amber-100/70">
                {env.whpxHint ||
                  "QEMU 实例将以软件模拟方式运行，性能可能受限。"}
                以管理员身份打开 PowerShell 并执行下面的命令，随后重启电脑。
              </p>
              <code className="mt-1.5 block select-all break-all rounded-md border border-white/[0.06] bg-black/30 px-2 py-1 font-mono text-[11px] text-amber-100/90">
                {WHPX_ENABLE_COMMAND}
              </code>
            </div>
          </div>
          <Button
            variant="outline"
            onClick={() => void handleCopyWhpxCommand()}
            className="h-8 shrink-0 self-start rounded-lg border-amber-300/25 bg-amber-400/10 px-3 text-xs text-amber-100 hover:bg-amber-400/20 sm:self-center"
          >
            {whpxCopied ? (
              <Check className="h-3.5 w-3.5 text-emerald-300" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {whpxCopied ? "已复制命令" : "复制启用 WHPX 命令"}
          </Button>
        </div>
      )}

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          icon={Smartphone}
          title="实例状态与帧率"
          glow="bg-blue-500/30"
        >
          <div className="flex items-center gap-2.5">
            <span className={cn("h-2 w-2 rounded-full", status.dot)} />
            <span className="text-2xl font-semibold tracking-tight text-white">
              {instance ? status.label : "未配置"}
            </span>
            {instance && (
              <Badge className={cn("ml-auto", status.badge)}>
                {instance.fps} FPS
              </Badge>
            )}
          </div>
          <p className="mt-1.5 truncate text-sm text-slate-300">
            {instance ? instance.name : "请先在实例管理中创建 Android 实例"}
          </p>
          <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Gauge className="h-3.5 w-3.5" />
              {instance ? `${instance.fps} FPS` : "-- FPS"}
            </span>
            <span className="font-mono">
              {instance
                ? `${instance.width} × ${instance.height}`
                : "未设置分辨率"}
            </span>
          </div>
        </MetricCard>

        <MetricCard
          icon={ShieldCheck}
          title="隐匿评分"
          glow="bg-emerald-500/25"
        >
          <div className="flex items-end justify-between gap-3">
            <div className="flex items-baseline gap-1">
              <span
                className={cn(
                  "text-3xl font-semibold tracking-tight text-white",
                  !gradeIsCssColor && audit ? gradeTone : "",
                )}
                style={
                  gradeIsCssColor && audit
                    ? { color: gradeTone }
                    : undefined
                }
              >
                {audit ? audit.score : "--"}
              </span>
              <span className="text-sm text-slate-500">/ 100</span>
            </div>
            {audit ? (
              <span
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-lg font-bold",
                  !gradeIsCssColor && gradeTone,
                )}
                style={
                  gradeIsCssColor ? { color: gradeTone } : undefined
                }
                title={`隐匿等级 ${audit.grade}`}
              >
                {audit.grade}
              </span>
            ) : (
              <Badge className="border-white/10 bg-white/[0.04] text-slate-400">
                待体检
              </Badge>
            )}
          </div>
          <div className="mt-3">
            <ProgressBar value={audit?.score ?? 0} />
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-slate-400">
            <span>
              {audit
                ? audit.liveAdbChecked
                  ? "已结合实时 ADB 体检"
                  : "静态配置体检（未连接 ADB）"
                : "尚未运行隐匿体检"}
            </span>
            <button
              type="button"
              onClick={() => onNavigate("stealth")}
              className="inline-flex items-center gap-0.5 font-medium text-blue-300 transition-colors hover:text-blue-200"
            >
              查看
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </MetricCard>

        <MetricCard
          icon={Activity}
          title="宿主机遥测"
          glow="bg-violet-500/25"
        >
          <div className="flex items-end justify-between gap-3">
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-semibold tracking-tight text-white">
                {telemetry ? telemetry.cpuUsagePercent.toFixed(1) : "--"}
              </span>
              <span className="text-sm text-slate-500">% CPU</span>
            </div>
            <span className="pb-1 text-xs text-slate-400">
              {telemetry
                ? `${telemetry.runningInstances} 个实例运行中`
                : "遥测不可用"}
            </span>
          </div>
          <div className="mt-3">
            <ProgressBar
              value={Math.min(100, Math.max(0, telemetry?.cpuUsagePercent ?? 0))}
            />
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-slate-400">
            <span>宿主机内存</span>
            <span className="font-mono text-slate-300">
              {telemetry
                ? `${formatMemory(telemetry.memoryUsedMb)} / ${formatMemory(telemetry.memoryTotalMb)}`
                : "--"}
            </span>
          </div>
        </MetricCard>

        <MetricCard
          icon={Zap}
          title="WHPX 加速与组件就绪度"
          glow="bg-amber-500/20"
        >
          <div className="flex items-end justify-between gap-2">
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-semibold tracking-tight text-white">
                {env ? `${readyCount}/4` : "--"}
              </span>
              <span className="text-sm text-slate-500">核心就绪</span>
            </div>
            <Badge
              className={cn(
                env?.whpxAvailable
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                  : "border-amber-400/30 bg-amber-400/10 text-amber-300",
              )}
            >
              {env
                ? env.whpxAvailable
                  ? "WHPX 已启用"
                  : "WHPX 未就绪"
                : "检测中"}
            </Badge>
          </div>
          <div className="mt-4 grid grid-cols-4 gap-1.5">
            {coreReadiness.map((item) => (
              <div key={item.key} className="space-y-1.5">
                <div
                  className={cn(
                    "h-1.5 rounded-full",
                    item.ready ? "bg-blue-400" : "bg-white/10",
                  )}
                />
                <p className="truncate text-center text-[10px] text-slate-500">
                  {item.key}
                </p>
              </div>
            ))}
          </div>
          {!env && (
            <p className="mt-2 text-xs text-slate-500">等待环境检测结果…</p>
          )}
        </MetricCard>
      </section>

      <Card className="overflow-hidden border-white/[0.07] bg-gradient-to-r from-[#131a2a]/90 via-[#121724]/85 to-[#151426]/85 shadow-[0_12px_36px_rgba(0,0,0,0.25)] backdrop-blur-xl">
        <CardContent className="p-5">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-blue-400/20 bg-blue-500/15 text-blue-300">
              <Rocket className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-medium text-slate-100">快捷控制</p>
              <p className="mt-0.5 text-xs text-slate-400">
                {instance
                  ? `${instance.name} · ${instance.backend === "qemu_whpx" ? "QEMU + WHPX" : "WSA"} · ADB ${instance.adbPort}`
                  : "创建实例后，可在这里一键启动、停止或投屏"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={onStart}
              disabled={!canStart}
              className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
            >
              {busyIs("start") ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              启动实例
            </Button>
            <Button
              variant="secondary"
              onClick={onStop}
              disabled={!canStop}
              className="h-9 rounded-lg border border-white/[0.08] bg-white/[0.05] px-4 text-slate-200 hover:bg-white/[0.09]"
            >
              {busyIs("stop") ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CircleStop className="h-4 w-4" />
              )}
              停止
            </Button>
            <Button
              variant="outline"
              onClick={onLaunchScrcpy}
              disabled={!canLaunchScrcpy}
              className="h-9 rounded-lg border-white/[0.1] bg-transparent px-4 text-slate-200 hover:bg-white/[0.06]"
            >
              {busyIs("scrcpy") ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <MonitorPlay className="h-4 w-4" />
              )}
              scrcpy 投屏
            </Button>
            <Button
              variant="outline"
              onClick={() => void handlePushFile()}
              disabled={!canPushFile}
              className="h-9 rounded-lg border-white/[0.1] bg-transparent px-4 text-slate-200 hover:bg-white/[0.06]"
            >
              {pushing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              推送文件到安卓
            </Button>
            <Button
              variant="ghost"
              onClick={() => onNavigate("stealth")}
              className="h-9 rounded-lg px-3 text-blue-300 hover:bg-blue-500/10 hover:text-blue-200"
            >
              <ShieldCheck className="h-4 w-4" />
              隐匿实验室
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
          </div>
          {quickStatus && (
            <p
              role={quickStatus.tone === "error" ? "alert" : "status"}
              className={cn(
                "mt-3 flex items-start gap-1.5 break-words text-xs leading-5",
                quickStatus.tone === "success" && "text-emerald-300",
                quickStatus.tone === "error" && "text-rose-300",
                quickStatus.tone === "info" && "text-slate-300",
              )}
            >
              {quickStatus.tone === "success" ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : quickStatus.tone === "error" ? (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span className="min-w-0">{quickStatus.text}</span>
            </p>
          )}
        </CardContent>
      </Card>

      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl xl:col-span-5">
          <CardHeader className="flex-row items-start justify-between space-y-0 p-5 pb-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-[15px] font-medium text-slate-100">
                <Layers className="h-4 w-4 text-blue-300" />
                开源运行时就绪清单
              </CardTitle>
              <CardDescription className="mt-1 text-xs text-slate-400">
                全部组件在本地执行，不依赖云端模拟器。
              </CardDescription>
            </div>
            <Badge className="border-white/[0.08] bg-white/[0.04] text-slate-300">
              {env ? `${readyCount}/4 核心就绪` : "等待检测"}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-1.5 p-3 pt-0">
            {!env ? (
              <div className="flex items-center gap-3 rounded-xl border border-dashed border-white/10 bg-white/[0.02] p-4 text-sm text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-blue-300" />
                正在读取宿主机运行环境…
              </div>
            ) : (
              checklist.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.key}
                    className="flex items-start gap-3 rounded-xl border border-transparent px-3 py-2.5 transition-colors hover:border-white/[0.06] hover:bg-white/[0.025]"
                  >
                    <div
                      className={cn(
                        "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                        item.state === "ready" &&
                          "border-emerald-400/15 bg-emerald-400/10 text-emerald-300",
                        item.state === "missing" &&
                          "border-rose-400/15 bg-rose-400/10 text-rose-300",
                        item.state === "optional" &&
                          "border-white/[0.08] bg-white/[0.04] text-slate-400",
                      )}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-medium text-slate-200">
                          {item.name}
                        </p>
                        {item.state === "ready" ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            已就绪
                          </span>
                        ) : item.state === "missing" ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-rose-300">
                            <XCircle className="h-3.5 w-3.5" />
                            未检测到
                          </span>
                        ) : (
                          <span className="shrink-0 text-[11px] font-medium text-slate-500">
                            可选
                          </span>
                        )}
                      </div>
                      <p
                        className="mt-0.5 line-clamp-1 text-xs text-slate-300"
                        title={item.detail}
                      >
                        {item.detail}
                      </p>
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-slate-500">
                        {item.hint}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
            {env && (
              <div className="mx-3 mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
                <span>系统版本：{env.osVersion}</span>
                <button
                  type="button"
                  onClick={() => onNavigate("settings")}
                  className="inline-flex items-center gap-0.5 font-medium text-blue-300 transition-colors hover:text-blue-200"
                >
                  配置运行时路径
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl xl:col-span-7">
          <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-white/[0.06] px-5 py-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-emerald-300" />
              <CardTitle className="text-[15px] font-medium text-slate-100">
                运行日志
              </CardTitle>
              <Badge className="border-white/[0.08] bg-white/[0.04] font-mono text-[10px] text-slate-400">
                {logs.length} 行
              </Badge>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={onRefreshLogs}
              disabled={!instance || isWorking}
              className="h-8 rounded-lg px-2.5 text-xs text-slate-300 hover:bg-white/[0.06] hover:text-white"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  busyIs("log") && "animate-spin",
                )}
              />
              刷新日志
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <div
              ref={logRef}
              className="h-[336px] overflow-auto bg-[#06090f] p-4 font-mono text-[11.5px] leading-6 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-white/10"
            >
              {logs.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.06] bg-white/[0.025]">
                    <Terminal className="h-5 w-5 text-slate-600" />
                  </div>
                  <p className="mt-3 text-sm text-slate-400">暂无运行日志</p>
                  <p className="mt-1 max-w-xs text-xs leading-5 text-slate-600">
                    {instance
                      ? "启动实例后，QEMU 与 ADB 的输出会显示在这里。"
                      : "创建并激活实例后，即可查看启动与运行日志。"}
                  </p>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {logs.map((line, index) => (
                    <div
                      key={`${index}-${line.slice(0, 24)}`}
                      className="flex gap-4 rounded px-1.5 transition-colors hover:bg-white/[0.03]"
                    >
                      <span className="w-8 shrink-0 select-none text-right text-slate-700">
                        {String(index + 1).padStart(3, "0")}
                      </span>
                      <span
                        className={cn(
                          "min-w-0 whitespace-pre-wrap break-all",
                          logLineClass(line),
                        )}
                      >
                        {line || " "}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
