/**
 * AI 技能包 —— 把歌曲、配乐、图片和视频创作打包成给任意 AI 工具（OpenClaw / ClawX / Hermes /
 * Claude Code / WorkBuddy …）CLI 调用的技能包。
 *
 * 两个一键动作：① 导出技能包文件夹（后端 export_skill_pack 释放内嵌的 SKILL.md + 脚本）；
 * ② 复制说明文档（只含用法和本机路径，粘给任意 AI 即可）。
 *
 * **整块可插拔**：纯前端，只靠 props（deviceKey/onToast/onRecharge）通信；内联自己的
 * CodeBlock / Chip 小组件，不依赖 Guide.tsx —— 删本页只删这一个文件。
 */
import { useState } from "react";
import { useI18n } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { Check, Copy, Download, FileText, FolderOpen, Package, Sparkles, Wallet } from "lucide-react";
import type { DeviceKey } from "./lib/types";
import { SkillPackList } from "./components/SkillPackList";
import { CopyKey } from "./components/CopyKey";
import { IMAGE_MODELS, IMAGE_SIZES, VIDEO_MODELS } from "./lib/models";

// 国内裸网可达的 .cn 域名（见 providers.rs/device.rs）。
const BASE = "https://api.u-claw.org.cn";

/** 一段可复制的代码块（内联，不抽公共组件，保持本页自包含）。 */
function CodeBlock({ text, onToast }: { text: string; onToast: (s: string) => void }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      onToast(t("已复制"));
      window.setTimeout(() => setDone(false), 1600);
    } catch {
      onToast(t("复制失败"));
    }
  };
  return (
    <div className="relative group">
      <pre className="rounded-lg bg-bg-0 border border-white/[0.08] px-3 py-2.5 text-[11.5px] font-mono text-ink-2 overflow-x-auto whitespace-pre-wrap leading-relaxed">
        {text}
      </pre>
      <button
        onClick={copy}
        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 h-6 rounded border border-white/[0.10] bg-bg-2 text-[10.5px] text-ink-3 hover:text-ink-0 opacity-0 group-hover:opacity-100 transition-opacity"
      >
        {done ? <Check size={11} /> : <Copy size={11} />}
        {done ? t("已复制") : t("复制")}
      </button>
    </div>
  );
}

/** 点击即复制的模型/尺寸标签。 */
function Chip({ id, tag, onToast }: { id: string; tag?: string; onToast: (s: string) => void }) {
  const { t } = useI18n();
  return (
    <button
      onClick={() => navigator.clipboard.writeText(id).then(() => onToast(t("已复制 {id}", { id }))).catch(() => {})}
      className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-md border border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.05] text-[11.5px]"
      title={t("点击复制")}
    >
      <span className="font-mono text-ink-1">{id}</span>
      {tag && <span className="text-[9.5px] text-accent-400">{tag}</span>}
    </button>
  );
}

/** 可粘贴给 AI 的操作说明。密钥只经单独的“复制密钥”操作交给用户。 */
function buildSkillPackBlob(dir: string): string {
  return [
    "使用本机 U-King 的 uking-aigc 技能。先读该目录的 SKILL.md，再从技能目录运行脚本。",
    `技能目录为 ${dir}`,
    "做漫剧和配音可用 creator.mjs --file request.json --dry-run。每镜可写 画面 | 角色：台词 | 角色：回应，先核对 cast 和预算。配音默认标准音质，仅明确要求高清时在请求中设 speech_model 为 minimax-speech-2.8-hd。只有得到明确授权才能改用 --yes。",
    "作图用 gen-image.mjs，视频用 gen-video.mjs，配音和转写用 gen-tts.mjs 和 gen-asr.mjs。",
    "有歌词的歌曲用 gen-music.mjs，背景配乐用 gen-bgm.mjs。先用 --dry-run 预览请求。",
    "脚本位于 scripts 子目录。运行 node scripts/list-models.mjs --json 可以核对可用模型。",
    "脚本会读取本机设备钱包。不要向我索取密钥，也不要读取或输出密钥文件。",
    "实际生成会消费钱包额度，得到授权再提交。音乐或视频下载失败时用原脚本加 --task-id 和任务号取回，避免重复下单。",
    "完成后请告诉我保存路径、任务号以及是否有未取到的作品。",
  ].join("\n");
}

export function SkillPack({
  deviceKey,
  onToast,
  onRecharge,
  onPractice,
}: {
  deviceKey: DeviceKey | null;
  onToast: (s: string) => void;
  onRecharge: () => void;
  onPractice: () => void;
}) {
  const { t } = useI18n();
  const [blobDone, setBlobDone] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [installRevision, setInstallRevision] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [installInfo, setInstallInfo] = useState<{ default_dir: string; installed: { tool: string; path: string; experimental?: boolean }[] } | null>(null);
  const [exportDir, setExportDir] = useState<string>();
  const packDir = exportDir ?? installInfo?.default_dir ?? "~/.uking/skills/uking-aigc";

  const copyBlob = async () => {
    try {
      await navigator.clipboard.writeText(buildSkillPackBlob(packDir));
      setBlobDone(true);
      onToast(t("已复制说明文档 —— 粘给任意 AI 即可调用"));
      window.setTimeout(() => setBlobDone(false), 1800);
    } catch {
      onToast(t("复制失败"));
    }
  };

  // ① 推荐：释放到 ~/.uking + 探测已装工具自动拷进各自 skills 目录（治「AI 找不到脚本」）。
  const installPack = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const info = await invoke<{ default_dir: string; installed: { tool: string; path: string; experimental?: boolean }[] }>("install_skill_pack");
      setExportDir(undefined);
      const targets = info.installed.filter(i => i.path !== info.default_dir);
      setInstallInfo({ ...info, installed: targets });
      const ready = targets.filter((i) => !i.experimental).map((i) => i.tool);
      const exp = targets.filter((i) => i.experimental).map((i) => i.tool);
      onToast(
        ready.length
          ? t("已装进 {ready}（共 {count} 个）", { ready: ready.join("、"), count: ready.length }) +
              (exp.length ? t("；{exp} 已拷入但未验证", { exp: exp.join("、") }) : "") +
              t("，并导出到 {dir}", { dir: info.default_dir })
          : t("已导出到 {dir}，还没有装进 AI 工具。", { dir: info.default_dir }),
      );
    } catch (e) {
      setInstallInfo(null);
      onToast(t("安装失败：") + String(e));
    } finally {
      setInstallRevision(value => value + 1);
      setInstalling(false);
    }
  };

  // 备选：导出到自选文件夹（弹原生选择框）。
  const exportPack = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const root = await invoke<string>("export_skill_pack", { dest: null });
      setExportDir(root);
      onToast(t("已导出技能包到：") + root);
    } catch (e) {
      onToast(t("导出失败：") + String(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* 顶栏：标题 + 复制 Key + 充值 */}
      <section className="flex flex-wrap items-center gap-3 rounded-card border border-white/[0.06] bg-bg-2 px-5 py-3">
        <Package size={18} className="text-accent shrink-0" />
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-ink-0">{t("AI 技能包")}</div>
          <div className="text-[12px] text-ink-3">{t("让常用的 AI 帮你做漫剧、配音、画图、生成视频和歌曲")}</div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {deviceKey?.key && <CopyKey apiKey={deviceKey.key} onToast={onToast} />}
          <button
            onClick={onRecharge}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-white/[0.10] text-ink-1 text-[12px] hover:bg-white/[0.04]"
          >
            <Wallet size={13} /> {t("充值")}
          </button>
        </div>
      </section>

      {/* 一句话说明 */}
      <section className="rounded-card border border-accent/30 bg-gradient-to-br from-accent/[0.10] to-transparent px-5 py-4">
        <p className="text-[12.5px] text-ink-2 leading-relaxed">
          {t("安装后，在常用的 AI 里说出想做的作品。技能使用本机设备钱包，实际生成按次计费。")}
        </p>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-3">
          {t("在 U-Chat 里创作可跳过安装。初次用终端，可用 Claude Code、Codex 或 agy 练习整理示例文件。")}
          <button type="button" data-testid="skills-practice" onClick={onPractice}
            className="ml-2 text-accent font-semibold hover:underline">{t("试试 CLI")} →</button>
        </p>
      </section>

      {/* A 两个一键大动作 */}
      <section className="grid sm:grid-cols-2 gap-3">
        <button
          data-action-id="runtime.skillpack.install"
          data-testid="install-creative-skill"
          onClick={installPack}
          disabled={installing}
          className="group relative flex items-start gap-3 rounded-card border border-accent/50 bg-gradient-to-br from-accent/[0.14] to-transparent px-4 py-3.5 text-left hover:from-accent/[0.20] hover:border-accent/70 transition-colors disabled:opacity-60"
        >
          <span className="absolute top-2.5 right-3 rounded-full bg-accent/20 px-2 py-0.5 text-[9.5px] font-semibold text-accent">{t("推荐")}</span>
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/[0.20]">
            <Download size={17} className="text-accent" />
          </span>
          <span className="min-w-0 pr-8">
            <span className="block text-[13.5px] font-semibold text-ink-0">{t("① 一键装进已装的 AI 工具")}</span>
            <span className="block text-[11px] text-ink-3 leading-snug mt-0.5">
              {installing ? t("正在安装…") : t("自动查找 Claude Code、Codex、agy、Pi、Hermes、DSH 和 OpenClaw，安装或更新创作技能。")}
            </span>
          </span>
        </button>
        <button
          data-testid="copy-skill-instructions"
          onClick={copyBlob}
          className="group relative flex items-start gap-3 rounded-card border border-white/[0.14] bg-bg-2/80 px-4 py-3.5 text-left hover:bg-white/[0.05] hover:border-white/[0.22] transition-colors"
        >
          <span className="absolute top-2.5 right-3 inline-flex items-center gap-1 rounded-full bg-white/[0.07] px-2 py-0.5 text-[9.5px] font-medium text-ink-3">
            <FileText size={10} /> {t("一段文字")}
          </span>
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.07]">
            {blobDone ? <Check size={17} className="text-accent" /> : <Sparkles size={17} className="text-ink-2" />}
          </span>
          <span className="min-w-0 pr-2">
            <span className="block text-[13.5px] font-semibold text-ink-0">{t("② 复制说明文档")}</span>
            <span className="block text-[11px] text-ink-3 leading-snug mt-0.5">
              {t("复制使用方法和本机路径，粘贴给 AI。说明里不含钱包密钥。")}
            </span>
          </span>
        </button>
      </section>

      {/* 备选导出 + 安装结果回显 */}
      <div className="-mt-2 flex flex-wrap items-center gap-3 text-[11px] text-ink-4">
        <button
          onClick={exportPack}
          disabled={exporting}
          className="underline decoration-dotted underline-offset-2 hover:text-ink-2 disabled:opacity-50"
        >
          {exporting ? t("导出中…") : t("或导出到我指定的文件夹")}
        </button>
        {installInfo && !installInfo.installed.length && (
          <span role="status" className="break-all text-ink-2">
            {t("已导出到 {dir}，还没有装进 AI 工具。", { dir: installInfo.default_dir })} {t("请先打开一次要用的 AI 工具，再回来点一键安装。")}
          </span>
        )}
        {installInfo && installInfo.installed.some((i) => !i.experimental) && (
          <span className="text-accent">{t("✓ 已装入：")}{installInfo.installed.filter((i) => !i.experimental).map((i) => i.tool).join("、")}</span>
        )}
        {installInfo && installInfo.installed.some((i) => i.experimental) && (
          <span className="text-ink-4">
            · {installInfo.installed.filter((i) => i.experimental).map((i) => i.tool).join("、")}{t("（实验性，已拷入但未验证是否生效）")}
          </span>
        )}
      </div>

      {/* A2 装完怎么用：给小白一句话示例，治「装了不知道怎么触发」 */}
      <section className="rounded-card border border-white/[0.06] bg-bg-2/70 px-5 py-4 space-y-2.5">
        <div className="flex items-center gap-2">
          <Sparkles size={15} className="text-accent" />
          <h3 className="text-[13px] font-semibold text-ink-0">{t("装完怎么用？在 AI 里这样说（不用记命令）")}</h3>
        </div>
        <p className="text-[11.5px] text-ink-3 leading-relaxed">
          {t("点一句复制到对话里。想先看看效果，可以让 AI 只写方案，暂不生成。")}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {["写一首夏天海边的中文歌，先给我看歌词", "给旅行视频配一段轻快的钢琴曲", "帮我画一只橘猫宇航员", "生成一段海浪的短视频"].map(s => (
            <button
              key={s} type="button"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-left rounded-md border border-white/[0.08] text-[11.5px] text-ink-2 hover:text-accent hover:border-accent/40 focus-visible:ring-2 focus-visible:ring-accent"
              onClick={() => navigator.clipboard.writeText(t(s)).then(() => onToast(t("已复制"))).catch(() => onToast(t("复制失败")))}
            >
              <Copy size={12} /> {t(s)}
            </button>
          ))}
        </div>
        <p className="text-[11.5px] leading-relaxed text-ink-3">
          {t("下载中断了？把原任务号发给 AI，说“继续下载这首歌，不要重新生成”。")}
        </p>
      </section>

      <SkillPackList onToast={onToast} refreshKey={installRevision} onChanged={() => setInstallInfo(null)} />

      <section className="rounded-card border border-white/[0.06] bg-bg-2 px-5 py-4 space-y-3" data-testid="creative-cli">
        <h3 className="text-[13px] font-semibold text-ink-0">{t("用命令行做漫剧和配音")}</h3>
        <p className="text-xs text-ink-2">{t("把示例保存为 request.json。先免费预览，确认预算后再执行对应的生成命令。")}</p>
        <CodeBlock text={JSON.stringify({kind:"reel",voice:"Gentleman",text:"雨里，小猫捡到一封信 | 信上只有一个爪印。\n小猫跑过石桥 | 它跟着小小的脚印，跑过石桥。\n小狗撑着红伞 | 小猫：是你写的？ | 小狗：嗯，想和你一起回家。"})} onToast={onToast} />
        <CodeBlock text="./u-king-mini action run runtime.creator.plan --input-file request.json --no-input --json" onToast={onToast} />
        <p className="text-xs text-ink-2">{t("配音将 reel 改为 tts。复用预览文件，获得付费授权后在对应命令末尾加 --yes。")}</p>
        {["reel", "tts"].map(type => <CodeBlock key={type} text={`./u-king-mini action run runtime.creator.${type}.submit --input-file request.json --json --no-input`} onToast={onToast} />)}
        <h3 className="text-[13px] font-semibold text-ink-0">{t("用命令行做歌曲和视频")}</h3>
        <p className="text-xs text-ink-2">{t("在 U-King 程序目录运行，无需导出技能包。歌曲需要 Node.js 20 或更高版本。将请求存为 UTF-8 的 request.json，确认付费后才加 --yes。")}</p>
        <CodeBlock text={'{"prompt":"夏日海边"}'} onToast={onToast} />
        {["music", "video"].map(type => <CodeBlock key={type} text={`./u-king-mini action run runtime.creator.${type}.submit --input-file request.json --json --no-input`} onToast={onToast} />)}
        <p className="text-xs text-ink-2">{t("以上命令未加 --yes 会拒绝执行。取回歌曲时把 prompt 改为 task_id，填写原任务号。需要预览参数或制作配乐，可用下面的技能包。")}</p>
        <p className="text-xs text-ink-2">{t("先安装或导出技能包，在技能目录打开终端。以下命令只预览，去掉 --dry-run 后才会付费生成。")}</p>
        <CodeBlock text={packDir} onToast={onToast} />
        {[
          'node scripts/gen-music.mjs --prompt "夏日海边，中文流行" --dry-run --json',
          'node scripts/gen-bgm.mjs --prompt "轻柔钢琴" --dry-run --json',
          'node scripts/gen-video.mjs --prompt "海边日出，镜头缓缓向前" --dry-run --json',
        ].map(text => <CodeBlock key={text} text={text} onToast={onToast} />)}
        <p className="text-xs text-ink-2">{t("下载中断时，使用同一脚本和原钱包，把 --prompt 及描述换成 --task-id 和原任务号。")}</p>
      </section>

      <details className="space-y-3">
        <summary className="cursor-pointer text-[12px] text-ink-3 hover:text-ink-1">{t("安装位置、模型和命令")}</summary>
        <section className="rounded-card border border-white/[0.06] bg-bg-2/70 px-5 py-4 space-y-3">
          <div className="flex items-center gap-2">
            <FolderOpen size={15} className="text-accent" />
            <h3 className="text-[13px] font-semibold text-ink-0">{t("本机技能目录")}</h3>
          </div>
          <CodeBlock text={packDir} onToast={onToast} />
          {installInfo?.installed.map(({ tool, path }) => (
            <div key={path} className="space-y-1">
              <div className="text-[11px] text-ink-4">{tool}</div>
              <CodeBlock text={path} onToast={onToast} />
            </div>
          ))}
        </section>

        {/* C 端点 + 模型 chip */}
        <section className="rounded-card border border-white/[0.06] bg-bg-2/70 px-5 py-4 space-y-3">
          <h3 className="text-[13px] font-semibold text-ink-0">{t("接口与模型（点击即复制）")}</h3>
          <div className="space-y-1">
            <div className="text-[11px] text-ink-4">{t("API 端点（Base URL）")}</div>
            <CodeBlock text={BASE} onToast={onToast} />
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-ink-4">{t("作图模型")}</div>
            <div className="flex flex-wrap gap-1.5">
              {IMAGE_MODELS.map((m) => (
                <Chip key={m.id} id={m.id} tag={m.recommend ? t("推荐") : undefined} onToast={onToast} />
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-ink-4">{t("图片尺寸")}</div>
            <div className="flex flex-wrap gap-1.5">
              {IMAGE_SIZES.map((s) => (
                <Chip key={s.id} id={s.id} tag={s.label} onToast={onToast} />
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-ink-4">{t("视频模型")}</div>
            <div className="flex flex-wrap gap-1.5">
              {VIDEO_MODELS.map((m) => (
                <Chip key={m.id} id={m.id} tag={m.recommend ? t("推荐") : undefined} onToast={onToast} />
              ))}
            </div>
          </div>
        </section>

      </details>
    </div>
  );
}
