/** 仅保留 OpenClaw 和 DSH 的既有启动行为。对话工具在用户选择服务前不写配置。 */
import { invoke } from "@tauri-apps/api/core";
import type { DeviceKey, DriverStatus } from "./types";

/** 启动前需要「按需配虾盘云」的工具 id（cline 已下架，不再列）。 */
const AUTO_CONFIG_TOOLS = new Set(["openclaw", "dsh"]);

export function needsAutoConfig(toolId: string): boolean {
  return AUTO_CONFIG_TOOLS.has(toolId);
}

/** 这个工具是否已被任何驱动接管（接管了就别自动回灌，尊重用户可能切到的官方直连）。 */
export function targetConfigured(configTargets: string[], d: DriverStatus | null): boolean {
  if (!d) return false;
  const t = configTargets[0];
  // 用户显式选过的驱动（含「官方直连」official）一律算已接管 —— 绝不回灌覆盖。
  // 这条优先级最高：还原到 official 后 config.toml 可能被删（没了 model_provider），
  // 若只看下面的实时配置会误判成「没配过」→ 把虾盘云又写回去，造成「怎么都还原不了」。
  if (d.active?.[t]) return true;
  if (t === "claude") return !!d.claude_base;
  if (t === "codex") return !!d.codex_provider;
  if (t === "clawx") return !!d.clawx_model;
  if (t === "dsh") return !!d.dsh_model;
  return false;
}

export type EnsureDriverOpts = {
  /** 工具 id（TUI_APPS 的 id 或 ToolInfo.id，这几个工具两边同名）。 */
  toolId: string;
  /** 提示里显示的产品名。 */
  name: string;
  /** 要写的驱动配置目标（TUI_APPS[].configTargets）。 */
  configTargets: string[];
  deviceKey: DeviceKey | null;
  onRefreshDriver: () => void;
  onToast: (s: string) => void;
  /** i18n 翻译函数（`useI18n().t`）。 */
  tr: (zh: string, vars?: Record<string, string | number>) => string;
};

/** 按需把虾盘云写成该工具的默认驱动。返回是否这次真的写了（调用方一般不用关心）。 */
export async function ensureDefaultDriver(o: EnsureDriverOpts): Promise<boolean> {
  if (!o.deviceKey?.key) return false;
  if (!needsAutoConfig(o.toolId)) return false;
  const d = await invoke<DriverStatus>("get_driver_status").catch(() => null);
  if (!d) return false;
  if (targetConfigured(o.configTargets, d)) return false; // 已配过（含官方直连）→ 尊重用户选择，不动
  try {
    await invoke("apply_provider", {
      providerId: "xiapan",
      apiKey: o.deviceKey.key,
      model: null,
      targets: o.configTargets,
    });
    o.onRefreshDriver();
    o.onToast(
      o.tr("{name} 已配好虾盘云", { name: o.name }) + (o.toolId === "openclaw" ? o.tr("（ClawX 需重启）") : ""),
    );
    return true;
  } catch {
    /* 配失败不打断启动，右侧 ProviderSwitch / AI 设置仍可手动切 */
    return false;
  }
}
