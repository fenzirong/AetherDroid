import { useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  CopyPlus,
  FolderOpen,
  HardDrive,
  History,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Star,
  Trash2,
} from "lucide-react";
import type {
  AndroidInstance,
  AppConfig,
  CreateInstanceRequest,
  DeviceProfileTemplate,
  EngineBackend,
  GpuBackend,
  InstanceStatus,
  SnapshotInfo,
} from "../types/aether";
import { cn, formatMemory } from "../lib/utils";
import { api, pickFile } from "../lib/api";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Modal,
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

const BACKEND_META: Record<EngineBackend, { label: string; hint: string }> = {
  qemu_whpx: {
    label: "QEMU + WHPX",
    hint: "基于 QEMU 与 Windows Hypervisor Platform 的本地全虚拟化后端。",
  },
  wsa: {
    label: "WSA 实验后端",
    hint: "复用 Windows Subsystem for Android，需要在设置中开启实验开关。",
  },
};

const GPU_OPTIONS: Array<{ value: GpuBackend; label: string }> = [
  { value: "angle", label: "ANGLE（DirectX 转译，推荐）" },
  { value: "vulkan", label: "Vulkan" },
  { value: "opengl", label: "OpenGL" },
  { value: "swiftshader", label: "SwiftShader（软件渲染）" },
];

const GPU_LABELS: Record<GpuBackend, string> = {
  angle: "ANGLE",
  vulkan: "Vulkan",
  opengl: "OpenGL",
  swiftshader: "SwiftShader",
};

interface InstanceForm {
  name: string;
  backend: EngineBackend;
  cpuCores: string;
  memoryMb: string;
  width: string;
  height: string;
  dpi: string;
  fps: string;
  gpuBackend: GpuBackend;
  imagePath: string;
  profileId: string;
}

const inputClass =
  "h-9 w-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition-colors focus:border-blue-400/40 focus:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50";
const selectClass = cn(inputClass, "appearance-none bg-[#12151d] pr-8");
const labelClass = "mb-1.5 block text-xs font-medium text-slate-400";

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "操作失败，请稍后重试";
}

function formatSnapshotDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function createDefaultForm(config: AppConfig): InstanceForm {
  return {
    name: "",
    backend: "qemu_whpx",
    cpuCores: "4",
    memoryMb: "4096",
    width: "1080",
    height: "1920",
    dpi: "420",
    fps: "60",
    gpuBackend: "angle",
    imagePath: "",
    profileId: config.instances[0]?.stealth.profileId ?? "",
  };
}

function InfoCell({
  label,
  children,
  className,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2",
        className,
      )}
    >
      <p className="text-[10px] font-medium tracking-wide text-slate-500">
        {label}
      </p>
      <div
        className={cn(
          "mt-0.5 text-xs text-slate-200",
          mono && "font-mono",
          className ? "min-w-0" : "truncate",
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function InstancesPage(props: {
  config: AppConfig;
  profiles: DeviceProfileTemplate[];
  onConfigUpdated: (cfg: AppConfig) => void;
  onRefreshConfig: () => Promise<void>;
  onNotify: (type: "success" | "error" | "info", msg: string) => void;
}) {
  const { config, profiles, onConfigUpdated, onRefreshConfig, onNotify } =
    props;

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AndroidInstance | null>(null);
  const [form, setForm] = useState<InstanceForm>(() =>
    createDefaultForm(config),
  );
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AndroidInstance | null>(
    null,
  );
  const [cloningId, setCloningId] = useState<string | null>(null);
  const [snapshotTarget, setSnapshotTarget] = useState<AndroidInstance | null>(
    null,
  );
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotTag, setSnapshotTag] = useState("");
  const [snapshotBusy, setSnapshotBusy] = useState<string | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const snapshotReqRef = useRef(0);

  const updateField = <K extends keyof InstanceForm>(
    key: K,
    value: InstanceForm[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const openCreate = () => {
    setEditing(null);
    setForm({
      ...createDefaultForm(config),
      profileId: profiles[0]?.id ?? config.instances[0]?.stealth.profileId ?? "",
    });
    setModalOpen(true);
  };

  const openEdit = (instance: AndroidInstance) => {
    setEditing(instance);
    setForm({
      name: instance.name,
      backend: instance.backend,
      cpuCores: String(instance.cpuCores),
      memoryMb: String(instance.memoryMb),
      width: String(instance.width),
      height: String(instance.height),
      dpi: String(instance.dpi),
      fps: String(instance.fps),
      gpuBackend: instance.gpuBackend,
      imagePath: instance.imagePath,
      profileId: instance.stealth.profileId || profiles[0]?.id || "",
    });
    setModalOpen(true);
  };

  const closeModal = () => {
    if (saving) return;
    setModalOpen(false);
    setEditing(null);
  };

  const handlePickImage = async () => {
    try {
      const path = await pickFile([
        {
          name: "Android Disk/ISO",
          extensions: ["qcow2", "img", "iso", "vhd"],
        },
      ]);
      if (path) updateField("imagePath", path);
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;

    const name = form.name.trim();
    if (!name) {
      onNotify("error", "请输入实例名称。");
      return;
    }
    const cpuCores = Number(form.cpuCores);
    if (!Number.isInteger(cpuCores) || cpuCores < 1 || cpuCores > 64) {
      onNotify("error", "CPU 核心数需为 1–64 的整数。");
      return;
    }
    const memoryMb = Number(form.memoryMb);
    if (!Number.isInteger(memoryMb) || memoryMb < 128) {
      onNotify("error", "实例内存不能少于 128 MB，建议至少分配 2048 MB。");
      return;
    }
    const width = Number(form.width);
    const height = Number(form.height);
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0
    ) {
      onNotify("error", "屏幕分辨率必须为大于 0 的整数。");
      return;
    }
    const dpi = Number(form.dpi);
    if (!Number.isInteger(dpi) || dpi <= 0) {
      onNotify("error", "屏幕 DPI 必须为大于 0 的整数。");
      return;
    }
    const fps = Number(form.fps);
    if (!Number.isInteger(fps) || fps < 1 || fps > 240) {
      onNotify("error", "帧率需为 1–240 的整数。");
      return;
    }
    const profileId =
      form.profileId || profiles[0]?.id || editing?.stealth.profileId || "";
    if (!profileId) {
      onNotify("error", "暂无可用的设备指纹模板，请稍后重试。");
      return;
    }

    const base = {
      name,
      backend: form.backend,
      cpuCores,
      memoryMb,
      width,
      height,
      dpi,
      fps,
      gpuBackend: form.gpuBackend,
      imagePath: form.imagePath.trim(),
      profileId,
    };
    const target = editing;

    setSaving(true);
    try {
      const saved: AndroidInstance = target
        ? await api.updateInstance({
            ...target,
            ...base,
            stealth: { ...target.stealth, profileId },
          })
        : await api.createInstance(base as CreateInstanceRequest);
      const next: AppConfig = target
        ? {
            ...config,
            instances: config.instances.map((item) =>
              item.id === saved.id ? saved : item,
            ),
          }
        : {
            ...config,
            instances: [...config.instances, saved],
            activeInstanceId: config.activeInstanceId ?? saved.id,
          };
      onConfigUpdated(next);
      onNotify(
        "success",
        target ? `实例「${name}」配置已保存` : `实例「${name}」创建成功`,
      );
      setModalOpen(false);
      setEditing(null);
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSetActive = async (instance: AndroidInstance) => {
    if (config.activeInstanceId === instance.id || activatingId || deletingId) {
      return;
    }
    setActivatingId(instance.id);
    try {
      const next = await api.setActiveInstance(instance.id);
      onConfigUpdated(next);
      onNotify("success", `已将「${instance.name}」设为当前实例`);
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setActivatingId(null);
    }
  };

  const closeDeleteModal = () => {
    if (deletingId !== null) return;
    setPendingDelete(null);
  };

  const handleDelete = async (instance: AndroidInstance) => {
    if (deletingId !== null) return;
    setDeletingId(instance.id);
    try {
      const next = await api.deleteInstance(instance.id);
      onConfigUpdated(next);
      onNotify("success", `实例「${instance.name}」已删除`);
      setPendingDelete(null);
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setDeletingId(null);
    }
  };

  const handleClone = async (instance: AndroidInstance) => {
    if (cloningId !== null) return;
    setCloningId(instance.id);
    try {
      const created = await api.cloneInstance(
        instance.id,
        `${instance.name} · 克隆`,
      );
      try {
        await onRefreshConfig();
      } catch {
        // 刷新失败不回滚已创建的克隆，下一次轮询会继续同步配置。
      }
      onNotify(
        "success",
        `已克隆实例「${created.name}」，并生成独立硬件标识`,
      );
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setCloningId(null);
    }
  };

  const loadSnapshots = async (instanceId: string): Promise<SnapshotInfo[]> => {
    const list = await api.listInstanceSnapshots(instanceId);
    setSnapshots(list);
    return list;
  };

  const openSnapshots = async (instance: AndroidInstance) => {
    snapshotReqRef.current += 1;
    const token = snapshotReqRef.current;
    setSnapshotTarget(instance);
    setSnapshots([]);
    setSnapshotTag("");
    setSnapshotError(null);
    setSnapshotsLoading(true);
    try {
      const list = await api.listInstanceSnapshots(instance.id);
      if (snapshotReqRef.current === token) setSnapshots(list);
    } catch (err: unknown) {
      if (snapshotReqRef.current === token) setSnapshotError(errorText(err));
    } finally {
      if (snapshotReqRef.current === token) setSnapshotsLoading(false);
    }
  };

  const closeSnapshotModal = () => {
    if (snapshotBusy !== null) return;
    snapshotReqRef.current += 1;
    setSnapshotTarget(null);
    setSnapshotError(null);
  };

  const handleCreateSnapshot = async () => {
    if (!snapshotTarget || snapshotBusy !== null) return;
    const tag = snapshotTag.trim();
    if (!tag) {
      setSnapshotError("请输入快照标签。");
      return;
    }
    const instanceId = snapshotTarget.id;
    setSnapshotBusy("create");
    setSnapshotError(null);
    try {
      const result = await api.createInstanceSnapshot(instanceId, tag);
      if (!result.ok) throw new Error(result.message || "创建快照失败");
      await loadSnapshots(instanceId);
      setSnapshotTag("");
      onNotify("success", result.message || `快照「${tag}」已创建`);
    } catch (err: unknown) {
      const message = errorText(err);
      setSnapshotError(message);
      onNotify("error", message);
    } finally {
      setSnapshotBusy(null);
    }
  };

  const handleRestoreSnapshot = async (snapshot: SnapshotInfo) => {
    if (!snapshotTarget || snapshotBusy !== null) return;
    const instanceId = snapshotTarget.id;
    setSnapshotBusy(`restore:${snapshot.tag}`);
    setSnapshotError(null);
    try {
      const result = await api.restoreInstanceSnapshot(
        instanceId,
        snapshot.tag,
      );
      if (!result.ok) throw new Error(result.message || "回滚快照失败");
      await loadSnapshots(instanceId);
      onNotify(
        "success",
        result.message || `已回滚到快照「${snapshot.tag}」`,
      );
      try {
        await onRefreshConfig();
      } catch {
        // 配置刷新失败不影响已完成的回滚。
      }
    } catch (err: unknown) {
      const message = errorText(err);
      setSnapshotError(message);
      onNotify("error", message);
    } finally {
      setSnapshotBusy(null);
    }
  };

  const handleDeleteSnapshot = async (snapshot: SnapshotInfo) => {
    if (!snapshotTarget || snapshotBusy !== null) return;
    const instanceId = snapshotTarget.id;
    setSnapshotBusy(`delete:${snapshot.tag}`);
    setSnapshotError(null);
    try {
      const result = await api.deleteInstanceSnapshot(
        instanceId,
        snapshot.tag,
      );
      if (!result.ok) throw new Error(result.message || "删除快照失败");
      await loadSnapshots(instanceId);
      onNotify("success", result.message || `快照「${snapshot.tag}」已删除`);
    } catch (err: unknown) {
      const message = errorText(err);
      setSnapshotError(message);
      onNotify("error", message);
    } finally {
      setSnapshotBusy(null);
    }
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshConfig();
      onNotify("info", "实例配置已刷新");
    } catch (err: unknown) {
      onNotify("error", errorText(err));
    } finally {
      setRefreshing(false);
    }
  };

  const memoryPreview = formatMemory(Number(form.memoryMb) || 0);
  const profileMissing =
    modalOpen &&
    profiles.length > 0 &&
    !profiles.some((profile) => profile.id === form.profileId);
  const deleting = deletingId !== null;

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-5 pb-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-violet-400 shadow-[0_0_10px_rgba(167,139,250,0.9)]" />
            <span className="text-[11px] font-medium tracking-[0.2em] text-slate-500">
              INSTANCE MANAGER
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            实例管理
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            创建并管理本地 Android 虚拟实例，按需分配算力、分辨率与显卡后端。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="border-white/[0.08] bg-white/[0.04] text-slate-300">
            {config.instances.length} 个实例
          </Badge>
          <Button
            variant="outline"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="h-9 rounded-lg border-white/[0.1] bg-transparent px-4 text-slate-200 hover:bg-white/[0.06]"
          >
            <RefreshCw
              className={cn("h-4 w-4", refreshing && "animate-spin")}
            />
            刷新配置
          </Button>
          <Button
            onClick={openCreate}
            className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
          >
            <Plus className="h-4 w-4" />
            新建实例
          </Button>
        </div>
      </header>

      {config.instances.length === 0 ? (
        <Card className="border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl">
          <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.07] bg-white/[0.03] text-slate-500">
              <Smartphone className="h-6 w-6" />
            </div>
            <CardTitle className="mt-4 text-base font-medium text-slate-100">
              尚未创建 Android 实例
            </CardTitle>
            <CardDescription className="mt-1.5 max-w-md text-sm leading-6 text-slate-400">
              新建实例时可以选择运行后端、CPU
              与内存规格、屏幕参数以及设备指纹模板，创建完成后即可在控制台启动。
            </CardDescription>
            <div className="mt-5">
              <Button
                onClick={openCreate}
                className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
              >
                <Plus className="h-4 w-4" />
                新建实例
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {config.instances.map((instance) => {
            const status = STATUS_META[instance.status];
            const isActive = config.activeInstanceId === instance.id;
            const activating = activatingId === instance.id;
            const isDeleting = deletingId === instance.id;
            const isCloning = cloningId === instance.id;
            const cardBusy = activating || isDeleting || isCloning;
            const profileName =
              profiles.find((item) => item.id === instance.stealth.profileId)
                ?.displayName ?? instance.stealth.profileId;
            return (
              <Card
                key={instance.id}
                className={cn(
                  "group relative overflow-hidden border-white/[0.07] bg-[#11151f]/80 shadow-[0_12px_36px_rgba(0,0,0,0.24)] backdrop-blur-xl transition-colors duration-300 hover:border-white/[0.13]",
                  isActive && "border-blue-400/25 hover:border-blue-400/35",
                )}
              >
                {isActive && (
                  <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-blue-400/70 to-transparent" />
                )}
                <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 p-5 pb-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className={cn(
                        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
                        isActive
                          ? "border-blue-400/25 bg-blue-500/15 text-blue-300"
                          : "border-white/[0.08] bg-white/[0.04] text-slate-400",
                      )}
                    >
                      <Smartphone className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <CardTitle className="flex items-center gap-2 text-[15px] font-semibold text-slate-100">
                        <span className="truncate" title={instance.name}>
                          {instance.name}
                        </span>
                        {isActive && (
                          <Badge className="shrink-0 border-blue-400/25 bg-blue-500/15 text-[10px] text-blue-300">
                            当前
                          </Badge>
                        )}
                      </CardTitle>
                      <CardDescription className="mt-1 flex items-center gap-1.5 truncate text-xs text-slate-500">
                        <span className="font-mono">
                          {instance.id.slice(0, 8)}
                        </span>
                        <span>·</span>
                        <span>{BACKEND_META[instance.backend].label}</span>
                      </CardDescription>
                    </div>
                  </div>
                  <Badge className={cn("shrink-0", status.badge)}>
                    <span
                      className={cn(
                        "mr-1.5 inline-block h-1.5 w-1.5 rounded-full",
                        status.dot,
                      )}
                    />
                    {status.label}
                  </Badge>
                </CardHeader>
                <CardContent className="p-5 pt-1">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <InfoCell label="后端" mono>
                      {instance.backend}
                    </InfoCell>
                    <InfoCell label="CPU" mono>
                      {instance.cpuCores} 核
                    </InfoCell>
                    <InfoCell label="内存" mono>
                      {formatMemory(instance.memoryMb)}
                    </InfoCell>
                    <InfoCell label="分辨率" mono>
                      {instance.width} × {instance.height}
                    </InfoCell>
                    <InfoCell label="DPI" mono>
                      {instance.dpi}
                    </InfoCell>
                    <InfoCell label="帧率" mono>
                      {instance.fps} FPS
                    </InfoCell>
                    <InfoCell label="GPU" mono>
                      {GPU_LABELS[instance.gpuBackend]}
                    </InfoCell>
                    <InfoCell label="ADB 端口" mono>
                      127.0.0.1:{instance.adbPort}
                    </InfoCell>
                    <InfoCell label="设备指纹">
                      {profileName || "未绑定模板"}
                    </InfoCell>
                    <InfoCell
                      label="镜像路径"
                      className="col-span-2 sm:col-span-3"
                      mono
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <HardDrive className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        <span
                          className="truncate text-[11px]"
                          title={instance.imagePath}
                        >
                          {instance.imagePath || "未设置镜像路径"}
                        </span>
                      </span>
                    </InfoCell>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3.5">
                    <Button
                      onClick={() => void handleSetActive(instance)}
                      disabled={isActive || cardBusy}
                      className={cn(
                        "h-8 flex-1 rounded-lg px-3 text-xs",
                        isActive
                          ? "border border-emerald-400/20 bg-emerald-400/10 text-emerald-300 shadow-none disabled:opacity-100"
                          : "bg-blue-600 text-white shadow-[0_6px_20px_rgba(37,99,235,0.25)] hover:bg-blue-500",
                      )}
                    >
                      {activating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : isActive ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <Star className="h-3.5 w-3.5" />
                      )}
                      {isActive ? "当前实例" : "设为当前"}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => void handleClone(instance)}
                      disabled={cardBusy || cloningId !== null}
                      className="h-8 rounded-lg border-violet-400/20 bg-violet-500/[0.07] px-3 text-xs text-violet-200 hover:bg-violet-500/15 hover:text-violet-100"
                    >
                      {isCloning ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CopyPlus className="h-3.5 w-3.5" />
                      )}
                      防撞车克隆
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => void openSnapshots(instance)}
                      disabled={cardBusy}
                      className="h-8 rounded-lg border-white/[0.1] bg-transparent px-3 text-xs text-slate-200 hover:bg-white/[0.06]"
                    >
                      <History className="h-3.5 w-3.5" />
                      快照管理
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => openEdit(instance)}
                      disabled={cardBusy}
                      className="h-8 rounded-lg border-white/[0.1] bg-transparent px-3 text-xs text-slate-200 hover:bg-white/[0.06]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      编辑
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setPendingDelete(instance)}
                      disabled={cardBusy}
                      className="h-8 rounded-lg border-rose-400/15 bg-transparent px-3 text-xs text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                    >
                      {isDeleting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      删除
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={closeModal}
        title={editing ? "编辑实例" : "新建实例"}
        description={
          editing
            ? "调整资源配置与设备指纹；运行状态与 ADB 端口由后端统一维护。"
            : "配置一台本地 Android 虚拟实例，创建后可随时在实例管理中调整。"
        }
      >
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="space-y-4"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="instance-name">
                实例名称
              </label>
              <input
                id="instance-name"
                value={form.name}
                onChange={(event) => updateField("name", event.target.value)}
                placeholder="例如：主力账号 · Pixel 8 Pro"
                maxLength={48}
                autoFocus
                className={inputClass}
              />
            </div>

            <div>
              <label className={labelClass} htmlFor="instance-profile">
                设备指纹模板
              </label>
              <select
                id="instance-profile"
                value={form.profileId}
                onChange={(event) =>
                  updateField("profileId", event.target.value)
                }
                disabled={profiles.length === 0}
                className={selectClass}
              >
                {profiles.length === 0 && (
                  <option value="">暂无可用模板</option>
                )}
                {profileMissing && (
                  <option value={form.profileId}>
                    {form.profileId}（当前模板）
                  </option>
                )}
                {profiles.map((profile) => (
                  <option
                    key={profile.id}
                    value={profile.id}
                    className="bg-[#12151d] text-slate-100"
                  >
                    {profile.displayName} · Android {profile.androidVersion}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={labelClass} htmlFor="instance-backend">
                运行后端
              </label>
              <select
                id="instance-backend"
                value={form.backend}
                onChange={(event) =>
                  updateField("backend", event.target.value as EngineBackend)
                }
                className={selectClass}
              >
                <option
                  value="qemu_whpx"
                  className="bg-[#12151d] text-slate-100"
                >
                  QEMU + WHPX（推荐）
                </option>
                <option value="wsa" className="bg-[#12151d] text-slate-100">
                  WSA 实验后端
                </option>
              </select>
              <p className="mt-1.5 text-[11px] leading-4 text-slate-500">
                {form.backend === "wsa" &&
                !config.settings.enableWsaExperimental ? (
                  <span className="text-amber-300/90">
                    WSA 实验后端尚未在设置中启用，建议先开启后再使用。
                  </span>
                ) : (
                  BACKEND_META[form.backend].hint
                )}
              </p>
            </div>

            <div>
              <label className={labelClass} htmlFor="instance-cpu">
                CPU 核心数
              </label>
              <input
                id="instance-cpu"
                type="number"
                min={1}
                max={64}
                step={1}
                value={form.cpuCores}
                onChange={(event) =>
                  updateField("cpuCores", event.target.value)
                }
                className={cn(inputClass, "font-mono")}
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  className="text-xs font-medium text-slate-400"
                  htmlFor="instance-memory"
                >
                  内存（MB）
                </label>
                <span className="font-mono text-[11px] text-slate-500">
                  ≈ {memoryPreview}
                </span>
              </div>
              <input
                id="instance-memory"
                type="number"
                min={128}
                step={128}
                value={form.memoryMb}
                onChange={(event) =>
                  updateField("memoryMb", event.target.value)
                }
                className={cn(inputClass, "font-mono")}
              />
            </div>

            <div>
              <span className={labelClass}>屏幕分辨率</span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="屏幕宽度"
                  value={form.width}
                  onChange={(event) =>
                    updateField("width", event.target.value)
                  }
                  className={cn(inputClass, "font-mono")}
                />
                <span className="shrink-0 text-slate-500">×</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="屏幕高度"
                  value={form.height}
                  onChange={(event) =>
                    updateField("height", event.target.value)
                  }
                  className={cn(inputClass, "font-mono")}
                />
              </div>
            </div>

            <div>
              <label className={labelClass} htmlFor="instance-dpi">
                屏幕 DPI
              </label>
              <input
                id="instance-dpi"
                type="number"
                min={1}
                step={1}
                value={form.dpi}
                onChange={(event) => updateField("dpi", event.target.value)}
                className={cn(inputClass, "font-mono")}
              />
            </div>

            <div>
              <label className={labelClass} htmlFor="instance-fps">
                帧率上限（FPS）
              </label>
              <input
                id="instance-fps"
                type="number"
                min={1}
                max={240}
                step={1}
                value={form.fps}
                onChange={(event) => updateField("fps", event.target.value)}
                className={cn(inputClass, "font-mono")}
              />
            </div>

            <div>
              <label className={labelClass} htmlFor="instance-gpu">
                GPU 后端
              </label>
              <select
                id="instance-gpu"
                value={form.gpuBackend}
                onChange={(event) =>
                  updateField("gpuBackend", event.target.value as GpuBackend)
                }
                className={selectClass}
              >
                {GPU_OPTIONS.map((option) => (
                  <option
                    key={option.value}
                    value={option.value}
                    className="bg-[#12151d] text-slate-100"
                  >
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="instance-image">
                磁盘镜像
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="instance-image"
                  value={form.imagePath}
                  onChange={(event) =>
                    updateField("imagePath", event.target.value)
                  }
                  placeholder="选择 .qcow2 / .img / .iso / .vhd 镜像文件"
                  className={cn(inputClass, "font-mono text-xs")}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handlePickImage()}
                  disabled={saving}
                  className="h-9 shrink-0 rounded-lg border-white/[0.1] bg-transparent px-3 text-xs text-slate-200 hover:bg-white/[0.06]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  选择文件
                </Button>
              </div>
              <p className="mt-1.5 text-[11px] leading-4 text-slate-500">
                {config.settings.defaultImageDir
                  ? `默认镜像目录：${config.settings.defaultImageDir}`
                  : "支持 qcow2、img、iso、vhd 格式的 Android 磁盘或安装镜像。"}
              </p>
            </div>
          </div>

          {form.backend === "qemu_whpx" && (
            <p className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2 text-[11px] leading-5 text-slate-500">
              ADB 端口会在创建时自动分配；运行中的实例修改配置后需重启才能生效。
            </p>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={closeModal}
              disabled={saving}
              className="h-9 rounded-lg px-4 text-slate-300 hover:bg-white/[0.06] hover:text-white"
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : editing ? (
                <Check className="h-4 w-4" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              {editing ? "保存修改" : "创建实例"}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={pendingDelete !== null}
        onClose={closeDeleteModal}
        title="删除实例"
        description={
          pendingDelete
            ? `确定要删除实例「${pendingDelete.name}」吗？此操作不可撤销。`
            : ""
        }
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-rose-400/15 bg-rose-500/[0.06] p-3.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
            <div className="min-w-0 space-y-1 text-xs leading-5 text-slate-300">
              <p>
                删除后该实例的配置与设备指纹将被永久移除；若实例正在运行，会先被强制停止。磁盘镜像文件本身不会被删除。
              </p>
              <p className="truncate font-mono text-[11px] text-slate-500">
                {pendingDelete?.imagePath || "未绑定磁盘镜像"}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={closeDeleteModal}
              disabled={deleting}
              className="h-9 rounded-lg px-4 text-slate-300 hover:bg-white/[0.06] hover:text-white"
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (pendingDelete) void handleDelete(pendingDelete);
              }}
              disabled={deleting || pendingDelete === null}
              className="h-9 rounded-lg bg-rose-600 px-4 text-white shadow-[0_6px_20px_rgba(225,29,72,0.25)] hover:bg-rose-500"
            >
              {deleting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              确认删除
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={snapshotTarget !== null}
        onClose={closeSnapshotModal}
        title="快照管理"
        description={
          snapshotTarget
            ? `管理实例「${snapshotTarget.name}」的 QCOW2 快照，可创建、回滚或删除。`
            : ""
        }
      >
        <div className="space-y-4">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateSnapshot();
            }}
            className="flex flex-col gap-2 sm:flex-row"
          >
            <label className="sr-only" htmlFor="snapshot-tag-input">
              快照标签
            </label>
            <input
              id="snapshot-tag-input"
              value={snapshotTag}
              onChange={(event) => setSnapshotTag(event.target.value)}
              placeholder="输入快照标签，例如 before-login"
              maxLength={32}
              disabled={snapshotBusy !== null}
              className={cn(inputClass, "font-mono text-xs")}
            />
            <Button
              type="submit"
              disabled={snapshotBusy !== null || snapshotTag.trim() === ""}
              className="h-9 shrink-0 rounded-lg bg-blue-600 px-4 text-white shadow-[0_6px_20px_rgba(37,99,235,0.28)] hover:bg-blue-500"
            >
              {snapshotBusy === "create" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              创建快照
            </Button>
          </form>

          {snapshotError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-400/20 bg-rose-500/[0.07] px-3 py-2.5 text-xs leading-5 text-rose-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
              <span className="min-w-0 break-words">{snapshotError}</span>
            </div>
          )}

          <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-zinc-950/40">
            {snapshotsLoading ? (
              <div className="flex min-h-[160px] items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-blue-300" />
                正在读取 QCOW2 快照列表…
              </div>
            ) : snapshots.length === 0 ? (
              <div className="flex min-h-[160px] flex-col items-center justify-center gap-2 p-6 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.06] bg-white/[0.025]">
                  <History className="h-4 w-4 text-slate-600" />
                </div>
                <p className="text-xs text-slate-400">该实例暂无快照</p>
                <p className="text-[11px] leading-5 text-slate-600">
                  在磁盘状态干净时创建快照，便于后续一键回滚。
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-white/[0.05]">
                {snapshots.map((snapshot) => {
                  const restoring = snapshotBusy === `restore:${snapshot.tag}`;
                  const removing = snapshotBusy === `delete:${snapshot.tag}`;
                  const rowBusy = snapshotBusy !== null;
                  return (
                    <li
                      key={snapshot.id || snapshot.tag}
                      className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-white/[0.03] text-slate-400">
                          <History className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-mono text-xs text-slate-100">
                            {snapshot.tag}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-slate-500">
                            {formatSnapshotDate(snapshot.date)} ·{" "}
                            {snapshot.vmSize || "--"}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="outline"
                          onClick={() => void handleRestoreSnapshot(snapshot)}
                          disabled={rowBusy}
                          className="h-8 rounded-lg border-white/[0.1] bg-transparent px-3 text-xs text-slate-200 hover:bg-white/[0.06]"
                        >
                          {restoring ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" />
                          )}
                          回滚
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => void handleDeleteSnapshot(snapshot)}
                          disabled={rowBusy}
                          className="h-8 rounded-lg border-rose-400/15 bg-transparent px-3 text-xs text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                        >
                          {removing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          删除
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <p className="text-[11px] leading-5 text-slate-500">
            快照保存在实例的 QCOW2 磁盘中；回滚前请先停止正在运行的实例。
          </p>
        </div>
      </Modal>
    </div>
  );
}
