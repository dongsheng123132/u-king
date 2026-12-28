import { Clapperboard, Image as ImageIcon, Mic } from "lucide-react";

// 首页和创作页共享入口，第一项就是该组的默认落点。
export const creationGroups = [
  { id: "image", label: "做图片", icon: ImageIcon, tabs: [["draw", "AI 作图"], ["qrmerge", "AI 海报二维码"]] },
  { id: "video", label: "做视频", icon: Clapperboard, tabs: [["reel", "AI 漫剧"], ["video", "视频片段"]] },
  { id: "sound", label: "做声音", icon: Mic, tabs: [["tts", "AI 配音"], ["music", "AI 歌曲"]] },
] as const;

export type SubTab = (typeof creationGroups)[number]["tabs"][number][0] | "skillpack";
