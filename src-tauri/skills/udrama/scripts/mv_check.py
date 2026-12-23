"""U-Drama MV mastering and delivery check. Requires FFmpeg and ffprobe on PATH."""

import argparse
import array
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path


def sha(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1048576), b""):
            h.update(block)
    return h.hexdigest()


def run(*args):
    p = subprocess.run(args, capture_output=True, stdin=subprocess.DEVNULL, timeout=600)
    if p.returncode:
        raise ValueError(p.stderr.decode("utf8", "replace")[-500:])
    return p


def ff(path, *args):
    return run(
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-xerror",
        "-n",
        "-protocol_whitelist",
        "file",
        "-i",
        str(Path(path).resolve(strict=True)),
        *args,
    )


def meter(path):
    log = ff(
        path,
        "-map",
        "0:a:0",
        "-af",
        "loudnorm=I=-14:TP=-2:LRA=7:print_format=json",
        "-f",
        "null",
        "-",
    ).stderr.decode("utf8", "replace")
    obj = json.loads(log[log.rindex("{") : log.rindex("}") + 1])
    data = {
        k: float(obj[k])
        for k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")
    }
    if not all(map(math.isfinite, data.values())):
        raise ValueError("无法测量有效响度，检查静音或损坏的音轨")
    return data


def master(picture, sound, target):
    # Encode once from the supplied mix. Never overwrite the approved picture or source.
    m = meter(sound)
    af = (
        "loudnorm=I=-14:TP=-2:LRA=7:measured_I={input_i}:measured_TP={input_tp}:"
        "measured_LRA={input_lra}:measured_thresh={input_thresh}:offset={target_offset}:"
        "linear=true,aresample=48000"
    ).format(**m)
    ff(
        picture,
        "-protocol_whitelist",
        "file",
        "-i",
        str(Path(sound).resolve(strict=True)),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-af",
        af,
        "-c:a",
        "aac",
        "-b:a",
        "320k",
        "-movflags",
        "+faststart",
        str(Path(target).resolve()),
    )


def pcm(path):
    raw = ff(
        path,
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-t",
        "181",
        "-f",
        "s16le",
        "-",
    ).stdout
    y = array.array("h", raw)
    if sys.byteorder != "little":
        y.byteswap()
    if not y:
        raise ValueError("没有音频样本")
    return y


def db(y):
    if not y:
        raise ValueError("采样窗口越界")
    return 10 * math.log10(max(1e-12, sum(x * x for x in y) / len(y) / 32768**2))


def gaps(y):
    # Include runs, leading holes and missing tails. A few milliseconds of decay are fine.
    start, result = None, []
    for i in range(0, len(y) + 800, 800):
        if i < len(y) and db(y[i : i + 800]) < -50:
            if start is None:
                start = i
        elif start is not None:
            end = min(i, len(y))
            if end - start >= 8000:
                result.append([start // 8, end // 8])
            start = None
    return result


def soundcheck(path, cuts, duration):
    m, y = meter(path), pcm(path)
    if abs(len(y) / 8000 - duration) > 0.05:
        raise ValueError("音轨与计划时长不符")
    levels = [db(y[i : i + 8000]) for i in range(0, len(y) - 3999, 8000)]
    jumps = [abs(a - b) for a, b in zip(levels, levels[1:])]
    edges = []
    for cut in cuts:
        i = round(cut * 8000)
        n = min(2000, i, len(y) - i)
        if n <= 0:
            raise ValueError("切点超出音轨")
        edges.append(abs(db(y[i - n : i]) - db(y[i : i + n])))
    intervals = gaps(y)
    result = dict(
        lufs=m["input_i"],
        peak=m["input_tp"],
        lra=m["input_lra"],
        quiet_ms=intervals,
        second_jump=round(max(jumps, default=0), 3),
        cut_jump=[round(x, 3) for x in edges],
    )
    checks = {
        "响度": -15 <= result["lufs"] <= -13,
        "真峰值": result["peak"] <= -1,
        "持续低电平": not intervals,
        "秒间跳变": max(jumps, default=0) <= 12,
        "切点前后250毫秒": max(edges, default=0) <= 12,
    }
    if duration >= 10:
        checks["响度范围"] = 3.5 <= result["lra"] <= 9
    result["blocked"] = [k for k, v in checks.items() if not v]
    return result


def require(test, message):
    if not test:
        raise ValueError(message)


def layout(brief):
    for key in ("title", "story", "hero", "music"):
        require(isinstance(brief.get(key), str) and brief[key].strip(), "缺少 " + key)
    shots = brief["shots"]
    require(isinstance(shots, list) and 2 <= len(shots) <= 120, "镜数须为 2–120")
    bpm = brief["bpm"]
    require(type(bpm) in (int, float) and 30 <= bpm <= 240, "BPM 无效")
    origin = brief["offset_ms"]
    require(type(origin) in (int, float) and 0 <= origin < 60000 / bpm, "首拍位置无效")
    frames, cuts, actors = 0, [], []
    for i, s in enumerate(shots):
        require(
            type(s["frames"]) is int
            and s["frames"] >= 6
            and isinstance(s["role"], str)
            and s["role"].strip(),
            "镜头缺少有效帧数或剧情作用",
        )
        require(s["view"] in ("front", "side", "back", "empty"), "镜头视角无效")
        if s["view"] != "empty":
            actors.append(i + 1)
        frames += s["frames"]
        cuts.append(frames / 24)
    require(48 <= frames <= 4320, "仅支持 2–180 秒、24 fps")
    require(
        brief["identity"] in ("single_take", "multi_view", "single_shot", "none"),
        "人物验证模式无效",
    )
    if len(actors) > 1:
        require(
            brief["identity"] in ("single_take", "multi_view"),
            "重复出镜必须标明身份依据",
        )
    else:
        require(
            brief["identity"] == ("single_shot" if actors else "none"),
            "出镜次数不足以验证人物连续性",
        )
    if brief["identity"] == "single_take":
        require(len({shots[i - 1]["view"] for i in actors}) == 1, "跨角度必须验三视图")
        last = -1
        for i in actors:
            a, b = shots[i - 1]["source"]
            require(
                type(a) is int and type(b) is int and last < a <= b,
                "同源人物镜必须按原片时间前进",
            )
            last = b
    return frames, cuts[:-1], actors


def check(brief, video, score, source, views=(), review=None):
    raw = json.loads(brief.read_text(encoding="utf-8-sig"))
    frames, cuts, actors = layout(raw)
    binding = {
        k: sha(p)
        for k, p in [
            ("brief", brief),
            ("video", video),
            ("score", score),
            ("source", source),
        ]
    }
    require(
        binding["score"] == raw["score_sha256"]
        and binding["source"] == raw["source_sha256"],
        "原片或配乐版本不匹配",
    )
    streams = json.loads(
        run(
            "ffprobe",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-count_frames",
            "-show_streams",
            "-of",
            "json",
            str(video.resolve()),
        ).stdout
    )["streams"]
    vids = [s for s in streams if s["codec_type"] == "video"]
    aud = [s for s in streams if s["codec_type"] == "audio"]
    require(len(vids) == len(aud) == 1, "须恰有一路视频和一路音频")
    v = vids[0]
    require(
        v["avg_frame_rate"] == "24/1"
        and int(v["nb_read_frames"]) == frames
        and abs(float(v["duration"]) - frames / 24) < 0.042,
        "片长、帧率或帧数不匹配",
    )
    require(
        all(abs(float(s["start_time"])) <= 0.042 for s in (v, aud[0])), "声画起点偏移"
    )
    require((v["width"], v["height"]) in ((736, 1312), (1080, 1920)), "画幅不匹配")
    sound = soundcheck(video, cuts, frames / 24)
    errors = list(sound["blocked"])
    bg = pcm(score)
    if abs(len(bg) / 8000 - frames / 24) > 0.05 or gaps(bg):
        errors.append("配乐底轨缺段")
    # Compare every second of the actual decode to the aligned stem. A hash alone does not prove mixing.
    mix = pcm(video)
    correlations = []
    for i in range(0, min(len(bg), len(mix)) - 3999, 8000):
        a, b = bg[i : i + 8000], mix[i : i + 8000]
        norm = math.sqrt(sum(x * x for x in a) * sum(x * x for x in b))
        correlations.append(
            round(sum(x * y for x, y in zip(a, b)) / norm, 4) if norm else 0
        )
    if not correlations or min(correlations) < 0.06:
        errors.append("实片与配乐分轨无法逐秒对齐")
    beat = 60000 / raw["bpm"]
    phase = raw["offset_ms"]
    delta = [
        round(abs((t * 1000 - phase + beat / 2) % beat - beat / 2), 2) for t in cuts
    ]
    if max(delta) > 60:
        errors.append("剪辑表偏离节拍")
    # A planned beat is not proof of an audible accent. Measure the aligned stem separately.
    lifts = []
    for t in cuts:
        index = round((phase + round((t * 1000 - phase) / beat) * beat) * 8)
        require(800 <= index <= len(bg) - 800, "重音超出测量时间窗")
        lifts.append(
            round(db(bg[index : index + 800]) - db(bg[index - 800 : index]), 2)
        )
    if raw["identity"] == "multi_view":
        require(len(views) == 3, "按正、侧、背顺序提供三份独立参考图")
        binding["views"] = [sha(x) for x in views]
        require(
            len(set(binding["views"])) == 3 and binding["views"] == raw["views_sha256"],
            "三视图重复或已换版",
        )
        for x in views:
            ff(x, "-map", "0:v:0", "-frames:v", "1", "-f", "null", "-")
    required = ["story", "music", "continuity", "overall"] + (
        ["views"] if raw["identity"] == "multi_view" else []
    )
    if review:
        data = json.loads(review.read_text(encoding="utf-8-sig"))
        require(data["binding"] == binding, "复核记录不属于当前版本")
        require(
            isinstance(data["reviewer"], str) and data["reviewer"].strip(), "缺少复核人"
        )
        for key in required:
            entry = data.get(key, {})
            if (
                entry.get("pass") is not True
                or not isinstance(entry.get("evidence"), str)
                or not entry["evidence"].strip()
            ):
                errors.append("缺复核或需返修 " + key)
    return dict(
        binding=binding,
        audio=sound,
        actors=actors,
        identity=raw["identity"],
        beat_error_ms=delta,
        accent_db=lifts,
        score_correlation=correlations,
        required_reviews=required,
        blocked=errors,
        status="blocked" if errors else ("approved" if review else "needs_review"),
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="op", required=True)
    m = sub.add_parser("master")
    m.add_argument("picture", type=Path)
    m.add_argument("mix", type=Path)
    m.add_argument("output", type=Path)
    c = sub.add_parser("check")
    for k in ("brief", "video", "score", "source"):
        c.add_argument(k, type=Path)
    c.add_argument("--views", nargs=3, type=Path, default=[])
    c.add_argument("--review", type=Path)
    a = p.parse_args()
    try:
        if a.op == "master":
            master(a.picture, a.mix, a.output)
            print(json.dumps({"status": "unverified", "sha256": sha(a.output)}))
            return 0
        result = check(a.brief, a.video, a.score, a.source, a.views, a.review)
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        return {"approved": 0, "blocked": 2, "needs_review": 4}[result["status"]]
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        OverflowError,
        subprocess.TimeoutExpired,
    ) as e:
        print(json.dumps({"status": "unverified", "error": str(e)}, ensure_ascii=False))
        return 3


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
