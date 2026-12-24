import type { LucideIcon } from "lucide-react";
import {
  ChevronRight,
  Cpu,
  Fingerprint,
  Layers,
  LayoutDashboard,
  Orbit,
  Package,
  Settings2,
  X,
} from "lucide-react";
import type { EnvironmentStatus } from "../types/aether";
import { cn, type NavTab } from "../lib/utils";

interface NavItem {
  id: NavTab;
  label: string;
  hint: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  {
    id: "dashboard",
    label: "仪表盘",
    hint: "总览与快捷操作",
    icon: LayoutDashboard,
  },
  {
    id: "apps",
    label: "应用管理",
    hint: "APK 安装与卸载",
    icon: Package,
  },
  {
    id: "stealth",
    label: "隐身实验室",
    hint: "指纹随机化与审计",
    icon: Fingerprint,
  },
  {
    id: "instances",
    label: "实例队列",
    hint: "创建与编排设备",
    icon: Layers,
  },
  {
    id: "settings",
    label: "运行设置",
    hint: "工具链与渲染参数",
    icon: Settings2,
  },
];

export interface SidebarProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  env: EnvironmentStatus | null;
  onClose?: () => void;
}

function ToolStatusRow({
  name,
  detected,
  version,
}: {
  name: string;
  detected: boolean | null;
  version: string | null;
}) {
  const statusText =
    detected === null
      ? "检测中"
      : detected
        ? version
          ? `v${version}`
          : "已就绪"
        : "未检测到";

  return (
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-2 text-[11px] text-zinc-400">
        <span
          aria-hidden="true"
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            detected === true && "bg-emerald-400 shadow-[0_0_7px_rgba(52,211,153,0.85)]",
            detected === false && "bg-amber-400/80",
            detected === null && "animate-pulse bg-zinc-600",
          )}
        />
        {name}
      </span>
      <span
        className={cn(
          "truncate font-mono text-[10px]",
          detected === true ? "text-zinc-400" : "text-zinc-600",
        )}
      >
        {statusText}
      </span>
    </div>
  );
}

export function Sidebar({
  activeTab,
  onTabChange,
  env,
  onClose,
}: SidebarProps) {
  const whpxReady = env?.whpxAvailable === true;

  return (
    <aside className="flex h-full w-[268px] max-w-[86vw] shrink-0 flex-col overflow-hidden border-r border-white/[0.06] bg-zinc-950/85 backdrop-blur-2xl">
      {/* Brand */}
      <div className="relative flex h-[78px] shrink-0 items-center gap-3 px-5">
        <div className="pointer-events-none absolute -left-10 -top-14 h-36 w-36 rounded-full bg-indigo-500/15 blur-3xl" />
        <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-400/30 bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-[0_0_30px_-6px_rgba(99,102,241,0.8)]">
          <Orbit className="h-[21px] w-[21px]" strokeWidth={1.9} aria-hidden="true" />
        </div>

        <div className="relative min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[17px] font-semibold tracking-tight text-white">
              AetherDroid
            </span>
            <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
              Studio
            </span>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-zinc-500">
            Android 虚拟化隐身工作台
          </p>
        </div>

        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导航"
            className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/5 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className="glass-hairline mx-5 shrink-0" />

      {/* Navigation */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5">
        <p className="px-3 pb-2.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-600">
          工作区
        </p>

        <nav className="space-y-1" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;

            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onTabChange(item.id)}
                className={cn(
                  "group relative flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60",
                  active
                    ? "border-indigo-400/20 bg-gradient-to-r from-indigo-500/[0.18] via-indigo-500/[0.08] to-transparent text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                    : "border-transparent text-zinc-400 hover:border-white/[0.06] hover:bg-white/[0.035] hover:text-zinc-100",
                )}
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-indigo-400 shadow-[0_0_12px_rgba(129,140,248,0.9)]"
                  />
                ) : null}

                <span
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors",
                    active
                      ? "border-indigo-400/25 bg-indigo-500/15 text-indigo-300"
                      : "border-white/[0.05] bg-white/[0.025] text-zinc-500 group-hover:text-zinc-300",
                  )}
                >
                  <Icon className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                </span>

                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium leading-5">
                    {item.label}
                  </span>
                  <span
                    className={cn(
                      "block truncate text-[11px] leading-4 transition-colors",
                      active
                        ? "text-indigo-200/60"
                        : "text-zinc-600 group-hover:text-zinc-500",
                    )}
                  >
                    {item.hint}
                  </span>
                </span>

                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 transition-all duration-200",
                    active
                      ? "translate-x-0 text-indigo-300/80 opacity-100"
                      : "-translate-x-1 opacity-0 group-hover:translate-x-0 group-hover:opacity-60",
                  )}
                />
              </button>
            );
          })}
        </nav>
      </div>

      {/* Runtime status footer */}
      <div className="shrink-0 space-y-3 border-t border-white/[0.06] p-4">
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.025] p-3">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
              <Cpu className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
              运行环境
            </span>
            <span
              className={cn(
                "rounded-full border px-1.5 py-0.5 text-[9px] font-medium leading-3",
                env === null
                  ? "border-white/10 bg-white/[0.03] text-zinc-500"
                  : whpxReady
                    ? "border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-300"
                    : "border-amber-400/20 bg-amber-400/[0.07] text-amber-300",
              )}
            >
              {env === null ? "检测中" : whpxReady ? "WHPX 就绪" : "WHPX 不可用"}
            </span>
          </div>

          <div className="space-y-2">
            <ToolStatusRow
              name="QEMU"
              detected={env ? env.qemu.detected : null}
              version={env?.qemu.version ?? null}
            />
            <ToolStatusRow
              name="ADB"
              detected={env ? env.adb.detected : null}
              version={env?.adb.version ?? null}
            />
            <ToolStatusRow
              name="scrcpy"
              detected={env ? env.scrcpy.detected : null}
              version={env?.scrcpy.version ?? null}
            />
          </div>
        </div>

        <div className="flex items-center justify-between px-1 text-[10px] text-zinc-600">
          <span>本地优先 · 无云端依赖</span>
          <span className="font-mono">v1.0.0</span>
        </div>
      </div>
    </aside>
  );
}
