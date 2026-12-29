import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

export const OFFICIAL_SITE = "https://www.u-claw.org.cn/uking/";

export async function openOfficialSite(notify: (message: string) => void) {
  const url = await invoke<string>("resolve_site_url").catch(() => null);
  return openOfficialPage(url || OFFICIAL_SITE, notify);
}

export const RIGHTS_URL = "https://u-claw.org.cn/rights.html";

// On Windows the shell can show an association error even when openUrl resolves.
// Use our existing WebView first for public information pages only.
export async function openOfficialPage(url: string, notify: (message: string) => void) {
  const embedded = () => invoke("open_browser", { url, label: "browser-official" });
  const external = () => openUrl(url);
  const windows = navigator.userAgent.includes("Windows");
  try {
    await (windows ? embedded() : external());
  } catch {
    try {
      await (windows ? external() : embedded());
    } catch {
      notify(url);
    }
  }
}
