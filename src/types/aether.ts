export type EngineBackend = "qemu_whpx" | "wsa";
export type InstanceStatus = "stopped" | "starting" | "running" | "error";
export type GpuBackend = "angle" | "vulkan" | "opengl" | "swiftshader";

export interface StealthConfig {
  profileId: string;
  manufacturer: string;
  brand: string;
  model: string;
  device: string;
  board: string;
  fingerprint: string;
  serialNumber: string;
  imei: string;
  androidId: string;
  macAddress: string;
  biosVendor: string;
  biosVersion: string;
  hideHypervisorCpuid: boolean;
  injectSmbios: boolean;
  maskQemuDevices: boolean;
  spoofSensorsAndBattery: boolean;
  disableAdbDebugProps: boolean;
  enableResetpropScript: boolean;
}

export interface AndroidInstance {
  id: string;
  name: string;
  backend: EngineBackend;
  status: InstanceStatus;
  cpuCores: number;
  memoryMb: number;
  width: number;
  height: number;
  dpi: number;
  fps: number;
  gpuBackend: GpuBackend;
  imagePath: string;
  adbPort: number;
  stealth: StealthConfig;
  pid: number | null;
  lastStartedAt: string | null;
}

export interface DeviceProfileTemplate {
  id: string;
  displayName: string;
  androidVersion: string;
  manufacturer: string;
  brand: string;
  model: string;
  device: string;
  board: string;
  fingerprint: string;
  biosVendor: string;
  biosVersion: string;
  tacPrefix: string;
  ouiPrefix: string;
}

export interface StealthAuditItem {
  id: string;
  category: string;
  title: string;
  status: "pass" | "warn" | "fail";
  currentValue: string;
  expectedValue: string;
  remediation: string;
  weight: number;
}

export interface StealthAuditReport {
  instanceId: string;
  score: number;
  grade: "S" | "A" | "B" | "C" | "D";
  liveAdbChecked: boolean;
  checkedAt: string;
  items: StealthAuditItem[];
  resetpropScript: string;
  qemuCommandPreview: string;
}

export interface AndroidAppInfo {
  packageName: string;
  label: string;
  versionName: string;
  isSystem: boolean;
  accentColor: string;
}

export interface RuntimeToolStatus {
  name: string;
  detected: boolean;
  path: string | null;
  version: string | null;
  downloadUrl: string;
  description: string;
}

export interface RecommendedImage {
  id: string;
  name: string;
  androidVersion: string;
  architecture: string;
  description: string;
  homepageUrl: string;
}

export interface EnvironmentStatus {
  osVersion: string;
  whpxAvailable: boolean;
  whpxHint: string;
  qemu: RuntimeToolStatus;
  adb: RuntimeToolStatus;
  scrcpy: RuntimeToolStatus;
  wsaDetected: boolean;
  recommendedImages: RecommendedImage[];
}

export interface HostTelemetry {
  cpuUsagePercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  runningInstances: number;
  timestamp: string;
}

export interface RuntimeSettings {
  qemuPath: string;
  adbPath: string;
  scrcpyPath: string;
  defaultImageDir: string;
  enableWsaExperimental: boolean;
  scrcpyMaxFps: number;
  scrcpyBitRate: string;
}

export interface AppConfig {
  settings: RuntimeSettings;
  instances: AndroidInstance[];
  activeInstanceId: string | null;
}

export interface CreateInstanceRequest {
  name: string;
  backend: EngineBackend;
  cpuCores: number;
  memoryMb: number;
  width: number;
  height: number;
  dpi: number;
  fps: number;
  gpuBackend: GpuBackend;
  imagePath: string;
  profileId: string;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  details: string | null;
}

export interface ScrcpyLaunchRequest {
  instanceId: string;
  packageName: string | null;
  alwaysOnTop: boolean;
  borderless: boolean;
  stayAwake: boolean;
  maxFps: number | null;
  bitRate: string | null;
}

export interface SnapshotInfo {
  id: string;
  tag: string;
  vmSize: string;
  date: string;
}

export interface StealthScriptsPreview {
  serviceSh: string;
  postFsDataSh: string;
  systemProp: string;
}


