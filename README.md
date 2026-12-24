# AetherDroid

基于 **Rust + Tauri 2 + React + Tailwind CSS** 构建的 Windows 安卓应用流畅运行与虚拟环境隐匿控制台。

## 核心架构与开源生态

- **桌面端与核心引擎**：Rust (`src-tauri`) + Tauri 2，内存占用极低、原生 Windows 集成。
- **底层虚拟化与投屏**：
  - [QEMU for Windows](https://qemu.weilnetz.de/) + Windows Hypervisor Platform (`WHPX`) 硬件加速
  - [BlissOS](https://blissos.org/) / [Android-x86](https://www.android-x86.org/) 开源 Android 镜像
  - [scrcpy](https://github.com/Genymobile/scrcpy) 低延迟高帧率画面投屏与单应用窗口启动
  - 预留开源 WSA (`WSABuilds`) 后端接口
- **GUI 设计参考**：[shadcn/ui](https://ui.shadcn.com/) + Windows 11 Fluent Dark Studio 风格。

## 主要功能

1. **控制台（Dashboard）**：宿主机 CPU/内存实时遥测、WHPX 加速与开源工具就绪体检、一键启动/停止/投屏与实时日志查看器。
2. **应用中心（Apps）**：通过 ADB 列举已安装应用、一键选择本地 `.apk` 安装、通过 `scrcpy` 低延迟流畅启动单应用、卸载应用。
3. **隐匿实验室（Stealth Lab）**：
   - 5 套真实旗舰机型模板（Pixel 8 Pro / Galaxy S24 Ultra / Xiaomi 14 Pro / OnePlus 12 / ROG Phone 8）
   - 合法 Luhn IMEI、真实 OUI MAC、序列号、Android ID 一键随机生成
   - QEMU 层 SMBIOS Type 0/1/2/3 注入、Hypervisor CPUID 隐藏、QEMU 设备特征掩盖
   - 8 维度环境隐匿体检评分（0–100 / S–D 评级）、在线 ADB 属性排查、以及一键生成/导出 Magisk `resetprop` 模块包
4. **虚拟实例管理（Instances）**：多实例隔离、CPU/内存/分辨率/DPI/FPS/GPU 渲染后端（ANGLE/Vulkan/OpenGL/SwiftShader）自由调优。
5. **组件与设置（Settings）**：自动探测本机 QEMU/ADB/scrcpy/WHPX/WSA 路径与版本，内置开源组件下载引导与 scrcpy 帧率/码率调优。

> **技术边界说明**：AetherDroid 在软件层提供虚拟化特征隐匿、SMBIOS/CPUID 参数伪装与 `resetprop` 属性配置，可兼容绝大多数常规应用环境检测；但对于强依赖物理机 TEE 芯片的硬件级风控（如 Google Play Strong Integrity / 硬件 Key Attestation），纯软件虚拟化方案无法保证 100% 绕过。

## 本地开发与构建

```powershell
# 安装前端依赖
pnpm install

# 前端开发构建检查
pnpm run build

# 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 启动桌面端开发模式
pnpm tauri dev

# 构建 Windows Release 安装包 (.exe / .msi)
pnpm tauri build
```

## 自动发布

推送形如 `v0.1.0` 的 Git Tag 即可触发 GitHub Actions (`.github/workflows/release.yml`) 自动执行前后端校验、Rust 单元测试、Windows 安装包打包并发布 GitHub Release。
