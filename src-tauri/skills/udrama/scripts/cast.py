"""Extract and verify three reproducible, human-reviewed references from one turn."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ANGLES = ("front", "side", "back")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sha(path):
    with path.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1048576), b""):
            h.update(block)
        return h.hexdigest()


def require(condition, why):
    if not condition:
        raise ValueError(why)


def ff(path, opts):
    command = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-i",
        str(path.resolve(strict=True)),
        "-map",
        "0:v:0",
        "-an",
        "-frames:v",
        "1",
        *opts,
        "pipe:1",
    ]
    p = subprocess.run(command, capture_output=True, timeout=90)
    require(p.returncode == 0 and p.stdout, "无法提取指定帧，请核对视频、帧号和 FFmpeg")
    return p.stdout


def frame(clip, n):
    return ff(
        clip,
        ["-vf", f"select=eq(n\\,{n}),format=rgb24", "-c:v", "png", "-f", "image2pipe"],
    )


def compare(paths):
    samples = [
        ff(p, ["-vf", "scale=40:64:flags=area,format=gray", "-f", "rawvideo"])
        for p in paths
    ]
    for j, y in enumerate(samples):
        require(len(y) == 2560, "参考图解码失败")
        for i, x in enumerate(samples[:j]):
            for order in (
                y,
                b"".join(y[k : k + 40][::-1] for k in range(0, len(y), 40)),
            ):
                diff = sum(abs(a - b) for a, b in zip(x, order)) / len(x)
                require(
                    diff >= 2, f"{ANGLES[i]} 和 {ANGLES[j]} 近似重复或镜像，请重新选帧"
                )


def dump(path, data):
    with path.open("x", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def check_ids(ids):
    require(
        type(ids) is list
        and len(ids) == 3
        and all(type(i) is int and i >= 0 for i in ids)
        and ids[0] < ids[1] < ids[2],
        "按正、侧、背提供严格递增的零基帧号",
    )


def capture(clip, out, ids, role):
    check_ids(ids)
    require(role.strip(), "请写角色和服饰特征")
    clip_sha = sha(clip)
    out.mkdir(parents=True, exist_ok=False)
    paths = []
    for key, n in zip(ANGLES, ids):
        path = out / (key + ".png")
        with path.open("xb") as f:
            f.write(frame(clip, n))
        paths.append(path)
    compare(paths)
    require(sha(clip) == clip_sha, "提取期间视频发生变化")
    card = dict(
        schema="udrama.cast/1",
        role=role,
        source_sha256=clip_sha,
        frames=ids,
        views_sha256=list(map(sha, paths)),
    )
    dump(out / "cast.json", card)
    dump(
        out / "review-template.json",
        dict(
            card_sha256=sha(out / "cast.json"),
            reviewer="",
            **{a: {"pass": None, "evidence": ""} for a in (*ANGLES, "continuity")},
        ),
    )
    return dict(status="needs_review", **card)


def decode_delta(a, b):
    # Same H.264 bytes, x86 Windows vs ARM macOS. swscale differs by up to 2/255.
    # This applies only to RGB reconstruction. File digests remain exact.
    require(len(a) == len(b) and a, "参考图与原帧尺寸不一致")
    if a == b:
        return 0
    peak = max(abs(x - y) for x, y in zip(a, b))
    require(peak <= 2, "参考图与原帧不一致")
    return peak


def verify(clip, out, review):
    raw = (out / "cast.json").read_bytes()
    card = json.loads(raw)
    ids = card["frames"]
    check_ids(ids)
    require(
        card["schema"] == "udrama.cast/1"
        and card["role"].strip()
        and sha(clip) == card["source_sha256"],
        "角色卡或转身源片已换版",
    )
    paths = [out / (k + ".png") for k in ANGLES]
    require(list(map(sha, paths)) == card["views_sha256"], "参考图缺失、顺序错误或换版")
    deltas = []
    for n, path in zip(ids, paths):
        ref = ff(clip, ["-vf", f"select=eq(n\\,{n}),format=rgb24", "-f", "rawvideo"])
        deltas.append(
            decode_delta(ref, ff(path, ["-pix_fmt", "rgb24", "-f", "rawvideo"]))
        )
    compare(paths)
    require(
        sha(clip) == card["source_sha256"]
        and list(map(sha, paths)) == card["views_sha256"],
        "核验期间素材发生变化",
    )
    if not review:
        return dict(status="needs_review", decode_peak=deltas, **card)
    record = json.loads(review.read_bytes())
    require(record["card_sha256"] == digest(raw), "旧审片单不能用于当前角色卡")
    text = lambda k: isinstance(k, str) and k.strip()
    require(text(record["reviewer"]), "请填写复核人")
    missing = []
    for k in (*ANGLES, "continuity"):
        row = record.get(k, {})
        if row.get("pass") is not True or not text(row.get("evidence")):
            missing.append(k)
    return dict(
        status="blocked" if missing else "approved",
        blocked=missing,
        decode_peak=deltas,
        card_sha256=digest(raw),
        **card,
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    ops = p.add_subparsers(dest="op", required=True)
    for key in ("capture", "verify"):
        s = ops.add_parser(key)
        s.add_argument("clip", type=Path)
        s.add_argument("out", type=Path)
        if key == "capture":
            s.add_argument("--frames", type=int, nargs=3, required=True)
            s.add_argument("--role", required=True)
        else:
            s.add_argument("--review", type=Path)
    a = p.parse_args()
    try:
        result = (
            capture(a.clip, a.out, a.frames, a.role)
            if a.op == "capture"
            else verify(a.clip, a.out, a.review)
        )
    except (
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        subprocess.TimeoutExpired,
        OSError,
    ) as e:
        result = dict(status="unverified", error=str(e))
    print(json.dumps(result, ensure_ascii=False))
    return {"approved": 0, "blocked": 2, "unverified": 3, "needs_review": 4}[
        result["status"]
    ]


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf8")
    sys.exit(main())
