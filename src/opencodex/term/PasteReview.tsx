import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";

type Request = { text:string; title:string; submit:(text:string) => boolean };

// A shell can interpret embedded newlines as Enter even without a final CR.
// Keep this outside the xterm host so editing the preview cannot reach the PTY.
export function usePasteReview() {
  const [pending, setPending] = useState<Request | null>(null);
  const review = useCallback((request: Request) => setPending(current => current ?? request), []);
  return { review, preview: pending && <Preview request={pending} close={() => setPending(null)} /> };
}

function Preview({ request, close }: { request:Request; close:() => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [text, edit] = useState(request.text);
  const [expired, setExpired] = useState(false);
  const sent = useRef(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const invalid = Array.from(text).some(c => c !== "\n" && (c.charCodeAt(0) < 32 || /[\x7f-\x9f]/.test(c)));
  const multiline = text.includes("\n");
  return <dialog ref={ref} onCancel={close} data-testid="terminal-paste-review"
    className="m-auto w-[min(32rem,90vw)] rounded-xl bg-bg-1 p-4 text-ink-1 shadow-xl backdrop:bg-black/50">
    <strong>{t("核对终端输入")} · {request.title}</strong>
    <textarea className="block my-3 w-full h-36 rounded bg-bg-0 p-2 font-mono text-sm" value={text}
      onChange={e => edit(e.target.value)} onKeyDown={e => e.stopPropagation()} />
    <p className="text-xs text-warning-700">{expired ? t("原终端已变化，请重新选择。") :
      invalid ? t("请移除控制字符。") : multiline ? t("多行内容可能立即执行，请逐行核对。") : t("只贴到输入行，不回车")}</p>
    <div className="mt-3 flex justify-end gap-4">
      <button type="button" onClick={close}>{t("取消")}</button>
      <button type="button" disabled={!text || invalid || expired} className="rounded bg-accent px-3 py-1 text-white disabled:opacity-40"
        onClick={() => {
          if (sent.current) return;
          sent.current = true;
          if (request.submit(text)) close();
          else setExpired(true);
        }}>{multiline ? t("确认发送多行到终端") : t("贴到输入行")}</button>
    </div>
  </dialog>;
}
