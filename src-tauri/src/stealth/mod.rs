//! 隐匿（stealth）子系统。
//!
//! * [`profiles`]：预设机型指纹模板、IMEI / MAC / 序列号 / Android ID 生成器。
//! * [`qemu_stealth`]：QEMU 启动参数构建与命令行预览。
//! * [`audit`]：环境隐匿体检（8 个维度）与 resetprop 脚本生成。

pub mod audit;
pub mod profiles;
pub mod qemu_stealth;
