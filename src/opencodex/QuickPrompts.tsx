/** 常用任务只填入当前对话，保留用户选择的工具和未发送的草稿。 */
import {
  Bug, Code2, Film, FileCode, FileSearch, FileText, Languages, LayoutTemplate,
  Image as ImageIcon, PenLine, Presentation, Save, ScrollText, Smile, Sparkles,
  Table, Terminal, Wand2, ListChecks, UserRound,
  Download, Wrench, Stethoscope, RefreshCw, HardDriveDownload,
} from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/cn";
import { useViewport } from "../lib/useViewport";

type Quick = { label: string; desc?: string; template: string; icon: typeof FileText };

const SCENES: { scene: string; items: Quick[]; externalOnly?: boolean }[] = [
  {
    scene: "日常办公",
    items: [
      {
        label: "搭我的工作台",
        template: "帮我搭一个我自己的工作台。先只读盘点一下这个文件夹再问我几句，别急着建目录：",
        icon: LayoutTemplate,
      },
      { label: "写周报", template: "帮我写这周的周报，我的工作是：", icon: FileText },
      { label: "总结会议", template: "把这段会议记录总结成要点：", icon: ListChecks },
      { label: "做表格", template: "帮我做一个表格，统计这些数据：", icon: Table },
      { label: "做幻灯片", template: "把这份内容做成幻灯片：", icon: Presentation },
      { label: "改简历", template: "帮我改一下这份简历，我想：", icon: UserRound },
      { label: "写公众号", template: "帮我写一篇公众号文章，主题是：", icon: PenLine },
      { label: "翻译文档", template: "把这份文档翻译成中文：", icon: Languages },
    ],
  },
  {
    scene: "代码开发",
    items: [
      { label: "写代码", template: "帮我写一段代码，功能是：", icon: Code2 },
      { label: "改代码", template: "帮我改一下这段代码，问题在于：", icon: FileCode },
      { label: "找问题", template: "这段代码跑不通，帮我找找原因：", icon: Bug },
      { label: "跑命令", template: "帮我在终端里运行这个命令：", icon: Terminal },
      { label: "读文件", template: "帮我看看这个文件的内容：", icon: FileSearch },
      { label: "存文件", template: "把这串内容存成一个文件：", icon: Save },
      { label: "写脚本", template: "帮我写个小脚本，用来：", icon: ScrollText },
    ],
  },
  {
    scene: "设计创意",
    externalOnly: true,
    items: [
      { label: "画张图", template: "帮我画一张图，内容是：", icon: ImageIcon },
      { label: "改图片", template: "帮我改一下这张图片，我想：", icon: Wand2 },
      { label: "做海报", template: "帮我做一张活动海报，主题是：", icon: LayoutTemplate },
      { label: "做视频", template: "帮我做一个视频，内容是关于：", icon: Film },
      { label: "找配图", template: "帮我配一张插图，风格要：", icon: Sparkles },
      { label: "做封面", template: "帮我设计一个封面，标题是：", icon: ImageIcon },
      { label: "做头像", template: "帮我画一个头像，我想要：", icon: Smile },
    ],
  },
  {
    // 每一条都对应 `uking_action` 里真实存在的动作（体检/安装/修复），不是随口一句客服话术：
    // 装 → runtime.aitool.install，排查 → runtime.tool.inspect + runtime.optimizer.apply，
    // 体检 → runtime.diagnostics.collect，环境补件 → runtime.env.install_tools，
    // 卸载重装 → runtime.aitool.uninstall + runtime.aitool.install。都以「：」收尾，
    // 具体哪个工具/什么现象仍由用户自己写完，不替他编。
    scene: "安装与修复",
    items: [
      { label: "装 AI 工具", template: "帮我安装这个 AI 工具：", icon: Download },
      { label: "排查打不开", template: "这个 AI 工具打不开了，帮我排查：", icon: Wrench },
      { label: "环境体检", template: "给我的电脑做个 AI 环境体检：", icon: Stethoscope },
      { label: "补齐环境", template: "帮我检查一下电脑上缺不缺 Node / Git 这些运行环境，缺的话装上：", icon: HardDriveDownload },
      { label: "卸载重装", template: "帮我把这个 AI 工具卸载再重新装一遍：", icon: RefreshCw },
    ],
  },
];

const PICKED: Quick[] = [
  { label: "装 AI 工具", desc: "一句话自动检测并装好", template: "帮我安装这个 AI 工具：", icon: Download },
  { label: "写周报", desc: "梳理要点、润色成稿", template: "帮我写这周的周报，我的工作是：", icon: FileText },
  { label: "做幻灯片", desc: "直接产出可打开的文件", template: "把这份内容做成幻灯片：", icon: Presentation },
];

const LITE_PROMPTS: Quick[] = [
  { label: "写 Word 纪要", desc: "整理要点和待办", template: "把下面的记录整理成 Word 会议纪要，列出结论和待办事项，保存为 .docx 文件。\n", icon: FileText },
  { label: "做 Excel 表格", desc: "按列整理并保存", template: "把下面的数据整理成带表头的 Excel 表格，保留编号和数值，保存为 .xlsx 文件。\n", icon: Table },
  { label: "检查 AI 工具", desc: "查安装和启动状态", template: "帮我检查这台电脑上的 AI 工具，列出哪些能直接打开、哪些需要安装或修复。先只检查。", icon: Stethoscope },
];

function menuItems(lite: boolean) {
  const tools = SCENES.filter(s => !lite || !s.externalOnly).flatMap(s =>
    s.items.map(({ label, template }) => ({ scene: s.scene, label, template })),
  );
  if (!lite) return tools;
  return [...LITE_PROMPTS.map(({ label, template }) => ({ scene: "日常办公", label, template })), ...tools];
}

export const ALL_QUICK = menuItems(false);
export const LITE_QUICK = menuItems(true);

export function QuickPrompts({ onPick, className, lite = false }: {
  lite?: boolean;
  onPick: (template: string) => void;
  className?: string;
}) {
  const { t } = useI18n();
  // 矮屏（见 lib/useViewport.ts）：这三个卡片在 1366×768 上收成紧凑胶囊。
  const { short } = useViewport();
  const picked = lite ? LITE_PROMPTS : PICKED;

  if (short) {
    return (
      <div className={cn("space-y-1", className)}>
        <div className="flex items-center gap-1.5 flex-wrap">
          {picked.map(({ label, template, icon: Icon }) => (
            <button
              key={label}
              onClick={() => onPick(t(template))}
              title={t(template)}
              className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full bg-bg-2 border border-white/[0.08] shadow-card text-[11.5px] text-ink-2 hover:border-accent/40 hover:text-ink-0 transition-colors"
            >
              <Icon size={12} className="text-accent" /> {t(label)}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={cn("grid grid-cols-1 sm:grid-cols-3 gap-2", className)}>
      {picked.map(({ label, desc, template, icon: Icon }) => (
        <button
          key={label}
          onClick={() => onPick(t(template))}
          title={t(template)}
          className="group flex items-start gap-2.5 p-2.5 rounded-xl bg-bg-2/90 border border-white/[0.08] text-left shadow-card hover:border-accent/40 hover:bg-bg-2 transition-all"
        >
          <span className="shrink-0 grid place-items-center w-7 h-7 rounded-lg bg-accent/[0.10] text-accent group-hover:bg-accent/[0.16] transition-colors">
            <Icon size={14} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[12px] font-semibold text-ink-1 group-hover:text-ink-0 truncate">
              {t(label)}
            </span>
            {desc && (
              <span className="block text-[11px] text-ink-3 truncate mt-0.5">
                {t(desc)}
              </span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
