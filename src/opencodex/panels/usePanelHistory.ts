import { useCallback, useEffect, useRef, useState } from "react";
import { openPanelHistory } from "../panelHistory";
import { ackSavedTurns } from "../TurnRecovery";
import type { PanelItem } from "./ChatPanel";

export function usePanelHistory(taskId: string, agent: "claude" | "codex", streaming: boolean) {
  const [items, setItems] = useState<PanelItem[]>([]);
  const currentItems = useRef(items);
  currentItems.current = items;
  const [state, setState] = useState<"loading" | "failed" | "ready">("loading");
  const [attempt, retry] = useState(0);
  const file = useRef<Awaited<ReturnType<typeof openPanelHistory>> | null>(null);
  const [saved, setSaved] = useState(items);
  const [writeFailed, setWriteFailed] = useState(false);
  const [sendBlocked, setSendBlocked] = useState(false);
  const lastWrite = useRef(0);
  const sequence = useRef(0);
  const writing = useRef(false);

  useEffect(() => {
    let alive = true;
    setState("loading");
    void openPanelHistory(taskId).then(history => {
      if (!alive) return;
      file.current = history;
      setItems(history.items);
      setSaved(history.items);
      setState("ready");
    }).catch(() => { if (alive) setState("failed"); });
    return () => { alive = false; file.current = null; };
  }, [taskId, attempt]);

  const persist = useCallback(async (snapshot: PanelItem[]) => {
    const target = file.current;
    if (!target) return false;
    const seq = ++sequence.current;
    writing.current = true;
    lastWrite.current = Date.now();
    try {
      await target.save(snapshot);
      ackSavedTurns(snapshot, taskId, agent);
      if (target !== file.current) return false;
      if (seq === sequence.current) {
        setSaved(snapshot);
        setWriteFailed(false);
      }
      return true;
    } catch {
      if (seq === sequence.current) setWriteFailed(true);
      return false;
    } finally {
      if (seq === sequence.current) writing.current = false;
    }
  }, [taskId, agent]);

  // Checkpoint a long stream periodically. Always commit the final event, explicit
  // edits and recovered replies immediately. Never write the initial empty state.
  const dirty = state === "ready" && items !== saved;
  useEffect(() => {
    if (!dirty) return;
    const delay = streaming ? lastWrite.current + 1000 - Date.now() : 0;
    // A slow disk should hold at most one streaming checkpoint plus the latest state.
    let timer: number;
    const checkpoint = () => {
      if (streaming && writing.current) timer = window.setTimeout(checkpoint, 250);
      else void persist(items);
    };
    if (delay <= 0) checkpoint();
    else timer = window.setTimeout(checkpoint, delay);
    return () => window.clearTimeout(timer);
  }, [dirty, items, streaming, persist]);

  const retryLoad = () => retry(n => n + 1);
  return { items, setItems, currentItems, state, dirty, retryLoad, persist,
    saveFailed: state === "failed" || writeFailed, sendBlocked, setSendBlocked };
}
