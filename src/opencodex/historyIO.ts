const tails = new Map<string, Promise<void>>();

// Mount, background migration and saves share one queue per task, including across
// React remounts. Each open handle keeps its own revision to reject stale writers.
export function serial<T>(taskId: string, run: () => Promise<T>): Promise<T> {
  const result = (tails.get(taskId) ?? Promise.resolve()).then(run);
  const tail = result.then(() => {}, () => {});
  tails.set(taskId, tail);
  void tail.then(() => { if (tails.get(taskId) === tail) tails.delete(taskId); });
  return result;
}

export function revision(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid history receipt");
  return value;
}

// A blocked drive must not freeze the composer indefinitely. A late write cannot
// authorise dispatch or remove a legacy key. The backend checks every revision.
export async function withDeadline<T>(request: Promise<T>): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("History I/O timeout")), 30000);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}
