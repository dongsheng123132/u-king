// Local comic finishing. No model calls, saved credentials, or third-party dependencies.
import { closeSync, openSync, writeFileSync } from "node:fs";

export function camera(w, h, frames, index, motion = "") {
  const ease = "(0.5-0.5*cos(PI*on/" + (frames - 1) + "))";
  const shot = /拉远|拉出|zoom out/i.test(motion) ? 2
    : /平移|横移|跟拍|pan\b/i.test(motion) ? 1
    : /推近|推进|zoom in/i.test(motion) ? 0 : index % 3;
  const [zoom, x, y] = [
    ["1+0.105*" + ease, "0.46", "0.58"],
    ["1.05+0.018*" + ease, /向左|left/i.test(motion) ? "0.80-0.56*" + ease : "0.20+0.56*" + ease, "0.48"],
    ["1.12-0.115*" + ease, "0.51", "0.40"],
  ][shot];
  // Subsample only after the move. Chroma subsampling before zoompan causes 2px jumps.
  return "scale=" + 2*w + ":" + 2*h + ":force_original_aspect_ratio=increase:flags=lanczos,crop=" + 2*w + ":" + 2*h +
    ",setsar=1,format=yuv444p,zoompan=z='" + zoom + "':x='(iw-iw/zoom)*(" + x + ")':y='(ih-ih/zoom)*(" + y + ")':d=" +
    frames + ":s=" + w + "x" + h + ":fps=30";
}

// One pass per line measures both perceived level and phrase breaks. Static gain avoids
// boosting breaths or pumping the level between words. Leave room for the ambience.
export function measureSpeech(report) {
  const loudness = Number(report.match(/\bI:\s+(-?[\d.]+) LUFS/)?.[1]);
  const peak = Number(report.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1]);
  const gain = Number.isFinite(loudness) && Number.isFinite(peak)
    ? Math.min(12, -16.5 - loudness, -2.5 - peak) : 0;
  const pauses = [];
  let start;
  for (const [, edge, time] of report.matchAll(/silence_(start|end):\s*([\d.]+)/g)) {
    if (edge === "start") start = Number(time);
    else if (start !== undefined && start > 0.12) pauses.push((start + Number(time)) / 2);
  }
  return { gain: gain.toFixed(2), pauses };
}

const weight = s => Array.from(s).reduce((n, ch) => n + (/\s/.test(ch) ? 0 : /[ -~]/.test(ch) ? 0.52 : 1), 0);

// Split at punctuation, keeping short prefixes such as “桥那头，” with what follows.
// A nearby measured pause wins over the proportional estimate. Never cross line boundaries.
export function captions({ text, start, dur, pauses = [] }) {
  const raw = text.trim().replace(/[^\S\n]+/g, " ");
  const chunks = [];
  for (const phrase of raw.split(/(?<=[，。！？；、,!?;\n])/u)) {
    if (!phrase.trim()) continue;
    if (chunks.length && !/[。！？!?\n]$/.test(chunks.at(-1)) && (weight(chunks.at(-1)) < 5 || weight(phrase) < 4) &&
        weight(chunks.at(-1) + phrase) <= 14) chunks[chunks.length - 1] += phrase;
    else chunks.push(phrase);
  }
  const pieces = [];
  for (const chunk of chunks) {
    let line = "";
    for (const ch of chunk.trim()) {
      if (weight(line + ch) > 13 && !/[，。！？；、,!?;.]/.test(ch)) {
        const lastSpace = line.lastIndexOf(" ");
        const at = lastSpace > line.length / 2 ? lastSpace : line.length;
        pieces.push(line.slice(0, at));
        line = line.slice(at).trimStart();
      }
      line += ch;
    }
    if (line.trim()) pieces.push(line.trim());
  }
  const total = pieces.reduce((n, p) => n + weight(p), 0);
  const min = Math.min(0.55, dur / pieces.length * 0.75);
  let offset = 0, units = 0;
  return pieces.map((part, i) => {
    units += weight(part);
    const expected = dur * units / total;
    const last = i === pieces.length - 1;
    const pause = pauses.filter(t => t > offset + min && t < dur - min && Math.abs(t - expected) <= 0.55)
      .sort((a,b) => Math.abs(a - expected) - Math.abs(b - expected))[0];
    const end = last ? dur : Math.min(dur - min * (pieces.length - i - 1), Math.max(offset + min, pause ?? expected));
    const cue = { start: start + offset, end: start + end, text: part.replace(/[，。；、,;]$/, "") || part };
    offset = end;
    return cue;
  });
}

function assTime(seconds) {
  const t = Math.round(seconds * 100);
  const pad = n => String(n).padStart(2, "0");
  return Math.floor(t / 360000) + ":" + pad(Math.floor(t / 6000) % 60) + ":" + pad(Math.floor(t / 100) % 60) + "." + pad(t % 100);
}

export function comicAss(lines, vertical) {
  const size = vertical ? "720\nPlayResY: 1280" : "1280\nPlayResY: 720";
  const font = process.platform === "darwin" ? "PingFang SC" : "Microsoft YaHei";
  const header = [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: " + size, "ScaledBorderAndShadow: yes",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Story," + font + ",45,&H00F5FAFF,&H00FFFFFF,&H2020160F,&H70201008,-1,0,0,0,100,100,1,0,1,2.2,1,2,30,30," + (vertical ? 152 : 76) + ",1",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];
  for (const { start, end, text } of lines) {
    const literal = text.replace(/[{}\\]/g, ch => ({ "{":"｛", "}":"｝", "\\":"＼" }[ch])).replace(/[\r\n]+/g, " ");
    header.push("Dialogue: 0," + assTime(start) + "," + assTime(end) + ",Story,,0,0,0,,{\\fad(85,125)}" + literal);
  }
  return header.join("\n") + "\n";
}

export function weather(shot) {
  const scene = [shot.image, shot.motion, ...(shot.lines || []).map(line => line.text)].filter(Boolean).join(" ");
  const rain = !/雨(?:已经|已|刚)?停|雨后|雨过|无雨|没(?:有)?下雨|流星雨|暴风雨前|after (the )?rain|no rain|rain (has )?stopped/i.test(scene)
    && /雨[里夜幕中天声滴点水丝淋势]|[下细小大阵暴骤淋风]雨|\brain(?:ing|fall|y)?\b/i.test(scene);
  return { rain, steps: rain && /奔跑|跑过|跑向|跑去|跑来|疾跑|脚步|飞奔|\b(run|runs|running|footsteps)\b/i.test(scene) };
}

// Synthesise bounded 44.1k stereo PCM in one-second blocks, even on long episodes.
// Soft filtered noise, discrete droplets and a moving pair of footsteps. No music.
export function writeRain(file, scenes) {
  const rate = 44100;
  let seed = 88;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const fd = openSync(file, "wx");
  try {
    for (const [index, { rain, steps, seconds }] of scenes.entries()) {
      const length = Math.round(rate * seconds);
      const channels = [0,1].map(() => ({lo:0,mid:0,hi:0,drop:0}));
      for (let first = 0; first < length; first += rate) {
        const count = Math.min(rate, length - first);
        const pcm = Buffer.alloc(count * 4);
        if (rain) for (let i = 0; i < count; i++) {
          const t = (first + i) / rate, pos = t / seconds;
          const fade = Math.min(1, scenes[index - 1]?.rain ? 1 : t / 0.24, scenes[index + 1]?.rain ? 1 : (seconds - t) / 0.85);
          const level = fade * (0.91 + 0.1 * Math.sin(t * 1.6));
          for (let c = 0; c < 2; c++) {
            const v = channels[c], noise = rand() * 2 - 1;
            v.lo += 0.052 * (noise - v.lo);
            v.mid += 0.36 * (noise - v.mid);
            v.hi += 0.68 * (noise - v.hi);
            if (rand() < 78 / rate) v.drop = 0.006 + 0.032 * rand() ** 4;
            v.drop *= 0.9973;
            const pulse = (t + c * 0.002) % 0.34;
            const step = steps ? Math.min(1,pulse*500) * Math.exp(-pulse*44) * (c ? pos : 1-pos) * 0.1 : 0;
            const sample = (0.022 + v.drop) * (v.mid - v.lo) + 0.009 * (v.hi - v.mid) + step * v.lo * 3;
            pcm.writeInt16LE(Math.round(32767 * level * Math.max(-1, Math.min(1, sample))), i*4 + c*2);
          }
        }
        writeFileSync(fd, pcm);
      }
    }
  } finally { closeSync(fd); }
}
