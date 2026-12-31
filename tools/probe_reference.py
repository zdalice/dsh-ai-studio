"""拆解参考视频：元信息 + 分镜切点 + 关键帧 + 联系表 + 音频指标。

用法：
  python tools/probe_reference.py --input ref.mp4 --outdir ref_analysis [--shots 12]
  python tools/probe_reference.py --url "https://..." --outdir ref_analysis     # 需要能抓的平台

产出：
  <outdir>/report.md          拆解报告（分镜表、节奏、音频指标）
  <outdir>/contact_sheet.jpg  抽帧联系表，用来一眼看清画面风格
  <outdir>/keyframes/*.jpg    每个镜头切点的关键帧
  <outdir>/probe.json         原始数据，便于后续脚本复用
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

WORK = Path(__file__).resolve().parent.parent


def run(cmd: list[str], quiet: bool = True, cwd: Path | None = None) -> str:
    p = subprocess.run(cmd, cwd=str(cwd) if cwd else None,
                       stdout=subprocess.PIPE if quiet else None,
                       stderr=subprocess.STDOUT if quiet else None,
                       text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"命令失败 ({p.returncode}): {' '.join(cmd[:6])}\n{(p.stdout or '')[-2000:]}")
    return p.stdout or ""


PROBE_ENTRIES = ("format=duration,bit_rate,format_name:"
                 "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,"
                 "channels,sample_rate,duration")


def probe(path: Path) -> dict:
    """只取需要的字段：ffprobe 会把 Windows 中文路径当普通字符串写进 JSON，
    带来非法转义（\\dsh 之类）导致解析失败，这里从源头避开 path/tags。"""
    raw = run(["ffprobe", "-v", "error", "-print_format", "json",
               "-show_entries", PROBE_ENTRIES, str(path)])
    try:
        return json.loads(raw, strict=False)
    except json.JSONDecodeError:
        fixed = re.sub(r'\\(?!["\\/bfnrtu])', r"\\\\", raw)
        return json.loads(fixed, strict=False)


def fmt_time(t: float) -> str:
    m, s = divmod(t, 60)
    return f"{int(m)}:{s:05.2f}"


def scene_scores(path: Path) -> list[tuple[float, float]]:
    """导出每一帧的 scene 分数。

    注意：scene 分数受画面纹理影响极大 —— 实拍素材切点通常 0.3~0.6，
    而纯色/图文/白底画面即使整屏换色也可能只有 0.03~0.15。
    所以不能只用一个固定阈值，见 pick_cuts。
    """
    tmp = WORK / "build" / "scene_scores.txt"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    if tmp.exists():
        tmp.unlink()
    # 用相对路径喂 metadata 滤镜：绝对路径里的反斜杠和冒号会被滤镜语法吃掉
    run(["ffmpeg", "-y", "-hide_banner", "-i", str(path),
         "-vf", f"select='gt(scene,0)',metadata=print:file={tmp.relative_to(WORK).as_posix()}",
         "-an", "-f", "null", "-"], cwd=WORK)
    if not tmp.exists():
        return []
    pairs, t = [], None
    for line in tmp.read_text(encoding="utf-8", errors="replace").splitlines():
        m = re.search(r"pts_time:([0-9.]+)", line)
        if m:
            t = float(m.group(1))
            continue
        m2 = re.search(r"scene_score=([0-9.]+)", line)
        if m2 and t is not None:
            pairs.append((round(t, 3), float(m2.group(1))))
    return pairs


def pick_cuts(scores: list[tuple[float, float]], threshold: float,
              min_gap: float = 0.45, max_cuts: int = 240):
    """固定阈值优先；画面太平导致切点太少时，自动降到峰值的比例阈值。"""
    used = threshold
    cands = [(t, s) for t, s in scores if s >= used]
    if len(cands) < 2 and scores:
        top = max(s for _, s in scores)
        used = max(0.04, 0.30 * top)
        cands = [(t, s) for t, s in scores if s >= used]
    cands.sort(key=lambda x: x[0])
    picked: list[float] = []
    for t, _ in sorted(cands, key=lambda x: -x[1]):  # 先抢占高分峰，抑制邻近的
        if all(abs(t - u) >= min_gap for u in picked):
            picked.append(t)
        if len(picked) >= max_cuts:
            break
    return sorted(picked), used


def audio_stats(path: Path) -> dict:
    try:
        out = run(["ffmpeg", "-hide_banner", "-i", str(path), "-af", "astats=metadata=1:reset=0",
                   "-f", "null", "-"])
    except RuntimeError:
        return {}
    def grab(key: str, pat: str = r"([-0-9.]+)"):
        m = re.search(rf"{key}:\s*{pat}", out)
        return float(m.group(1)) if m else None
    return {
        "峰值_dB": grab("Peak level dB"),
        "RMS_dB": grab("RMS level dB"),
        "峰值次数": grab("Peak count", r"(\d+)"),
    }


def extract_frames(path: Path, times: list[float], outdir: Path) -> list[Path]:
    outdir.mkdir(parents=True, exist_ok=True)
    made = []
    for i, t in enumerate(times):
        f = outdir / f"shot_{i:03d}_{t:07.2f}s.jpg"
        try:
            run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                 "-ss", f"{max(t, 0):.3f}", "-i", str(path), "-frames:v", "1",
                 "-vf", "scale=640:-2", str(f)])
            made.append(f)
        except RuntimeError:
            pass
    return made


def contact_sheet(path: Path, out: Path, n: int, cols: int, dur: float):
    step = max(dur / max(n, 1), 0.2)
    rows = max(1, (n + cols - 1) // cols)
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(path),
         "-vf", f"fps=1/{step:.4f},scale=320:-2,tile={cols}x{rows}:padding=6:color=0x101014",
         "-frames:v", "1", "-q:v", "3", str(out)])


def download(url: str, dest: Path) -> Path:
    """用 yt-dlp 模块抓参考视频（部分平台需要浏览器 cookies）。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    cmd = [sys.executable, "-m", "yt_dlp", "-f", "bv*+ba/b", "--no-playlist",
           "-o", str(dest / "%(title).60s.%(ext)s")]
    if (WORK / "cookies.txt").exists():
        cmd += ["--cookies", str(WORK / "cookies.txt")]
    print("下载中（若卡住说明该平台需要 cookies，见 README）...")
    subprocess.run(cmd, check=False)
    files = [p for p in dest.iterdir() if p.suffix.lower() in
             {".mp4", ".mkv", ".webm", ".mov", ".m4a", ".flv"} and p.stat().st_size > 10240]
    if not files:
        raise SystemExit("没下到视频：可能需要 cookies，或该平台不支持（微信视频号抓不到）")
    return max(files, key=lambda p: p.stat().st_size)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input")
    ap.add_argument("--url")
    ap.add_argument("--outdir", default="ref_analysis")
    ap.add_argument("--threshold", type=float, default=0.30, help="镜头切点灵敏度，越小切得越碎")
    ap.add_argument("--shots", type=int, default=12, help="联系表抽帧数量")
    ap.add_argument("--cols", type=int, default=4)
    args = ap.parse_args()

    outdir = (WORK / args.outdir).resolve() if not Path(args.outdir).is_absolute() else Path(args.outdir)
    outdir.mkdir(parents=True, exist_ok=True)

    if args.url and not args.input:
        path = download(args.url, WORK / "ref" / "src")
        print(f"已下载: {path}")
    elif args.input:
        path = Path(args.input).resolve()
    else:
        raise SystemExit("需要 --input 或 --url")

    if not path.exists():
        raise SystemExit(f"找不到文件: {path}")

    info = probe(path)
    fmt = info.get("format", {})
    streams = info.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"), {})
    a = next((s for s in streams if s.get("codec_type") == "audio"), {})
    dur = float(fmt.get("duration") or v.get("duration") or 0)
    fps_raw = v.get("r_frame_rate", "0/1")
    try:
        num, den = (int(x) for x in fps_raw.split("/"))
        fps = num / den if den else 0
    except Exception:
        fps = 0

    print(f"[1/4] 元信息 {v.get('width')}x{v.get('height')} {dur:.2f}s {fps:.2f}fps")

    cuts, used_threshold = pick_cuts(scene_scores(path), args.threshold)
    boundaries = [0.0] + [c for c in cuts if c < dur - 0.05] + [dur]
    shots = []
    for i in range(len(boundaries) - 1):
        s, e = boundaries[i], boundaries[i + 1]
        if e - s <= 0.05:
            continue
        shots.append({"i": len(shots), "start": round(s, 2), "end": round(e, 2), "dur": round(e - s, 2)})
    avg = sum(s["dur"] for s in shots) / max(len(shots), 1)
    print(f"[2/4] 分镜 {len(shots)} 个，平均镜头 {avg:.2f}s（scene 阈值 {used_threshold:.3f}）")

    mid_times = [(s["start"] + s["end"]) / 2 for s in shots][:60]
    frames = extract_frames(path, mid_times, outdir / "keyframes")
    sheet = outdir / "contact_sheet.jpg"
    contact_sheet(path, sheet, args.shots, args.cols, dur)
    print(f"[3/4] 关键帧 {len(frames)} 张 + 联系表")

    astats = audio_stats(path) if a else {}
    print("[4/4] 音频指标 " + (f"RMS {astats.get('RMS_dB')}dB" if astats else "无音轨"))

    (outdir / "probe.json").write_text(json.dumps(
        {"file": str(path), "duration": dur, "width": v.get("width"), "height": v.get("height"),
         "fps": round(fps, 3), "video_codec": v.get("codec_name"),
         "audio_codec": a.get("codec_name"), "audio_channels": a.get("channels"),
         "bitrate": fmt.get("bit_rate"), "shots": shots, "cut_times": cuts,
         "audio": astats, "contact_sheet": str(sheet),
         "keyframes": [str(f) for f in frames]}, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [
        f"# 参考视频拆解：{path.name}", "",
        "## 基本信息", "",
        f"- 分辨率：{v.get('width')}x{v.get('height')}　宽高比："
        f"{(v.get('width') or 0) / max(v.get('height') or 1, 1):.3f}",
        f"- 时长：{dur:.2f}s（{fmt_time(dur)}）　帧率：{fps:.2f}fps　视频编码：{v.get('codec_name')}",
        f"- 音频：{a.get('codec_name') or '无'}　声道：{a.get('channels') or '-'}"
        + (f"　RMS：{astats.get('RMS_dB')}dB　峰值：{astats.get('峰值_dB')}dB" if astats else ""),
        f"- 总码率：{int(fmt.get('bit_rate') or 0) // 1000} kbps", "",
        "## 节奏", "",
        f"- 镜头数：**{len(shots)}**　平均镜头时长：**{avg:.2f}s**"
        f"（scene 阈值 {used_threshold:.3f}）",
        f"- 最短：{min((s['dur'] for s in shots), default=0):.2f}s　"
        f"最长：{max((s['dur'] for s in shots), default=0):.2f}s",
        "- 切点时刻：" + ", ".join(f"{c:.1f}s" for c in cuts[:40]) + (" ..." if len(cuts) > 40 else ""),
        "",
        "## 分镜表", "",
        "| # | 入点 | 出点 | 时长 |", "|---|---|---|---|",
    ]
    for s in shots[:80]:
        lines.append(f"| {s['i'] + 1} | {s['start']:.2f}s | {s['end']:.2f}s | {s['dur']:.2f}s |")
    lines += ["", "## 抽取的画面", "",
              f"- 联系表：`{sheet.relative_to(WORK).as_posix()}`（按时间均匀抽 {args.shots} 帧）",
              f"- 关键帧目录：`{(outdir / 'keyframes').relative_to(WORK).as_posix()}/`（每个镜头中点一张）", "",
              "## 待人工/视觉判断", "",
              "- 字幕位置、字号、描边、是否逐字高亮 —— 看联系表和关键帧",
              "- 口播语速与停顿 —— 需要 ASR 或人工听（本机没有语音识别模型）",
              "- BGM 风格与卡点 —— 需要人工听", ""]
    (outdir / "report.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"\n报告: {outdir / 'report.md'}")
    print(f"联系表: {sheet}")


if __name__ == "__main__":
    main()
