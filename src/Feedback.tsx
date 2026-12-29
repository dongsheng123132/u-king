/**
 * AI 设置 → 技术支持。保留首页、工作台和旧版反馈链接。
 * 联系方式与二维码随应用打包，离线可查。反馈正文和诊断由后端脱敏，
 * 回复方式与主动选择的截图按表单提示原样发送。
 */
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openOfficialPage } from "./officialPage";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Bug,
  ClipboardCopy,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  ImagePlus,
  Loader2,
  Mail,
  MessageCircle,
  MonitorSmartphone,
  ScreenShare,
  Send,
  X,
} from "lucide-react";
import { useI18n } from "./i18n";
import { isMac } from "./lib/platform";
import wechatQr from "./assets/wechat-qr.jpg";

/** UU远程（网易官方远控）状态 —— 影核动作 `runtime.uu_remote.inspect` 的输出镜像。
 *
 *  两个字段别混：`ready` = **客户现在能不能接受屏幕协助**（装了就能）；
 *  `can_auto_install` = **我们能不能替他装**（只有 Windows）。Mac 上后者 false 前者仍可能 true。
 *  `portable_available` 由后端给：官方只发安装包、没有绿色版，这个事实存后端一处，
 *  前端照着渲染，免得各页凭印象写成「免安装」把客户骗进来。 */
type UuStatus = {
  installed: boolean;
  ready: boolean;
  blockers: string[];
  portable_available: boolean;
  can_auto_install: boolean;
  download_page: string;
};

/** 作者联系邮箱（后端 feedback.rs 注释同源；非密钥）。 */
const CONTACT_EMAIL = "hefangsheng@gmail.com";

/**
 * 售后微信。放在邮箱**前面**：客户是中文用户，加微信几秒钟，发邮件多半不会发。
 * 唯一出处：原先另一处在用的 `Geo.tsx`（网站 GEO 体检的付费咨询入口）已于 2026-10-04 随 GEO 体检删除。
 * 要再加别的入口就从这儿引，别又抄一份。
 */
const CONTACT_WECHAT = "hecare888";

/** 草稿键：本页是条件渲染（切走即卸载），不存盘的话切个 tab 回来内容就没了（客户实锤反馈）。 */
const DRAFT_KEY = "uking.feedback.draft";

/** 一张粘贴进来的截图：`path` 是后端落盘路径，`preview` 是本次会话内的缩略图（不落 localStorage，太大），
 *  `upload` 是压缩后的 JPEG base64（不含 data: 前缀），只有用户勾选「同意上传」时才随反馈发出。 */
type Shot = { path: string; preview?: string; upload?: string };

/** 草稿结构：正文 + 截图路径（缩略图不存，恢复后显示文件名）。 */
type Draft = { message: string; shots: string[] };

function loadDraft(): Draft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return { message: "", shots: [] };
    const d = JSON.parse(raw) as Partial<Draft>;
    return {
      message: typeof d.message === "string" ? d.message : "",
      shots: Array.isArray(d.shots) ? d.shots.filter((s) => typeof s === "string") : [],
    };
  } catch {
    return { message: "", shots: [] };
  }
}

export function Feedback({ version, onToast }: { version?: string; onToast: (s: string) => void }) {
  const { t, lang } = useI18n();
  const draft0 = useRef(loadDraft()).current;
  const [message, setMessage] = useState(draft0.message);
  const [shots, setShots] = useState<Shot[]>(draft0.shots.map((path) => ({ path })));
  const [contact, setContact] = useState("");
  const [includeDiag, setIncludeDiag] = useState(false);
  // 截图是否随反馈上传。默认 false —— 截图可能拍到桌面上的私人内容，必须用户主动勾。
  const [uploadShots, setUploadShots] = useState(false);
  const uploadable = shots.flatMap((s) => s.upload ? [s.upload] : []);
  const [submitting, setSubmitting] = useState(false);
  const [diag, setDiag] = useState<string | null>(null);
  const [loadingDiag, setLoadingDiag] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const qrDialog = useRef<HTMLDialogElement>(null);
  // 屏幕协助（UU远程）
  const [uu, setUu] = useState<UuStatus | null>(null);
  const [uuBusy, setUuBusy] = useState(false);
  const [uuLog, setUuLog] = useState("");

  // UU远程状态：进页面拉一次；装完再拉一次刷新按钮文案。
  const pullUu = () =>
    invoke<UuStatus>("uu_remote_status")
      .then(setUu)
      .catch(() => {});
  useEffect(() => {
    void pullUu();
    const un = listen<string>("uking:uuremote_progress", (e) => setUuLog(String(e.payload)));
    return () => void un.then((f) => f());
  }, []);

  /** 帮客户下载 + 安装 UU远程。只帮到「装上」——连接是他自己在 UU远程 里开、把 ID+验证码发过来，
   *  我们不碰他账号，也不代他授权（这条不能为了少一步而妥协）。 */
  const installUu = async () => {
    setUuBusy(true);
    setUuLog("");
    try {
      onToast(await invoke<string>("install_uu_remote"));
    } catch (e) {
      onToast(t("安装失败：") + String(e));
    } finally {
      setUuBusy(false);
      void pullUu();
    }
  };

  const openUuPage = () => {
    const url = uu?.download_page || "https://uuyc.163.com/download/";
    openUrl(url).catch(() => onToast(t("打开失败，请手动访问 {url}", { url })));
  };

  // 草稿随打随存：切页/关窗都不丢，提交成功才清（下面 submit 里 clearDraft）。
  useEffect(() => {
    const d: Draft = { message, shots: shots.map((s) => s.path) };
    try {
      if (!d.message && d.shots.length === 0) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    } catch {
      /* 存储满/隐私模式：草稿存不了不影响提交 */
    }
  }, [message, shots]);

  /**
   * 按需拉一份脱敏诊断（展示/复制/拼 mailto 用）。缓存到 state 避免重复采集；
   * `force=true` 时强制重采 —— 按钮在已有缓存时文案是「刷新」，此前却直接吃缓存、点了没反应。
   */
  const ensureDiag = async (force = false): Promise<string> => {
    if (diag != null && !force) return diag;
    setLoadingDiag(true);
    try {
      const d = await invoke<string>("collect_diagnostics");
      setDiag(d);
      return d;
    } catch {
      const d = t("（诊断采集失败）");
      setDiag(d);
      return d;
    } finally {
      setLoadingDiag(false);
    }
  };

  /**
   * 粘贴截图（Ctrl+V）：图存到本机 `~/.uking/feedback/`，路径不外发。
   * 用户勾选「同意上传截图」后，才把压缩版随反馈一起发出 —— 服务端用建 issue 那把 token
   * 把图传进仓库并贴进 Issue，客户端不接触任何凭证。
   */
  /**
   * 压到「够看清界面、又能走完上报链路」：最长边 1280、JPEG 0.7。
   * 典型窗口截图压完 100~250KB，服务端上限 675KB，够用且留余量。
   * 压缩放在前端做，后端就不必引入图像库（本项目体积优先）。
   */
  const compressForUpload = (dataUrl: string): Promise<string | undefined> =>
    new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const max = 1280;
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          const ctx = c.getContext("2d");
          if (!ctx) return resolve(undefined);
          ctx.drawImage(img, 0, 0, w, h);
          const jpeg = c.toDataURL("image/jpeg", 0.7);
          resolve(jpeg.split(",")[1] || undefined);
        } catch {
          resolve(undefined);
        }
      };
      img.onerror = () => resolve(undefined);
      img.src = dataUrl;
    });

  const onPaste = async (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return;
    e.preventDefault();
    for (const f of files) {
      try {
        const dataUrl = await new Promise<string>((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result));
          r.onerror = () => rej(new Error("read"));
          r.readAsDataURL(f);
        });
        const path = await invoke<string>("save_feedback_shot", { dataUrl });
        // 压缩版立刻算好放在内存里：上传与否等提交时看勾选框，用户随时可以改主意。
        const upload = await compressForUpload(dataUrl);
        setUploadShots(false);
        setShots((prev) => [...prev, { path, preview: dataUrl, upload }]);
        onToast(t("截图已附上"));
      } catch (err) {
        onToast(t("附截图失败：") + String(err));
      }
    }
  };

  const removeShot = (path: string) => {
    setUploadShots(false);
    setShots((prev) => prev.filter((s) => s.path !== path));
  };

  const openShots = () => {
    invoke("open_feedback_shots_dir")
      .then(() => onToast(t("已打开截图文件夹")))
      .catch((e) => onToast(t("打开失败：") + String(e)));
  };

  /** ① 一键提交（服务端上报）。 */
  const submit = async () => {
    if (!message.trim()) {
      onToast(t("请先写一句你遇到的问题或建议"));
      return;
    }
    setSent(null);
    setSubmitError(null);
    setSubmitting(true);
    try {
      const issue = await invoke<string>("submit_feedback", {
        message,
        includeDiagnostics: includeDiag,
        contact: contact.trim() || null,
        shotData: uploadShots ? uploadable : [],
      });
      if (typeof issue !== "string" || !/^[1-9]\d*$/.test(issue)) throw new Error("Invalid receipt");
      const msg = t("反馈已收到，工单号 #{issue}。跟进时请提供这个号码。", { issue });
      onToast(msg);
      // 页面上留一条持久确认（toast 一闪而过，用户会怀疑到底发没发出去）。
      setSent(msg);
      setMessage("");
      setContact("");
      setIncludeDiag(false);
      setUploadShots(false);
      setShots([]);
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* 忽略 */
      }
    } catch (e) {
      const status = String(e).match(/HTTP (\d{3})/);
      const message = String(e) === "请填写有效的邮箱或微信号，也可留空"
        ? t("请填写有效的邮箱或微信号，也可留空")
        : status ? t("反馈服务未受理（HTTP {code}），草稿已保留，请稍后重试。", { code: status[1] })
        : t("未能确认反馈是否送达。草稿已保留，请勿连续提交。也可发邮件联系。");
      setSubmitError(message);
      onToast(message);
    } finally {
      setSubmitting(false);
    }
  };

  /** ② 发邮件给作者（mailto 预填件名 + 正文；日志走「打开日志文件夹」手动附）。 */
  const sendMail = async () => {
    const subject = t("U-King 反馈 v{v}", { v: version ?? "" });
    let body = message.trim() ? message.trim() + "\n\n" : "";
    if (contact.trim()) body += `${t("联系方式")} ${contact.trim()}\n\n`;
    if (includeDiag) {
      const d = await ensureDiag();
      // mailto 正文别太长（部分邮件客户端会截断），诊断截到 ~1500 字，完整版可点「复制脱敏诊断」。
      body += "----\n" + d.slice(0, 1500);
    }
    body += "\n\n" + t("（如需附日志，请点页面「打开日志文件夹」把日志文件拖进邮件附件）");
    const url = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    openUrl(url).catch(() => onToast(t("打开邮件失败，可手动发到 {email}", { email: CONTACT_EMAIL })));
  };

  const copyDiag = async () => {
    const d = await ensureDiag();
    try {
      await navigator.clipboard.writeText(d);
      onToast(t("已复制脱敏诊断，可贴到邮件/微信"));
    } catch {
      onToast(t("复制失败，请手动选择复制"));
    }
  };

  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      onToast(t("已复制邮箱：{email}", { email: CONTACT_EMAIL }));
    } catch {
      onToast(CONTACT_EMAIL);
    }
  };

  // 复制失败也要把号码**说出来** —— 客户复制不了至少还能照着敲
  const copyWechat = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT_WECHAT);
      onToast(t("微信号已复制：{id}，加我直接说问题", { id: CONTACT_WECHAT }));
    } catch {
      onToast(t("请手动添加微信：{id}", { id: CONTACT_WECHAT }));
    }
  };

  const openLogs = () => {
    invoke("open_log_dir")
      .then(() => onToast(t("已打开日志文件夹")))
      .catch((e) => onToast(t("打开失败：") + String(e)));
  };

  return (
    <div className="space-y-4">
      <dialog
        ref={qrDialog}
        aria-label={t("微信二维码")}
        className="m-auto rounded-card bg-white p-3 shadow-pop backdrop:bg-black/60"
        onClick={e => { if (e.target === e.currentTarget) qrDialog.current?.close(); }}
      >
        <div>
          <img src={wechatQr} alt={t("微信二维码")} className="block w-[320px] max-h-[75vh] object-contain" />
          <div className="mt-2 flex items-center justify-between gap-3 text-[12px] text-neutral-600">
            <span>{t("微信号")} <span className="font-mono">{CONTACT_WECHAT}</span></span>
            <button onClick={() => qrDialog.current?.close()} className="px-2 py-1 hover:text-neutral-900">
              {t("关闭")}
            </button>
          </div>
        </div>
      </dialog>

      <section className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-card border border-white/[0.08] bg-bg-1/70 px-5 py-3 shadow-card">
        <button
          type="button"
          data-testid="support-wechat-qr"
          title={t("点击放大")}
          aria-haspopup="dialog"
          onClick={() => qrDialog.current?.showModal()}
          className="group flex shrink-0 flex-col items-center gap-1.5 rounded-lg cursor-zoom-in"
        >
          {/* 480×649 的微信名片。缩略图只展示中间码和四周白边，点开看原图。 */}
          <span className="relative block size-32 overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-black/5 group-hover:ring-accent">
            <img src={wechatQr} alt={t("微信二维码")}
              className="absolute w-[120%] max-w-none left-1/2 top-1/2 -translate-x-1/2 -translate-y-[53.4%]" />
          </span>
          <span className="text-[11.5px] text-ink-3 group-hover:text-accent">{t("扫码加好友")} · {t("点击放大")}</span>
        </button>
        <div className="min-w-0 space-y-3">
          <h1 className="text-[17px] font-semibold text-ink-0">{t("联系我们")}</h1>
          {([
            [MessageCircle, t("微信号"), CONTACT_WECHAT, t("点此复制微信号"), copyWechat],
            [Mail, t("邮箱"), CONTACT_EMAIL, t("点此复制邮箱"), copyEmail],
          ] as const).map(([Icon, label, value, hint, copy]) => (
            <div key={value} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              <span className="inline-flex w-24 items-center gap-2 whitespace-nowrap text-ink-3"><Icon size={15} />{label}</span>
              <button onClick={copy} title={hint} className="inline-flex items-center gap-2 text-accent hover:underline underline-offset-2">
                {value}<Copy size={13} />
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* 写反馈 */}
      <section className="rounded-card border border-white/[0.08] bg-bg-1/70 px-5 py-4 shadow-card space-y-2.5">
        <div className="flex items-center gap-2">
          <Bug size={14} className="text-accent" />
          <h2 className="text-[14px] font-semibold text-ink-0"><label htmlFor="support-message">{t("报告问题或建议")}</label></h2>
        </div>
        <textarea
          id="support-message"
          value={message}
          disabled={submitting}
          onChange={(e) => {
            setSent(null);
            setSubmitError(null);
            setMessage(e.target.value);
          }}
          onPaste={onPaste}
          rows={3}
          placeholder={t("例如：装 Claude 一直失败 / 作图点了没反应 / 希望能加某个功能…")}
          className="w-full rounded-lg border border-white/[0.10] bg-bg-0 px-3 py-2.5 text-[13px] text-ink-0 placeholder:text-ink-5 outline-none focus:border-accent/50 resize-y"
        />

        <label className="block text-[12px] text-ink-2">
          {t("回复邮箱或微信号（选填，将原样发送给技术支持）")}
          <input
            type="text"
            autoComplete="off"
            maxLength={254}
            value={contact}
            disabled={submitting}
            onChange={(e) => { setSubmitError(null); setContact(e.target.value); }}
            className="mt-1 block w-full rounded-lg border border-white/[0.10] bg-bg-0 px-3 py-2 text-[13px] text-ink-0"
          />
        </label>

        {/* 粘贴进来的截图 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-4">
            <ImagePlus size={12} /> {t("用 {key} 粘贴截图，勾选后才会上传。", { key: isMac() ? "⌘V" : "Ctrl+V" })}
          </span>
          {shots.map((s) => (
            <span
              key={s.path}
              className="group relative inline-flex items-center gap-1.5 rounded-lg border border-white/[0.10] bg-bg-0 pl-1.5 pr-1 py-1"
              title={s.path}
            >
              {s.preview ? (
                <img src={s.preview} alt="" className="w-10 h-10 object-cover rounded" />
              ) : (
                <span className="grid place-items-center w-10 h-10 rounded bg-white/[0.04]">
                  <ImagePlus size={14} className="text-ink-4" />
                </span>
              )}
              <span className="max-w-[140px] truncate text-[11px] text-ink-3">
                {s.path.split(/[\\/]/).pop()}
              </span>
              <button
                onClick={() => removeShot(s.path)}
                title={t("移除")}
                className="grid place-items-center w-5 h-5 rounded text-ink-4 hover:text-ink-0 hover:bg-white/[0.08]"
              >
                <X size={12} />
              </button>
            </span>
          ))}
          {shots.length > 0 && (
            <button
              onClick={openShots}
              className="inline-flex items-center gap-1 text-[11px] text-accent hover:text-accent-600"
            >
              <FolderOpen size={12} /> {t("截图文件夹")}
            </button>
          )}
        </div>

        {uploadable.length < shots.length && (
          <p className="text-[12px] text-ink-2">{t("部分截图仅保存在本机。如需上传，请移除后重新粘贴。")}</p>
        )}
        {uploadable.length > 0 && (
          <label className="flex items-center gap-2 text-[12px] text-ink-2 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={submitting}
              checked={uploadShots}
              onChange={(e) => setUploadShots(e.target.checked)}
              className="w-4 h-4 accent-accent"
            />
            {t("一并上传本次粘贴的截图（图片不会自动打码）")}
          </label>
        )}

        <label className="flex items-center gap-2 text-[12px] text-ink-2 cursor-pointer select-none">
          <input
            type="checkbox"
            disabled={submitting}
            checked={includeDiag}
            onChange={(e) => setIncludeDiag(e.target.checked)}
            className="w-4 h-4 accent-accent"
          />
          {t("附带诊断日志（含工具使用统计、代理和错误信息，建议先预览）")}
          <button
            type="button"
            onClick={() => void ensureDiag(diag != null)}
            className="ml-1 text-[11px] text-accent hover:text-accent-600"
          >
            {loadingDiag ? t("采集中…") : diag == null ? t("预览") : t("刷新")}
          </button>
        </label>

        {diag != null && (
          <pre className="max-h-48 overflow-auto rounded-lg border border-white/[0.08] bg-bg-0 px-3 py-2 text-[10.5px] leading-relaxed text-ink-3 font-mono whitespace-pre-wrap">
            {diag}
          </pre>
        )}

        {/* 操作按钮 */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={submit}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent text-white text-[13px] font-semibold hover:bg-accent-600 disabled:opacity-60"
          >
            {submitting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            {t("一键提交反馈")}
          </button>
          <button
            onClick={sendMail}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg border border-white/[0.10] text-ink-1 text-[13px] font-medium hover:bg-white/[0.04]"
          >
            <Mail size={14} className="text-accent" /> {t("发邮件给作者")}
          </button>
          <button
            onClick={openLogs}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-white/[0.10] text-ink-2 text-[12px] hover:bg-white/[0.04]"
          >
            <FolderOpen size={14} /> {t("打开日志文件夹")}
          </button>
          <button
            onClick={copyDiag}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-white/[0.10] text-ink-2 text-[12px] hover:bg-white/[0.04]"
          >
            <ClipboardCopy size={14} /> {t("复制脱敏诊断")}
          </button>
        </div>
        {submitError && <p role="alert" className="text-[12px] text-warning-700 dark:text-warning-400">{submitError}</p>}
        {sent && (
          <p role="status" className="rounded-lg border border-accent/30 bg-accent/[0.08] px-3 py-2 text-[12px] text-ink-1">
            ✅ {sent}
          </p>
        )}
        <p className="text-[11px] text-ink-4">
          {t("反馈会附带版本、系统和设备标识前缀。请勿填写密码或密钥。邮件需自行检查正文并添加附件。")}
        </p>
        <p className="text-[11px] text-ink-3 select-text">{t("部分故障默认尝试自动上报脱敏日志。启动前设置 UKING_DISABLE_AUTO_REPORT=1 可关闭自动上报，不影响主动反馈。")}</p>
      </section>

      {/* 远程协助不在客户端内置连接实现：说明和命令由网站维护，避免发布包携带运维连接细节。 */}
      <details className="group rounded-card border border-white/[0.08] bg-bg-1/70 px-5 py-3 shadow-card">
          <summary className="flex items-center gap-2 cursor-pointer select-none list-none">
            <MonitorSmartphone size={14} className="text-accent" />
            <h2 className="text-[13px] font-semibold text-ink-0">{t("远程协助（需要时再开）")}</h2>
            <span className="ml-auto text-[11px] text-ink-5 group-open:hidden">{t("展开 ›")}</span>
          </summary>
          <div className="space-y-3 mt-3">
          {/* 两条路各有各的适用场景，别让客户以为是重复功能。 */}
          <p className="text-[11px] text-ink-4 leading-relaxed">
            {t("请先提供脱敏的报错截图。需要进一步排查时，可选择远程命令协助或屏幕协助。")}
          </p>
          <h3 className="text-[12.5px] font-semibold text-ink-1">{t("① 临时授权远程执行命令")}</h3>
          <p className="text-[12px] text-ink-2 leading-relaxed">
            {t("运行网页脚本会下载协助程序，允许远端在你的电脑上执行命令和读取文件。请先核实支持人员身份，确认操作范围后再决定是否开启。")}
          </p>
          <button
            onClick={() => void openOfficialPage(`https://www.u-claw.org.cn/agent.html?lang=${lang}`, onToast)}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg border border-accent/40 text-accent text-[13px] font-medium hover:bg-accent/[0.10]"
          >
            <ExternalLink size={14} /> {t("打开远程协助说明")}
          </button>

          {/* ② 屏幕协助 —— UU远程（网易官方）。这里只做「帮你把它装上」，连接走它自己的界面。
              为什么值得内置：客户自己找官网 → 挑平台 → 在一堆「高速下载器」里挑真包，
              这一段掉队率很高，而正需要远程协助的客户恰恰是最不会走这段的人。 */}
          <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
            <div className="flex items-center gap-2">
              <ScreenShare size={14} className="text-accent" />
              <h3 className="text-[12.5px] font-semibold text-ink-1">{t("② 让作者看到你的屏幕（UU远程）")}</h3>
              {uu?.installed && (
                <span className="text-[10.5px] text-success-400 border border-success-500/30 bg-success-500/[0.10] rounded px-1.5 py-0.5">
                  {t("已安装")}
                </span>
              )}
            </div>
            <p className="text-[12px] text-ink-2 leading-relaxed">
              {t("界面点不动、弹窗看不懂、装到一半卡住 —— 这类问题命令查不出来，得让作者直接看你的屏幕。用网易官方的 UU远程，我们帮你下好装上。")}
            </p>
            {/* 没有绿色版是硬事实，写在最显眼处。用户问过「有没有点开就能用的绿色版」——
                答案是没有，与其让他装完才发现，不如现在就说清楚要装 86MB。 */}
            {uu?.portable_available === false && !uu?.installed && (
              <p className="text-[11px] text-ink-4 leading-relaxed">
                {t("· 官方没有免安装的绿色版，只有安装包（约 86 MB），所以需要装一次。")}
              </p>
            )}
            <p className="text-[11px] text-ink-4 leading-relaxed">
              {t("· 装完打开 UU远程 →「远程协助」，把上面的 ID 和验证码发给作者就能连。你随时可以在它界面里断开。")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {uu?.can_auto_install && !uu.installed && (
                <button
                  onClick={installUu}
                  disabled={uuBusy}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg border border-accent/40 text-accent text-[13px] font-medium hover:bg-accent/[0.10] disabled:opacity-60"
                >
                  {uuBusy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                  {uuBusy ? t("正在下载安装…") : t("帮我下载安装（约 86 MB）")}
                </button>
              )}
              <button
                onClick={openUuPage}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-white/[0.10] text-ink-2 text-[12px] hover:bg-white/[0.04]"
              >
                <ExternalLink size={14} /> {t("打开官网下载页")}
              </button>
            </div>
            {uuLog && <p className="text-[11.5px] text-ink-3">{uuLog}</p>}
          </div>
          </div>
        </details>
    </div>
  );
}
