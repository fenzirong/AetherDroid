import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { LucideIcon } from "lucide-react";
import {
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  Orbit,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Button } from "./components/ui/Primitives";
import { api } from "./lib/api";
import { cn, type NavTab } from "./lib/utils";
import type {
  AndroidInstance,
  AppConfig,
  DeviceProfileTemplate,
  EnvironmentStatus,
  HostTelemetry,
  RuntimeSettings,
  StealthAuditReport,
} from "./types/aether";
import * as DashboardPageModule from "./pages/DashboardPage";
import * as AppsPageModule from "./pages/AppsPage";
import * as StealthLabPageModule from "./pages/StealthLabPage";
import * as InstancesPageModule from "./pages/InstancesPage";
import * as SettingsPageModule from "./pages/SettingsPage";

/* ──────────────────────────────────────────────────────────────────────────
 * 页面契约
 * ──────────────────────────────────────────────────────────────────────── */

type ToastTone = "success" | "error" | "info" | "warning";

interface NotifyFn {
  (tone: ToastTone, message: string): void;
  (message: string, tone?: ToastTone): void;
}

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface DashboardPageProps {
  instance: AndroidInstance | null;
  env: EnvironmentStatus | null;
  telemetry: HostTelemetry | null;
  audit: StealthAuditReport | null;
  logs: string[];
  onStart: (instanceId?: string | null) => Promise<void> | void;
  onStop: (instanceId?: string | null) => Promise<void> | void;
  onLaunchScrcpy: (
    instanceIdOrPackage?: string | null,
    packageName?: string | null,
  ) => Promise<void> | void;
  onRefreshLogs: () => Promise<void> | void;
  onNavigate: (tab: NavTab) => void;
  busyAction: string | null;
}

interface AppsPageProps {
  instance: AndroidInstance | null;
  onNotify: NotifyFn;
}

interface StealthLabPageProps {
  instance: AndroidInstance | null;
  profiles: DeviceProfileTemplate[];
  audit: StealthAuditReport | null;
  onAuditUpdated: Dispatch<SetStateAction<StealthAuditReport | null>>;
  onInstanceUpdated: (instance: AndroidInstance) => void;
  onNotify: NotifyFn;
}

interface InstancesPageProps {
  config: AppConfig;
  profiles: DeviceProfileTemplate[];
  onConfigUpdated: (config: AppConfig) => void;
  onRefreshConfig: () => Promise<void>;
  onNotify: NotifyFn;
}

interface SettingsPageProps {
  settings: RuntimeSettings;
  env: EnvironmentStatus | null;
  onSettingsSaved: (config: AppConfig) => void;
  onRedetect: () => Promise<void>;
  onNotify: NotifyFn;
}

/**
 * 兼容默认导出与同名命名导出，避免并行页面实现因导出风格造成集成失败。
 */
function resolvePage<P extends object>(
  module: object,
  exportName: string,
): ComponentType<P> {
  const entries = module as unknown as Record<string, unknown>;
  const candidate = entries.default ?? entries[exportName];
  if (!candidate) {
    throw new Error(`页面模块缺少可用导出：${exportName}`);
  }
  return candidate as ComponentType<P>;
}

const DashboardPage = resolvePage<DashboardPageProps>(
  DashboardPageModule,
  "DashboardPage",
);
const AppsPage = resolvePage<AppsPageProps>(AppsPageModule, "AppsPage");
const StealthLabPage = resolvePage<StealthLabPageProps>(
  StealthLabPageModule,
  "StealthLabPage",
);
const InstancesPage = resolvePage<InstancesPageProps>(
  InstancesPageModule,
  "InstancesPage",
);
const SettingsPage = resolvePage<SettingsPageProps>(
  SettingsPageModule,
  "SettingsPage",
);

/* ──────────────────────────────────────────────────────────────────────────
 * 通知与通用辅助
 * ──────────────────────────────────────────────────────────────────────── */

const TOAST_META: Record<
  ToastTone,
  { icon: LucideIcon; frame: string; iconTone: string }
> = {
  success: {
    icon: CircleCheck,
    frame: "border-emerald-400/20 bg-emerald-500/[0.075]",
    iconTone: "text-emerald-300",
  },
  error: {
    icon: CircleAlert,
    frame: "border-rose-400/25 bg-rose-500/[0.085]",
    iconTone: "text-rose-300",
  },
  warning: {
    icon: TriangleAlert,
    frame: "border-amber-400/25 bg-amber-500/[0.075]",
    iconTone: "text-amber-300",
  },
  info: {
    icon: Info,
    frame: "border-indigo-400/20 bg-indigo-500/[0.085]",
    iconTone: "text-indigo-300",
  },
};

const TONE_ALIASES: Record<string, ToastTone> = {
  success: "success",
  error: "error",
  info: "info",
  warning: "warning",
  warn: "warning",
};

function isToneWord(value: string): boolean {
  return value.trim().toLowerCase() in TONE_ALIASES;
}

function normalizeTone(value: string | undefined): ToastTone {
  return value ? (TONE_ALIASES[value.trim().toLowerCase()] ?? "info") : "info";
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

/* ──────────────────────────────────────────────────────────────────────────
 * App
 * ──────────────────────────────────────────────────────────────────────── */

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [env, setEnv] = useState<EnvironmentStatus | null>(null);
  const [telemetry, setTelemetry] = useState<HostTelemetry | null>(null);
  const [profiles, setProfiles] = useState<DeviceProfileTemplate[]>([]);
  const [audit, setAudit] = useState<StealthAuditReport | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const bootedRef = useRef(false);
  const busyRef = useRef<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const toastIdRef = useRef(0);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  /* ── Toasts ──────────────────────────────────────────────────────────── */

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const addToast = useCallback((tone: ToastTone, message: string) => {
    const text = message.trim();
    if (!text) return;

    toastIdRef.current += 1;
    const id = toastIdRef.current;
    setToasts((previous) => [...previous.slice(-3), { id, tone, message: text }]);

    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((previous) => previous.filter((toast) => toast.id !== id));
    }, 4600);
    toastTimersRef.current.set(id, timer);
  }, []);

  const notify = useCallback<NotifyFn>(
    (first: string, second?: string) => {
      let tone: ToastTone = "info";
      let message = "";

      if (isToneWord(first)) {
        tone = normalizeTone(first);
        message = second ?? "";
      } else {
        message = first;
        tone = normalizeTone(second);
      }

      addToast(tone, message);
    },
    [addToast],
  );

  useEffect(
    () => () => {
      toastTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      toastTimersRef.current.clear();
    },
    [],
  );

  /* ── 全局数据加载 ─────────────────────────────────────────────────────── */

  const loadAll = useCallback(async () => {
    if (!bootedRef.current) setBootLoading(true);

    try {
      const [nextConfig, nextEnv, nextProfiles, nextTelemetry] =
        await Promise.all([
          api.getAppConfig(),
          api.detectEnvironment(),
          api.listDeviceProfiles(),
          api.getHostTelemetry(),
        ]);

      setConfig(nextConfig);
      setEnv(nextEnv);
      setProfiles(nextProfiles);
      setTelemetry(nextTelemetry);
      bootedRef.current = true;
      setBootError(null);
    } catch (error) {
      const message = toErrorMessage(error, "加载应用配置失败");
      if (!bootedRef.current) {
        setBootError(message);
      } else {
        notify("error", `刷新配置失败：${message}`);
      }
    } finally {
      setBootLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /* ── 派生状态 ─────────────────────────────────────────────────────────── */

  const activeInstance = useMemo(() => {
    if (!config) return null;
    return (
      config.instances.find(
        (instance) => instance.id === config.activeInstanceId,
      ) ?? null
    );
  }, [config]);

  const activeInstanceId = activeInstance?.id ?? null;

  /* ── 遥测轮询（每 4 秒；同时同步实例状态） ─────────────────────────────── */

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const poll = async () => {
      try {
        const [nextTelemetry, nextConfig] = await Promise.all([
          api.getHostTelemetry(),
          api.getAppConfig(),
        ]);
        if (cancelled) return;

        setTelemetry(nextTelemetry);
        setConfig((previous) =>
          previous && JSON.stringify(previous) === JSON.stringify(nextConfig)
            ? previous
            : nextConfig,
        );
      } catch {
        // 轮询失败时保留上一份快照，不持续打扰用户。
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(() => {
            void poll();
          }, 4000);
        }
      }
    };

    timer = window.setTimeout(() => {
      void poll();
    }, 4000);

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  /* ── 当前实例日志与审计归属 ───────────────────────────────────────────── */

  useEffect(() => {
    setAudit((previous) =>
      previous && previous.instanceId === activeInstanceId ? previous : null,
    );

    if (!activeInstanceId) {
      setLogs([]);
      return;
    }

    let cancelled = false;
    api
      .getInstanceLogs(activeInstanceId)
      .then((lines) => {
        if (!cancelled) setLogs(lines);
      })
      .catch(() => {
        if (!cancelled) setLogs([]);
      });

    return () => {
      cancelled = true;
    };
  }, [activeInstanceId]);

  /* ── 侧边栏与页面滚动 ─────────────────────────────────────────────────── */

  useEffect(() => {
    setSidebarOpen(false);
    mainRef.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  useEffect(() => {
    if (!sidebarOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [sidebarOpen]);

  /* ── 动作辅助 ─────────────────────────────────────────────────────────── */

  const refreshAfterAction = useCallback(
    async (instanceId?: string | null) => {
      const [nextConfig, nextTelemetry] = await Promise.all([
        api.getAppConfig(),
        api.getHostTelemetry(),
      ]);
      setConfig(nextConfig);
      setTelemetry(nextTelemetry);

      const targetId =
        nextConfig.activeInstanceId ?? instanceId ?? null;
      if (targetId) {
        setLogs(await api.getInstanceLogs(targetId));
      } else {
        setLogs([]);
      }
    },
    [],
  );

  const runBusyAction = useCallback(
    async (action: string, task: () => Promise<void>) => {
      if (busyRef.current !== null) return;
      busyRef.current = action;
      setBusyAction(action);

      try {
        await task();
      } catch (error) {
        notify("error", toErrorMessage(error, "操作失败，请稍后重试"));
      } finally {
        busyRef.current = null;
        setBusyAction(null);
      }
    },
    [notify],
  );

  const resolveInstanceId = useCallback(
    (candidate?: string | null): string | null => {
      if (
        candidate &&
        config?.instances.some((instance) => instance.id === candidate)
      ) {
        return candidate;
      }
      return activeInstance?.id ?? config?.activeInstanceId ?? null;
    },
    [activeInstance?.id, config],
  );

  /* ── 仪表盘动作 ───────────────────────────────────────────────────────── */

  const handleStart = useCallback(
    async (candidate?: string | null) => {
      await runBusyAction("start", async () => {
        let targetId: string | null = null;
        try {
          targetId = resolveInstanceId(candidate);
          if (!targetId) {
            notify("warning", "请先创建或选择一个 Android 实例。");
            return;
          }

          const result = await api.startInstance(targetId);
          notify(
            result.ok ? "success" : "error",
            result.message || (result.ok ? "实例已启动。" : "实例启动失败。"),
          );
          setAudit((previous) =>
            previous && previous.instanceId === targetId ? null : previous,
          );
        } finally {
          if (targetId) {
            await refreshAfterAction(targetId).catch(() => undefined);
          }
        }
      });
    },
    [notify, refreshAfterAction, resolveInstanceId, runBusyAction],
  );

  const handleStop = useCallback(
    async (candidate?: string | null) => {
      await runBusyAction("stop", async () => {
        let targetId: string | null = null;
        try {
          targetId = resolveInstanceId(candidate);
          if (!targetId) {
            notify("warning", "请先创建或选择一个 Android 实例。");
            return;
          }

          const result = await api.stopInstance(targetId);
          notify(
            result.ok ? "success" : "error",
            result.message || (result.ok ? "实例已停止。" : "实例停止失败。"),
          );
          setAudit((previous) =>
            previous && previous.instanceId === targetId ? null : previous,
          );
        } finally {
          if (targetId) {
            await refreshAfterAction(targetId).catch(() => undefined);
          }
        }
      });
    },
    [notify, refreshAfterAction, resolveInstanceId, runBusyAction],
  );

  const handleLaunchScrcpy = useCallback(
    async (first?: string | null, second?: string | null) => {
      await runBusyAction("scrcpy", async () => {
        let targetId: string | null =
          activeInstance?.id ?? config?.activeInstanceId ?? null;
        let packageName: string | null = null;

        if (typeof first === "string" && first.length > 0) {
          const isKnownInstance =
            config?.instances.some((instance) => instance.id === first) ?? false;

          if (isKnownInstance) {
            targetId = first;
            packageName = second || null;
          } else if (second === undefined || second === null || second === "") {
            // 兼容页面直接传入包名：onLaunchScrcpy("com.example.app")
            packageName = first;
          } else {
            targetId = first;
            packageName = second;
          }
        } else if (typeof second === "string" && second.length > 0) {
          packageName = second;
        }

        if (!targetId) {
          notify("warning", "请先创建或选择一个 Android 实例。");
          return;
        }

        try {
          const result = await api.launchScrcpy(targetId, packageName);
          notify(
            result.ok ? "success" : "error",
            result.message ||
              (result.ok ? "scrcpy 投屏已启动。" : "scrcpy 启动失败。"),
          );
        } finally {
          await refreshAfterAction(targetId).catch(() => undefined);
        }
      });
    },
    [
      activeInstance?.id,
      config,
      notify,
      refreshAfterAction,
      runBusyAction,
    ],
  );

  const refreshLogs = useCallback(async () => {
    await runBusyAction("logs", async () => {
      const targetId =
        activeInstance?.id ?? config?.activeInstanceId ?? null;
      if (!targetId) {
        setLogs([]);
        return;
      }
      setLogs(await api.getInstanceLogs(targetId));
    });
  }, [activeInstance?.id, config?.activeInstanceId, runBusyAction]);

  /* ── 页面回调 ─────────────────────────────────────────────────────────── */

  const handleInstanceUpdated = useCallback(
    (updated: AndroidInstance | AppConfig) => {
      if ("instances" in updated && "settings" in updated) {
        setConfig(updated);
        return;
      }

      setConfig((previous) => {
        if (!previous) return previous;
        const exists = previous.instances.some(
          (instance) => instance.id === updated.id,
        );
        return {
          ...previous,
          instances: exists
            ? previous.instances.map((instance) =>
                instance.id === updated.id ? updated : instance,
              )
            : [...previous.instances, updated],
        };
      });
    },
    [],
  );

  const refreshEnv = useCallback(async () => {
    try {
      const nextEnv = await api.detectEnvironment();
      setEnv(nextEnv);
      notify("success", "运行环境检测完成。");
    } catch (error) {
      notify(
        "error",
        `环境检测失败：${toErrorMessage(error, "未知错误")}`,
      );
    }
  }, [notify]);

  /* ── 启动/错误屏幕 ────────────────────────────────────────────────────── */

  if (!config) {
    return (
      <div className="relative flex h-screen w-full items-center justify-center overflow-hidden bg-zinc-950 p-6 text-zinc-100">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_18%,rgba(99,102,241,0.18),transparent_42%),radial-gradient(circle_at_82%_78%,rgba(16,185,129,0.08),transparent_34%)]"
        />
        <div
          aria-hidden="true"
          className="studio-grid-bg pointer-events-none absolute inset-0"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-500/10 blur-[110px]"
        />

        <div className="glass-panel relative z-10 w-full max-w-md rounded-3xl p-8 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-400/30 bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-[0_0_40px_-8px_rgba(99,102,241,0.9)]">
            <Orbit className="h-7 w-7" strokeWidth={1.8} aria-hidden="true" />
          </div>
          <h1 className="mt-5 text-2xl font-semibold tracking-tight text-white">
            AetherDroid
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
            Android 虚拟化隐身工作台
          </p>

          {bootError ? (
            <div className="mt-6 space-y-4">
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-rose-400/20 bg-rose-500/[0.07] p-3.5 text-left text-xs leading-relaxed text-rose-200"
              >
                <CircleAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-rose-300"
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{bootError}</span>
              </div>
              <Button
                variant="primary"
                loading={bootLoading}
                onClick={() => void loadAll()}
                className="w-full"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                重新尝试
              </Button>
            </div>
          ) : (
            <div className="mt-6 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <LoaderCircle
                className="h-4 w-4 animate-spin text-indigo-400"
                aria-hidden="true"
              />
              {bootLoading ? "正在初始化虚拟化工作台…" : "正在准备界面…"}
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ── 页面内容 ─────────────────────────────────────────────────────────── */

  let pageContent: ReactNode;

  if (activeTab === "dashboard") {
    pageContent = (
      <DashboardPage
        instance={activeInstance}
        env={env}
        telemetry={telemetry}
        audit={audit}
        logs={logs}
        onStart={handleStart}
        onStop={handleStop}
        onLaunchScrcpy={handleLaunchScrcpy}
        onRefreshLogs={refreshLogs}
        onNavigate={setActiveTab}
        busyAction={busyAction}
      />
    );
  } else if (activeTab === "apps") {
    pageContent = <AppsPage instance={activeInstance} onNotify={notify} />;
  } else if (activeTab === "stealth") {
    pageContent = (
      <StealthLabPage
        instance={activeInstance}
        profiles={profiles}
        audit={audit}
        onAuditUpdated={setAudit}
        onInstanceUpdated={handleInstanceUpdated}
        onNotify={notify}
      />
    );
  } else if (activeTab === "instances") {
    pageContent = (
      <InstancesPage
        config={config}
        profiles={profiles}
        onConfigUpdated={setConfig}
        onRefreshConfig={loadAll}
        onNotify={notify}
      />
    );
  } else {
    pageContent = (
      <SettingsPage
        settings={config.settings}
        env={env}
        onSettingsSaved={setConfig}
        onRedetect={refreshEnv}
        onNotify={notify}
      />
    );
  }

  /* ── 壳层 ─────────────────────────────────────────────────────────────── */

  return (
    <div className="relative flex h-screen w-full overflow-hidden bg-zinc-950 text-zinc-100 antialiased">
      {/* Ambient studio backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      >
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_12%_-12%,rgba(99,102,241,0.18),transparent_38%),radial-gradient(circle_at_92%_0%,rgba(16,185,129,0.09),transparent_30%),linear-gradient(180deg,#09090b_0%,#0b0b0f_55%,#09090b_100%)]" />
        <div className="studio-grid-bg absolute inset-0" />
        <div className="absolute -left-24 top-1/3 h-72 w-72 rounded-full bg-indigo-600/[0.07] blur-[100px]" />
        <div className="absolute bottom-[-8rem] right-[-4rem] h-80 w-80 rounded-full bg-emerald-500/[0.05] blur-[110px]" />
      </div>

      {/* Desktop sidebar */}
      <div className="relative z-20 hidden h-full lg:flex">
        <Sidebar
          activeTab={activeTab}
          onTabChange={setActiveTab}
          env={env}
        />
      </div>

      {/* Mobile navigation drawer */}
      {sidebarOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="关闭导航遮罩"
            className="aether-fade-in absolute inset-0 cursor-default bg-black/70 backdrop-blur-sm"
            onClick={() => setSidebarOpen(false)}
          />
          <div className="aether-slide-in-left relative z-10 h-full w-[268px] max-w-[86vw] shadow-[24px_0_70px_-24px_rgba(0,0,0,0.9)]">
            <Sidebar
              activeTab={activeTab}
              onTabChange={setActiveTab}
              env={env}
              onClose={() => setSidebarOpen(false)}
            />
          </div>
        </div>
      ) : null}

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <TopBar
          activeTab={activeTab}
          env={env}
          telemetry={telemetry}
          onMenuClick={() => setSidebarOpen(true)}
        />

        <main
          ref={mainRef}
          className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-10 pt-5 sm:px-6 lg:px-8 lg:pt-6"
        >
          <div
            key={activeTab}
            className="aether-fade-in mx-auto w-full max-w-[1600px]"
          >
            {pageContent}
          </div>
        </main>
      </div>

      {/* Toast viewport */}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed bottom-4 right-4 z-[80] flex flex-col items-end gap-2 sm:bottom-6 sm:right-6"
      >
        {toasts.map((toast) => {
          const meta = TOAST_META[toast.tone];
          const Icon = meta.icon;

          return (
            <div
              key={toast.id}
              role={toast.tone === "error" ? "alert" : "status"}
              className={cn(
                "aether-toast-in pointer-events-auto flex w-[min(380px,calc(100vw-2rem))] items-start gap-3 rounded-2xl border bg-zinc-900/95 p-3.5 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.9)] backdrop-blur-2xl",
                meta.frame,
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.05]",
                  meta.iconTone,
                )}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>

              <p className="min-w-0 flex-1 break-words text-xs leading-5 text-zinc-100">
                {toast.message}
              </p>

              <button
                type="button"
                aria-label="关闭通知"
                onClick={() => dismissToast(toast.id)}
                className="-mr-1 -mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.07] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
