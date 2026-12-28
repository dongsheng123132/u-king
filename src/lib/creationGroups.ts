import { Clapperboard, Mic, Music2, PanelsTopLeft } from "lucide-react";

// 本机只保留作图和原有导引。其余入口指向同一个 U-Chat，技能名称跨会话稳定。
export type SubTab = "draw" | "qrmerge" | "skillpack";
export const creationSkills = {
  music: { title: "做歌曲", icon: Music2, hint: "想唱给谁听？告诉我主题和喜欢的曲风。", example: "给周六的市集写一首轻快的中文民谣，木吉他伴奏。" },
  reel: { title: "做短剧", icon: PanelsTopLeft, hint: "说个故事，先写分镜，再做成配音漫画短剧。", example: "小猫捡到一封没有署名的信，写三个镜头，结尾留个悬念。" },
  video: { title: "做视频", icon: Clapperboard, hint: "描述一个画面，我来设计镜头和动作。", example: "清晨的小镇刚下过雨，镜头从屋檐的水滴拉远到整条街。" },
  tts: { title: "做配音", icon: Mic, hint: "贴入要朗读的文字，或告诉我想说什么。", example: "给市集写一段十秒钟的开场白，语气自然，像和朋友打招呼。" },
} as const;
export type CreationSkill = keyof typeof creationSkills;
export const skillIds = Object.keys(creationSkills) as CreationSkill[];
