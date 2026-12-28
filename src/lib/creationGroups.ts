import { Clapperboard, Image as ImageIcon, Mic, Music2, PanelsTopLeft, QrCode, Terminal } from "lucide-react";

// 首页提供按用途分组的快捷入口。创作页直接列出工具，保留历史子页 ID。
export const creationTools = [
  { id: "draw", label: "AI 作图", icon: ImageIcon, home: "做图片" },
  { id: "video", label: "视频片段", icon: Clapperboard },
  { id: "reel", label: "AI 漫剧", icon: PanelsTopLeft, home: "做视频" },
  { id: "tts", label: "AI 配音", icon: Mic, home: "做声音" },
  { id: "music", label: "AI 歌曲", icon: Music2 },
  { id: "qrmerge", label: "AI 海报二维码", icon: QrCode, more: true },
  { id: "skillpack", label: "CLI 与技能", icon: Terminal, more: true },
] as const;

export type SubTab = (typeof creationTools)[number]["id"];
