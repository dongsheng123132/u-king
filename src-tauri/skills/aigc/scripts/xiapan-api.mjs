// Stable, safe errors shared by command-line and plugin transports.
export function apiError(json, status) {
  const error = json?.error;
  const note = [error?.code, error?.type, error?.message, typeof error === "string" ? error : "", json?.code, json?.message].join(" ");
  let message = status ? `云端响应异常（HTTP ${status}）` : "云端暂未返回有效结果";
  let permanent = [400, 401, 402, 403, 404, 409, 422].includes(status);
  if (status === 403 || /permission[_ -]denied|no access to model|无权限|未开通/i.test(note)) {
    message = "当前密钥没有该模型的使用权限，请核对模型名称和已开通的权限。";
    permanent = true;
  } else if (status === 401 || /invalid[_ -]?(token|api[_ -]?key)|unauthorized/i.test(note)) {
    message = "钱包验证未通过，请核对当前密钥和钱包状态。";
    permanent = true;
  } else if (status === 402 || /余额不足|insufficient_quota/i.test(note)) {
    message = "请先核对当前钱包的可用余额。";
    permanent = true;
  } else if (/bad_request|invalid[_ -]?(parameter|request)|unsupported_model|参数错误/i.test(note)) {
    message = "请检查生成参数和模型名称。";
    permanent = true;
  } else if (/no_provider|upstream_error|task_lookup_failed|无可用渠道/.test(note)) {
    message = "云端暂时无法处理，请保留原任务稍后重试。";
  }
  return Object.assign(new Error(message), { permanent, httpStatus: status });
}

// Preserve the signed path and query. The old host can serve its HTML entry page here.
export function mediaURL(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol !== "https:" || url.username || url.password) throw new Error("媒体地址无效。");
  if (url.origin === "https://api.u-claw.org" &&
      (url.pathname.startsWith("/media/x/") || url.pathname.startsWith("/v1/"))) {
    url.hostname = "api.u-claw.org.cn";
  }
  return url;
}

const BASE_PRICE_CNY = { "doubao-seedance-2-0-mini-260615": 2.9, "doubao-seedance-2-0-fast-260128": 4.9, "doubao-seedance-2-0-260128": 6.9 };
export function estimateCost(model, durationSec, resolution) {
  const base = BASE_PRICE_CNY[model];
  if (!base) return null;
  const durMult = Math.max(1, durationSec / 5);
  // 480p 基准，720p 按 1.5 倍估算。
  const resMult = resolution === "720p" ? 1.5 : 1;
  return Math.round(base * durMult * resMult * 100) / 100;
}

// Integer units of 0.00001 CNY. Only these two tiers are offered in the studio.
export const DEFAULT_SPEECH = "minimax-speech-2.8-turbo";
export const SPEECH_RATES = Object.freeze({ [DEFAULT_SPEECH]: 20, "minimax-speech-2.8-hd": 35 });

// Keep the legacy names and the exact case and internal spaces required by TokenHub.
export const VOICE_ALIASES = Object.freeze({
  Cherry: "female-tianmei",
  Marcus: "male-qn-qingse",
  Gentleman: "Chinese (Mandarin)_Gentleman",
  LittleGirl: "lovely_girl",
});

export function speechVoice(name) {
  if (typeof name !== "string") return null;
  if (Object.hasOwn(VOICE_ALIASES, name)) return VOICE_ALIASES[name];
  return Object.values(VOICE_ALIASES).includes(name) ? name : null;
}

export function billableChars(text) {
  let count = 0;
  for (const ch of text) count += /\p{Script=Han}/u.test(ch) ? 2 : 1;
  return count;
}
