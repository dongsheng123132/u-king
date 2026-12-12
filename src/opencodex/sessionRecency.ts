import type { Task } from "./types";

/** 旧版时间戳可能用秒。最近访问只用于选择会话，不改变手动排序。 */
export function sessionTime(task: Task): number {
  for (const ts of [task.last_opened_at, task.created_at]) {
    if (Number.isFinite(ts) && ts > 0) return ts < 1e12 ? ts * 1000 : ts;
  }
  return 0;
}

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\\/g, "/");
}

/** 仅查已经加载的会话元数据，不触碰聊天内容。 */
export function sessionMatcher(query: string) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  return (task: Task) => {
    if (!terms.length) return true;
    const text = normalize([task.name, task.dir, task.tool].join("\n"));
    return terms.every((term) => text.includes(term));
  };
}

export function recentSessions(tasks: readonly Task[], query = ""): Task[] {
  return tasks.filter(sessionMatcher(query)).sort((a, b) => sessionTime(b) - sessionTime(a));
}

/** 轻量相对时间，用于区分同名会话（如多个「新对话」或同目录会话）。 */
export function relativeTimeLabel(
  ms: number, nowMs: number, tr: (s: string, v?: Record<string, string | number>) => string, verbose = false,
): string {
  if (!ms || !Number.isFinite(ms)) return "";
  const diff = Math.max(0, nowMs - ms);
  const mins = Math.floor(diff / 60_000);
  if (mins < 2) return tr("刚刚");
  if (mins < 60) return verbose ? tr("{n} 分钟前", { n: mins }) : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return verbose ? tr("{n} 小时前", { n: hrs }) : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return tr("昨天");
  if (days < 7) return verbose ? tr("{n} 天前", { n: days }) : `${days}d`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
