/**
 * 对话输入框的「待发送图片」—— 轻助手（Chat.tsx）和 Claude/Codex（panels/ChatPanel.tsx）**共用这一份**。
 *
 * 以前两处各抄了一套：拖入时只记路径，发送时才去读。客户机实测，从截图工具窗口直接拖出的图是临时文件，
 * 用过几次就被系统清掉，此后每次发送都「找不到文件」；失败后坏附件又被原样放回、界面上没有任何
 * 移除入口，这一轮就永远发不出去。所以现在是：
 *  - 拖入/粘贴时立刻 `stageImage` 复制成我们自己的副本，识图读副本；
 *  - 每张图在输入框上方有个小标签，带 × 可以自己摘掉；
 *  - 发送失败时按错误码决定是整体恢复，还是只摘掉已经没了的那张。
 *
 * 两处不许再各写一份：复制的那份迟早跟这份漂开，漂开的那次正好是出事那次。
 */
import { useCallback, useRef, useState, type ClipboardEvent, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Image as ImageIcon, X } from "lucide-react";
import {
  fileLabel,
  imageLabel,
  stageImage,
  stripImageLabel,
  visionErrorText,
  type PendingImage,
} from "../lib/vision";
import { useI18n } from "../i18n";

export function usePendingImages({
  setInput,
  onStageError,
}: {
  /** 宿主输入框的 setState。一律用函数式更新 —— 暂存是异步的，用户可能正同时在打字。 */
  setInput: Dispatch<SetStateAction<string>>;
  /** 某张图没能暂存（原文件已不在、超过 20MB、复制超时…）。`message` 已去掉协议前缀，可直接展示。 */
  onStageError: (name: string, message: string) => void;
}) {
  const [images, setImages] = useState<PendingImage[]>([]);
  /** 列表的同步真身。所有改动都经 `commit`，ref 和 state 同时更新 ——
   *  `take()` 读的是 ref，不会漏掉刚 `addImages` 完、还没来得及重渲染的那一张。 */
  const listRef = useRef<PendingImage[]>([]);
  const commit = useCallback((fn: (old: PendingImage[]) => PendingImage[]) => {
    listRef.current = fn(listRef.current);
    setImages(listRef.current);
  }, []);
  /** 已经在列表里、或正在暂存中的 source。用 ref 而不是读 state：连着拖两次同一张图时，
   *  第二次进来那一刻第一次的 setState 还没提交，只有同步可见的集合才能去重。 */
  const claimed = useRef<Set<string>>(new Set());
  const onErrorRef = useRef(onStageError);
  onErrorRef.current = onStageError;

  const addImages = useCallback(async (paths: string[]) => {
    const fresh = paths.filter((p) => {
      if (claimed.current.has(p)) return false;
      claimed.current.add(p);
      return true;
    });
    // 逐张串行：输入框里标签的顺序跟拖入顺序一致，也不会同时压一堆复制。
    for (const source of fresh) {
      try {
        const staged = await stageImage(source);
        commit((old) => [...old, { path: staged, source }]);
        setInput((v) => [v.trimEnd(), imageLabel(staged)].filter(Boolean).join(" ") + " ");
      } catch (e) {
        claimed.current.delete(source);
        onErrorRef.current(fileLabel(source), visionErrorText(e));
      }
    }
  }, [setInput, commit]);

  /** 用户点 ×：从列表去掉，并把输入框里它的标签一起摘掉（否则文字里还说着「已附图片」）。 */
  const remove = useCallback((img: PendingImage) => {
    claimed.current.delete(img.source);
    commit((old) => old.filter((i) => i.path !== img.path));
    setInput((v) => stripImageLabel(v, img.path));
  }, [setInput, commit]);

  /** 发送前取走当前列表（并清空）。取走之后用户再拖进来的图归下一轮。 */
  const take = useCallback((): PendingImage[] => {
    const taken = listRef.current;
    for (const i of taken) claimed.current.delete(i.source);
    commit(() => []);
    return taken;
  }, [commit]);

  /**
   * 发送失败后恢复。`text` 是取走时输入框里的文字，`taken` 是 `take()` 取走的图片。
   * `missing` 给了就表示这张图已经不在了（`ImageDescribeError.image`）：它的标签从文字里摘掉、
   * 图片也不放回 —— 放回去只会下次同样失败。
   * 恢复文字放在用户这期间新打的内容前面，不覆盖。
   */
  const restore = useCallback((text: string, taken: PendingImage[], missing?: string) => {
    const keep = missing ? taken.filter((i) => i.path !== missing) : taken;
    for (const i of keep) claimed.current.add(i.source);
    commit((old) => [...keep.filter((k) => !old.some((o) => o.path === k.path)), ...old]);
    const back = missing ? stripImageLabel(text, missing) : text;
    setInput((v) => (v.trim() ? `${back} ${v.trimStart()}` : back));
  }, [setInput, commit]);

  return { images, addImages, remove, take, restore };
}

/** 图片扩展名 —— Finder 里复制文件时 WebKit 有时不给 MIME（`item.type` 是空串），只能看文件名。 */
const PASTE_IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?)$/i;
/** 后端 `save_pasted_image` 原样收下的扩展名；其余未知类型才落成 png。 */
const PASTE_SAVE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif"];

/** 剪贴板里的一项算不算图片；`type` 缺失时退回看文件名（Finder 复制图片走的正是这条）。 */
function imageFileOf(it: DataTransferItem): File | null {
  if (it.kind !== "file") return null;
  const file = it.getAsFile();
  if (!file) return null;
  if (it.type.startsWith("image/")) return file;
  if (!it.type && PASTE_IMAGE_EXT.test(file.name || "")) return file;
  return null;
}

/**
 * 剪贴板里的文本是不是「只是这张图自己的地址 / 文件名」。
 *
 * 为什么要单独判这一类：在 Finder 里复制一张图、或在网页上右键「拷贝图像」，剪贴板会**同时**
 * 带图片和一段纯文本（文件名 / file:// / 图片 URL）。按「有文本就文本优先」处理，客户就只看到
 * 一串 `image.png` / `file:///…`，图根本没附上 —— 这正是「轻助手 ⌘V 没反应/只出文字」的实况。
 * 而 Excel/Word/网页正文的文本是**正文或多行内容**，下面这几条一律不成立，照旧走文本粘贴。
 */
function textIsJustImageRef(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 512 || /[\r\n]/.test(t)) return false;
  const bare = t.replace(/^[<"']|[>"']$/g, ""); // 有些应用会把路径包成 "<path>"
  let decoded = bare;
  try { decoded = decodeURIComponent(bare); } catch { /* 百分号不是编码就原样用 */ }
  const noQuery = decoded.split(/[?#]/)[0];
  // 只认「整段就是一条图片地址」，不做包含匹配：正文里顺带提到 image.png 不算。
  return /^(file:\/\/|https?:\/\/)/i.test(noQuery)
    ? PASTE_IMAGE_EXT.test(noQuery)
    : PASTE_IMAGE_EXT.test(noQuery.split(/[\\/]/).pop() || "");
}

/** 粘贴进来的文件该按哪个扩展名落盘（MIME 缺失时看文件名；都不是就当 png）。 */
function pasteExtOf(file: File): string {
  const fromMime = (file.type.split("/")[1] || "").toLowerCase();
  if (fromMime === "jpeg") return "jpg";
  if (PASTE_SAVE_EXTS.includes(fromMime)) return fromMime;
  const fromName = (file.name.split(".").pop() || "").toLowerCase();
  if (PASTE_SAVE_EXTS.includes(fromName)) return fromName;
  return "png";
}

/**
 * ⌘V / Ctrl+V 贴图：把剪贴板里的图片落成我们自己的副本（`save_pasted_image`），再交给宿主的
 * `insertPaths` —— 跟拖文件进来是同一条路（进 `pendingImages`、参与识图）。终端那侧的「粘贴图片
 * 进终端」用的是同一个落盘命令，只是终端贴纯文本路径。
 *
 * 🔴 **文本优先，但「只是图片地址/文件名」的文本不算**：Excel/Word/网页正文复制会**同时**把纯文本
 * 和一张渲染位图塞进剪贴板（表格截了张图当兜底）。只看「有没有图片项」就拦截，会把「复制 Excel
 * 单元格 → 粘贴」错判成贴图片、文本整段丢了；反之只要有文本就一律让给文本，又会把 Finder 复制
 * 图片（顺带一段文件名）判成贴文件名。所以判据是：**有真文本 → 文本赢；文本只是这张图的地址/
 * 文件名 → 图片赢**。
 *
 * 两个对话面（轻助手 `Chat.tsx` / Claude+Codex 面板 `panels/ChatPanel.tsx`）共用这一份：
 * 以前只有轻助手挂了 onPaste，工作台里用 Claude Code / Codex 的会话粘图毫无反应。
 */
export function usePasteImages({
  insertPaths,
  onError,
}: {
  /** 宿主把路径塞进输入框/附件的那条路（通常就是拖放用的 insertPaths）。 */
  insertPaths: (paths: string[]) => void;
  /** 某张图没能落盘（后端拒绝、读字节失败…）。`message` 已去掉协议前缀，可直接展示。 */
  onError: (message: string) => void;
}) {
  // 用 ref 持有宿主回调：hook 返回的 handler 保持稳定身份，不因为宿主每次渲染新建函数而重新绑定。
  const insertRef = useRef(insertPaths);
  insertRef.current = insertPaths;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  return useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    // 先一次性取好 File（同一项重复 getAsFile 会得到不同对象，后面读字节只用这里这份）。
    const files = Array.from(dt.items ?? [])
      .map(imageFileOf)
      .filter((f): f is File => !!f);
    if (!files.length) return; // 没图片：文本粘贴照常走
    const text = dt.getData("text/plain") ?? "";
    if (text.trim() && !textIsJustImageRef(text)) return; // 真文本：文本粘贴赢
    e.preventDefault();
    void (async () => {
      const paths: string[] = [];
      for (const file of files) {
        try {
          const buf = new Uint8Array(await file.arrayBuffer());
          const ext = pasteExtOf(file);
          paths.push(await invoke<string>("save_pasted_image", { bytes: Array.from(buf), ext }));
        } catch (err) {
          onErrorRef.current(String(err));
        }
      }
      if (paths.length) insertRef.current(paths);
    })();
  }, []);
}

/** 输入框上方那排待发图片小标签：图标 + 文件名 + ×。没有待发图片时不渲染。 */
export function PendingImageChips({ images, onRemove }: { images: PendingImage[]; onRemove: (img: PendingImage) => void }) {
  const { t } = useI18n();
  if (!images.length) return null;
  return (
    <div className="mb-1.5 flex flex-wrap gap-1.5">
      {images.map((img) => {
        const name = fileLabel(img.path);
        const label = t("移除图片 {name}", { name });
        return (
          <span
            key={img.path}
            title={name}
            className="inline-flex items-center gap-1 h-6 max-w-[220px] rounded-lg border border-white/[0.08] bg-white/[0.04] pl-1.5 pr-0.5 text-[11px] text-ink-2"
          >
            <ImageIcon size={12} className="shrink-0 text-ink-3" />
            <span className="truncate">{name}</span>
            <button
              type="button"
              onClick={() => onRemove(img)}
              aria-label={label}
              title={label}
              data-testid="pending-image-remove"
              className="inline-flex items-center justify-center w-5 h-5 shrink-0 rounded-md text-ink-4 hover:text-ink-1 hover:bg-white/[0.06]"
            >
              <X size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
