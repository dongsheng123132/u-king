// 只决定展示位置。是否在售仍由共享目录决定，不改变默认模型或计费分组。
export const DEEPSEEK_FLASH = "deepseek-flash";
export const ASTRA = "gpt-6.3-astra";
export const NEON = "gemini-4-neon";
export const isFeatured = (id: string) => id === ASTRA || id === NEON;
