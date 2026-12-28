// A script carries the AI's optional voice directions. Pasted scripts use the
// same allocation locally, without a separate model request or a casting form.
import { VOICE_ALIASES, speechVoice } from "./xiapan-api.mjs";

export const NARRATOR = "旁白";
const cues = new Map([
  ["童声","LittleGirl"], ["灵动童声","LittleGirl"], ["男声","Marcus"], ["清朗男声","Marcus"],
  ["女声","Cherry"], ["甜美女声","Cherry"], ["温润男声","Gentleman"],
]);
const voices = Object.keys(VOICE_ALIASES);

function preference(name) {
  if (/爸|爷|伯|叔|长老|老者|grandpa|father|dad/i.test(name)) return "Gentleman";
  if (/小猫|小兔|幼|宝宝|小朋友|小孩|孩童|童童|kitten|child|bunny/i.test(name)) return "LittleGirl";
  if (/妈|奶奶|婆婆|姐|妹|女孩|女士|阿姨|女儿|mother|mom|sister|grandma/i.test(name)) return "Cherry";
  if (/小狗|哥哥|弟弟|男孩|男生|先生|少年|puppy|brother|boy/i.test(name)) return "Marcus";
}

// Lock explicit choices first, then preferences, then otherwise unmarked roles.
// Prefer unused voices before sharing one, with stable first-appearance order.
export function castVoices(roles) {
  const count = new Map(voices.map(v => [v, 0]));
  const assigned = new Map();
  function claim(name, choice) {
    const id = speechVoice(choice);
    const key = voices.find(v => VOICE_ALIASES[v] === id);
    if (!key) invalid("角色音色无效。");
    count.set(key, count.get(key) + 1);
    assigned.set(name, choice);
  }
  for (const [name, role] of roles) if (role.voice) claim(name, role.voice);
  const pending = [...roles].filter(([name]) => !assigned.has(name))
    .sort(([,a], [,b]) => Number(!!b.hint) - Number(!!a.hint))
    .map(([name, role]) => [name, role.hint || preference(name)]);
  for (const [name, pref] of pending) if (pref && !count.get(pref)) claim(name, pref);
  for (const [name, pref] of pending) {
    if (assigned.has(name)) continue;
    const least = Math.min(...count.values());
    const next = voices.find(v => count.get(v) === least && (v !== "LittleGirl" || pref === v));
    claim(name, pref && count.get(pref) === least ? pref : next || "LittleGirl");
  }
  return [...roles.keys()].map(name => ({ name, voice: assigned.get(name) }));
}

function invalid(message) { throw Object.assign(new Error(message), { invalid:true }); }
function parseLine(raw, at) {
  const match = raw.match(/^([\p{L}][\p{L}\p{N}· .'-]{0,19}?)(?:[（(]([^()（）]*)[）)])?\s*[:：]\s*(.*)$/u);
  if (!match || /^(https?|ftp):\/\//i.test(raw)) {
    if (/^[:：]/.test(raw)) invalid(at + "缺少角色名。");
    return { speaker:NARRATOR, text:raw };
  }
  const [, label, cue, body] = match;
  const speaker = /^(旁白|解说|narrator)$/i.test(label.trim()) ? NARRATOR : label.trim();
  const hint = cues.get(cue) || (Object.hasOwn(VOICE_ALIASES, cue) ? cue : undefined);
  if (cue !== undefined && (!hint || speaker === NARRATOR))
    invalid(at + "请检查角色音色，旁白使用所选音色。");
  return { speaker, hint, text:body.trim() };
}

export function scriptShots(text, narrator) {
  const rows = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!rows.length || rows.length > 40) invalid("每行一镜，最多 40 镜。");
  const roles = new Map();
  const shots = rows.map((row, i) => {
    const at = "第 " + (i + 1) + " 镜";
    const [image, ...parts] = row.split(/[|｜]/).map(s => s.trim());
    if (!image || /^--|^-h$/.test(image) || [...image].length > 300)
      invalid(at + "请填写有效的画面描述，最多 300 字。");
    if (parts.length > 4) invalid(at + "请拆为多个镜头，每镜最多 4 句。");
    const lines = (parts.length ? parts : [image]).map(raw => {
      const { speaker, text, hint } = parseLine(raw, at);
      if (!text || /^--|^-h$/.test(text) || [...text].length > 48)
        invalid(at + "每句台词需 1 到 48 字，用「画面 | 角色：台词」分隔。");
      const role = roles.get(speaker) || {};
      if (speaker === NARRATOR) role.voice = narrator;
      if (hint && role.hint && role.hint !== hint) invalid(at + "同一角色的音色提示不一致。");
      if (hint) role.hint = hint;
      roles.set(speaker, role);
      return { speaker, text };
    });
    return { image, lines };
  });
  // Preserve the original single-narrator board and its completed-film receipt.
  if (roles.size === 1 && roles.has(NARRATOR)) {
    for (const shot of shots) for (const line of shot.lines) line.speaker = "A";
    return { shots, characters:{ A:{ voice:narrator } } };
  }
  const cast = castVoices(roles);
  const characters = Object.fromEntries(cast.map(({name,voice}) => [name, {voice}]));
  return { shots, characters, speaker_labels: true };
}
