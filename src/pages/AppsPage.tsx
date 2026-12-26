import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Coffee,
  ExternalLink,
  Frame,
  Loader2,
  MonitorPlay,
  PackageOpen,
  Pin,
  PowerOff,
  RefreshCw,
  Search,
  Smartphone,
  Store,
  Trash2,
  Upload,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  AndroidAppInfo,
  AndroidInstance,
  InstanceStatus,
} from "../types/aether";
import { cn, formatMemory } from "../lib/utils";
import { api, openExternalUrl, pickFile } from "../lib/api";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Modal,
  Switch,
} from "../components/ui/Primitives";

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

/** 「流畅投屏选项」工具栏的三个高级 scrcpy 开关。 */
type StreamOptionKey = "alwaysOnTop" | "borderless" | "stayAwake";
type StreamOptions = Record<StreamOptionKey, boolean>;

const DEFAULT_STREAM_OPTIONS: StreamOptions = {
  alwaysOnTop: false,
  borderless: false,
  stayAwake: true,
};

const STREAM_OPTIONS: ReadonlyArray<{
  key: StreamOptionKey;
  label: string;
  flag: string;
  hint: string;
  icon: LucideIcon;
}> = [
  {
    key: "alwaysOnTop",
    label: "窗口置顶",
    flag: "alwaysOnTop",
    hint: "投屏窗口始终悬浮在最前（--always-on-top）",
    icon: Pin,
  },
  {
    key: "borderless",
    label: "无边框模式",
    flag: "borderless",
    hint: "隐藏系统标题栏与窗口边框（--window-borderless）",
    icon: Frame,
  },
  {
    key: "stayAwake",
    label: "保持唤醒",
    flag: "stayAwake",
    hint: "投屏期间保持设备屏幕常亮（--stay-awake）",
    icon: Coffee,
  },
];

const OPEN_SOURCE_STORES: ReadonlyArray<{
  name: string;
  url: string;
  tagline: string;
}> = [
  {
    name: "F-Droid",
    url: "https://f-droid.org/",
    tagline: "只收录自由开源 Android 应用的社区商店",
  },
  {
    name: "Aurora Store",
    url: "https://auroraoss.com/",
    tagline: "开源的 Google Play 客户端，支持匿名下载应用",
  },
];

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "操作失败，请稍后重试";
}

/** 为 #rrggbb 十六进制色追加透明度后缀，非标准格式原样返回。 */
function withAlpha(hex: string, alpha: string): string {
  return /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex;
}

function initialOf(label: string, packageName: string): string {
  const source = label.trim() || packageName.trim();
  return source ? source.charAt(0).toUpperCase() : "?";
}

export function AppsPage(props: {
  instance: AndroidInstance | null;
  onNotify: (type: "success" | "error" | "info", msg: string) => void;
}) {
  const { instance, onNotify } = props;

  const [apps, setApps] = useState<AndroidAppInfo[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** "install" | "refresh" | `launch:${pkg}` | `uninstall:${pkg}` */
  const [busy, setBusy] = useState<string | null>(null);
  const [pendingUninstall, setPendingUninstall] =
    useState<AndroidAppInfo | null>(null);
  const [streamOptions, setStreamOptions] =
    useState<StreamOptions>(DEFAULT_STREAM_OPTIONS);

  const runningId =
    instance && instance.status === "running" ? instance.id : null;
  const canOperate = runningId !== null;
  const isBusy = busy !== null;
  const launchingPkg = busy?.startsWith("launch:") ? busy.slice(7) : null;
  const uninstallingPkg = busy?.startsWith("uninstall:")
    ? busy.slice(10)
    : null;

  useEffect(() => {
    if (!runningId) {
      setApps([]);
      setLoadError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .listInstalledApps(runningId)
      .then((list) => {
        if (cancelled) return;
        setApps(list ?? []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setApps([]);
        setLoadError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runningId, reloadKey]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return apps;
    return apps.filter(
      (app) =>
        app.label.toLowerCase().includes(keyword) ||
        app.packageName.toLowerCase().includes(keyword),
    );
  }, [apps, query]);

  const handleInstall = async () => {
    const current = instance;
    if (!current || current.status !== "running" || isBusy) return;
    let path: string | null = null;
    try {
      path = await pickFile([
        { name: "Android Package", extensions: ["apk"] },
      ]);
    } catch (err: unknown) {
      onNotify("error", errorText(err));
      return;
    }
    if (!path) return;

    setBusy("install");
    try {
      const res = await api.installApk(current.id, path);
      if (res && res.ok === false) {
        onNotify("error", res.message || "APK 安装失败");
      } else {
        onNotify("success", res?.message || "APK 安装成功");
        setReloadKey((key) => key + 1);
      }
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRefresh = async () => {
    const current = instance;
    if (!current || current.status !== "running" || isBusy) return;
    setBusy("refresh");
    try {
      const list = await api.listInstalledApps(current.id);
      setApps(list ?? []);
      setLoadError(null);
      onNotify("success", `已刷新应用列表，共 ${list?.length ?? 0} 个应用`);
    } catch (err: unknown) {
      const msg = errorText(err);
      setLoadError(msg);
      onNotify("error", msg);
    } finally {
      setBusy(null);
    }
  };

  const handleLaunch = async (app: AndroidAppInfo) => {
    const current = instance;
    if (!current || current.status !== "running" || isBusy) return;
    setBusy(`launch:${app.packageName}`);
    try {
      const res = await api.launchScrcpyAdvanced({
        instanceId: current.id,
        packageName: app.packageName,
        alwaysOnTop: streamOptions.alwaysOnTop,
        borderless: streamOptions.borderless,
        stayAwake: streamOptions.stayAwake,
        maxFps: null,
        bitRate: null,
      });
      if (res && res.ok === false) {
        onNotify("error", res.message || `启动 ${app.label} 失败`);
      } else {
        onNotify(
          "success",
          res?.message || `正在通过 scrcpy 启动 ${app.label}`,
        );
      }
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleStreamOption = (key: StreamOptionKey, next: boolean) => {
    setStreamOptions((previous) => ({ ...previous, [key]: next }));
  };

  const handleOpenStore = async (store: (typeof OPEN_SOURCE_STORES)[number]) => {
    try {
      await openExternalUrl(store.url);
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    }
  };

  const handleUninstall = async (app: AndroidAppInfo) => {
    const current = instance;
    if (!current || current.status !== "running" || isBusy) return;
    setBusy(`uninstall:${app.packageName}`);
    try {
      const res = await api.uninstallApp(current.id, app.packageName);
      if (res && res.ok === false) {
        onNotify("error", res.message || `卸载 ${app.label} 失败`);
      } else {
        onNotify("success", res?.message || `已卸载 ${app.label}`);
        setApps((prev) =>
          prev.filter((item) => item.packageName !== app.packageName),
        );
        setPendingUninstall(null);
      }
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const closeUninstallModal = () => {
    if (uninstallingPkg !== null) return;
    setPendingUninstall(null);
  };

  const statusMeta = STATUS_META[instance?.status ?? "stopped"];

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-5 pb-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.9)]" />
            <span className="text-[11px] font-medium tracking-[0.2em] text-slate-500">
              APP MANAGER
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            应用管理
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            浏览当前实例中已安装的 Android 应用，安装 APK 并一键投屏启动。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {instance && (
            <>
              <Badge className="border-white/[0.08] bg-white/[0.04] text-slate-300">
                <Smartphone className="mr-1.5 h-3.5 w-3.5" />
                {instance.name}
              </Badge>
              <Badge className="border-white/[0.08] bg-white/[0.04] text-slate-300">
                内存 {formatMemory(instance.memoryMb)}
              </Badge>
              <Badge className={statusMeta.badge}>
                <span
                  className={cn(
                    "mr-1.5 inline-block h-1.5 w-1.5 rounded-full",
                    statusMeta.dot,
                  )}
                />
                {statusMeta.label}
              </Badge>
            </>
          )}
        </div>
      </header>

      <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
        <CardHeader className="flex-col items-start gap-1 space-y-0 p-5 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-[15px] font-medium text-slate-100">
              <PackageOpen className="h-4 w-4 text-blue-300" />
              已安装应用
              {canOperate && !loading && (
                <Badge className="border-white/[0.08] bg-white/[0.04] text-[10px] font-normal text-slate-400">
                  {apps.length} 个
                </Badge>
              )}
            </CardTitle>
            <CardDescription className="mt-1 text-xs text-slate-400">
              通过 ADB 实时读取实例内应用，可一键投屏启动或卸载。
            </CardDescription>
          </div>
          {query.trim() !== "" && canOperate && (
            <span className="text-[11px] text-slate-500">
              已筛选 {filtered.length} / {apps.length}
            </span>
          )}
        </CardHeader>
        <CardContent className="p-5 pt-2">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索应用名称或包名…"
                aria-label="搜索应用"
                disabled={!canOperate}
                className="h-9 w-full rounded-lg border border-white/[0.08] bg-white/[0.03] pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition-colors focus:border-blue-400/40 focus:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => void handleRefresh()}
                disabled={!canOperate || isBusy}
                className="h-9 rounded-lg border-white/[0.1] bg-transparent px-4 text-slate-200 hover:bg-white/[0.06]"
              >
                <RefreshCw
                  className={cn(
                    "h-4 w-4",
                    busy === "refresh" && "animate-spin",
                  )}
                />
                刷新应用
              </Button>
              <Button
                onClick={() => void handleInstall()}
                disabled={!canOperate || isBusy}
                className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
              >
                {busy === "install" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                安装 APK
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <section
        aria-label="流畅投屏选项"
        className="flex flex-col gap-3 rounded-2xl border border-white/[0.07] bg-[#11151f]/80 px-4 py-3 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-400/20 bg-blue-500/10 text-blue-300">
            <MonitorPlay className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[13px] font-medium leading-5 text-slate-100">
              流畅投屏选项
            </p>
            <p className="truncate text-[11px] leading-4 text-slate-500">
              点击任意应用的「流畅启动」时生效；帧率与码率沿用「设置」中的全局 scrcpy 参数
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          {STREAM_OPTIONS.map((option) => {
            const Icon = option.icon;
            const checked = streamOptions[option.key];
            return (
              <div
                key={option.key}
                className={cn(
                  "flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 transition-colors sm:justify-start",
                  checked
                    ? "border-blue-400/25 bg-blue-500/[0.08]"
                    : "border-white/[0.06] bg-white/[0.02]",
                  !canOperate && "opacity-60",
                )}
                title={`${option.hint} · ScrcpyLaunchRequest.${option.flag}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Icon
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      checked ? "text-blue-300" : "text-slate-500",
                    )}
                  />
                  <div className="min-w-0 leading-tight">
                    <p className="whitespace-nowrap text-xs font-medium text-slate-200">
                      {option.label}{" "}
                      <span className="font-mono text-[10px] font-normal text-slate-500">
                        ({option.flag})
                      </span>
                    </p>
                  </div>
                </div>
                <Switch
                  checked={checked}
                  onChange={(next) => handleToggleStreamOption(option.key, next)}
                  disabled={!canOperate}
                  aria-label={option.label}
                />
              </div>
            );
          })}
        </div>
      </section>

      {!instance ? (
        <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
          <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.07] bg-white/[0.03] text-slate-500">
              <Smartphone className="h-6 w-6" />
            </div>
            <CardTitle className="mt-4 text-base font-medium text-slate-100">
              尚未选择当前实例
            </CardTitle>
            <CardDescription className="mt-1.5 max-w-md text-sm leading-6 text-slate-400">
              请先在「实例管理」中创建或激活一个 Android
              实例，随后即可在这里管理应用。
            </CardDescription>
          </CardContent>
        </Card>
      ) : !canOperate ? (
        <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
          <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div
              className={cn(
                "flex h-14 w-14 items-center justify-center rounded-2xl border",
                instance.status === "error"
                  ? "border-rose-400/20 bg-rose-500/10 text-rose-300"
                  : instance.status === "starting"
                    ? "border-amber-400/20 bg-amber-400/10 text-amber-300"
                    : "border-white/[0.07] bg-white/[0.03] text-slate-500",
              )}
            >
              {instance.status === "starting" ? (
                <Loader2 className="h-6 w-6 animate-spin" />
              ) : (
                <PowerOff className="h-6 w-6" />
              )}
            </div>
            <CardTitle className="mt-4 text-base font-medium text-slate-100">
              {instance.status === "starting"
                ? `实例「${instance.name}」正在启动`
                : instance.status === "error"
                  ? `实例「${instance.name}」运行异常`
                  : `实例「${instance.name}」当前未运行`}
            </CardTitle>
            <CardDescription className="mt-1.5 max-w-md text-sm leading-6 text-slate-400">
              {instance.status === "starting"
                ? "实例就绪后应用列表会自动加载，请稍候片刻。"
                : instance.status === "error"
                  ? "请前往「控制台」查看运行日志并重新启动实例，恢复后即可管理应用。"
                  : "请先在「控制台」启动该实例。实例运行后，即可查看已安装应用、安装 APK 或一键投屏启动。"}
            </CardDescription>
            <div className="mt-4">
              <Badge className={statusMeta.badge}>
                <span
                  className={cn(
                    "mr-1.5 inline-block h-1.5 w-1.5 rounded-full",
                    statusMeta.dot,
                  )}
                />
                {statusMeta.label} · ADB {instance.adbPort}
              </Badge>
            </div>
          </CardContent>
        </Card>
      ) : loading && apps.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <Card
              key={index}
              className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)]"
            >
              <CardContent className="animate-pulse p-5">
                <div className="flex items-start gap-3.5">
                  <div className="h-12 w-12 shrink-0 rounded-2xl bg-white/[0.06]" />
                  <div className="flex-1 space-y-2 pt-1">
                    <div className="h-3.5 w-1/2 rounded bg-white/[0.07]" />
                    <div className="h-3 w-3/4 rounded bg-white/[0.05]" />
                    <div className="h-2.5 w-1/3 rounded bg-white/[0.04]" />
                  </div>
                </div>
                <div className="mt-4 flex gap-2 border-t border-white/[0.06] pt-3.5">
                  <div className="h-8 flex-1 rounded-lg bg-white/[0.06]" />
                  <div className="h-8 w-16 rounded-lg bg-white/[0.04]" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : loadError && apps.length === 0 ? (
        <Card className="border-rose-400/15 bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
          <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-400/20 bg-rose-500/10 text-rose-300">
              <AlertCircle className="h-6 w-6" />
            </div>
            <CardTitle className="mt-4 text-base font-medium text-slate-100">
              读取应用列表失败
            </CardTitle>
            <CardDescription className="mt-1.5 max-w-lg break-all text-sm leading-6 text-slate-400">
              {loadError}
            </CardDescription>
            <div className="mt-5">
              <Button
                variant="outline"
                onClick={() => void handleRefresh()}
                disabled={isBusy}
                className="h-9 rounded-lg border-white/[0.1] bg-transparent px-4 text-slate-200 hover:bg-white/[0.06]"
              >
                <RefreshCw
                  className={cn(
                    "h-4 w-4",
                    busy === "refresh" && "animate-spin",
                  )}
                />
                重试
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : apps.length === 0 ? (
        <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
          <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.07] bg-white/[0.03] text-slate-500">
              <PackageOpen className="h-6 w-6" />
            </div>
            <CardTitle className="mt-4 text-base font-medium text-slate-100">
              该实例暂未安装任何应用
            </CardTitle>
            <CardDescription className="mt-1.5 max-w-md text-sm leading-6 text-slate-400">
              点击「安装
              APK」选择一个本地安装包，安装完成后会自动刷新列表。
            </CardDescription>
            <div className="mt-5">
              <Button
                onClick={() => void handleInstall()}
                disabled={isBusy}
                className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
              >
                {busy === "install" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                安装 APK
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
          <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.07] bg-white/[0.03] text-slate-500">
              <Search className="h-6 w-6" />
            </div>
            <CardTitle className="mt-4 text-base font-medium text-slate-100">
              没有找到匹配的应用
            </CardTitle>
            <CardDescription className="mt-1.5 max-w-md text-sm leading-6 text-slate-400">
              没有名称或包名包含「{query.trim()}」的应用，换个关键词试试。
            </CardDescription>
            <div className="mt-5">
              <Button
                variant="outline"
                onClick={() => setQuery("")}
                className="h-9 rounded-lg border-white/[0.1] bg-transparent px-4 text-slate-200 hover:bg-white/[0.06]"
              >
                清空搜索
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((app) => {
            const launching = launchingPkg === app.packageName;
            const uninstalling = uninstallingPkg === app.packageName;
            return (
              <Card
                key={app.packageName}
                className="group relative overflow-hidden border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl transition-colors duration-300 hover:border-white/[0.14]"
              >
                <CardContent className="p-5">
                  <div className="flex items-start gap-3.5">
                    <div
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border text-lg font-semibold"
                      style={{
                        backgroundColor: withAlpha(app.accentColor, "26"),
                        borderColor: withAlpha(app.accentColor, "55"),
                        color: app.accentColor,
                      }}
                    >
                      {initialOf(app.label, app.packageName)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p
                          className="truncate text-sm font-semibold text-slate-100"
                          title={app.label}
                        >
                          {app.label}
                        </p>
                        {app.isSystem && (
                          <Badge className="shrink-0 border-white/[0.08] bg-white/[0.04] text-[10px] font-normal text-slate-400">
                            系统
                          </Badge>
                        )}
                      </div>
                      <p
                        className="mt-0.5 truncate font-mono text-[11px] text-slate-500"
                        title={app.packageName}
                      >
                        {app.packageName}
                      </p>
                      <p className="mt-1 truncate text-xs text-slate-400">
                        {app.versionName
                          ? `版本 ${app.versionName}`
                          : "版本信息未提供"}
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 flex items-center gap-2 border-t border-white/[0.06] pt-3.5">
                    <Button
                      onClick={() => void handleLaunch(app)}
                      disabled={isBusy}
                      className="h-8 flex-1 rounded-lg bg-blue-600 px-3 text-xs text-white shadow-[0_6px_20px_rgba(37,99,235,0.25)] hover:bg-blue-500"
                    >
                      {launching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <MonitorPlay className="h-3.5 w-3.5" />
                      )}
                      流畅启动
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setPendingUninstall(app)}
                      disabled={isBusy}
                      className="h-8 rounded-lg border-rose-400/15 bg-transparent px-3 text-xs text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                    >
                      {uninstalling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      卸载
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <section
        aria-label="开源应用商店推荐"
        className="flex flex-col gap-3 rounded-2xl border border-white/[0.07] bg-[#11151f]/70 px-4 py-3 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-500/10 text-emerald-300">
            <Store className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[13px] font-medium leading-5 text-slate-100">
              开源应用商店推荐
            </p>
            <p className="truncate text-[11px] leading-4 text-slate-500">
              更透明、可审计的开源 Android 应用获取渠道，可下载 APK 后通过上方「安装 APK」侧载到实例
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {OPEN_SOURCE_STORES.map((store) => (
            <Button
              key={store.name}
              variant="outline"
              size="sm"
              onClick={() => void handleOpenStore(store)}
              title={store.tagline}
              className="h-8 rounded-lg border-white/[0.1] bg-white/[0.03] px-3 text-xs text-slate-200 hover:border-emerald-400/30 hover:bg-emerald-500/10 hover:text-emerald-200"
            >
              {store.name}
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          ))}
        </div>
      </section>

      <Modal
        open={pendingUninstall !== null}
        onClose={closeUninstallModal}
        title="卸载应用"
        description={
          pendingUninstall
            ? `即将从实例「${instance?.name ?? ""}」移除 ${pendingUninstall.label}，应用数据将一并清除且无法恢复。`
            : ""
        }
      >
        <div className="space-y-4">
          {pendingUninstall && (
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] p-3.5">
              <div className="flex items-center gap-3">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-base font-semibold"
                  style={{
                    backgroundColor: withAlpha(
                      pendingUninstall.accentColor,
                      "26",
                    ),
                    borderColor: withAlpha(pendingUninstall.accentColor, "55"),
                    color: pendingUninstall.accentColor,
                  }}
                >
                  {initialOf(
                    pendingUninstall.label,
                    pendingUninstall.packageName,
                  )}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-100">
                    {pendingUninstall.label}
                  </p>
                  <p className="truncate font-mono text-[11px] text-slate-500">
                    {pendingUninstall.packageName}
                  </p>
                </div>
              </div>
            </div>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={closeUninstallModal}
              disabled={uninstallingPkg !== null}
              className="h-9 rounded-lg px-4 text-slate-300 hover:bg-white/[0.06] hover:text-white"
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (pendingUninstall) void handleUninstall(pendingUninstall);
              }}
              disabled={uninstallingPkg !== null || pendingUninstall === null}
              className="h-9 rounded-lg bg-rose-600 px-4 text-white shadow-[0_6px_20px_rgba(225,29,72,0.25)] hover:bg-rose-500"
            >
              {uninstallingPkg !== null ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              确认卸载
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
