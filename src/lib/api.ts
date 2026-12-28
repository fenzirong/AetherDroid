import { invoke } from "@tauri-apps/api/core";
import type {
  ActionResult,
  AndroidAppInfo,
  AndroidInstance,
  AppConfig,
  CreateInstanceRequest,
  DeviceProfileTemplate,
  EnvironmentStatus,
  HostTelemetry,
  RuntimeSettings,
  ScrcpyLaunchRequest,
  SnapshotInfo,
  StealthAuditItem,
  StealthAuditReport,
  StealthConfig,
  StealthScriptsPreview,
} from "../types/aether";

/**
 * AetherDroid 前端 API 层。
 * - Tauri 运行时：通过 invoke 调用 Rust 命令，文件对话框/外部链接使用官方插件。
 * - 浏览器预览：使用有状态的内存 mock，支持实例生命周期、应用安装、隐身审计等完整体验。
 */

type InvokeArgs = Record<string, unknown>;

/* ──────────────────────────────────────────────────────────────────────────
 * Tauri 运行时与系统能力
 * ──────────────────────────────────────────────────────────────────────── */

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

function firstSelectedPath(selection: unknown): string | null {
  if (typeof selection === "string") return selection;
  if (Array.isArray(selection)) {
    return typeof selection[0] === "string" ? selection[0] : null;
  }
  return null;
}

export async function pickFile(
  filters: { name: string; extensions: string[] }[],
): Promise<string | null> {
  if (!isTauriRuntime()) return null;

  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    directory: false,
    title: "选择 Android 镜像或 APK 文件",
    filters: filters.map((filter) => ({
      name: filter.name,
      extensions: [...filter.extensions],
    })),
  });

  return firstSelectedPath(selected);
}

export async function pickFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;

  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    directory: true,
    title: "选择目录",
  });

  return firstSelectedPath(selected);
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }

  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function isMissingCommandError(error: unknown): boolean {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  return /(?:command|cmd)\s+[`'"]?[\w-]+[`'"]?\s+not\s+found|unknown\s+command|not\s+found.*command/i.test(
    message,
  );
}

/**
 * 兼容 Rust 的 snake_case 命令名与显式 rename_all = "camelCase" 两种注册方式。
 * 仅在命令未注册时回退，不会吞掉业务错误。
 */
async function invokeCommand<T>(
  command: string,
  fallbackCommand: string,
  args?: InvokeArgs,
): Promise<T> {
  try {
    return args ? await invoke<T>(command, args) : await invoke<T>(command);
  } catch (error) {
    if (isMissingCommandError(error) && fallbackCommand !== command) {
      return args
        ? await invoke<T>(fallbackCommand, args)
        : await invoke<T>(fallbackCommand);
    }
    throw error;
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：基础工具
 * ──────────────────────────────────────────────────────────────────────── */

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function wait(minMs = 50, maxMs = 100): Promise<void> {
  const duration = minMs + Math.random() * Math.max(0, maxMs - minMs);
  return new Promise((resolve) => window.setTimeout(resolve, duration));
}

function randomInt(maxExclusive: number): number {
  if (maxExclusive <= 0) return 0;
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    const buffer = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buffer);
    return (buffer[0] ?? 0) % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function pickRandom<T>(items: T[]): T {
  if (items.length === 0) throw new Error("没有可选项。");
  return items[randomInt(items.length)] as T;
}

function randomFromAlphabet(length: number, alphabet: string): string {
  let output = "";
  for (let index = 0; index < length; index += 1) {
    output += alphabet[randomInt(alphabet.length)] ?? alphabet[0] ?? "0";
  }
  return output;
}

function randomDigits(length: number): string {
  return randomFromAlphabet(length, "0123456789");
}

function randomHex(length: number): string {
  return randomFromAlphabet(length, "0123456789abcdef");
}

function normalizeOuiPrefix(prefix: string): string {
  const hex = prefix.replace(/[^0-9a-f]/gi, "").toLowerCase().padEnd(6, "0").slice(0, 6);
  return `${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}`;
}

function generateMacAddress(ouiPrefix: string): string {
  const oui = normalizeOuiPrefix(ouiPrefix);
  const tail = Array.from({ length: 3 }, () => randomHex(2)).join(":");
  return `${oui}:${tail}`.toLowerCase();
}

function luhnCheckDigit(base14: string): string {
  let sum = 0;
  for (let index = 0; index < base14.length; index += 1) {
    let digit = Number(base14[index] ?? "0");
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return String((10 - (sum % 10)) % 10);
}

function generateImei(tacPrefix: string): string {
  const tac = tacPrefix.replace(/\D/g, "").padEnd(8, "0").slice(0, 8);
  const body = `${tac}${randomDigits(6)}`;
  return `${body}${luhnCheckDigit(body)}`;
}

function isValidImei(value: string): boolean {
  return /^\d{15}$/.test(value) && luhnCheckDigit(value.slice(0, 14)) === value[14];
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：设备档案与初始数据
 * ──────────────────────────────────────────────────────────────────────── */

const MOCK_PROFILES: DeviceProfileTemplate[] = [
  {
    id: "google-pixel-8-pro",
    displayName: "Google Pixel 8 Pro",
    androidVersion: "14",
    manufacturer: "Google",
    brand: "google",
    model: "GC3VE",
    device: "husky",
    board: "zuma",
    fingerprint: "google/husky/husky:14/AP2A.240805.005/12025142:user/release-keys",
    biosVendor: "Google",
    biosVersion: "zumapro-14-12025142",
    tacPrefix: "35162340",
    ouiPrefix: "F4:F5:D8",
  },
  {
    id: "samsung-galaxy-s24-ultra",
    displayName: "Samsung Galaxy S24 Ultra",
    androidVersion: "14",
    manufacturer: "samsung",
    brand: "samsung",
    model: "SM-S928B",
    device: "e3qx",
    board: "e3q",
    fingerprint: "samsung/e3qxxx/e3qx:14/UP1A.231005.007/S928BXXS3AXH7:user/release-keys",
    biosVendor: "Qualcomm",
    biosVersion: "SM8650-AC-14",
    tacPrefix: "35817624",
    ouiPrefix: "3C:5A:B4",
  },
  {
    id: "xiaomi-14",
    displayName: "Xiaomi 14",
    androidVersion: "14",
    manufacturer: "Xiaomi",
    brand: "Xiaomi",
    model: "23127PN0CC",
    device: "houji",
    board: "pineapple",
    fingerprint: "Xiaomi/houji/houji:14/UKQ1.230804.001/OS2.0.6.0.VNCCNXM:user/release-keys",
    biosVendor: "Qualcomm",
    biosVersion: "SM8650-AB-14",
    tacPrefix: "35683321",
    ouiPrefix: "64:CC:2E",
  },
  {
    id: "oneplus-12",
    displayName: "OnePlus 12",
    androidVersion: "14",
    manufacturer: "OnePlus",
    brand: "OnePlus",
    model: "CPH2581",
    device: "wly",
    board: "pineapple",
    fingerprint: "OnePlus/CPH2581/OP5D3B:14/UKQ1.230924.001/1730158440:user/release-keys",
    biosVendor: "Qualcomm",
    biosVersion: "SM8650-AB-14",
    tacPrefix: "35691247",
    ouiPrefix: "94:87:7C",
  },
  {
    id: "sony-xperia-1-v",
    displayName: "Sony Xperia 1 V",
    androidVersion: "14",
    manufacturer: "Sony",
    brand: "Sony",
    model: "XQ-DQ72",
    device: "pdx234",
    board: "kalama",
    fingerprint: "Sony/pdx234/pdx234:14/67.1.A.2.208/1123456789:user/release-keys",
    biosVendor: "Qualcomm",
    biosVersion: "SM8550-AC-14",
    tacPrefix: "35774619",
    ouiPrefix: "30:39:26",
  },
];

const RECOMMENDED_IMAGES: EnvironmentStatus["recommendedImages"] = [
  {
    id: "blissos-15",
    name: "Bliss OS 15",
    androidVersion: "12L",
    architecture: "x86_64",
    description: "开箱即用的桌面化 Android 镜像，适合快速搭建 QEMU/WHPX 试验实例。",
    homepageUrl: "https://blissos.org/",
  },
  {
    id: "lineageos-20",
    name: "LineageOS 20",
    androidVersion: "13",
    architecture: "x86_64",
    description: "轻量 AOSP 衍生镜像，便于配合 resetprop 进行设备属性与指纹验证。",
    homepageUrl: "https://lineageos.org/",
  },
  {
    id: "android-x86-9",
    name: "Android-x86 9.0-r2",
    androidVersion: "9",
    architecture: "x86_64",
    description: "兼容性出色的经典 x86 Android 镜像，适合低配置宿主机调试。",
    homepageUrl: "https://www.android-x86.org/",
  },
];

function createStealthForProfile(profile: DeviceProfileTemplate): StealthConfig {
  return {
    profileId: profile.id,
    manufacturer: profile.manufacturer,
    brand: profile.brand,
    model: profile.model,
    device: profile.device,
    board: profile.board,
    fingerprint: profile.fingerprint,
    serialNumber: `AER${randomFromAlphabet(11, "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ")}`,
    imei: generateImei(profile.tacPrefix),
    androidId: randomHex(16),
    macAddress: generateMacAddress(profile.ouiPrefix),
    biosVendor: profile.biosVendor,
    biosVersion: profile.biosVersion,
    hideHypervisorCpuid: true,
    injectSmbios: true,
    maskQemuDevices: true,
    spoofSensorsAndBattery: true,
    disableAdbDebugProps: true,
    enableResetpropScript: true,
  };
}

const APP_ACCENTS = [
  "#818cf8",
  "#34d399",
  "#60a5fa",
  "#fbbf24",
  "#fb923c",
  "#f472b6",
  "#a78bfa",
  "#2dd4bf",
];

function seedApps(seed: number): AndroidAppInfo[] {
  const apps: AndroidAppInfo[] = [
    {
      packageName: "com.android.settings",
      label: "系统设置",
      versionName: "14",
      isSystem: true,
      accentColor: "#a1a1aa",
    },
    {
      packageName: "com.android.chrome",
      label: "Chrome",
      versionName: "127.0.6533.103",
      isSystem: false,
      accentColor: "#60a5fa",
    },
    {
      packageName: "com.aether.files",
      label: "Aether 文件",
      versionName: "1.4.2",
      isSystem: false,
      accentColor: "#818cf8",
    },
    {
      packageName: "com.termux",
      label: "Termux",
      versionName: "0.118.1",
      isSystem: false,
      accentColor: "#34d399",
    },
    {
      packageName: "com.android.vending",
      label: "Google Play 商店",
      versionName: "41.7.35",
      isSystem: false,
      accentColor: "#fbbf24",
    },
    {
      packageName: "org.mozilla.firefox",
      label: "Firefox",
      versionName: "129.0",
      isSystem: false,
      accentColor: "#fb923c",
    },
  ];

  if (seed % 2 === 0) {
    apps.push({
      packageName: "com.aether.sensorlab",
      label: "传感器实验室",
      versionName: "2.1.0",
      isSystem: false,
      accentColor: "#f472b6",
    });
  }

  return apps;
}

interface MockStore {
  settings: RuntimeSettings;
  instances: AndroidInstance[];
  activeInstanceId: string | null;
  apps: Map<string, AndroidAppInfo[]>;
  logs: Map<string, string[]>;
  snapshots: Map<string, SnapshotInfo[]>;
  sequence: number;
}

function createMockStore(): MockStore {
  const now = Date.now();
  const pixelProfile = MOCK_PROFILES[0];
  const galaxyProfile = MOCK_PROFILES[1];
  if (!pixelProfile || !galaxyProfile) {
    throw new Error("浏览器预览 mock 缺少设备档案。");
  }

  const runningStartedAt = new Date(now - 43 * 60 * 1000).toISOString();
  const running: AndroidInstance = {
    id: "inst-aether-01",
    name: "Aether 工作台 · Pixel 8 Pro",
    backend: "qemu_whpx",
    status: "running",
    cpuCores: 4,
    memoryMb: 4096,
    width: 1080,
    height: 2400,
    dpi: 420,
    fps: 60,
    gpuBackend: "angle",
    imagePath: "C:\\AetherDroid\\images\\android-14-x86_64.img",
    adbPort: 5555,
    stealth: createStealthForProfile(pixelProfile),
    pid: 24816,
    lastStartedAt: runningStartedAt,
  };

  const stopped: AndroidInstance = {
    id: "inst-aether-02",
    name: "指纹实验室 · Galaxy S24 Ultra",
    backend: "qemu_whpx",
    status: "stopped",
    cpuCores: 6,
    memoryMb: 6144,
    width: 1440,
    height: 3120,
    dpi: 505,
    fps: 60,
    gpuBackend: "vulkan",
    imagePath: "C:\\AetherDroid\\images\\blissos-15-x86_64.img",
    adbPort: 5557,
    stealth: createStealthForProfile(galaxyProfile),
    pid: null,
    lastStartedAt: null,
  };

  const settings: RuntimeSettings = {
    qemuPath: "C:\\AetherDroid\\runtime\\qemu\\qemu-system-x86_64.exe",
    adbPath: "C:\\AetherDroid\\runtime\\platform-tools\\adb.exe",
    scrcpyPath: "C:\\AetherDroid\\runtime\\scrcpy\\scrcpy.exe",
    defaultImageDir: "C:\\AetherDroid\\images",
    enableWsaExperimental: false,
    scrcpyMaxFps: 60,
    scrcpyBitRate: "8M",
  };

  const logs = new Map<string, string[]>();
  logs.set(running.id, [
    `[${new Date(now - 55 * 60 * 1000).toISOString()}] [INFO] 浏览器预览运行时已就绪，AetherDroid 引擎进入待命状态`,
    `[${new Date(now - 44 * 60 * 1000).toISOString()}] [INFO] 正在启动 QEMU/WHPX 实例 "${running.name}"`,
    `[${runningStartedAt}] [SUCCESS] 实例已启动，PID ${running.pid}，渲染 ${running.width}x${running.height}@${running.fps}fps / ANGLE`,
    `[${new Date(now - 42 * 60 * 1000).toISOString()}] [INFO] ADB 已连接 127.0.0.1:${running.adbPort} · Android 14 (API 34)`,
    `[${new Date(now - 41 * 60 * 1000).toISOString()}] [SUCCESS] 隐身审计完成：得分 100 · 等级 S`,
  ]);
  logs.set(stopped.id, [
    `[${new Date(now - 2 * 60 * 60 * 1000).toISOString()}] [INFO] 实例已创建，等待首次启动`,
    `[${new Date(now - 95 * 60 * 1000).toISOString()}] [INFO] 已生成 Galaxy S24 Ultra 设备指纹与 resetprop 模板`,
    `[${new Date(now - 94 * 60 * 1000).toISOString()}] [INFO] 实例已停止，ADB 端口 5557 已释放`,
  ]);

  const snapshots = new Map<string, SnapshotInfo[]>();
  snapshots.set(running.id, [
    {
      id: `${running.id}-clean-boot`,
      tag: "clean-boot",
      vmSize: "4.1 GiB",
      date: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
    },
    {
      id: `${running.id}-before-gapps`,
      tag: "before-gapps",
      vmSize: "3.8 GiB",
      date: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
    },
  ]);
  snapshots.set(stopped.id, []);

  return {
    settings,
    instances: [running, stopped],
    activeInstanceId: running.id,
    apps: new Map([
      [running.id, seedApps(1)],
      [stopped.id, seedApps(2)],
    ]),
    logs,
    snapshots,
    sequence: 2,
  };
}

const store: MockStore = createMockStore();

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：实例、日志与配置
 * ──────────────────────────────────────────────────────────────────────── */

function snapshotConfig(): AppConfig {
  return clone({
    settings: store.settings,
    instances: store.instances,
    activeInstanceId: store.activeInstanceId,
  });
}

function requireInstance(instanceId: string): AndroidInstance {
  const instance = store.instances.find((item) => item.id === instanceId);
  if (!instance) throw new Error(`未找到实例 ${instanceId}。`);
  return instance;
}

function appendLog(
  instanceId: string,
  level: "INFO" | "WARN" | "ERROR" | "SUCCESS",
  message: string,
): void {
  const lines = store.logs.get(instanceId) ?? [];
  lines.push(`[${new Date().toISOString()}] [${level}] ${message}`);
  if (lines.length > 400) lines.splice(0, lines.length - 400);
  store.logs.set(instanceId, lines);
}

function allocateAdbPort(): number {
  const used = new Set(store.instances.map((item) => item.adbPort));
  let port = 5555;
  while (used.has(port)) port += 2;
  return port;
}

function validateInstanceConfig(
  input: {
    name: string;
    cpuCores: number;
    memoryMb: number;
    width: number;
    height: number;
    dpi: number;
    fps: number;
    imagePath: string;
  },
  ignoreId?: string,
): void {
  const name = input.name.trim();
  if (!name) throw new Error("请输入实例名称。");
  if (name.length > 48) throw new Error("实例名称不能超过 48 个字符。");
  if (store.instances.some((item) => item.id !== ignoreId && item.name === name)) {
    throw new Error("已存在同名实例，请更换一个名称。");
  }
  if (!Number.isInteger(input.cpuCores) || input.cpuCores < 1 || input.cpuCores > 16) {
    throw new Error("CPU 核心数需为 1–16 的整数。");
  }
  if (!Number.isInteger(input.memoryMb) || input.memoryMb < 512 || input.memoryMb > 32768) {
    throw new Error("内存大小需为 512–32768 MB 的整数。");
  }
  if (
    !Number.isInteger(input.width) ||
    !Number.isInteger(input.height) ||
    input.width < 320 ||
    input.height < 320 ||
    input.width > 4320 ||
    input.height > 4320
  ) {
    throw new Error("屏幕分辨率需在 320–4320 像素之间。");
  }
  if (!Number.isInteger(input.dpi) || input.dpi < 120 || input.dpi > 640) {
    throw new Error("屏幕 DPI 需在 120–640 之间。");
  }
  if (!Number.isInteger(input.fps) || input.fps < 15 || input.fps > 120) {
    throw new Error("帧率需在 15–120 FPS 之间。");
  }
  if (!input.imagePath.trim()) throw new Error("请选择 Android 系统镜像。");
}

function validateSettings(settings: RuntimeSettings): RuntimeSettings {
  if (!settings || typeof settings !== "object") {
    throw new Error("运行设置格式无效。");
  }
  const scrcpyMaxFps = Number(settings.scrcpyMaxFps);
  if (!Number.isFinite(scrcpyMaxFps) || scrcpyMaxFps < 15 || scrcpyMaxFps > 120) {
    throw new Error("scrcpy 帧率需在 15–120 FPS 之间。");
  }
  const bitRate = String(settings.scrcpyBitRate ?? "").trim().toUpperCase();
  if (!/^\d+(?:\.\d+)?[MG]$/.test(bitRate)) {
    throw new Error("scrcpy 码率格式无效，示例：8M 或 800K。");
  }

  return {
    qemuPath: (settings.qemuPath ?? "").trim(),
    adbPath: (settings.adbPath ?? "").trim(),
    scrcpyPath: (settings.scrcpyPath ?? "").trim(),
    defaultImageDir: (settings.defaultImageDir ?? "").trim(),
    enableWsaExperimental: Boolean(settings.enableWsaExperimental),
    scrcpyMaxFps: Math.round(scrcpyMaxFps),
    scrcpyBitRate: bitRate,
  };
}

async function mockGetAppConfig(): Promise<AppConfig> {
  await wait(35, 75);
  return snapshotConfig();
}

async function mockSaveRuntimeSettings(settings: RuntimeSettings): Promise<AppConfig> {
  await wait(120, 200);
  store.settings = validateSettings(settings);
  return snapshotConfig();
}

async function mockCreateInstance(req: CreateInstanceRequest): Promise<AndroidInstance> {
  await wait(150, 260);
  validateInstanceConfig(req);

  const profile = MOCK_PROFILES.find((item) => item.id === req.profileId);
  if (!profile) throw new Error("所选设备档案不存在，请刷新后重试。");

  store.sequence += 1;
  const id = `inst-${String(store.sequence).padStart(2, "0")}`;
  const instance: AndroidInstance = {
    id,
    name: req.name.trim(),
    backend: req.backend,
    status: "stopped",
    cpuCores: req.cpuCores,
    memoryMb: req.memoryMb,
    width: req.width,
    height: req.height,
    dpi: req.dpi,
    fps: req.fps,
    gpuBackend: req.gpuBackend,
    imagePath: req.imagePath.trim(),
    adbPort: allocateAdbPort(),
    stealth: createStealthForProfile(profile),
    pid: null,
    lastStartedAt: null,
  };

  store.instances.push(instance);
  store.apps.set(id, seedApps(store.sequence));
  store.logs.set(id, [
    `[${new Date().toISOString()}] [INFO] 已创建实例 "${instance.name}"（${instance.backend === "wsa" ? "WSA" : "QEMU/WHPX"}），尚未启动`,
  ]);
  if (!store.activeInstanceId) store.activeInstanceId = id;

  return clone(instance);
}

async function mockUpdateInstance(instance: AndroidInstance): Promise<AndroidInstance> {
  await wait(100, 180);
  const existing = requireInstance(instance.id);
  validateInstanceConfig(instance, existing.id);
  const index = store.instances.indexOf(existing);

  const next: AndroidInstance = {
    ...clone(instance),
    id: existing.id,
    name: instance.name.trim(),
    imagePath: instance.imagePath.trim(),
    status: existing.status,
    pid: existing.pid,
    lastStartedAt: existing.lastStartedAt,
    adbPort: existing.adbPort,
  };
  store.instances[index] = next;
  appendLog(
    existing.id,
    "INFO",
    `实例配置已更新：${next.cpuCores} vCPU / ${next.memoryMb} MB / ${next.width}x${next.height}@${next.fps}fps`,
  );

  return clone(next);
}

async function mockDeleteInstance(instanceId: string): Promise<AppConfig> {
  await wait(100, 180);
  const existing = requireInstance(instanceId);
  const index = store.instances.indexOf(existing);
  store.instances.splice(index, 1);
  store.apps.delete(instanceId);
  store.logs.delete(instanceId);
  store.snapshots.delete(instanceId);
  if (store.activeInstanceId === instanceId) {
    store.activeInstanceId = store.instances[0]?.id ?? null;
  }
  return snapshotConfig();
}

async function mockSetActiveInstance(instanceId: string): Promise<AppConfig> {
  await wait(35, 75);
  if (instanceId) requireInstance(instanceId);
  store.activeInstanceId = instanceId || null;
  return snapshotConfig();
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：隐身审计与导出
 * ──────────────────────────────────────────────────────────────────────── */

function sameText(left: string, right: string | undefined): boolean {
  return right !== undefined && left.trim().toLowerCase() === right.trim().toLowerCase();
}

function buildAuditItems(instance: AndroidInstance): StealthAuditItem[] {
  const stealth = instance.stealth;
  const profile = MOCK_PROFILES.find((item) => item.id === stealth.profileId);

  const identityPass = sameText(stealth.manufacturer, profile?.manufacturer) &&
    sameText(stealth.brand, profile?.brand);
  const modelPass =
    sameText(stealth.model, profile?.model) && sameText(stealth.device, profile?.device);
  const fingerprintPass = profile !== undefined && stealth.fingerprint === profile.fingerprint;
  const serialPass =
    /^[A-Z0-9]{8,20}$/.test(stealth.serialNumber) &&
    !/(unknown|012345|qemu|emulator)/i.test(stealth.serialNumber);
  const imeiValid = isValidImei(stealth.imei);
  const imeiTacMatch = profile === undefined || stealth.imei.startsWith(profile.tacPrefix);
  const androidIdPass =
    /^[0-9a-f]{16}$/i.test(stealth.androidId) &&
    !/^0+$/.test(stealth.androidId) &&
    stealth.androidId.toLowerCase() !== "9774d56d682e549c";
  const macValid =
    /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(stealth.macAddress) &&
    (parseInt(stealth.macAddress.slice(0, 2), 16) & 1) === 0 &&
    !/^(02:00:4c|52:54:00|00:15:5d)/i.test(stealth.macAddress);
  const macOuiMatch =
    profile === undefined ||
    stealth.macAddress.toLowerCase().startsWith(normalizeOuiPrefix(profile.ouiPrefix));
  const biosPass =
    sameText(stealth.biosVendor, profile?.biosVendor) &&
    (profile === undefined || stealth.biosVersion === profile.biosVersion);

  const items: StealthAuditItem[] = [
    {
      id: "build-identity",
      category: "构建属性",
      title: "厂商与品牌属性",
      status: identityPass ? "pass" : "fail",
      currentValue: `${stealth.manufacturer} / ${stealth.brand}`,
      expectedValue: profile ? `${profile.manufacturer} / ${profile.brand}` : "与设备档案一致",
      remediation: "在「隐身实验室」选择匹配的机型档案并重新随机化，再应用 resetprop 脚本。",
      weight: 7,
    },
    {
      id: "build-model",
      category: "构建属性",
      title: "机型与设备代号",
      status: modelPass ? "pass" : "fail",
      currentValue: `${stealth.model} · ${stealth.device}`,
      expectedValue: profile ? `${profile.model} · ${profile.device}` : "与设备档案一致",
      remediation: "重新应用对应机型档案，确保 ro.product.model 与 ro.product.device 同步。",
      weight: 7,
    },
    {
      id: "build-fingerprint",
      category: "构建属性",
      title: "系统构建指纹",
      status: fingerprintPass ? "pass" : "fail",
      currentValue: stealth.fingerprint,
      expectedValue: profile?.fingerprint ?? "机型档案对应的构建指纹",
      remediation: "使用档案中的 fingerprint 覆盖 ro.build.fingerprint 与 ro.system.build.fingerprint。",
      weight: 10,
    },
    {
      id: "serial-number",
      category: "硬件标识",
      title: "设备序列号",
      status: serialPass ? "pass" : "fail",
      currentValue: stealth.serialNumber || "（空）",
      expectedValue: "档案派生的唯一 8–20 位序列号",
      remediation: "重新随机化隐身档案，并同步 ro.serialno 与 ro.boot.serialno。",
      weight: 7,
    },
    {
      id: "imei-identity",
      category: "硬件标识",
      title: "IMEI 与 TAC 归属",
      status: imeiValid && imeiTacMatch ? "pass" : imeiValid ? "warn" : "fail",
      currentValue: stealth.imei || "（空）",
      expectedValue: profile
        ? `${profile.tacPrefix}••••••• · 通过 Luhn 校验`
        : "15 位数字且通过 Luhn 校验",
      remediation: "从所选档案的 TAC 重新生成 IMEI，并确认 Luhn 校验位正确。",
      weight: 7,
    },
    {
      id: "android-id",
      category: "硬件标识",
      title: "Android ID",
      status: androidIdPass ? "pass" : "fail",
      currentValue: stealth.androidId || "（空）",
      expectedValue: "随机 16 位十六进制值，非默认值",
      remediation: "重新随机化 Android ID，并通过 settings put secure android_id 写入。",
      weight: 4,
    },
    {
      id: "mac-address",
      category: "硬件标识",
      title: "WLAN MAC 与 OUI",
      status: macValid && macOuiMatch ? "pass" : macValid ? "warn" : "fail",
      currentValue: stealth.macAddress || "（空）",
      expectedValue: profile
        ? `${normalizeOuiPrefix(profile.ouiPrefix)}:••:••:••`
        : "单播地址且避开常见虚拟化 OUI",
      remediation: "按档案 OUI 重新生成单播 MAC 地址，并同步到虚拟网卡配置。",
      weight: 4,
    },
    {
      id: "cpuid-hypervisor",
      category: "CPU 虚拟化",
      title: "CPUID Hypervisor 特征位",
      status: stealth.hideHypervisorCpuid ? "pass" : "fail",
      currentValue: stealth.hideHypervisorCpuid
        ? "CPUID 0x1 ECX[31] 已隐藏"
        : "CPUID 0x1 ECX[31] 仍暴露 Hypervisor 位",
      expectedValue: "隐藏 Hypervisor 特征位",
      remediation: "开启「隐藏 Hypervisor CPUID 特征」，保存配置后重启实例。",
      weight: 12,
    },
    {
      id: "smbios-table",
      category: "固件与设备",
      title: "SMBIOS / BIOS 信息",
      status: !stealth.injectSmbios ? "fail" : biosPass ? "pass" : "warn",
      currentValue: stealth.injectSmbios
        ? `已注入 ${stealth.biosVendor} / ${stealth.biosVersion}`
        : "未注入 SMBIOS 表",
      expectedValue: profile
        ? `${profile.biosVendor} / ${profile.biosVersion}`
        : "与设备档案匹配的 BIOS 信息",
      remediation: "开启「注入伪造 SMBIOS」，并确保 BIOS 厂商和版本与档案一致。",
      weight: 8,
    },
    {
      id: "qemu-device-mask",
      category: "固件与设备",
      title: "QEMU 特征设备屏蔽",
      status: stealth.maskQemuDevices ? "pass" : "fail",
      currentValue: stealth.maskQemuDevices
        ? "QEMU 特征设备已隐藏"
        : "QEMU 网卡 / 显卡特征仍然可见",
      expectedValue: "屏蔽 QEMU 特征设备名与 PCI ID",
      remediation: "开启「屏蔽 QEMU 特征设备」并重新应用启动参数。",
      weight: 8,
    },
    {
      id: "sensors-battery",
      category: "固件与设备",
      title: "传感器与电池行为",
      status: stealth.spoofSensorsAndBattery ? "pass" : "fail",
      currentValue: stealth.spoofSensorsAndBattery
        ? "传感器与电池状态模拟为真实设备"
        : "传感器与电池状态保持虚拟化默认值",
      expectedValue: "符合机型档案的传感器噪声与放电曲线",
      remediation: "开启「模拟传感器与电池」，并重启实例使注入模块生效。",
      weight: 6,
    },
    {
      id: "adb-debug-props",
      category: "内核与 ADB",
      title: "ADB 调试属性",
      status: stealth.disableAdbDebugProps ? "pass" : "fail",
      currentValue: stealth.disableAdbDebugProps
        ? "ro.debuggable=0 · ro.adb.secure=1"
        : "调试属性仍处于可检测状态",
      expectedValue: "关闭全局调试属性并保留安全 ADB",
      remediation: "开启「清理 ADB 调试属性」，并重新应用 resetprop 脚本。",
      weight: 10,
    },
    {
      id: "resetprop-script",
      category: "内核与 ADB",
      title: "resetprop 隐身脚本",
      status: stealth.enableResetpropScript ? "pass" : "fail",
      currentValue: stealth.enableResetpropScript
        ? "resetprop 隐身脚本已启用"
        : "未启用 resetprop 脚本",
      expectedValue: "开机后由 resetprop 覆盖敏感属性",
      remediation: "开启「启用 resetprop 隐身脚本」，保存后使用「应用隐身脚本」。",
      weight: 10,
    },
  ];

  return items;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildResetpropScript(instance: AndroidInstance): string {
  const stealth = instance.stealth;
  const lines = [
    "#!/system/bin/sh",
    "# AetherDroid 自动生成的隐身属性脚本（浏览器预览 mock）",
    `# 实例: ${instance.name.replace(/[\r\n]+/g, " ")} · 档案: ${stealth.profileId}`,
    `resetprop ro.product.manufacturer ${shellQuote(stealth.manufacturer)}`,
    `resetprop ro.product.brand ${shellQuote(stealth.brand)}`,
    `resetprop ro.product.model ${shellQuote(stealth.model)}`,
    `resetprop ro.product.device ${shellQuote(stealth.device)}`,
    `resetprop ro.product.board ${shellQuote(stealth.board)}`,
    `resetprop ro.build.fingerprint ${shellQuote(stealth.fingerprint)}`,
    `resetprop ro.system.build.fingerprint ${shellQuote(stealth.fingerprint)}`,
    `resetprop ro.serialno ${shellQuote(stealth.serialNumber)}`,
    `resetprop ro.boot.serialno ${shellQuote(stealth.serialNumber)}`,
    `resetprop ro.boot.hardware ${shellQuote(stealth.device)}`,
    `resetprop ro.hardware ${shellQuote(stealth.board)}`,
    `resetprop ro.boot.qemu 0`,
    `resetprop ro.kernel.qemu 0`,
    `resetprop ro.debuggable 0`,
    `resetprop ro.adb.secure 1`,
    `settings put secure android_id ${shellQuote(stealth.androidId)}`,
    "",
    "# CPUID / SMBIOS / 虚拟网卡参数由 QEMU 启动层注入",
    "",
  ];
  return lines.join("\n");
}

function buildQemuCommandPreview(instance: AndroidInstance): string {
  const stealth = instance.stealth;
  const qemuExecutable = store.settings.qemuPath.trim() || "qemu-system-x86_64";
  const escapeDoubleQuoted = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const cpu =
    stealth.hideHypervisorCpuid
      ? "max,hv=off,kvm=off"
      : "max,hv=on,hv-vendor-id=AetherDroid";
  const display = instance.gpuBackend === "swiftshader" ? "sdl,gl=off" : "sdl,gl=on";
  const lines = [
    "#!/usr/bin/env sh",
    "# AetherDroid QEMU 启动命令预览（浏览器预览 mock）",
    `# 显示后端: ${instance.gpuBackend.toUpperCase()} · ${instance.width}x${instance.height}@${instance.fps}fps · DPI ${instance.dpi}`,
    `"${escapeDoubleQuoted(qemuExecutable)}" \\`,
    "  -machine q35,accel=whpx \\",
    `  -cpu ${cpu} \\`,
    `  -smp ${instance.cpuCores},sockets=1,cores=${instance.cpuCores},threads=1 \\`,
    `  -m ${instance.memoryMb} \\`,
    "  -device virtio-vga,vgamem_mb=256 \\",
    `  -drive file="${escapeDoubleQuoted(instance.imagePath)}",if=virtio,format=raw,cache=writeback \\`,
    "  -netdev user,id=net0,hostfwd=tcp:127.0.0.1:" + instance.adbPort + "-:5555 \\",
    `  -device virtio-net-pci,netdev=net0,mac=${stealth.macAddress} \\`,
  ];

  if (stealth.injectSmbios) {
    const smbiosValue = (value: string) => value.replace(/,/g, "\\,").replace(/"/g, '\\"');
    lines.push(
      `  -smbios type=1,manufacturer="${smbiosValue(stealth.biosVendor)}",product="${smbiosValue(stealth.model)}",version="${smbiosValue(stealth.biosVersion)}",serial="${smbiosValue(stealth.serialNumber)}" \\`,
    );
  }
  if (stealth.maskQemuDevices) {
    lines.push("  -nodefaults \\");
  }

  lines.push(`  -display ${display} -no-reboot -no-quit`);
  return lines.join("\n");
}

function gradeForScore(score: number): StealthAuditReport["grade"] {
  if (score >= 95) return "S";
  if (score >= 85) return "A";
  if (score >= 72) return "B";
  if (score >= 55) return "C";
  return "D";
}

function buildAuditReport(instance: AndroidInstance): StealthAuditReport {
  const items = buildAuditItems(instance);
  let earned = 0;
  let total = 0;
  for (const item of items) {
    total += item.weight;
    if (item.status === "pass") earned += item.weight;
    else if (item.status === "warn") earned += item.weight * 0.5;
  }
  const score = total > 0 ? Math.round((earned / total) * 100) : 0;

  return {
    instanceId: instance.id,
    score,
    grade: gradeForScore(score),
    liveAdbChecked: instance.status === "running",
    checkedAt: new Date().toISOString(),
    items,
    resetpropScript: buildResetpropScript(instance),
    qemuCommandPreview: buildQemuCommandPreview(instance),
  };
}

async function mockRandomizeInstanceStealth(
  instanceId: string,
  profileId?: string | null,
): Promise<AndroidInstance> {
  await wait(200, 340);
  const instance = requireInstance(instanceId);

  let profile: DeviceProfileTemplate;
  if (profileId) {
    const requested = MOCK_PROFILES.find((item) => item.id === profileId);
    if (!requested) throw new Error("所选设备档案不存在，请刷新后重试。");
    profile = requested;
  } else {
    const alternatives = MOCK_PROFILES.filter(
      (item) => item.id !== instance.stealth.profileId,
    );
    profile = pickRandom(alternatives.length > 0 ? alternatives : MOCK_PROFILES);
  }

  instance.stealth = createStealthForProfile(profile);
  appendLog(
    instanceId,
    "INFO",
    `设备指纹已随机化为 ${profile.displayName}，生成新的序列号、IMEI、Android ID 与 MAC`,
  );
  return clone(instance);
}

async function mockRunStealthAudit(instanceId: string): Promise<StealthAuditReport> {
  await wait(320, 520);
  const instance = requireInstance(instanceId);
  const report = buildAuditReport(instance);
  const mode = report.liveAdbChecked ? "静态 + 实时 ADB" : "静态";
  appendLog(
    instanceId,
    report.grade === "D" || report.grade === "C" ? "WARN" : "SUCCESS",
    `隐身审计完成（${mode}）：得分 ${report.score} · 等级 ${report.grade}`,
  );
  return clone(report);
}

async function mockApplyStealthScript(instanceId: string): Promise<ActionResult> {
  await wait(280, 420);
  const instance = requireInstance(instanceId);
  if (instance.status !== "running") {
    return {
      ok: false,
      message: "实例尚未运行，无法通过 ADB 应用隐身脚本。",
      details: null,
    };
  }
  if (!instance.stealth.enableResetpropScript) {
    return {
      ok: false,
      message: "当前配置未启用 resetprop 脚本，请先开启该选项。",
      details: null,
    };
  }

  appendLog(instanceId, "SUCCESS", "已通过 ADB 应用 resetprop 隐身脚本（15 项属性 + Android ID）");
  return {
    ok: true,
    message: "隐身脚本已应用到实例",
    details: "覆盖 15 项 ro.* 属性 · 同步 Android ID 与 ADB 调试开关",
  };
}

async function mockExportStealthBundle(
  instanceId: string,
  targetDir: string,
): Promise<ActionResult> {
  await wait(340, 500);
  const instance = requireInstance(instanceId);
  const directory = targetDir.trim();
  if (!directory) {
    return { ok: false, message: "请先选择导出目录。", details: null };
  }

  const separator = directory.includes("\\") ? "\\" : "/";
  const bundlePath = `${directory.replace(/[\\/]+$/, "")}${separator}aether-${instance.id}-stealth`;
  appendLog(instanceId, "SUCCESS", `完整 Magisk 模块包已导出：${bundlePath}`);
  return {
    ok: true,
    message: "隐身诊断包已导出",
    details: `module.prop、post-fs-data.sh、service.sh、system.prop、qemu-launch.bat → ${bundlePath}`,
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：启动、停止与 scrcpy
 * ──────────────────────────────────────────────────────────────────────── */

async function mockStartInstance(instanceId: string): Promise<ActionResult> {
  const instance = requireInstance(instanceId);
  if (instance.status === "running") {
    return { ok: true, message: "实例已在运行中。", details: null };
  }
  if (instance.status === "starting") {
    return { ok: false, message: "实例正在启动中，请稍候。", details: null };
  }
  if (instance.backend === "wsa" && !store.settings.enableWsaExperimental) {
    instance.status = "error";
    appendLog(instanceId, "ERROR", "启动失败：WSA 实验后端未启用");
    return {
      ok: false,
      message: "WSA 实验后端未启用，请先在「运行设置」中开启。",
      details: null,
    };
  }

  instance.status = "starting";
  instance.pid = null;
  appendLog(
    instanceId,
    "INFO",
    `正在启动 ${instance.backend === "wsa" ? "WSA" : "QEMU/WHPX"} 实例 "${instance.name}"`,
  );
  await wait(520, 720);

  instance.status = "running";
  instance.pid = 26000 + store.sequence * 17 + randomInt(900);
  instance.lastStartedAt = new Date().toISOString();
  store.sequence += randomInt(3) + 1;
  appendLog(
    instanceId,
    "SUCCESS",
    `实例已启动，PID ${instance.pid}，渲染 ${instance.width}x${instance.height}@${instance.fps}fps / ${instance.gpuBackend.toUpperCase()}`,
  );
  return {
    ok: true,
    message: "实例已启动。",
    details: `PID ${instance.pid} · ADB 127.0.0.1:${instance.adbPort}`,
  };
}

async function mockStopInstance(instanceId: string): Promise<ActionResult> {
  await wait(140, 240);
  const instance = requireInstance(instanceId);
  if (instance.status === "stopped") {
    return { ok: true, message: "实例已经处于停止状态。", details: null };
  }

  const previousPid = instance.pid;
  instance.status = "stopped";
  instance.pid = null;
  appendLog(
    instanceId,
    "INFO",
    previousPid
      ? `实例已停止，回收进程 PID ${previousPid}，释放 ADB 端口 ${instance.adbPort}`
      : "实例已停止",
  );
  return {
    ok: true,
    message: "实例已停止。",
    details: previousPid ? `已回收 PID ${previousPid}` : null,
  };
}

async function mockLaunchScrcpy(
  instanceId: string,
  packageName?: string | null,
): Promise<ActionResult> {
  await wait(160, 280);
  const instance = requireInstance(instanceId);
  if (instance.status !== "running") {
    appendLog(instanceId, "WARN", "scrcpy 启动被拒绝：实例尚未运行");
    return {
      ok: false,
      message: "实例尚未运行，请先启动后再开启 scrcpy 投屏。",
      details: null,
    };
  }

  const scrcpyPath = store.settings.scrcpyPath.trim();
  if (!scrcpyPath) {
    return {
      ok: false,
      message: "尚未配置 scrcpy 路径，请前往「运行设置」完成配置。",
      details: null,
    };
  }

  const pkg = packageName?.trim() || null;
  if (pkg) {
    const apps = store.apps.get(instanceId) ?? [];
    if (!apps.some((app) => app.packageName === pkg)) {
      return {
        ok: false,
        message: `应用 ${pkg} 未安装在当前实例中。`,
        details: null,
      };
    }
  }

  const args = [
    "--serial",
    `127.0.0.1:${instance.adbPort}`,
    "--max-fps",
    String(store.settings.scrcpyMaxFps),
    "--video-bit-rate",
    store.settings.scrcpyBitRate,
    ...(pkg ? [`--start-app=${pkg}`] : []),
  ].join(" ");

  appendLog(instanceId, "INFO", `scrcpy 投屏已启动：${args}`);
  return {
    ok: true,
    message: pkg ? `正在投屏并打开 ${pkg}` : "scrcpy 投屏已启动",
    details: `scrcpy ${args}`,
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：应用管理
 * ──────────────────────────────────────────────────────────────────────── */

async function mockListInstalledApps(instanceId: string): Promise<AndroidAppInfo[]> {
  await wait(100, 180);
  requireInstance(instanceId);
  return clone(store.apps.get(instanceId) ?? []);
}

async function mockInstallApk(instanceId: string, apkPath: string): Promise<ActionResult> {
  await wait(220, 360);
  const instance = requireInstance(instanceId);
  const normalizedPath = apkPath.trim().replace(/\\/g, "/");
  const fileName = normalizedPath.split("/").pop() ?? "";
  if (!/\.apk$/i.test(fileName)) {
    return {
      ok: false,
      message: "请选择有效的 .apk 安装包。",
      details: null,
    };
  }
  if (instance.status !== "running") {
    return {
      ok: false,
      message: "实例尚未运行，无法通过 ADB 安装 APK。",
      details: null,
    };
  }

  const label =
    fileName.replace(/\.apk$/i, "").replace(/[._-]+/g, " ").trim() || "未命名应用";
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ".")
      .replace(/^\.+|\.+$/g, "")
      .slice(0, 24) || "sideload";
  const apps = store.apps.get(instanceId) ?? [];
  const packageBase = `com.aether.sideload.${slug}`;
  let packageName = packageBase;
  let suffix = 1;
  while (apps.some((app) => app.packageName === packageName)) {
    suffix += 1;
    packageName = `${packageBase}${suffix}`;
  }

  apps.push({
    packageName,
    label,
    versionName: "1.0.0",
    isSystem: false,
    accentColor: pickRandom(APP_ACCENTS),
  });
  store.apps.set(instanceId, apps);
  appendLog(instanceId, "SUCCESS", `APK 安装完成：${packageName}（${label}）`);
  return {
    ok: true,
    message: `已安装 ${label}`,
    details: `${packageName} · ${apkPath}`,
  };
}

async function mockUninstallApp(
  instanceId: string,
  packageName: string,
): Promise<ActionResult> {
  await wait(180, 300);
  const instance = requireInstance(instanceId);
  if (instance.status !== "running") {
    return {
      ok: false,
      message: "实例尚未运行，无法通过 ADB 卸载应用。",
      details: null,
    };
  }

  const apps = store.apps.get(instanceId) ?? [];
  const target = apps.find((app) => app.packageName === packageName);
  if (!target) {
    return { ok: false, message: `应用 ${packageName} 未安装。`, details: null };
  }
  if (target.isSystem) {
    return {
      ok: false,
      message: "系统应用受到保护，不能卸载。",
      details: packageName,
    };
  }

  store.apps.set(
    instanceId,
    apps.filter((app) => app.packageName !== packageName),
  );
  appendLog(instanceId, "INFO", `已卸载应用：${target.label}（${packageName}）`);
  return {
    ok: true,
    message: `已卸载 ${target.label}`,
    details: packageName,
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：环境与遥测
 * ──────────────────────────────────────────────────────────────────────── */

async function mockDetectEnvironment(): Promise<EnvironmentStatus> {
  await wait(180, 300);
  const qemuPath = store.settings.qemuPath.trim();
  const adbPath = store.settings.adbPath.trim();
  const scrcpyPath = store.settings.scrcpyPath.trim();

  return {
    osVersion: "Windows 11 24H2 (Build 26100) · 浏览器预览",
    whpxAvailable: true,
    whpxHint: "WHPX 已启用，QEMU 实例可使用硬件加速；当前数据来自浏览器高保真模拟。",
    qemu: {
      name: "QEMU",
      detected: Boolean(qemuPath),
      path: qemuPath || null,
      version: qemuPath ? "9.1.0" : null,
      downloadUrl: "https://www.qemu.org/download/",
      description: "负责运行 Android x86_64 虚拟机，配合 WHPX 提供硬件加速。",
    },
    adb: {
      name: "ADB",
      detected: Boolean(adbPath),
      path: adbPath || null,
      version: adbPath ? "35.0.2" : null,
      downloadUrl: "https://developer.android.com/tools/releases/platform-tools",
      description: "用于安装 APK、下发 resetprop 脚本与读取实例日志。",
    },
    scrcpy: {
      name: "scrcpy",
      detected: Boolean(scrcpyPath),
      path: scrcpyPath || null,
      version: scrcpyPath ? "2.7" : null,
      downloadUrl: "https://github.com/Genymobile/scrcpy/releases",
      description: "将 Android 实例画面以低延迟方式投屏到桌面。",
    },
    wsaDetected: false,
    recommendedImages: clone(RECOMMENDED_IMAGES),
  };
}

async function mockGetHostTelemetry(): Promise<HostTelemetry> {
  await wait(20, 50);
  const running = store.instances.filter((item) => item.status === "running");
  const seconds = Date.now() / 1000;
  const allocatedMb = running.reduce((total, item) => total + item.memoryMb, 0);
  const jitter = Math.sin(seconds * 1.7) * 1.4 + Math.sin(seconds * 0.63) * 1.1;
  const rawCpu = 10.5 + running.length * 12 + Math.sin(seconds / 9) * 3 + jitter;
  const cpuUsagePercent = Math.round(Math.min(98, Math.max(2, rawCpu)) * 10) / 10;
  const memoryUsedMb = Math.round(
    3920 +
      allocatedMb * 0.86 +
      Math.sin(seconds / 13) * 48 +
      Math.max(0, store.instances.length - running.length) * 70,
  );

  return {
    cpuUsagePercent,
    memoryUsedMb: Math.min(memoryUsedMb, 15800),
    memoryTotalMb: 16384,
    runningInstances: running.length,
    timestamp: new Date().toISOString(),
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：v0.2.0 运行时安装、QCOW2 磁盘、电池仿真与高级投屏
 * ──────────────────────────────────────────────────────────────────────── */

type RuntimeToolId = "qemu" | "adb" | "scrcpy";

const WINGET_PACKAGE_IDS: Record<RuntimeToolId, string> = {
  qemu: "SoftwareFreedomConservancy.QEMU",
  adb: "Google.PlatformTools",
  scrcpy: "Genymobile.scrcpy",
};

const WINGET_FALLBACK_PATHS: Record<RuntimeToolId, string> = {
  qemu: "C:\\Program Files\\qemu\\qemu-system-x86_64.exe",
  adb: "C:\\AetherDroid\\runtime\\platform-tools\\adb.exe",
  scrcpy: "C:\\Program Files\\scrcpy\\scrcpy.exe",
};

const TOOL_DISPLAY_NAMES: Record<RuntimeToolId, string> = {
  qemu: "QEMU",
  adb: "ADB",
  scrcpy: "scrcpy",
};

function isRuntimeToolId(value: string): value is RuntimeToolId {
  return value === "qemu" || value === "adb" || value === "scrcpy";
}

async function mockInstallRuntimeTool(toolId: RuntimeToolId): Promise<ActionResult> {
  await wait(900, 1400);
  if (!isRuntimeToolId(toolId)) {
    return {
      ok: false,
      message: `不支持的运行时工具：${String(toolId)}`,
      details: null,
    };
  }

  const settingsField: "qemuPath" | "adbPath" | "scrcpyPath" =
    toolId === "qemu" ? "qemuPath" : toolId === "adb" ? "adbPath" : "scrcpyPath";
  if (!store.settings[settingsField].trim()) {
    store.settings[settingsField] = WINGET_FALLBACK_PATHS[toolId];
  }

  const name = TOOL_DISPLAY_NAMES[toolId];
  return {
    ok: true,
    message: `${name} 已通过 winget 安装完成`,
    details: `winget install --id ${WINGET_PACKAGE_IDS[toolId]} --silent --accept-package-agreements --accept-source-agreements`,
  };
}

const QCOW2_DEFAULT_FILE_NAME = "blissos-data.qcow2";

async function mockCreateQcow2Disk(
  diskPath: string,
  sizeGb: number,
): Promise<ActionResult> {
  await wait(650, 1050);
  const target = diskPath.trim();
  if (!target) {
    return {
      ok: false,
      message: "请输入 QCOW2 虚拟磁盘的保存路径。",
      details: null,
    };
  }
  if (!/\.qcow2$/i.test(target)) {
    return {
      ok: false,
      message: `磁盘路径需以 .qcow2 结尾，例如 D:\\AndroidImages\\${QCOW2_DEFAULT_FILE_NAME}。`,
      details: null,
    };
  }
  if (!Number.isInteger(sizeGb) || sizeGb < 1 || sizeGb > 2048) {
    return {
      ok: false,
      message: "虚拟磁盘容量需为 1–2048 GB 的整数。",
      details: null,
    };
  }

  const details = `qemu-img create -f qcow2 "${target}" ${sizeGb}G`;
  const activeId = store.activeInstanceId;
  if (activeId && store.instances.some((item) => item.id === activeId)) {
    appendLog(
      activeId,
      "SUCCESS",
      `已创建可动态扩容的 QCOW2 虚拟磁盘（${sizeGb} GB）：${target}`,
    );
  }
  return {
    ok: true,
    message: `已创建 ${sizeGb} GB QCOW2 虚拟磁盘：${target}`,
    details,
  };
}

const BATTERY_LEVEL_MIN = 15;
const BATTERY_LEVEL_MAX = 95;
const BATTERY_TEMP_TENTHS_MIN = 260;
const BATTERY_TEMP_TENTHS_MAX = 380;

async function mockSimulateRealisticBattery(
  instanceId: string,
  level: number,
  charging: boolean,
  tempTenths: number,
): Promise<ActionResult> {
  await wait(260, 400);
  const instance = requireInstance(instanceId);

  if (!Number.isInteger(level) || level < BATTERY_LEVEL_MIN || level > BATTERY_LEVEL_MAX) {
    return {
      ok: false,
      message: `电池电量需为 ${BATTERY_LEVEL_MIN}–${BATTERY_LEVEL_MAX} 的整数百分比。`,
      details: null,
    };
  }
  if (
    !Number.isInteger(tempTenths) ||
    tempTenths < BATTERY_TEMP_TENTHS_MIN ||
    tempTenths > BATTERY_TEMP_TENTHS_MAX
  ) {
    return {
      ok: false,
      message: "电池温度需在 26.0–38.0°C（以 0.1°C 为单位）之间。",
      details: null,
    };
  }
  if (instance.status !== "running") {
    appendLog(instanceId, "WARN", "ADB 电池仿真被拒绝：实例尚未运行");
    return {
      ok: false,
      message: "实例尚未运行，无法通过 ADB 应用电池仿真。",
      details: null,
    };
  }

  const isCharging = Boolean(charging);
  const temperature = (tempTenths / 10).toFixed(1);
  // Android BatteryManager：2 = BATTERY_STATUS_CHARGING，3 = BATTERY_STATUS_DISCHARGING
  const batteryStatus = isCharging ? 2 : 3;
  const details = `adb -s 127.0.0.1:${instance.adbPort} shell "dumpsys battery set level ${level}; dumpsys battery set status ${batteryStatus}; dumpsys battery set temperature ${tempTenths}"`;
  appendLog(
    instanceId,
    "SUCCESS",
    `ADB 电池与温度仿真已应用：电量 ${level}% · ${isCharging ? "充电中" : "放电中"} · ${temperature}°C（原始温度值 ${tempTenths}）`,
  );
  return {
    ok: true,
    message: `已应用真实电池仿真：${level}% · ${isCharging ? "充电中" : "放电中"} · ${temperature}°C`,
    details,
  };
}

async function mockLaunchScrcpyAdvanced(
  req: ScrcpyLaunchRequest,
): Promise<ActionResult> {
  await wait(160, 280);
  const instance = requireInstance(req.instanceId);
  if (instance.status !== "running") {
    appendLog(instance.id, "WARN", "scrcpy 高级投屏启动被拒绝：实例尚未运行");
    return {
      ok: false,
      message: "实例尚未运行，请先启动后再开启 scrcpy 投屏。",
      details: null,
    };
  }

  const scrcpyPath = store.settings.scrcpyPath.trim();
  if (!scrcpyPath) {
    return {
      ok: false,
      message: "尚未配置 scrcpy 路径，请前往「运行设置」完成配置。",
      details: null,
    };
  }

  const pkg = req.packageName?.trim() || null;
  if (pkg) {
    const apps = store.apps.get(instance.id) ?? [];
    if (!apps.some((app) => app.packageName === pkg)) {
      return {
        ok: false,
        message: `应用 ${pkg} 未安装在当前实例中。`,
        details: null,
      };
    }
  }

  const fps =
    req.maxFps !== null && Number.isFinite(req.maxFps)
      ? Math.min(120, Math.max(15, Math.round(req.maxFps)))
      : store.settings.scrcpyMaxFps;
  const requestedBitRate = req.bitRate?.trim().toUpperCase() ?? "";
  const bitRate = /^\d+(?:\.\d+)?[MG]$/.test(requestedBitRate)
    ? requestedBitRate
    : store.settings.scrcpyBitRate;

  const args = [
    "--serial",
    `127.0.0.1:${instance.adbPort}`,
    "--max-fps",
    String(fps),
    "--video-bit-rate",
    bitRate,
    ...(req.alwaysOnTop ? ["--always-on-top"] : []),
    ...(req.borderless ? ["--window-borderless"] : []),
    ...(req.stayAwake ? ["--stay-awake"] : []),
    ...(pkg ? [`--start-app=${pkg}`] : []),
  ].join(" ");

  appendLog(instance.id, "INFO", `scrcpy 高级投屏已启动：${args}`);
  return {
    ok: true,
    message: pkg ? `正在投屏并打开 ${pkg}` : "scrcpy 投屏已启动",
    details: `scrcpy ${args}`,
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 浏览器预览 mock：v0.3.0 实例克隆、QCOW2 快照、文件推送与隐身脚本预览
 * ──────────────────────────────────────────────────────────────────────── */

const SNAPSHOT_TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const MOCK_SERIAL_ALPHABET = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function regenerateStealthIdentifiers(stealth: StealthConfig): StealthConfig {
  const profile = MOCK_PROFILES.find((item) => item.id === stealth.profileId);
  const tacPrefix = profile?.tacPrefix ?? stealth.imei.slice(0, 8);
  const ouiPrefix = profile?.ouiPrefix ?? stealth.macAddress.slice(0, 8);
  return {
    ...stealth,
    serialNumber: `AER${randomFromAlphabet(11, MOCK_SERIAL_ALPHABET)}`,
    imei: generateImei(tacPrefix),
    androidId: randomHex(16),
    macAddress: generateMacAddress(ouiPrefix),
  };
}

async function mockCloneInstance(
  instanceId: string,
  newName: string,
): Promise<AndroidInstance> {
  await wait(220, 360);
  const source = requireInstance(instanceId);
  const name = newName.trim();
  if (!name) throw new Error("请输入克隆实例的名称。");
  if (name.length > 48) {
    throw new Error("克隆实例名称不能超过 48 个字符，请缩短原名称后重试。");
  }
  if (store.instances.some((item) => item.name === name)) {
    throw new Error("已存在同名实例，请更换克隆名称。");
  }

  store.sequence += 1;
  const id = `inst-${String(store.sequence).padStart(2, "0")}`;
  const instance: AndroidInstance = {
    ...clone(source),
    id,
    name,
    status: "stopped",
    pid: null,
    lastStartedAt: null,
    adbPort: allocateAdbPort(),
    stealth: regenerateStealthIdentifiers(source.stealth),
  };

  store.instances.push(instance);
  store.apps.set(id, clone(store.apps.get(instanceId) ?? seedApps(store.sequence)));
  store.snapshots.set(id, []);
  store.logs.set(id, [
    `[${new Date().toISOString()}] [INFO] 已从实例 "${source.name}" 克隆为 "${name}"，并重新生成序列号、IMEI、Android ID 与 MAC`,
  ]);
  appendLog(instanceId, "INFO", `已创建防撞车克隆实例 "${name}"（${id}）`);
  return clone(instance);
}

async function mockListInstanceSnapshots(
  instanceId: string,
): Promise<SnapshotInfo[]> {
  await wait(60, 120);
  requireInstance(instanceId);
  return clone(store.snapshots.get(instanceId) ?? []);
}

function findSnapshot(
  instanceId: string,
  tag: string,
): { list: SnapshotInfo[]; index: number; snapshot: SnapshotInfo } | null {
  const list = store.snapshots.get(instanceId) ?? [];
  const index = list.findIndex((item) => item.tag === tag);
  if (index < 0) return null;
  const snapshot = list[index];
  if (!snapshot) return null;
  return { list, index, snapshot };
}

async function mockCreateInstanceSnapshot(
  instanceId: string,
  tag: string,
): Promise<ActionResult> {
  await wait(280, 420);
  const instance = requireInstance(instanceId);
  const normalized = tag.trim();
  if (!SNAPSHOT_TAG_PATTERN.test(normalized)) {
    return {
      ok: false,
      message:
        "快照标签仅支持字母、数字、点、下划线和连字符，且需以字母或数字开头（1–32 个字符）。",
      details: null,
    };
  }
  const list = store.snapshots.get(instanceId) ?? [];
  if (list.some((item) => item.tag.toLowerCase() === normalized.toLowerCase())) {
    return {
      ok: false,
      message: `快照「${normalized}」已存在，请更换标签。`,
      details: null,
    };
  }
  if (instance.status === "starting") {
    return {
      ok: false,
      message: "实例正在启动中，请稍后再创建快照。",
      details: null,
    };
  }

  const snapshot: SnapshotInfo = {
    id: `${instanceId}-${normalized}`,
    tag: normalized,
    vmSize: `${(2.8 + randomInt(24) / 10).toFixed(1)} GiB`,
    date: new Date().toISOString(),
  };
  list.unshift(snapshot);
  store.snapshots.set(instanceId, list);
  appendLog(
    instanceId,
    "SUCCESS",
    `已创建 QCOW2 快照「${normalized}」（${snapshot.vmSize}）`,
  );
  return {
    ok: true,
    message: `快照「${normalized}」已创建`,
    details: `qemu-img snapshot -c ${normalized} · ${snapshot.vmSize}`,
  };
}

async function mockRestoreInstanceSnapshot(
  instanceId: string,
  tag: string,
): Promise<ActionResult> {
  await wait(420, 680);
  const instance = requireInstance(instanceId);
  const found = findSnapshot(instanceId, tag);
  if (!found) {
    return { ok: false, message: `未找到快照「${tag}」。`, details: null };
  }
  if (instance.status !== "stopped" && instance.status !== "error") {
    return {
      ok: false,
      message: "实例正在运行或启动中，请先停止实例后再回滚快照。",
      details: null,
    };
  }
  appendLog(
    instanceId,
    "SUCCESS",
    `QCOW2 磁盘已回滚到快照「${tag}」（${found.snapshot.vmSize}）`,
  );
  return {
    ok: true,
    message: `已回滚到快照「${tag}」`,
    details: `qemu-img snapshot -a ${tag} · 磁盘状态已恢复`,
  };
}

async function mockDeleteInstanceSnapshot(
  instanceId: string,
  tag: string,
): Promise<ActionResult> {
  await wait(180, 300);
  requireInstance(instanceId);
  const found = findSnapshot(instanceId, tag);
  if (!found) {
    return { ok: false, message: `未找到快照「${tag}」。`, details: null };
  }
  found.list.splice(found.index, 1);
  store.snapshots.set(instanceId, found.list);
  appendLog(instanceId, "INFO", `已删除 QCOW2 快照「${tag}」`);
  return {
    ok: true,
    message: `快照「${tag}」已删除`,
    details: `qemu-img snapshot -d ${tag}`,
  };
}

async function mockPushFileToInstance(
  instanceId: string,
  localPath: string,
): Promise<ActionResult> {
  await wait(240, 420);
  const instance = requireInstance(instanceId);
  const source = localPath.trim();
  if (!source) {
    return { ok: false, message: "请先选择要推送的本地文件。", details: null };
  }
  if (instance.status !== "running") {
    appendLog(instanceId, "WARN", "ADB 文件推送被拒绝：实例尚未运行");
    return {
      ok: false,
      message: "实例尚未运行，无法通过 ADB 推送文件。",
      details: null,
    };
  }

  const fileName = source.split(/[\\/]/).pop() || "pushed-file";
  const details = `adb -s 127.0.0.1:${instance.adbPort} push "${source}" /sdcard/Download/${fileName}`;
  appendLog(
    instanceId,
    "SUCCESS",
    `文件已推送到安卓设备：${fileName} → /sdcard/Download/`,
  );
  return {
    ok: true,
    message: `已推送 ${fileName} 到安卓设备`,
    details,
  };
}

async function mockCaptureInstanceScreenshot(
  instanceId: string,
  targetDir: string,
): Promise<ActionResult> {
  await wait(320, 520);
  const instance = requireInstance(instanceId);
  const directory = targetDir.trim();
  if (!directory) {
    return { ok: false, message: "请先选择截图保存目录。", details: null };
  }
  if (instance.status !== "running") {
    appendLog(instanceId, "WARN", "实例截图被拒绝：实例尚未运行");
    return {
      ok: false,
      message: "实例尚未运行，无法截取屏幕画面。",
      details: null,
    };
  }

  const separator = directory.includes("\\") ? "\\" : "/";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `aether-${instance.id}-${stamp}.png`;
  const targetPath = `${directory.replace(/[\\/]+$/, "")}${separator}${fileName}`;
  appendLog(instanceId, "SUCCESS", `已捕获实例屏幕截图：${targetPath}`);
  return {
    ok: true,
    message: "实例截图已保存",
    details: targetPath,
  };
}

function buildPostFsDataScript(instance: AndroidInstance): string {
  const stealth = instance.stealth;
  const lines = [
    "#!/system/bin/sh",
    "# AetherDroid post-fs-data.sh（浏览器预览 mock）",
    `# 实例: ${instance.name.replace(/[\r\n]+/g, " ")} · 档案: ${stealth.profileId}`,
    "MODDIR=${0%/*}",
    "",
    'until [ "$(getprop sys.boot_completed)" = "1" ]; do',
    "  sleep 1",
    "done",
    "",
  ];
  if (stealth.enableResetpropScript) {
    lines.push('sh "$MODDIR/service.sh" &');
  } else {
    lines.push("# resetprop 脚本未启用，跳过 service.sh 拉起");
  }
  if (stealth.disableAdbDebugProps) {
    lines.push("resetprop ro.debuggable 0", "resetprop ro.adb.secure 1");
  } else {
    lines.push("# ADB 调试属性清理未启用");
  }
  if (stealth.maskQemuDevices) {
    lines.push("chmod 000 /dev/qemu_pipe 2>/dev/null || true");
  }
  lines.push("");
  return lines.join("\n");
}

function buildSystemProp(instance: AndroidInstance): string {
  const s = instance.stealth;
  return [
    "# AetherDroid system.prop（浏览器预览 mock）",
    `# 实例: ${instance.name.replace(/[\r\n]+/g, " ")} · 档案: ${s.profileId}`,
    `ro.product.manufacturer=${s.manufacturer}`,
    `ro.product.brand=${s.brand}`,
    `ro.product.model=${s.model}`,
    `ro.product.device=${s.device}`,
    `ro.product.board=${s.board}`,
    `ro.build.fingerprint=${s.fingerprint}`,
    `ro.system.build.fingerprint=${s.fingerprint}`,
    `ro.serialno=${s.serialNumber}`,
    `ro.boot.serialno=${s.serialNumber}`,
    `ro.boot.hardware=${s.device}`,
    `ro.hardware=${s.board}`,
    `ro.debuggable=${s.disableAdbDebugProps ? "0" : "1"}`,
    `ro.adb.secure=${s.disableAdbDebugProps ? "1" : "0"}`,
    "",
  ].join("\n");
}

async function mockGetStealthScriptsPreview(
  instanceId: string,
): Promise<StealthScriptsPreview> {
  await wait(60, 120);
  const instance = requireInstance(instanceId);
  return {
    serviceSh: buildResetpropScript(instance),
    postFsDataSh: buildPostFsDataScript(instance),
    systemProp: buildSystemProp(instance),
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * 对外 API：Tauri invoke + 浏览器 mock 回退
 * ──────────────────────────────────────────────────────────────────────── */

export const api = {
  getAppConfig(): Promise<AppConfig> {
    return isTauriRuntime()
      ? invokeCommand<AppConfig>("get_app_config", "getAppConfig")
      : mockGetAppConfig();
  },

  saveRuntimeSettings(settings: RuntimeSettings): Promise<AppConfig> {
    return isTauriRuntime()
      ? invokeCommand<AppConfig>("save_runtime_settings", "saveRuntimeSettings", {
          settings,
        })
      : mockSaveRuntimeSettings(settings);
  },

  detectEnvironment(): Promise<EnvironmentStatus> {
    return isTauriRuntime()
      ? invokeCommand<EnvironmentStatus>("detect_environment", "detectEnvironment")
      : mockDetectEnvironment();
  },

  installRuntimeTool(toolId: RuntimeToolId): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("install_runtime_tool", { toolId })
      : mockInstallRuntimeTool(toolId);
  },

  createQcow2Disk(diskPath: string, sizeGb: number): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("create_qcow2_disk", { diskPath, sizeGb })
      : mockCreateQcow2Disk(diskPath, sizeGb);
  },

  getHostTelemetry(): Promise<HostTelemetry> {
    return isTauriRuntime()
      ? invokeCommand<HostTelemetry>("get_host_telemetry", "getHostTelemetry")
      : mockGetHostTelemetry();
  },

  listDeviceProfiles(): Promise<DeviceProfileTemplate[]> {
    return isTauriRuntime()
      ? invokeCommand<DeviceProfileTemplate[]>("list_device_profiles", "listDeviceProfiles")
      : wait(50, 90).then(() => clone(MOCK_PROFILES));
  },

  createInstance(req: CreateInstanceRequest): Promise<AndroidInstance> {
    return isTauriRuntime()
      ? invokeCommand<AndroidInstance>("create_instance", "createInstance", { req })
      : mockCreateInstance(req);
  },

  updateInstance(instance: AndroidInstance): Promise<AndroidInstance> {
    return isTauriRuntime()
      ? invokeCommand<AndroidInstance>("update_instance", "updateInstance", { instance })
      : mockUpdateInstance(instance);
  },

  deleteInstance(instanceId: string): Promise<AppConfig> {
    return isTauriRuntime()
      ? invokeCommand<AppConfig>("delete_instance", "deleteInstance", { instanceId })
      : mockDeleteInstance(instanceId);
  },

  setActiveInstance(instanceId: string): Promise<AppConfig> {
    return isTauriRuntime()
      ? invokeCommand<AppConfig>("set_active_instance", "setActiveInstance", { instanceId })
      : mockSetActiveInstance(instanceId);
  },

  randomizeInstanceStealth(
    instanceId: string,
    profileId?: string | null,
  ): Promise<AndroidInstance> {
    return isTauriRuntime()
      ? invokeCommand<AndroidInstance>(
          "randomize_instance_stealth",
          "randomizeInstanceStealth",
          { instanceId, profileId: profileId ?? null },
        )
      : mockRandomizeInstanceStealth(instanceId, profileId);
  },

  startInstance(instanceId: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("start_instance", "startInstance", { instanceId })
      : mockStartInstance(instanceId);
  },

  stopInstance(instanceId: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("stop_instance", "stopInstance", { instanceId })
      : mockStopInstance(instanceId);
  },

  launchScrcpy(instanceId: string, packageName?: string | null): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("launch_scrcpy", "launchScrcpy", {
          instanceId,
          packageName: packageName ?? null,
        })
      : mockLaunchScrcpy(instanceId, packageName);
  },

  launchScrcpyAdvanced(req: ScrcpyLaunchRequest): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("launch_scrcpy_advanced", { req })
      : mockLaunchScrcpyAdvanced(req);
  },

  listInstalledApps(instanceId: string): Promise<AndroidAppInfo[]> {
    return isTauriRuntime()
      ? invokeCommand<AndroidAppInfo[]>("list_installed_apps", "listInstalledApps", {
          instanceId,
        })
      : mockListInstalledApps(instanceId);
  },

  installApk(instanceId: string, apkPath: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("install_apk", "installApk", { instanceId, apkPath })
      : mockInstallApk(instanceId, apkPath);
  },

  uninstallApp(instanceId: string, packageName: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("uninstall_app", "uninstallApp", {
          instanceId,
          packageName,
        })
      : mockUninstallApp(instanceId, packageName);
  },

  runStealthAudit(instanceId: string): Promise<StealthAuditReport> {
    return isTauriRuntime()
      ? invokeCommand<StealthAuditReport>("run_stealth_audit", "runStealthAudit", {
          instanceId,
        })
      : mockRunStealthAudit(instanceId);
  },

  applyStealthScript(instanceId: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("apply_stealth_script", "applyStealthScript", {
          instanceId,
        })
      : mockApplyStealthScript(instanceId);
  },

  simulateRealisticBattery(
    instanceId: string,
    level: number,
    charging: boolean,
    tempTenths: number,
  ): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("simulate_realistic_battery", {
          instanceId,
          level,
          charging,
          tempTenths,
        })
      : mockSimulateRealisticBattery(instanceId, level, charging, tempTenths);
  },

  exportStealthBundle(instanceId: string, targetDir: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invokeCommand<ActionResult>("export_stealth_bundle", "exportStealthBundle", {
          instanceId,
          targetDir,
        })
      : mockExportStealthBundle(instanceId, targetDir);
  },

  getInstanceLogs(instanceId: string): Promise<string[]> {
    return isTauriRuntime()
      ? invokeCommand<string[]>("get_instance_logs", "getInstanceLogs", { instanceId })
      : wait(40, 80).then(() => {
          requireInstance(instanceId);
          return [...(store.logs.get(instanceId) ?? [])];
        });
  },

  cloneInstance(instanceId: string, newName: string): Promise<AndroidInstance> {
    return isTauriRuntime()
      ? invoke<AndroidInstance>("clone_instance", { instanceId, newName })
      : mockCloneInstance(instanceId, newName);
  },

  listInstanceSnapshots(instanceId: string): Promise<SnapshotInfo[]> {
    return isTauriRuntime()
      ? invoke<SnapshotInfo[]>("list_instance_snapshots", { instanceId })
      : mockListInstanceSnapshots(instanceId);
  },

  createInstanceSnapshot(instanceId: string, tag: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("create_instance_snapshot", { instanceId, tag })
      : mockCreateInstanceSnapshot(instanceId, tag);
  },

  restoreInstanceSnapshot(instanceId: string, tag: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("restore_instance_snapshot", { instanceId, tag })
      : mockRestoreInstanceSnapshot(instanceId, tag);
  },

  deleteInstanceSnapshot(instanceId: string, tag: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("delete_instance_snapshot", { instanceId, tag })
      : mockDeleteInstanceSnapshot(instanceId, tag);
  },

  pushFileToInstance(instanceId: string, localPath: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("push_file_to_instance", { instanceId, localPath })
      : mockPushFileToInstance(instanceId, localPath);
  },

  captureInstanceScreenshot(instanceId: string, targetDir: string): Promise<ActionResult> {
    return isTauriRuntime()
      ? invoke<ActionResult>("capture_instance_screenshot", { instanceId, targetDir })
      : mockCaptureInstanceScreenshot(instanceId, targetDir);
  },

  getStealthScriptsPreview(instanceId: string): Promise<StealthScriptsPreview> {
    return isTauriRuntime()
      ? invoke<StealthScriptsPreview>("get_stealth_scripts_preview", { instanceId })
      : mockGetStealthScriptsPreview(instanceId);
  },
};
