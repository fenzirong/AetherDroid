import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** 顶部导航与侧边栏共享的页面标识。 */
export type NavTab = "dashboard" | "apps" | "stealth" | "instances" | "settings";

/**
 * 合并 Tailwind 类名：clsx 负责条件拼接，tailwind-merge 负责消解冲突。
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * 将 MB 格式化为紧凑、易读的容量文本。
 * 1024 MB 以下保留 MB，1024 MB 及以上换算为 GB。
 */
export function formatMemory(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0 MB";
  if (mb < 1024) return `${Math.round(mb)} MB`;

  const gb = mb / 1024;
  const digits = gb >= 100 || Number.isInteger(gb) ? 0 : 1;
  return `${gb.toFixed(digits)} GB`;
}

/**
 * 隐身审计等级对应的语义文本色，可用于 cn(gradeColor(audit.grade), ...)。
 */
export function gradeColor(grade: string): string {
  switch (grade.trim().toUpperCase()) {
    case "S":
      return "text-emerald-400";
    case "A":
      return "text-sky-400";
    case "B":
      return "text-indigo-400";
    case "C":
      return "text-amber-400";
    case "D":
      return "text-rose-400";
    default:
      return "text-zinc-400";
  }
}
