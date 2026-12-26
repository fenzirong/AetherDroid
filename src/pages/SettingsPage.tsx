import { useEffect, useMemo, useState } from "react";
import {
  Box,
  CheckCircle2,
  Cpu,
  Disc3,
  Download,
  ExternalLink,
  FolderOpen,
  Gauge,
  HardDrive,
  Layers,
  Loader2,
  MonitorPlay,
  RefreshCw,
  Save,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Usb,
  XCircle,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  AppConfig,
  EnvironmentStatus,
  RuntimeSettings,
  RuntimeToolStatus,
} from "../types/aether";
import { cn } from "../lib/utils";
import { api, pickFile, pickFolder, openExternalUrl } from "../lib/api";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Badge,
  Button,
  Switch,
  ProgressBar,
} from "../components/ui/Primitives";

type ToolKey = "qemu" | "adb" | "scrcpy";
type ToolPathField = "qemuPath" | "adbPath" | "scrcpyPath";

interface ToolMeta {
  key: ToolKey;
  field: ToolPathField;
  name: string;
  subtitle: string;
  placeholder: string;
  icon: LucideIcon;
  iconClass: string;
  fallbackDescription: string;
  fallbackDownloadUrl: string;
}

const PANEL_CLASS =
  "border-white/[0.07] bg-zinc-900/70 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl";

const INPUT_CLASS =
  "h-9 w-full rounded-lg border border-white/[0.08] bg-zinc-950/70 px-3 text-sm text-zinc-200 placeholder:text-zinc-600 transition-colors focus:border-blue-500/60 focus:outline-none focus:ring-2 focus:ring-blue-500/15 disabled:cursor-not-allowed disabled:opacity-50";

const FPS_MIN = 15;
const FPS_MAX = 120;
const FPS_PRESETS = [30, 60, 90, 120];
const BITRATE_OPTIONS = ["4M", "8M", "16M", "32M", "64M"];
const WHPX_GUIDE_URL = "https://learn.microsoft.com/windows/wsl/install";
const WSA_FALLBACK_URL = "https://github.com/MustardChef/WSABuilds";

type DiskSizeGb = 16 | 32 | 64 | 128;

const DISK_SIZE_OPTIONS: ReadonlyArray<DiskSizeGb> = [16, 32, 64, 128];
const DEFAULT_DISK_PATH = "D:\\AndroidImages\\blissos-data.qcow2";
const DEFAULT_DISK_FILENAME = "blissos-data.qcow2";

const TOOL_META: ReadonlyArray<ToolMeta> = [
  {
    key: "qemu",
    field: "qemuPath",
    name: "QEMU",
    subtitle: "虚拟化与设备模拟引擎",
    placeholder: "例如 C:\\Program Files\\qemu\\qemu-system-x86_64.exe",
    icon: Cpu,
    iconClass: "border-blue-400/20 bg-blue-500/10 text-blue-300",
    fallbackDescription:
      "QEMU 系统模拟器（qemu-system-x86_64.exe），负责在 WHPX 加速下运行 Android 镜像。",
    fallbackDownloadUrl: "https://www.qemu.org/download/#windows",
  },
  {
    key: "adb",
    field: "adbPath",
    name: "ADB",
    subtitle: "Android 调试桥",
    placeholder:
      "例如 %LOCALAPPDATA%\\Android\\Sdk\\platform-tools\\adb.exe",
    icon: Usb,
    iconClass: "border-emerald-400/20 bg-emerald-500/10 text-emerald-300",
    fallbackDescription:
      "Android 调试桥（adb.exe），用于连接实例、管理应用、下发脚本与读取系统属性。",
    fallbackDownloadUrl:
      "https://developer.android.com/tools/releases/platform-tools",
  },
  {
    key: "scrcpy",
    field: "scrcpyPath",
    name: "scrcpy",
    subtitle: "低延迟投屏与键鼠控制",
    placeholder: "例如 C:\\scrcpy\\scrcpy.exe",
    icon: MonitorPlay,
    iconClass: "border-violet-400/20 bg-violet-500/10 text-violet-300",
    fallbackDescription:
      "scrcpy 投屏与控制工具（scrcpy.exe），用于以低延迟显示并操作 Android 画面。",
    fallbackDownloadUrl: "https://github.com/Genymobile/scrcpy/releases",
  },
];

function firstPickedPath(value: unknown): string | null {
  if (typeof value === "string") {
    return value.trim() || null;
  }
  if (Array.isArray(value)) {
    const first = value.find(
      (item): item is string => typeof item === "string" && item.trim() !== "",
    );
    return first ? first.trim() : null;
  }
  return null;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

function clampFps(value: number): number {
  if (!Number.isFinite(value)) return 60;
  return Math.min(FPS_MAX, Math.max(FPS_MIN, Math.round(value)));
}

export function SettingsPage(props: {
  settings: RuntimeSettings;
  env: EnvironmentStatus | null;
  onSettingsSaved: (cfg: AppConfig) => void;
  onRedetect: () => Promise<void>;
  onNotify: (type: "success" | "error" | "info", msg: string) => void;
}) {
  const { settings, env, onSettingsSaved, onRedetect, onNotify } = props;

  const [form, setForm] = useState<RuntimeSettings>(() => ({ ...settings }));
  const [saving, setSaving] = useState(false);
  const [redetecting, setRedetecting] = useState(false);
  const [pickingKey, setPickingKey] = useState<ToolKey | null>(null);
  const [installingTool, setInstallingTool] = useState<ToolKey | null>(null);
  const [diskPath, setDiskPath] = useState(DEFAULT_DISK_PATH);
  const [diskSizeGb, setDiskSizeGb] = useState<DiskSizeGb>(32);
  const [creatingDisk, setCreatingDisk] = useState(false);
  const [pickingDisk, setPickingDisk] = useState(false);
  const [lastDiskResult, setLastDiskResult] = useState<string | null>(null);

  const settingsKey = JSON.stringify(settings);

  useEffect(() => {
    setForm(JSON.parse(settingsKey) as RuntimeSettings);
  }, [settingsKey]);

  // 保存、检测、浏览、一键安装与磁盘创建互斥执行，避免并发操作互相覆盖状态。
  const busy =
    saving ||
    redetecting ||
    pickingKey !== null ||
    installingTool !== null ||
    creatingDisk ||
    pickingDisk;
  const controlsLocked = busy;

  const tools = useMemo<
    Array<{ meta: ToolMeta; status: RuntimeToolStatus | null }>
  >(
    () =>
      TOOL_META.map((meta) => ({
        meta,
        status: env ? env[meta.key] : null,
      })),
    [env],
  );

  const readinessItems = useMemo(
    () => [
      { key: "qemu", label: "QEMU", ready: env?.qemu.detected ?? false },
      { key: "adb", label: "ADB", ready: env?.adb.detected ?? false },
      { key: "scrcpy", label: "scrcpy", ready: env?.scrcpy.detected ?? false },
      { key: "whpx", label: "WHPX", ready: env?.whpxAvailable ?? false },
      { key: "wsa", label: "WSA", ready: env?.wsaDetected ?? false },
    ],
    [env],
  );

  const readyCount = readinessItems.filter((item) => item.ready).length;
  const readinessPercent = env
    ? Math.round((readyCount / readinessItems.length) * 100)
    : 0;

  const isDirty =
    form.qemuPath !== settings.qemuPath ||
    form.adbPath !== settings.adbPath ||
    form.scrcpyPath !== settings.scrcpyPath ||
    form.defaultImageDir !== settings.defaultImageDir ||
    form.enableWsaExperimental !== settings.enableWsaExperimental ||
    form.scrcpyMaxFps !== settings.scrcpyMaxFps ||
    form.scrcpyBitRate !== settings.scrcpyBitRate;

  const wsaBuildsUrl =
    env?.recommendedImages.find((image) => image.id === "wsabuilds")
      ?.homepageUrl || WSA_FALLBACK_URL;

  const updatePath = (field: ToolPathField, value: string) => {
    setForm((previous) => ({ ...previous, [field]: value }));
  };

  const updateFps = (value: number) => {
    setForm((previous) => ({ ...previous, scrcpyMaxFps: value }));
  };

  const handleOpen = async (url: string) => {
    if (!url.trim()) {
      onNotify("info", "暂无可用的下载链接");
      return;
    }
    try {
      await openExternalUrl(url);
    } catch (error) {
      onNotify(
        "error",
        errorText(error, "无法打开外部链接，请检查默认浏览器设置"),
      );
    }
  };

  const handleBrowse = async (meta: ToolMeta) => {
    if (busy) return;
    setPickingKey(meta.key);
    try {
      const selected = firstPickedPath(
        await pickFile([{ name: "Executable", extensions: ["exe"] }]),
      );
      if (selected) updatePath(meta.field, selected);
    } catch (error) {
      onNotify("error", errorText(error, `选择 ${meta.name} 可执行文件失败`));
    } finally {
      setPickingKey(null);
    }
  };

  const handleRedetect = async () => {
    if (busy) return;
    setRedetecting(true);
    try {
      await onRedetect();
      onNotify("success", "运行环境已重新检测");
    } catch (error) {
      onNotify("error", errorText(error, "重新检测环境失败"));
    } finally {
      setRedetecting(false);
    }
  };

  const handleInstallTool = async (meta: ToolMeta) => {
    if (controlsLocked) return;
    setInstallingTool(meta.key);
    try {
      const result = await api.installRuntimeTool(meta.key);
      if (!result.ok) {
        onNotify("error", result.message || `${meta.name} 安装失败`);
        return;
      }
      onNotify("success", result.message || `${meta.name} 已通过 winget 安装完成`);
      try {
        await onRedetect();
      } catch (error) {
        onNotify(
          "error",
          `安装完成，但重新检测环境失败：${errorText(error, "未知错误")}`,
        );
      }
    } catch (error) {
      onNotify("error", errorText(error, `一键安装 ${meta.name} 失败`));
    } finally {
      setInstallingTool(null);
    }
  };

  const handlePickDisk = async () => {
    if (controlsLocked) return;
    setPickingDisk(true);
    try {
      const directory = firstPickedPath(await pickFolder());
      if (directory) {
        const currentName = diskPath.trim().split(/[\\/]/).pop() ?? "";
        const fileName = /\.qcow2$/i.test(currentName)
          ? currentName
          : DEFAULT_DISK_FILENAME;
        const separator = directory.includes("\\") ? "\\" : "/";
        setDiskPath(
          `${directory.replace(/[\\/]+$/, "")}${separator}${fileName}`,
        );
      }
    } catch (error) {
      onNotify("error", errorText(error, "选择 QCOW2 磁盘保存目录失败"));
    } finally {
      setPickingDisk(false);
    }
  };

  const handleCreateDisk = async () => {
    if (controlsLocked) return;
    const target = diskPath.trim();
    if (!target) {
      onNotify("error", "请输入或选择 QCOW2 虚拟磁盘的保存路径");
      return;
    }
    if (!/\.qcow2$/i.test(target)) {
      onNotify(
        "error",
        "磁盘路径需以 .qcow2 结尾，例如 D:\\AndroidImages\\blissos-data.qcow2",
      );
      return;
    }

    setCreatingDisk(true);
    setLastDiskResult(null);
    try {
      const result = await api.createQcow2Disk(target, diskSizeGb);
      if (!result.ok) {
        onNotify("error", result.message || "创建 QCOW2 虚拟磁盘失败");
        return;
      }
      setLastDiskResult(result.details ?? result.message);
      onNotify(
        "success",
        result.message || `已创建 ${diskSizeGb} GB QCOW2 虚拟磁盘`,
      );
    } catch (error) {
      onNotify("error", errorText(error, "创建 QCOW2 虚拟磁盘失败"));
    } finally {
      setCreatingDisk(false);
    }
  };

  const handleSave = async () => {
    if (busy) return;

    const bitRate = form.scrcpyBitRate.trim().toUpperCase();
    if (
      !/^\d+(?:\.\d+)?[MG]$/.test(bitRate) ||
      Number.parseFloat(bitRate) <= 0
    ) {
      onNotify(
        "error",
        "scrcpy 码率格式无效，请输入如 8M 或 16M",
      );
      return;
    }

    const nextSettings: RuntimeSettings = {
      ...form,
      qemuPath: form.qemuPath.trim(),
      adbPath: form.adbPath.trim(),
      scrcpyPath: form.scrcpyPath.trim(),
      defaultImageDir: form.defaultImageDir.trim(),
      scrcpyMaxFps: clampFps(form.scrcpyMaxFps),
      scrcpyBitRate: bitRate,
    };

    setSaving(true);
    try {
      const cfg = await api.saveRuntimeSettings(nextSettings);
      onSettingsSaved(cfg);
      setForm(nextSettings);
      onNotify("success", "运行时设置已保存，重新检测环境后生效");
    } catch (error) {
      onNotify("error", errorText(error, "保存运行时设置失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-5 pb-8">
      <header className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-violet-400 shadow-[0_0_10px_rgba(167,139,250,0.9)]" />
            <span className="text-[11px] font-medium tracking-[0.2em] text-zinc-500">
              RUNTIME SETTINGS
            </span>
          </div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-white">
            <Settings2 className="h-6 w-6 text-violet-300" />
            设置
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            配置本地开源运行时、scrcpy
            投屏参数与实验特性；所有设置仅保存在当前设备。
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center xl:justify-end">
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && (
              <Badge className="border-amber-400/25 bg-amber-400/10 text-amber-300">
                有未保存更改
              </Badge>
            )}
            <Badge
              className="max-w-[260px] border-white/[0.08] bg-white/[0.04] text-zinc-300"
              title={env?.osVersion}
            >
              <span className="mr-1.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
              <span className="truncate">
                {env ? env.osVersion : "正在检测环境"}
              </span>
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={handleRedetect}
              disabled={busy || pickingKey !== null}
              className="h-9 rounded-lg border border-white/[0.08] bg-white/[0.05] px-3.5 text-zinc-200 hover:bg-white/[0.09]"
            >
              {redetecting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              重新检测环境
            </Button>
            <Button
              onClick={handleSave}
              disabled={busy || pickingKey !== null}
              className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.25)] hover:bg-blue-500"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              保存设置
            </Button>
          </div>
        </div>
      </header>

      <Card className={cn(PANEL_CLASS, "overflow-hidden")}>
        <CardContent className="flex flex-col gap-5 p-5 xl:flex-row xl:items-center">
          <div className="flex items-center gap-3 xl:w-[320px] xl:shrink-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-blue-400/20 bg-blue-500/10 text-blue-300">
              <Gauge className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-zinc-100">运行环境就绪度</p>
              <p
                className="mt-0.5 truncate text-xs text-zinc-500"
                title={env?.osVersion}
              >
                {env ? `宿主机：${env.osVersion}` : "正在读取宿主机环境…"}
              </p>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="mb-2 flex items-center justify-between gap-3 text-xs">
              <span className="text-zinc-500">
                {env ? "本机组件检测结果" : "等待环境检测结果"}
              </span>
              <span className="font-mono text-zinc-400">
                {env
                  ? `${readyCount} / ${readinessItems.length} 已就绪`
                  : "--"}
              </span>
            </div>
            <ProgressBar value={readinessPercent} />
            <div className="mt-3 flex flex-wrap gap-1.5">
              {readinessItems.map((item) => (
                <Badge
                  key={item.key}
                  className={cn(
                    "gap-1.5 px-2 py-0.5 text-[10px] font-medium",
                    !env
                      ? "border-white/[0.06] bg-white/[0.03] text-zinc-500"
                      : item.ready
                        ? "border-emerald-400/20 bg-emerald-400/10 text-emerald-300"
                        : "border-white/[0.07] bg-white/[0.03] text-zinc-500",
                  )}
                >
                  {!env ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : item.ready ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <XCircle className="h-3 w-3" />
                  )}
                  {item.label}
                </Badge>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <section className="space-y-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-medium text-zinc-100">
            <Cpu className="h-4 w-4 text-blue-300" />
            开源运行时组件
          </h2>
          <p className="mt-1 text-xs leading-5 text-zinc-500">
            QEMU、ADB 与 scrcpy
            均在本地执行。路径留空时自动探测，也可手动指定可执行文件或通过文件选择器浏览。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          {tools.map(({ meta, status }) => {
            const Icon = meta.icon;
            const detected = status?.detected ?? false;
            const downloadUrl =
              status?.downloadUrl || meta.fallbackDownloadUrl;
            const isPicking = pickingKey === meta.key;
            return (
              <Card
                key={meta.key}
                className={cn(
                  PANEL_CLASS,
                  "flex h-full flex-col transition-colors hover:border-white/[0.12]",
                )}
              >
                <CardHeader className="p-5 pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={cn(
                          "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
                          meta.iconClass,
                        )}
                      >
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <CardTitle className="text-base font-medium text-zinc-100">
                          {status?.name ?? meta.name}
                        </CardTitle>
                        <CardDescription className="mt-0.5 truncate text-xs text-zinc-500">
                          {meta.subtitle}
                        </CardDescription>
                      </div>
                    </div>
                    {!env ? (
                      <Badge className="shrink-0 gap-1 border-white/[0.08] bg-white/[0.04] text-zinc-400">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        检测中
                      </Badge>
                    ) : detected ? (
                      <Badge className="shrink-0 gap-1 border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        已就绪
                      </Badge>
                    ) : (
                      <Badge className="shrink-0 gap-1 border-amber-400/25 bg-amber-400/10 text-amber-300">
                        <XCircle className="h-3 w-3" />
                        未检测到
                      </Badge>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="flex flex-1 flex-col gap-3.5 p-5 pt-1">
                  <p className="text-xs leading-5 text-zinc-400">
                    {status?.description || meta.fallbackDescription}
                  </p>

                  <div className="rounded-lg border border-white/[0.05] bg-black/20 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-600">
                      VERSION
                    </p>
                    <p
                      className="mt-0.5 truncate font-mono text-xs text-zinc-300"
                      title={status?.version ?? undefined}
                    >
                      {status?.version ??
                        (env
                          ? detected
                            ? "已检测到，版本信息不可用"
                            : "未检测到版本"
                          : "检测中…")}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${meta.key}-path`}
                      className="block text-xs font-medium text-zinc-300"
                    >
                      {meta.name} 可执行文件路径
                    </label>
                    <div className="flex gap-2">
                      <input
                        id={`${meta.key}-path`}
                        type="text"
                        value={form[meta.field]}
                        onChange={(event) =>
                          updatePath(meta.field, event.currentTarget.value)
                        }
                        placeholder={meta.placeholder}
                        spellCheck={false}
                        autoComplete="off"
                        disabled={busy || pickingKey !== null}
                        className={cn(INPUT_CLASS, "min-w-0 flex-1 font-mono text-xs")}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleBrowse(meta)}
                        disabled={busy || pickingKey !== null}
                        className="h-9 shrink-0 rounded-lg border-white/[0.1] bg-transparent px-3 text-zinc-200 hover:bg-white/[0.06]"
                      >
                        {isPicking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="h-3.5 w-3.5" />
                        )}
                        浏览
                      </Button>
                    </div>
                    <p
                      className="truncate text-[11px] text-zinc-600"
                      title={status?.path ?? undefined}
                    >
                      {status?.path
                        ? `当前解析：${status.path}`
                        : "留空时自动从 PATH 与常见安装目录查找"}
                    </p>
                  </div>

                  <div className="mt-auto space-y-2.5 border-t border-white/[0.06] pt-3">
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleInstallTool(meta)}
                        disabled={controlsLocked}
                        className="h-8 min-w-0 flex-1 rounded-lg border border-blue-400/25 bg-blue-500/15 px-3 text-xs text-blue-200 hover:bg-blue-500/25"
                      >
                        {installingTool === meta.key ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {installingTool === meta.key
                          ? "正在安装…"
                          : "一键安装 (winget)"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleOpen(downloadUrl)}
                        disabled={installingTool === meta.key}
                        className="h-8 shrink-0 rounded-lg px-2.5 text-xs text-blue-300 hover:bg-blue-500/10 hover:text-blue-200"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        前往下载
                      </Button>
                    </div>
                    <p className="text-[11px] leading-5 text-zinc-600">
                      {installingTool === meta.key
                        ? "正在通过 winget 安装，完成后会自动重新检测环境…"
                        : "通过 winget 一键安装，成功后自动重新检测环境"}
                    </p>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        <Card className={cn(PANEL_CLASS, "relative overflow-hidden")}>
          <div className="pointer-events-none absolute -right-20 -top-24 h-56 w-56 rounded-full bg-emerald-500/[0.08] blur-3xl" />
          <CardContent className="relative flex flex-col gap-5 p-5 xl:flex-row xl:items-center">
            <div className="flex items-center gap-3 xl:w-[320px] xl:shrink-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/10 text-emerald-300">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-base font-medium text-zinc-100">
                  一键创建 Android 虚拟磁盘 (QCOW2)
                </p>
                <p className="mt-0.5 text-xs leading-5 text-zinc-500">
                  QCOW2 按需分配空间：初始占用极小，写入数据时才动态增长，适合作为
                  Bliss OS / Android-x86 的数据盘。
                </p>
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="qcow2-disk-path"
                  className="block text-xs font-medium text-zinc-300"
                >
                  QCOW2 磁盘保存路径
                </label>
                <div className="flex gap-2">
                  <input
                    id="qcow2-disk-path"
                    type="text"
                    value={diskPath}
                    onChange={(event) => {
                      setDiskPath(event.currentTarget.value);
                      setLastDiskResult(null);
                    }}
                    placeholder={DEFAULT_DISK_PATH}
                    spellCheck={false}
                    autoComplete="off"
                    disabled={controlsLocked}
                    className={cn(INPUT_CLASS, "min-w-0 flex-1 font-mono text-xs")}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handlePickDisk()}
                    disabled={controlsLocked}
                    className="h-9 shrink-0 rounded-lg border-white/[0.1] bg-transparent px-3 text-zinc-200 hover:bg-white/[0.06]"
                  >
                    {pickingDisk ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5" />
                    )}
                    选择目录
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-zinc-300">
                    磁盘容量
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {DISK_SIZE_OPTIONS.map((size) => {
                      const selected = diskSizeGb === size;
                      return (
                        <button
                          key={size}
                          type="button"
                          onClick={() => setDiskSizeGb(size)}
                          disabled={controlsLocked}
                          aria-pressed={selected}
                          className={cn(
                            "h-7 rounded-md border px-2.5 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                            selected
                              ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-200"
                              : "border-white/[0.07] bg-white/[0.025] text-zinc-400 hover:border-white/[0.14] hover:text-zinc-200",
                          )}
                        >
                          {size}GB
                        </button>
                      );
                    })}
                  </div>
                </div>
                <Button
                  onClick={() => void handleCreateDisk()}
                  disabled={controlsLocked}
                  className="h-9 shrink-0 rounded-lg bg-emerald-600 px-4 text-white shadow-[0_6px_20px_rgba(5,150,105,0.25)] hover:bg-emerald-500"
                >
                  {creatingDisk ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Disc3 className="h-4 w-4" />
                  )}
                  {creatingDisk ? "正在创建…" : "一键创建 QCOW2 虚拟磁盘"}
                </Button>
              </div>

              {lastDiskResult ? (
                <p className="break-all rounded-lg border border-emerald-400/15 bg-emerald-500/[0.06] px-3 py-2 font-mono text-[11px] leading-5 text-emerald-200/90">
                  {lastDiskResult}
                </p>
              ) : (
                <p className="text-[11px] leading-5 text-zinc-500">
                  使用 QEMU 自带的 qemu-img 创建，路径需以 .qcow2
                  结尾；例如 D:\AndroidImages\blissos-data.qcow2。
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className={cn(PANEL_CLASS, "flex h-full flex-col")}>
          <CardContent className="flex flex-1 flex-col gap-3 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-400/10 text-amber-300">
                  <Zap className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-medium text-zinc-100">
                    Windows Hypervisor Platform
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    WHPX 硬件加速
                  </p>
                </div>
              </div>
              {!env ? (
                <Badge className="shrink-0 gap-1 border-white/[0.08] bg-white/[0.04] text-zinc-400">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  检测中
                </Badge>
              ) : env.whpxAvailable ? (
                <Badge className="shrink-0 gap-1 border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  已启用
                </Badge>
              ) : (
                <Badge className="shrink-0 gap-1 border-amber-400/25 bg-amber-400/10 text-amber-300">
                  <XCircle className="h-3 w-3" />
                  未启用
                </Badge>
              )}
            </div>
            <p className="text-xs leading-5 text-zinc-400">
              {env?.whpxHint ??
                "正在检测 Windows 虚拟机监控程序平台（WHPX）的可用性…"}
            </p>
            <div className="mt-auto flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              <span className="text-[11px] leading-5 text-zinc-600">
                决定 QEMU 是否启用硬件加速
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleOpen(WHPX_GUIDE_URL)}
                className="h-8 shrink-0 rounded-lg px-2.5 text-xs text-blue-300 hover:bg-blue-500/10 hover:text-blue-200"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                前往下载
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className={cn(PANEL_CLASS, "flex h-full flex-col")}>
          <CardContent className="flex flex-1 flex-col gap-3 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-400/20 bg-sky-400/10 text-sky-300">
                  <Layers className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-medium text-zinc-100">
                    Windows Subsystem for Android
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    WSA 实验后端
                  </p>
                </div>
              </div>
              {!env ? (
                <Badge className="shrink-0 gap-1 border-white/[0.08] bg-white/[0.04] text-zinc-400">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  检测中
                </Badge>
              ) : env.wsaDetected ? (
                <Badge className="shrink-0 gap-1 border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  已检测到
                </Badge>
              ) : (
                <Badge className="shrink-0 gap-1 border-white/[0.08] bg-white/[0.04] text-zinc-400">
                  <XCircle className="h-3 w-3" />
                  未安装
                </Badge>
              )}
            </div>
            <p className="text-xs leading-5 text-zinc-400">
              {!env
                ? "正在检测 Windows Subsystem for Android 的安装状态…"
                : env.wsaDetected
                  ? "已检测到 Windows Subsystem for Android，可在创建实例时选择 WSA 实验后端。"
                  : "未检测到 WSA。WSA 实例需在 Windows 中单独安装并手动启动，不影响 QEMU + WHPX 主运行链路。"}
            </p>
            <div className="mt-auto flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              <span className="text-[11px] leading-5 text-zinc-600">
                实验能力，需搭配兼容的 WSA 镜像
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleOpen(wsaBuildsUrl)}
                className="h-8 shrink-0 rounded-lg px-2.5 text-xs text-blue-300 hover:bg-blue-500/10 hover:text-blue-200"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                前往下载
              </Button>
            </div>
          </CardContent>
        </Card>
      </section>

      <Card className={cn(PANEL_CLASS, "overflow-hidden")}>
        <CardHeader className="border-b border-white/[0.06] p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/20 bg-violet-500/10 text-violet-300">
                <SlidersHorizontal className="h-5 w-5" />
              </div>
              <div>
                <CardTitle className="text-[15px] font-medium text-zinc-100">
                  scrcpy 串流与实验特性
                </CardTitle>
                <CardDescription className="mt-1 text-xs leading-5 text-zinc-400">
                  调整投屏最大帧率与视频码率；更高的帧率和码率会增加宿主机与网络负载。
                </CardDescription>
              </div>
            </div>
            <Badge className="shrink-0 border-white/[0.08] bg-white/[0.04] text-zinc-400">
              全局生效
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-5 p-5">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-white/[0.06] bg-zinc-950/40 p-4">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="scrcpy-max-fps"
                  className="text-sm font-medium text-zinc-200"
                >
                  最大帧率{" "}
                  <span className="font-mono text-[11px] font-normal text-zinc-500">
                    (scrcpyMaxFps)
                  </span>
                </label>
                <span className="shrink-0 rounded-md border border-blue-400/20 bg-blue-500/10 px-2 py-0.5 font-mono text-xs text-blue-200">
                  {clampFps(form.scrcpyMaxFps)} FPS
                </span>
              </div>
              <input
                type="range"
                min={FPS_MIN}
                max={FPS_MAX}
                step={1}
                value={clampFps(form.scrcpyMaxFps)}
                onChange={(event) =>
                  updateFps(Number(event.currentTarget.value))
                }
                disabled={busy || pickingKey !== null}
                aria-label="scrcpy 最大帧率滑块"
                className="mt-4 h-1.5 w-full cursor-pointer accent-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {FPS_PRESETS.map((preset) => {
                    const selected = clampFps(form.scrcpyMaxFps) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => updateFps(preset)}
                        disabled={busy || pickingKey !== null}
                        className={cn(
                          "h-7 rounded-md border px-2.5 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          selected
                            ? "border-blue-400/40 bg-blue-500/10 text-blue-200"
                            : "border-white/[0.07] bg-white/[0.025] text-zinc-400 hover:border-white/[0.14] hover:text-zinc-200",
                        )}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="scrcpy-max-fps" className="sr-only">
                    自定义 scrcpy 最大帧率
                  </label>
                  <input
                    id="scrcpy-max-fps"
                    type="number"
                    min={FPS_MIN}
                    max={FPS_MAX}
                    step={1}
                    value={form.scrcpyMaxFps === 0 ? "" : form.scrcpyMaxFps}
                    onChange={(event) => {
                      const raw = event.currentTarget.value;
                      const parsed = Number(raw);
                      updateFps(
                        raw === "" || !Number.isFinite(parsed) ? 0 : parsed,
                      );
                    }}
                    onBlur={() =>
                      setForm((previous) => ({
                        ...previous,
                        scrcpyMaxFps: clampFps(previous.scrcpyMaxFps),
                      }))
                    }
                    disabled={busy || pickingKey !== null}
                    className={cn(
                      INPUT_CLASS,
                      "h-8 w-[88px] px-2 text-right font-mono text-xs",
                    )}
                  />
                  <span className="text-[11px] text-zinc-500">FPS</span>
                </div>
              </div>
              <p className="mt-3 text-[11px] leading-5 text-zinc-500">
                可用范围 {FPS_MIN}–{FPS_MAX} FPS，默认 90 FPS；较高帧率会提升 GPU
                与解码压力。
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.06] bg-zinc-950/40 p-4">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="scrcpy-bit-rate"
                  className="text-sm font-medium text-zinc-200"
                >
                  视频码率{" "}
                  <span className="font-mono text-[11px] font-normal text-zinc-500">
                    (scrcpyBitRate)
                  </span>
                </label>
                <span className="shrink-0 rounded-md border border-violet-400/20 bg-violet-500/10 px-2 py-0.5 font-mono text-xs text-violet-200">
                  {form.scrcpyBitRate.trim().toUpperCase() || "--"}
                </span>
              </div>
              <input
                id="scrcpy-bit-rate"
                type="text"
                list="scrcpy-bitrate-options"
                value={form.scrcpyBitRate}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    scrcpyBitRate: event.currentTarget.value,
                  }))
                }
                placeholder="16M"
                spellCheck={false}
                autoComplete="off"
                disabled={busy || pickingKey !== null}
                className={cn(INPUT_CLASS, "mt-4 font-mono text-xs")}
              />
              <datalist id="scrcpy-bitrate-options">
                {BITRATE_OPTIONS.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {BITRATE_OPTIONS.map((option) => {
                  const selected =
                    form.scrcpyBitRate.trim().toUpperCase() === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() =>
                        setForm((previous) => ({
                          ...previous,
                          scrcpyBitRate: option,
                        }))
                      }
                      disabled={busy || pickingKey !== null}
                      className={cn(
                        "h-7 rounded-md border px-2.5 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                        selected
                          ? "border-violet-400/40 bg-violet-500/10 text-violet-200"
                          : "border-white/[0.07] bg-white/[0.025] text-zinc-400 hover:border-white/[0.14] hover:text-zinc-200",
                      )}
                    >
                      {option}
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 text-[11px] leading-5 text-zinc-500">
                常用 4M / 8M / 16M / 32M，请使用数字加 M 或 G
                后缀（如 16M）；保存时会校验格式。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-white/[0.07] bg-zinc-950/50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-400/20 bg-sky-500/10 text-sky-300">
                <Layers className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-100">
                  启用 WSA 实验后端
                </p>
                <p className="mt-1 text-[11px] leading-5 text-zinc-500">
                  允许在创建实例时选择 Windows Subsystem for Android。WSA
                  仍属实验能力，QEMU + WHPX 是主要运行链路；WSA
                  实例需在 Windows 中手动启动。
                </p>
              </div>
            </div>
            <Switch
              checked={form.enableWsaExperimental}
              onChange={(next) =>
                setForm((previous) => ({
                  ...previous,
                  enableWsaExperimental: next,
                }))
              }
              disabled={busy || pickingKey !== null}
            />
          </div>
        </CardContent>
      </Card>

      <section className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-base font-medium text-zinc-100">
              <Box className="h-4 w-4 text-emerald-300" />
              推荐的开源 Android 镜像
            </h2>
            <p className="mt-1 text-xs leading-5 text-zinc-500">
              从项目官方渠道获取镜像，下载后在实例管理中填写镜像路径。
            </p>
          </div>
          <Badge className="shrink-0 gap-1 border-emerald-400/20 bg-emerald-400/10 text-emerald-300">
            <Sparkles className="h-3 w-3" />
            开源镜像源
          </Badge>
        </div>

        {!env ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((placeholder) => (
              <div
                key={placeholder}
                className={cn(
                  PANEL_CLASS,
                  "flex min-h-[190px] animate-pulse flex-col rounded-xl border p-5",
                )}
              >
                <div className="h-4 w-1/2 rounded bg-white/[0.06]" />
                <div className="mt-3 h-3 w-1/3 rounded bg-white/[0.04]" />
                <div className="mt-5 h-3 w-full rounded bg-white/[0.04]" />
                <div className="mt-2 h-3 w-4/5 rounded bg-white/[0.04]" />
              </div>
            ))}
          </div>
        ) : env.recommendedImages.length === 0 ? (
          <div className="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.08] bg-zinc-900/40 p-6 text-center">
            <Box className="h-5 w-5 text-zinc-600" />
            <p className="text-xs text-zinc-500">
              当前环境没有返回推荐镜像，请重新检测环境后重试。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {env.recommendedImages.map((image) => (
              <Card
                key={image.id}
                className={cn(
                  PANEL_CLASS,
                  "flex h-full flex-col transition-colors hover:border-white/[0.12]",
                )}
              >
                <CardContent className="flex flex-1 flex-col p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardTitle className="text-[15px] font-medium text-zinc-100">
                        {image.name}
                      </CardTitle>
                      <CardDescription className="mt-1 text-xs text-zinc-500">
                        {image.androidVersion}
                      </CardDescription>
                    </div>
                    <Badge className="shrink-0 border-white/[0.08] bg-white/[0.04] font-mono text-[10px] text-zinc-400">
                      {image.architecture}
                    </Badge>
                  </div>
                  <p className="mt-3 flex-1 text-xs leading-5 text-zinc-400">
                    {image.description}
                  </p>
                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                    <span
                      className="truncate font-mono text-[10px] text-zinc-600"
                      title={image.id}
                    >
                      {image.id}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleOpen(image.homepageUrl)}
                      className="h-8 shrink-0 rounded-lg border border-white/[0.08] bg-white/[0.05] px-2.5 text-xs text-zinc-200 hover:bg-white/[0.09]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      前往下载
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
