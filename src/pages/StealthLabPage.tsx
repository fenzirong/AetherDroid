import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import {
  AlertTriangle,
  BatteryCharging,
  Bug,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  EyeOff,
  FileCode2,
  Fingerprint,
  FolderDown,
  Hash,
  Info,
  Loader2,
  Network,
  Radio,
  RefreshCw,
  Save,
  ScanLine,
  ShieldCheck,
  Shuffle,
  Smartphone,
  Terminal,
  Thermometer,
  Upload,
  XCircle,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  AndroidInstance,
  DeviceProfileTemplate,
  StealthAuditItem,
  StealthAuditReport,
  StealthConfig,
  StealthScriptsPreview,
} from "../types/aether";
import { cn, gradeColor } from "../lib/utils";
import { api, pickFolder } from "../lib/api";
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

type StealthToggleKey =
  | "hideHypervisorCpuid"
  | "injectSmbios"
  | "maskQemuDevices"
  | "spoofSensorsAndBattery"
  | "disableAdbDebugProps"
  | "enableResetpropScript";

type LabTab = "audit" | "script" | "qemu";
type ScriptFileKey = "service" | "post-fs-data" | "system-prop";
type CopyTarget = "script" | "qemu" | "post-fs-data" | "system-prop";

const PANEL_CLASS =
  "border-white/[0.07] bg-zinc-900/70 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl";

const STEALTH_TOGGLES: ReadonlyArray<{
  key: StealthToggleKey;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  {
    key: "hideHypervisorCpuid",
    label: "隐藏 Hypervisor CPUID",
    description:
      "拦截虚拟化厂商与 Hypervisor 存在位，削弱 CPUID 层的虚拟机特征。",
    icon: EyeOff,
  },
  {
    key: "injectSmbios",
    label: "注入 SMBIOS 信息",
    description:
      "将 BIOS 厂商、版本与机型信息写入 SMBIOS，使系统属性与所选模板一致。",
    icon: FileCode2,
  },
  {
    key: "maskQemuDevices",
    label: "遮蔽 QEMU 设备特征",
    description:
      "替换 QEMU 设备命名与 PCI 标识，减少虚拟硬件指纹暴露。",
    icon: Cpu,
  },
  {
    key: "spoofSensorsAndBattery",
    label: "传感器与电池伪装",
    description:
      "模拟真实传感器的非零读数与电池状态，避免恒定不变的虚拟值。",
    icon: BatteryCharging,
  },
  {
    key: "disableAdbDebugProps",
    label: "关闭 ADB 调试属性",
    description:
      "清除持久化调试开关与调试属性，减少 ADB 运行环境的可观测痕迹。",
    icon: Bug,
  },
  {
    key: "enableResetpropScript",
    label: "启用 Resetprop 脚本",
    description:
      "生成并允许下发 Resetprop 属性脚本，修正运行时可观测的设备属性。",
    icon: Terminal,
  },
];

const AUDIT_STATUS_META: Record<
  StealthAuditItem["status"],
  { label: string; icon: LucideIcon; badge: string; iconWrap: string }
> = {
  pass: {
    label: "通过",
    icon: CheckCircle2,
    badge: "border-emerald-400/25 bg-emerald-400/10 text-emerald-300",
    iconWrap: "border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  },
  warn: {
    label: "警告",
    icon: AlertTriangle,
    badge: "border-amber-400/25 bg-amber-400/10 text-amber-300",
    iconWrap: "border-amber-400/20 bg-amber-400/10 text-amber-300",
  },
  fail: {
    label: "未通过",
    icon: XCircle,
    badge: "border-rose-400/25 bg-rose-400/10 text-rose-300",
    iconWrap: "border-rose-400/20 bg-rose-400/10 text-rose-300",
  },
};

const TABS: ReadonlyArray<{ key: LabTab; label: string; icon: LucideIcon }> = [
  { key: "audit", label: "体检明细", icon: ScanLine },
  { key: "script", label: "Resetprop/Magisk 脚本预览", icon: Terminal },
  { key: "qemu", label: "QEMU 隐匿命令行预览", icon: Cpu },
];

const SCRIPT_FILES: ReadonlyArray<{
  key: ScriptFileKey;
  label: string;
  fileName: string;
  hint: string;
  copyTarget: CopyTarget;
}> = [
  {
    key: "service",
    label: "service.sh 脚本",
    fileName: "service.sh",
    hint: "Resetprop / Magisk",
    copyTarget: "script",
  },
  {
    key: "post-fs-data",
    label: "post-fs-data.sh 脚本",
    fileName: "post-fs-data.sh",
    hint: "开机早期属性注入",
    copyTarget: "post-fs-data",
  },
  {
    key: "system-prop",
    label: "system.prop",
    fileName: "system.prop",
    hint: "只读系统属性表",
    copyTarget: "system-prop",
  },
];

const STEALTH_STRING_KEYS = [
  "profileId",
  "manufacturer",
  "brand",
  "model",
  "device",
  "board",
  "fingerprint",
  "serialNumber",
  "imei",
  "androidId",
  "macAddress",
  "biosVendor",
  "biosVersion",
] as const;

const STEALTH_BOOLEAN_KEYS = [
  "hideHypervisorCpuid",
  "injectSmbios",
  "maskQemuDevices",
  "spoofSensorsAndBattery",
  "disableAdbDebugProps",
  "enableResetpropScript",
] as const;

/**
 * 电池仿真的真实手机取值区间：
 * - 电量 15%–95%：刻意避开 0% / 100% 这类模拟器恒定值；
 * - 温度 26.0°C–38.0°C：按 0.1°C 为一档，对应 Android 的 tempTenths 整数。
 */
const BATTERY_LEVEL_MIN = 15;
const BATTERY_LEVEL_MAX = 95;
const BATTERY_TEMP_TENTHS_MIN = 260;
const BATTERY_TEMP_TENTHS_MAX = 380;
const DEFAULT_BATTERY_LEVEL = 68;
const DEFAULT_BATTERY_TEMP_TENTHS = 315;

const MAGISK_BUNDLE_FILES =
  "module.prop + post-fs-data.sh + service.sh + system.prop + qemu-launch.bat";

function clampBatteryLevel(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BATTERY_LEVEL;
  return Math.min(BATTERY_LEVEL_MAX, Math.max(BATTERY_LEVEL_MIN, Math.round(value)));
}

function clampBatteryTempTenths(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BATTERY_TEMP_TENTHS;
  return Math.min(
    BATTERY_TEMP_TENTHS_MAX,
    Math.max(BATTERY_TEMP_TENTHS_MIN, Math.round(value)),
  );
}

function formatTemperature(tenths: number): string {
  return `${(tenths / 10).toFixed(1)}°C`;
}

function randomIntInRange(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractInstance(
  value: unknown,
  instanceId: string,
): AndroidInstance | null {
  if (!isRecord(value)) return null;
  if (value.id === instanceId && isRecord(value.stealth)) {
    return value as unknown as AndroidInstance;
  }
  if (Array.isArray(value.instances)) {
    const found = value.instances.find(
      (item) => isRecord(item) && item.id === instanceId,
    );
    if (found) return found as unknown as AndroidInstance;
  }
  return null;
}

function actionOutcome(value: unknown): { ok: boolean; message: string } | null {
  if (!isRecord(value) || typeof value.ok !== "boolean") return null;
  return {
    ok: value.ok,
    message: typeof value.message === "string" ? value.message : "",
  };
}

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

function mergeStealthConfig(
  current: StealthConfig,
  raw: unknown,
): { next: StealthConfig; applied: string[]; ignored: string[] } {
  if (!isRecord(raw) || Array.isArray(raw)) {
    throw new Error("JSON 根节点必须是一个对象。");
  }
  // 兼容直接导出的 StealthConfig 与包裹在 stealth 字段中的对象。
  const source =
    isRecord(raw.stealth) && !Array.isArray(raw.stealth) ? raw.stealth : raw;

  const next: StealthConfig = { ...current };
  const applied: string[] = [];
  const ignored: string[] = [];

  for (const key of STEALTH_STRING_KEYS) {
    if (!(key in source)) continue;
    const value = source[key];
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed) {
      next[key] = trimmed;
      applied.push(key);
    } else {
      ignored.push(key);
    }
  }

  for (const key of STEALTH_BOOLEAN_KEYS) {
    if (!(key in source)) continue;
    const value = source[key];
    if (typeof value === "boolean") {
      next[key] = value;
      applied.push(key);
    } else {
      ignored.push(key);
    }
  }

  return { next, applied, ignored };
}

function formatCheckedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function EmptyPreview({ message }: { message: string }) {
  return (
    <div className="flex min-h-[220px] flex-col items-center justify-center gap-2 p-8 text-center">
      <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.06] bg-white/[0.025]">
        <Terminal className="h-4 w-4 text-zinc-600" />
      </div>
      <p className="text-xs leading-5 text-zinc-500">{message}</p>
    </div>
  );
}

export function StealthLabPage(props: {
  instance: AndroidInstance | null;
  profiles: DeviceProfileTemplate[];
  audit: StealthAuditReport | null;
  onAuditUpdated: (report: StealthAuditReport) => void;
  onInstanceUpdated: (inst: AndroidInstance) => void;
  onNotify: (type: "success" | "error" | "info", msg: string) => void;
}) {
  const {
    instance,
    profiles,
    audit,
    onAuditUpdated,
    onInstanceUpdated,
    onNotify,
  } = props;

  const [draft, setDraft] = useState<StealthConfig | null>(
    instance ? { ...instance.stealth } : null,
  );
  const [activeTab, setActiveTab] = useState<LabTab>("audit");
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [randomizing, setRandomizing] = useState(false);
  const [selectingProfile, setSelectingProfile] = useState<string | null>(null);
  const [batteryLevel, setBatteryLevel] = useState(DEFAULT_BATTERY_LEVEL);
  const [batteryTempTenths, setBatteryTempTenths] = useState(
    DEFAULT_BATTERY_TEMP_TENTHS,
  );
  const [batteryCharging, setBatteryCharging] = useState(false);
  const [batteryApplying, setBatteryApplying] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewFile, setPreviewFile] = useState<ScriptFileKey>("service");
  const [scriptsPreview, setScriptsPreview] =
    useState<StealthScriptsPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stealthKey = instance
    ? `${instance.id}:${JSON.stringify(instance.stealth)}`
    : "no-instance";
  const instanceId = instance?.id ?? null;

  useEffect(() => {
    setDraft(instance ? { ...instance.stealth } : null);
  }, [stealthKey]);

  useEffect(() => {
    if (!instanceId) {
      setScriptsPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api
      .getStealthScriptsPreview(instanceId)
      .then((preview) => {
        if (!cancelled) setScriptsPreview(preview);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setScriptsPreview(null);
          setPreviewError(errorText(error, "加载隐身脚本预览失败"));
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [instanceId, stealthKey]);

  const report =
    instance && audit?.instanceId === instance.id ? audit : null;
  const hasInstance = instance !== null;
  const busy =
    auditing ||
    applying ||
    exporting ||
    saving ||
    randomizing ||
    batteryApplying ||
    importing ||
    selectingProfile !== null;
  const safeScore = report
    ? Math.min(100, Math.max(0, Math.round(report.score)))
    : 0;
  const passCount = report
    ? report.items.filter((item) => item.status === "pass").length
    : 0;
  const warnCount = report
    ? report.items.filter((item) => item.status === "warn").length
    : 0;
  const failCount = report
    ? report.items.filter((item) => item.status === "fail").length
    : 0;
  const enabledCount = draft
    ? STEALTH_TOGGLES.filter((toggle) => draft[toggle.key]).length
    : 0;

  const refreshAudit = async (
    instanceId: string,
  ): Promise<StealthAuditReport> => {
    const nextReport = await api.runStealthAudit(instanceId);
    onAuditUpdated(nextReport);
    return nextReport;
  };

  const handleAudit = async () => {
    if (!instance || busy) return;
    setAuditing(true);
    try {
      const nextReport = await refreshAudit(instance.id);
      onNotify(
        "success",
        `隐匿体检完成：${nextReport.score} 分（${nextReport.grade} 级）`,
      );
    } catch (error) {
      onNotify("error", errorText(error, "重新体检失败"));
    } finally {
      setAuditing(false);
    }
  };

  const handleApply = async () => {
    if (!instance || busy) return;
    setApplying(true);
    try {
      const outcome = actionOutcome(
        await api.applyStealthScript(instance.id),
      );
      if (outcome && !outcome.ok) {
        throw new Error(outcome.message || "ADB 下发脚本失败");
      }
      onNotify(
        "success",
        outcome?.message || "隐匿脚本已通过 ADB 下发到当前实例",
      );
      try {
        await refreshAudit(instance.id);
      } catch (error) {
        onNotify(
          "error",
          `脚本已下发，但刷新体检失败：${errorText(error, "未知错误")}`,
        );
      }
    } catch (error) {
      onNotify("error", errorText(error, "ADB 下发脚本失败"));
    } finally {
      setApplying(false);
    }
  };

  const handleExport = async () => {
    if (!instance || busy) return;
    setExporting(true);
    try {
      const targetDir = firstPickedPath(await pickFolder());
      if (!targetDir) return;
      const outcome = actionOutcome(
        await api.exportStealthBundle(instance.id, targetDir),
      );
      if (outcome && !outcome.ok) {
        throw new Error(outcome.message || "导出 Magisk 模块包失败");
      }
      onNotify(
        "success",
        outcome?.message || "完整 Magisk 模块包已导出到所选目录",
      );
    } catch (error) {
      onNotify("error", errorText(error, "导出 Magisk 模块包失败"));
    } finally {
      setExporting(false);
    }
  };

  const handleRandomize = async (profileId?: string) => {
    if (!instance || busy) return;
    if (profileId) {
      setSelectingProfile(profileId);
    } else {
      setRandomizing(true);
    }

    const currentInstance = instance;
    const selectedTemplate = profileId
      ? profiles.find((template) => template.id === profileId)
      : undefined;

    try {
      const response = profileId
        ? await api.randomizeInstanceStealth(currentInstance.id, profileId)
        : await api.randomizeInstanceStealth(currentInstance.id);
      const updated = extractInstance(response, currentInstance.id);
      if (updated) onInstanceUpdated(updated);

      onNotify(
        "success",
        selectedTemplate
          ? `已应用 ${selectedTemplate.displayName} 模板并重新生成硬件标识`
          : "IMEI、MAC、序列号与 Android ID 已重新生成",
      );

      try {
        await refreshAudit(currentInstance.id);
      } catch (error) {
        onNotify(
          "error",
          `标识已更新，但自动体检失败：${errorText(error, "未知错误")}`,
        );
      }
    } catch (error) {
      onNotify(
        "error",
        errorText(error, profileId ? "应用机型模板失败" : "随机硬件标识失败"),
      );
    } finally {
      setSelectingProfile(null);
      setRandomizing(false);
    }
  };

  const handleSave = async () => {
    if (!instance || !draft || busy) return;
    const instanceId = instance.id;
    const nextInstance: AndroidInstance = {
      ...instance,
      stealth: { ...draft },
    };
    setSaving(true);
    try {
      const response = await api.updateInstance(nextInstance);
      const persisted = extractInstance(response, instanceId) ?? nextInstance;
      onInstanceUpdated(persisted);
      try {
        const nextReport = await refreshAudit(instanceId);
        onNotify(
          "success",
          `隐匿配置已保存，最新体检 ${nextReport.score} 分（${nextReport.grade} 级）`,
        );
      } catch (error) {
        onNotify(
          "error",
          `配置已保存，但重新体检失败：${errorText(error, "未知错误")}`,
        );
      }
    } catch (error) {
      onNotify("error", errorText(error, "保存隐匿配置失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = (key: StealthToggleKey, value: boolean) => {
    setDraft((previous) => {
      if (!previous) return previous;
      const next = { ...previous };
      next[key] = value;
      return next;
    });
  };

  const handleExportJson = () => {
    if (!instance || !draft || busy) return;
    try {
      const profileId = draft.profileId || instance.id;
      const fileName = `aether-stealth-${profileId}.json`;
      const blob = new Blob([JSON.stringify(draft, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify("success", `指纹配置已导出：${fileName}`);
    } catch (error) {
      onNotify("error", errorText(error, "导出指纹 JSON 失败"));
    }
  };

  const handleImportJson = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0] ?? null;
    input.value = "";
    if (!file || !instance || !draft || busy) return;

    const currentInstance = instance;
    setImporting(true);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        throw new Error("JSON 解析失败，请检查文件格式。");
      }
      const { next, applied, ignored } = mergeStealthConfig(
        currentInstance.stealth,
        parsed,
      );
      if (applied.length === 0) {
        throw new Error("JSON 中没有可合并的合法 StealthConfig 字段。");
      }

      const nextInstance: AndroidInstance = {
        ...currentInstance,
        stealth: next,
      };
      const response = await api.updateInstance(nextInstance);
      const persisted =
        extractInstance(response, currentInstance.id) ?? nextInstance;
      setDraft({ ...persisted.stealth });
      onInstanceUpdated(persisted);

      const suffix = ignored.length
        ? `，已忽略 ${ignored.length} 项无效字段`
        : "";
      try {
        const nextReport = await refreshAudit(currentInstance.id);
        onNotify(
          "success",
          `已导入 ${applied.length} 项指纹字段${suffix}，最新体检 ${nextReport.score} 分（${nextReport.grade} 级）`,
        );
      } catch (error) {
        onNotify(
          "error",
          `指纹配置已导入并保存${suffix}，但重新体检失败：${errorText(error, "未知错误")}`,
        );
      }
    } catch (error) {
      onNotify("error", errorText(error, "导入指纹 JSON 失败"));
    } finally {
      setImporting(false);
    }
  };

  const handleRandomBattery = () => {
    if (busy) return;
    setBatteryLevel(
      randomIntInRange(BATTERY_LEVEL_MIN, BATTERY_LEVEL_MAX),
    );
    setBatteryTempTenths(
      randomIntInRange(BATTERY_TEMP_TENTHS_MIN, BATTERY_TEMP_TENTHS_MAX),
    );
  };

  const handleApplyBattery = async () => {
    if (!instance || busy) return;
    const level = clampBatteryLevel(batteryLevel);
    const tempTenths = clampBatteryTempTenths(batteryTempTenths);
    if (instance.status !== "running") {
      onNotify("info", "实例尚未运行，请先启动实例后再通过 ADB 应用电池仿真");
      return;
    }
    setBatteryApplying(true);
    try {
      const outcome = actionOutcome(
        await api.simulateRealisticBattery(
          instance.id,
          level,
          batteryCharging,
          tempTenths,
        ),
      );
      if (outcome && !outcome.ok) {
        throw new Error(outcome.message || "ADB 应用电池仿真失败");
      }
      onNotify(
        "success",
        outcome?.message ||
          `电池仿真已应用：${level}% · ${batteryCharging ? "充电中" : "放电中"} · ${formatTemperature(tempTenths)}`,
      );
    } catch (error) {
      onNotify("error", errorText(error, "ADB 应用电池仿真失败"));
    } finally {
      setBatteryApplying(false);
    }
  };

  const handleCopy = async (
    text: string,
    label: string,
    target: CopyTarget,
  ) => {
    if (!text.trim()) {
      onNotify("info", `暂无可复制的${label}`);
      return;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        const copiedByFallback = document.execCommand("copy");
        document.body.removeChild(textarea);
        if (!copiedByFallback) {
          throw new Error("当前环境不支持写入剪贴板");
        }
      }

      setCopied(target);
      window.setTimeout(() => {
        setCopied((current) => (current === target ? null : current));
      }, 1800);
      onNotify("success", `${label}已复制到剪贴板`);
    } catch (error) {
      onNotify(
        "error",
        errorText(error, `复制${label}失败，请手动选择文本复制`),
      );
    }
  };

  const identifiers: Array<{
    label: string;
    value: string;
    icon: LucideIcon;
  }> = [
    { label: "IMEI", value: draft?.imei || "--", icon: Radio },
    { label: "MAC 地址", value: draft?.macAddress || "--", icon: Network },
    { label: "序列号 (Serial)", value: draft?.serialNumber || "--", icon: Hash },
    { label: "Android ID", value: draft?.androidId || "--", icon: Fingerprint },
  ];

  const resetpropScript = report?.resetpropScript ?? "";
  const qemuPreview = report?.qemuCommandPreview ?? "";
  const scriptContents: Record<ScriptFileKey, string> = {
    service: resetpropScript,
    "post-fs-data": scriptsPreview?.postFsDataSh ?? "",
    "system-prop": scriptsPreview?.systemProp ?? "",
  };
  const activeScriptFile =
    SCRIPT_FILES.find((file) => file.key === previewFile) ?? SCRIPT_FILES[0];
  const activeScriptContent = scriptContents[previewFile];

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-5 pb-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]" />
            <span className="text-[11px] font-medium tracking-[0.2em] text-zinc-500">
              STEALTH LAB
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            隐匿实验室
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            调整设备指纹与虚拟环境伪装策略，并通过体检、脚本和命令行预览验证当前实例。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="border-white/[0.08] bg-white/[0.04] text-zinc-300">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-blue-400" />
            {instance ? `当前实例：${instance.name}` : "未选择实例"}
          </Badge>
          {report && (
            <Badge className="border-white/[0.08] bg-white/[0.04] text-zinc-400">
              体检时间 {formatCheckedAt(report.checkedAt)}
            </Badge>
          )}
        </div>
      </header>

      <Card
        className={cn(
          "relative overflow-hidden border-white/[0.08] bg-gradient-to-br from-zinc-900 via-zinc-900/95 to-blue-950/30 shadow-[0_18px_50px_rgba(0,0,0,0.3)]",
        )}
      >
        <div className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-blue-500/10 blur-3xl" />
        <CardContent className="relative flex flex-col gap-6 p-5 lg:p-6">
          <div className="flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex items-center gap-4 sm:gap-5">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-emerald-400/20 bg-emerald-400/10 text-emerald-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <ShieldCheck className="h-7 w-7" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[11px] font-medium tracking-[0.2em] text-zinc-500">
                    STEALTH SCORE
                  </p>
                  {report && (
                    <Badge className="border-white/[0.07] bg-white/[0.04] px-2 py-0 text-[10px] text-zinc-400">
                      {report.liveAdbChecked
                        ? "已结合实时 ADB 属性"
                        : "静态配置体检（未连接 ADB）"}
                    </Badge>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap items-end gap-2">
                  <span
                    className={cn(
                      "text-5xl font-semibold leading-none tracking-tight",
                      report ? "text-white" : "text-zinc-600",
                    )}
                  >
                    {report ? safeScore : "--"}
                  </span>
                  <span className="pb-1 text-sm text-zinc-500">/ 100</span>
                  <Badge
                    className={cn(
                      "mb-1 ml-1 border-white/10 bg-white/[0.04] px-2.5 py-1 text-sm font-bold",
                      report
                        ? gradeColor(report.grade)
                        : "border-white/[0.07] text-zinc-500",
                    )}
                  >
                    等级 {report ? report.grade : "--"}
                  </Badge>
                </div>
                <p className="mt-2 text-xs leading-5 text-zinc-400">
                  {report
                    ? `通过 ${passCount} 项 · 警告 ${warnCount} 项 · 未通过 ${failCount} 项`
                    : instance
                      ? "当前实例尚未生成体检报告，点击“重新体检”开始检测。"
                      : "请先在实例管理中创建并启用一个 Android 实例。"}
                </p>
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-2 xl:max-w-[620px] xl:items-end">
              <div className="flex flex-wrap items-center gap-2 xl:justify-end">
                <Button
                  variant="secondary"
                  onClick={handleAudit}
                  disabled={!hasInstance || busy}
                  className="h-9 rounded-lg border border-white/[0.08] bg-white/[0.05] px-3.5 text-zinc-200 hover:bg-white/[0.09]"
                >
                  {auditing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  重新体检
                </Button>
                <Button
                  onClick={handleApply}
                  disabled={!hasInstance || busy}
                  className="h-9 rounded-lg bg-blue-600 px-3.5 text-white shadow-[0_6px_20px_rgba(37,99,235,0.25)] hover:bg-blue-500"
                >
                  {applying ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Terminal className="h-4 w-4" />
                  )}
                  ADB 下发脚本
                </Button>
                <Button
                  variant="outline"
                  onClick={handleExport}
                  disabled={!hasInstance || busy}
                  className="h-9 rounded-lg border-white/[0.1] bg-transparent px-3.5 text-zinc-200 hover:bg-white/[0.06]"
                >
                  {exporting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FolderDown className="h-4 w-4" />
                  )}
                  导出 Magisk 模块包
                </Button>
                <Button
                  variant="outline"
                  onClick={handleExportJson}
                  disabled={!hasInstance || !draft || busy}
                  className="h-9 rounded-lg border-white/[0.1] bg-transparent px-3.5 text-zinc-200 hover:bg-white/[0.06]"
                >
                  <Download className="h-4 w-4" />
                  导出指纹 JSON
                </Button>
                <Button
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!hasInstance || !draft || busy}
                  className="h-9 rounded-lg border-white/[0.1] bg-transparent px-3.5 text-zinc-200 hover:bg-white/[0.06]"
                >
                  {importing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  导入指纹 JSON
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(event) => void handleImportJson(event)}
                />
              </div>
              <p className="text-[11px] leading-5 text-zinc-500 xl:text-right">
                Magisk 模块包现导出完整内容：
                <span className="font-mono text-zinc-400">
                  module.prop + post-fs-data.sh + service.sh + system.prop +
                  qemu-launch.bat
                </span>
              </p>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="text-zinc-500">隐匿评分进度</span>
              <span className="font-mono text-zinc-500">
                {report ? `${safeScore}%` : "0%"}
              </span>
            </div>
            <ProgressBar value={safeScore} />
          </div>
        </CardContent>
      </Card>

      <div className="flex items-start gap-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.055] px-4 py-3">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
        <p className="text-xs leading-5 text-amber-100/75">
          <span className="font-medium text-amber-200">技术边界说明：</span>
          常规虚拟环境特征隐匿与设备指纹伪装；硬件级 TEE Strong Integrity
          需真机硬件证明。
        </p>
      </div>

      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Card className={cn(PANEL_CLASS, "xl:col-span-8")}>
          <CardHeader className="flex-col gap-2 p-5 pb-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-[15px] font-medium text-zinc-100">
                <Smartphone className="h-4 w-4 text-blue-300" />
                真实机型指纹模板
              </CardTitle>
              <CardDescription className="mt-1 text-xs leading-5 text-zinc-400">
                点击预设卡片即可应用对应厂商、型号、BIOS
                与系统指纹，并重新生成一组硬件标识。
              </CardDescription>
            </div>
            <Badge className="shrink-0 border-white/[0.08] bg-white/[0.04] text-zinc-400">
              {profiles.length} 个内置模板
            </Badge>
          </CardHeader>
          <CardContent className="p-5 pt-1">
            {profiles.length === 0 ? (
              <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.08] bg-white/[0.015] p-6 text-center">
                <Smartphone className="h-5 w-5 text-zinc-600" />
                <p className="text-xs text-zinc-500">
                  暂未获取到机型模板，请刷新应用配置后重试。
                </p>
              </div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2 2xl:grid-cols-3">
                {profiles.map((template) => {
                  const active = draft?.profileId === template.id;
                  const applyingTemplate = selectingProfile === template.id;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() => handleRandomize(template.id)}
                      disabled={!hasInstance || !draft || busy}
                      aria-pressed={active}
                      className={cn(
                        "group relative overflow-hidden rounded-xl border p-3.5 text-left transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-50",
                        active
                          ? "border-blue-400/40 bg-blue-500/[0.09] shadow-[0_0_0_1px_rgba(96,165,250,0.1)]"
                          : "border-white/[0.07] bg-white/[0.02] hover:border-white/[0.14] hover:bg-white/[0.04]",
                      )}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-zinc-100">
                            {template.displayName}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                            {template.manufacturer} · {template.model}
                          </p>
                        </div>
                        {applyingTemplate ? (
                          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-300" />
                        ) : active ? (
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-blue-300">
                            <Check className="h-3 w-3" />
                          </span>
                        ) : (
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-700 transition-colors group-hover:bg-zinc-500" />
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        <Badge className="border-white/[0.06] bg-white/[0.035] px-1.5 py-0 text-[10px] font-normal text-zinc-400">
                          {template.androidVersion}
                        </Badge>
                        <Badge className="border-white/[0.06] bg-white/[0.035] px-1.5 py-0 font-mono text-[10px] font-normal text-zinc-500">
                          {template.device}
                        </Badge>
                      </div>
                      <p
                        className="mt-2.5 truncate font-mono text-[10px] text-zinc-600"
                        title={template.fingerprint}
                      >
                        {template.fingerprint}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className={cn(PANEL_CLASS, "flex flex-col xl:col-span-4")}>
          <CardHeader className="p-5 pb-3">
            <CardTitle className="flex items-center gap-2 text-[15px] font-medium text-zinc-100">
              <Fingerprint className="h-4 w-4 text-emerald-300" />
              当前硬件标识
            </CardTitle>
            <CardDescription className="mt-1 text-xs leading-5 text-zinc-400">
              所有标识均在本机生成，与所选机型模板的 TAC / OUI 保持一致。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col p-5 pt-1">
            <div className="space-y-2">
              {identifiers.map(({ label, value, icon: Icon }) => (
                <div
                  key={label}
                  className="flex items-start gap-2.5 rounded-lg border border-white/[0.05] bg-zinc-950/40 px-3 py-2"
                >
                  <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">
                      {label}
                    </p>
                    <p className="mt-0.5 break-all font-mono text-xs leading-5 text-zinc-200">
                      {value}
                    </p>
                  </div>
                </div>
              ))}
              <div className="flex items-start gap-2.5 rounded-lg border border-white/[0.05] bg-zinc-950/40 px-3 py-2">
                <ScanLine className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">
                    系统指纹 (Fingerprint)
                  </p>
                  <p className="mt-0.5 break-all font-mono text-[11px] leading-5 text-zinc-200">
                    {draft?.fingerprint || "--"}
                  </p>
                </div>
              </div>
            </div>
            <Button
              variant="secondary"
              onClick={() => handleRandomize()}
              disabled={!hasInstance || !draft || busy}
              className="mt-4 h-9 w-full rounded-lg border border-white/[0.08] bg-white/[0.05] text-zinc-200 hover:bg-white/[0.09]"
            >
              {randomizing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Shuffle className="h-4 w-4" />
              )}
              一键随机硬件标识
            </Button>
          </CardContent>
        </Card>
      </section>

      <Card className={cn(PANEL_CLASS, "overflow-hidden")}>
        <CardHeader className="flex-col gap-2 border-b border-white/[0.06] p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-[15px] font-medium text-zinc-100">
              <ShieldCheck className="h-4 w-4 text-blue-300" />
              隐匿能力开关
            </CardTitle>
            <CardDescription className="mt-1 text-xs leading-5 text-zinc-400">
              分别控制 QEMU 层与 Android
              属性层的伪装策略；保存后会自动重新执行体检。
            </CardDescription>
          </div>
          <Badge className="shrink-0 border-white/[0.08] bg-white/[0.04] text-zinc-400">
            已启用 {enabledCount} / {STEALTH_TOGGLES.length}
          </Badge>
        </CardHeader>
        <CardContent className="p-5">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {STEALTH_TOGGLES.map((toggle) => {
              const Icon = toggle.icon;
              const checked = draft ? draft[toggle.key] : false;
              return (
                <div
                  key={toggle.key}
                  className={cn(
                    "flex items-start justify-between gap-3 rounded-xl border p-4 transition-colors",
                    checked
                      ? "border-blue-400/15 bg-blue-500/[0.045]"
                      : "border-white/[0.06] bg-white/[0.018]",
                  )}
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className={cn(
                        "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                        checked
                          ? "border-blue-400/20 bg-blue-500/10 text-blue-300"
                          : "border-white/[0.07] bg-white/[0.03] text-zinc-500",
                      )}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-zinc-100">
                        {toggle.label}
                      </p>
                      <p className="mt-1 text-[11px] leading-[1.15rem] text-zinc-500">
                        {toggle.description}
                      </p>
                    </div>
                  </div>
                  <Switch
                    checked={checked}
                    onChange={(next) => handleToggle(toggle.key, next)}
                    disabled={!hasInstance || !draft || busy}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-5 flex flex-col gap-3 border-t border-white/[0.06] pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-zinc-500">
              部分变更需重启实例或重新下发脚本后才会在系统内生效。
            </p>
            <Button
              onClick={handleSave}
              disabled={!hasInstance || !draft || busy}
              className="h-9 shrink-0 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.25)] hover:bg-blue-500"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              保存并重新体检
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card
        className={cn(
          PANEL_CLASS,
          "relative overflow-hidden border-emerald-400/[0.12]",
        )}
      >
        <div className="pointer-events-none absolute -right-24 -top-28 h-64 w-64 rounded-full bg-emerald-500/[0.07] blur-3xl" />
        <CardHeader className="relative border-b border-white/[0.06] p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/10 text-emerald-300">
                <BatteryCharging className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <CardTitle className="text-[15px] font-medium text-zinc-100">
                  实时电池与温度仿真（防恒定 100% 模拟器特征）
                </CardTitle>
                <CardDescription className="mt-1 text-xs leading-5 text-zinc-400">
                  恒定 100% 电量、固定温度是识别模拟器的常见特征。设置贴近真机的电量与温度后，通过
                  ADB 的 dumpsys battery 写入运行实例，并同步充放电状态与温度读数。
                </CardDescription>
              </div>
            </div>
            <Badge className="shrink-0 border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
              <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400" />
              ADB dumpsys battery
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="relative space-y-4 p-5">
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-xl border border-white/[0.06] bg-zinc-950/40 p-4">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="battery-level-slider"
                  className="flex items-center gap-2 text-sm font-medium text-zinc-200"
                >
                  <BatteryCharging className="h-4 w-4 text-emerald-300" />
                  电池电量
                </label>
                <span
                  className={cn(
                    "shrink-0 rounded-md border px-2 py-0.5 font-mono text-xs",
                    batteryLevel <= 25
                      ? "border-rose-400/25 bg-rose-500/10 text-rose-200"
                      : batteryLevel <= 50
                        ? "border-amber-400/25 bg-amber-500/10 text-amber-200"
                        : "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
                  )}
                >
                  {batteryLevel}%
                </span>
              </div>
              <input
                id="battery-level-slider"
                type="range"
                min={BATTERY_LEVEL_MIN}
                max={BATTERY_LEVEL_MAX}
                step={1}
                value={batteryLevel}
                onChange={(event) =>
                  setBatteryLevel(
                    clampBatteryLevel(Number(event.currentTarget.value)),
                  )
                }
                disabled={busy}
                aria-label="电池电量百分比滑块"
                className="mt-4 h-1.5 w-full cursor-pointer accent-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              />
              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="font-mono text-[10px] text-zinc-600">
                  {BATTERY_LEVEL_MIN}%
                </span>
                <ProgressBar
                  value={batteryLevel}
                  colorClass={cn(
                    batteryLevel <= 25
                      ? "bg-rose-500"
                      : batteryLevel <= 50
                        ? "bg-amber-400"
                        : "bg-emerald-500",
                  )}
                  className="max-w-[180px] flex-1"
                />
                <span className="font-mono text-[10px] text-zinc-600">
                  {BATTERY_LEVEL_MAX}%
                </span>
              </div>
              <p className="mt-3 text-[11px] leading-5 text-zinc-500">
                可调范围 {BATTERY_LEVEL_MIN}%–{BATTERY_LEVEL_MAX}
                %，避开模拟器常见的恒定 100% 或 0% 满放值。
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.06] bg-zinc-950/40 p-4">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="battery-temp-slider"
                  className="flex items-center gap-2 text-sm font-medium text-zinc-200"
                >
                  <Thermometer className="h-4 w-4 text-orange-300" />
                  电池温度
                </label>
                <span className="shrink-0 rounded-md border border-orange-400/25 bg-orange-500/10 px-2 py-0.5 font-mono text-xs text-orange-200">
                  {formatTemperature(batteryTempTenths)}
                </span>
              </div>
              <input
                id="battery-temp-slider"
                type="range"
                min={BATTERY_TEMP_TENTHS_MIN}
                max={BATTERY_TEMP_TENTHS_MAX}
                step={1}
                value={batteryTempTenths}
                onChange={(event) =>
                  setBatteryTempTenths(
                    clampBatteryTempTenths(Number(event.currentTarget.value)),
                  )
                }
                disabled={busy}
                aria-label="电池温度滑块（摄氏度）"
                className="mt-4 h-1.5 w-full cursor-pointer accent-orange-500 disabled:cursor-not-allowed disabled:opacity-50"
              />
              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="font-mono text-[10px] text-zinc-600">
                  {formatTemperature(BATTERY_TEMP_TENTHS_MIN)}
                </span>
                <ProgressBar
                  value={batteryTempTenths - BATTERY_TEMP_TENTHS_MIN}
                  max={BATTERY_TEMP_TENTHS_MAX - BATTERY_TEMP_TENTHS_MIN}
                  colorClass="bg-orange-400"
                  className="max-w-[180px] flex-1"
                />
                <span className="font-mono text-[10px] text-zinc-600">
                  {formatTemperature(BATTERY_TEMP_TENTHS_MAX)}
                </span>
              </div>
              <p className="mt-3 text-[11px] leading-5 text-zinc-500">
                可调范围 {formatTemperature(BATTERY_TEMP_TENTHS_MIN)}–
                {formatTemperature(BATTERY_TEMP_TENTHS_MAX)}，步进 0.1°C；写入值为{" "}
                <span className="font-mono text-zinc-400">
                  {batteryTempTenths}
                </span>{" "}
                （tempTenths）。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-white/[0.07] bg-zinc-950/50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-500/10 text-emerald-300">
                {batteryCharging ? (
                  <Zap className="h-4 w-4" />
                ) : (
                  <BatteryCharging className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-100">
                  充电状态：{batteryCharging ? "充电中" : "放电中"}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-zinc-500">
                  开启后以充电状态上报（status=2），关闭后按放电状态上报（status=3）。
                </p>
              </div>
            </div>
            <Switch
              checked={batteryCharging}
              onChange={(next) => setBatteryCharging(next)}
              disabled={busy}
              aria-label="切换电池充电状态"
            />
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-[11px] leading-5 text-zinc-500">
              {instance
                ? instance.status === "running"
                  ? `当前目标实例：${instance.name}（ADB 127.0.0.1:${instance.adbPort}）`
                  : `当前实例「${instance.name}」未运行，启动后才能通过 ADB 应用电池仿真。`
                : "请先在实例管理中创建并启用一个 Android 实例。"}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                onClick={handleRandomBattery}
                disabled={busy}
                className="h-9 rounded-lg border border-white/[0.08] bg-white/[0.05] px-3.5 text-zinc-200 hover:bg-white/[0.09]"
              >
                <Shuffle className="h-4 w-4" />
                随机真实波动
              </Button>
              <Button
                onClick={() => void handleApplyBattery()}
                disabled={!instance || busy || instance.status !== "running"}
                className="h-9 rounded-lg bg-emerald-600 px-4 text-white shadow-[0_6px_20px_rgba(5,150,105,0.25)] hover:bg-emerald-500"
              >
                {batteryApplying ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Zap className="h-4 w-4" />
                )}
                {batteryApplying ? "正在应用…" : "应用到运行实例 (ADB)"}
              </Button>
            </div>
          </div>
          <p className="text-[11px] leading-5 text-zinc-600">
            「随机真实波动」会在 {BATTERY_LEVEL_MIN}%–{BATTERY_LEVEL_MAX}% 与{" "}
            {formatTemperature(BATTERY_TEMP_TENTHS_MIN)}–
            {formatTemperature(BATTERY_TEMP_TENTHS_MAX)}
            之间生成一组贴近真实手机的读数，便于反复模拟自然波动后再下发。
          </p>
        </CardContent>
      </Card>

      <Card className={cn(PANEL_CLASS, "overflow-hidden")}>
        <CardHeader className="border-b border-white/[0.06] p-0">
          <div
            role="tablist"
            aria-label="隐匿详情"
            className="flex flex-wrap gap-1 p-2"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.key)}
                  className={cn(
                    "inline-flex h-10 items-center gap-2 rounded-lg px-3.5 text-xs font-medium transition-colors",
                    selected
                      ? "bg-white/[0.08] text-white shadow-sm"
                      : "text-zinc-500 hover:bg-white/[0.035] hover:text-zinc-300",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                  {tab.key === "audit" && report && (
                    <span className="rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {report.items.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {activeTab === "audit" && (
            <div role="tabpanel" className="p-5">
              {!instance ? (
                <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-white/[0.08] bg-white/[0.015] p-8 text-center">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/[0.06] bg-white/[0.025]">
                    <Smartphone className="h-5 w-5 text-zinc-600" />
                  </div>
                  <div>
                    <p className="text-sm text-zinc-300">未选择 Android 实例</p>
                    <p className="mt-1 text-xs leading-5 text-zinc-500">
                      请先在实例管理中创建并激活实例，再运行隐匿体检。
                    </p>
                  </div>
                </div>
              ) : !report ? (
                <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-white/[0.08] bg-white/[0.015] p-8 text-center">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/[0.06] bg-white/[0.025]">
                    <ScanLine className="h-5 w-5 text-zinc-600" />
                  </div>
                  <div>
                    <p className="text-sm text-zinc-300">尚未生成体检报告</p>
                    <p className="mt-1 text-xs leading-5 text-zinc-500">
                      运行一次体检，查看各项特征的当前值、期望值与修复建议。
                    </p>
                  </div>
                  <Button
                    onClick={handleAudit}
                    disabled={busy}
                    className="mt-1 h-9 rounded-lg bg-blue-600 px-4 text-white hover:bg-blue-500"
                  >
                    {auditing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ScanLine className="h-4 w-4" />
                    )}
                    立即体检
                  </Button>
                </div>
              ) : (
                <>
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                      <span>体检时间：{formatCheckedAt(report.checkedAt)}</span>
                      <span className="text-zinc-700">·</span>
                      <span>
                        {report.liveAdbChecked
                          ? "已结合实时 ADB 属性"
                          : "仅基于静态配置（未连接 ADB）"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge className={AUDIT_STATUS_META.pass.badge}>
                        通过 {passCount}
                      </Badge>
                      <Badge className={AUDIT_STATUS_META.warn.badge}>
                        警告 {warnCount}
                      </Badge>
                      <Badge className={AUDIT_STATUS_META.fail.badge}>
                        未通过 {failCount}
                      </Badge>
                    </div>
                  </div>

                  {report.items.length === 0 ? (
                    <div className="flex min-h-[200px] items-center justify-center rounded-xl border border-dashed border-white/[0.08] bg-white/[0.015] p-8 text-center text-xs text-zinc-500">
                      本次体检没有返回检测项，请确认实例配置后重试。
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {report.items.map((item) => {
                        const meta = AUDIT_STATUS_META[item.status];
                        const StatusIcon = meta.icon;
                        return (
                          <div
                            key={item.id}
                            className="rounded-xl border border-white/[0.06] bg-zinc-950/40 p-4"
                          >
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                              <div className="flex min-w-0 items-start gap-3">
                                <div
                                  className={cn(
                                    "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                                    meta.iconWrap,
                                  )}
                                >
                                  <StatusIcon className="h-4 w-4" />
                                </div>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <p className="text-sm font-medium text-zinc-100">
                                      {item.title}
                                    </p>
                                    <Badge className="border-white/[0.06] bg-white/[0.03] px-1.5 py-0 text-[10px] font-normal text-zinc-500">
                                      {item.category}
                                    </Badge>
                                  </div>
                                  <p className="mt-1 text-[11px] text-zinc-600">
                                    权重 {item.weight}
                                  </p>
                                </div>
                              </div>
                              <Badge
                                className={cn(
                                  "shrink-0 gap-1 self-start",
                                  meta.badge,
                                )}
                              >
                                <StatusIcon className="h-3 w-3" />
                                {meta.label}
                              </Badge>
                            </div>

                            <div className="mt-3 grid gap-2 sm:grid-cols-2">
                              <div className="rounded-lg border border-white/[0.04] bg-white/[0.018] px-3 py-2">
                                <p className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">
                                  当前值
                                </p>
                                <p className="mt-1 break-all font-mono text-[11px] leading-5 text-zinc-300">
                                  {item.currentValue || "--"}
                                </p>
                              </div>
                              <div className="rounded-lg border border-white/[0.04] bg-white/[0.018] px-3 py-2">
                                <p className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">
                                  期望值
                                </p>
                                <p className="mt-1 break-all font-mono text-[11px] leading-5 text-zinc-300">
                                  {item.expectedValue || "--"}
                                </p>
                              </div>
                            </div>

                            {item.remediation.trim() && (
                              <div
                                className={cn(
                                  "mt-2 rounded-lg border px-3 py-2 text-[11px] leading-5",
                                  item.status === "pass"
                                    ? "border-white/[0.04] bg-white/[0.018] text-zinc-500"
                                    : "border-blue-400/10 bg-blue-500/[0.045] text-zinc-300",
                                )}
                              >
                                <span
                                  className={cn(
                                    "font-medium",
                                    item.status === "pass"
                                      ? "text-zinc-400"
                                      : "text-blue-300",
                                  )}
                                >
                                  {item.status === "pass"
                                    ? "维护建议："
                                    : "修复建议："}
                                </span>
                                {item.remediation}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === "script" && (
            <div role="tabpanel" className="p-5">
              <div
                role="tablist"
                aria-label="隐身脚本文件"
                className="mb-3 flex flex-wrap gap-1.5"
              >
                {SCRIPT_FILES.map((file) => {
                  const selected = previewFile === file.key;
                  return (
                    <button
                      key={file.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setPreviewFile(file.key)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 font-mono text-[11px] transition-colors",
                        selected
                          ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                          : "border-white/[0.06] bg-white/[0.02] text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-300",
                      )}
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      {file.fileName}
                    </button>
                  );
                })}
              </div>
              <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#06090f]">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] bg-white/[0.025] px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                    <span className="truncate font-mono text-xs text-zinc-300">
                      {activeScriptFile.fileName} · {activeScriptFile.hint}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void handleCopy(
                        activeScriptContent,
                        activeScriptFile.label,
                        activeScriptFile.copyTarget,
                      )
                    }
                    disabled={!activeScriptContent.trim() || busy}
                    className="h-7 shrink-0 rounded-md px-2 text-[11px] text-zinc-300 hover:bg-white/[0.07] hover:text-white"
                  >
                    {copied === activeScriptFile.copyTarget ? (
                      <Check className="h-3.5 w-3.5 text-emerald-300" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied === activeScriptFile.copyTarget
                      ? "已复制"
                      : "复制脚本"}
                  </Button>
                </div>
                {previewFile !== "service" && previewLoading ? (
                  <EmptyPreview message="正在加载隐身脚本预览…" />
                ) : previewFile !== "service" && previewError ? (
                  <EmptyPreview message={previewError} />
                ) : activeScriptContent.trim() ? (
                  <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-[11.5px] leading-6 text-zinc-300">
                    {activeScriptContent}
                  </pre>
                ) : (
                  <EmptyPreview
                    message={
                      previewFile === "service"
                        ? "完成一次隐匿体检后，将在此生成可复制的 Resetprop 脚本预览。"
                        : "当前实例暂未生成该脚本预览，请先保存或刷新实例配置。"
                    }
                  />
                )}
              </div>
              <p className="mt-3 text-[11px] leading-5 text-zinc-500">
                脚本通过 resetprop
                修正运行时属性，不会伪造硬件级 TEE 证明或绕过 Strong Integrity
                的硬件凭证校验。「导出 Magisk 模块包」会生成完整文件：
                <span className="font-mono text-zinc-400">
                  {MAGISK_BUNDLE_FILES}
                </span>
                。
              </p>
            </div>
          )}

          {activeTab === "qemu" && (
            <div role="tabpanel" className="p-5">
              <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#06090f]">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] bg-white/[0.025] px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-blue-300" />
                    <span className="truncate font-mono text-xs text-zinc-300">
                      qemu-system-x86_64 · 隐匿启动参数
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      handleCopy(qemuPreview, "QEMU 命令行", "qemu")
                    }
                    disabled={!qemuPreview.trim() || busy}
                    className="h-7 shrink-0 rounded-md px-2 text-[11px] text-zinc-300 hover:bg-white/[0.07] hover:text-white"
                  >
                    {copied === "qemu" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-300" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied === "qemu" ? "已复制" : "复制命令"}
                  </Button>
                </div>
                {qemuPreview.trim() ? (
                  <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-[11.5px] leading-6 text-zinc-300">
                    {qemuPreview}
                  </pre>
                ) : (
                  <EmptyPreview message="完成一次隐匿体检后，将在此生成可复制的 QEMU 命令行预览。" />
                )}
              </div>
              <p className="mt-3 text-[11px] leading-5 text-zinc-500">
                预览按当前实例配置生成；实际启动时会使用本机 QEMU
                路径，并根据 WHPX 可用状态决定是否启用硬件加速。
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
