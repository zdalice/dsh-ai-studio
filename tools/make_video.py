"""复刻视频合成引擎：文案 -> AI 配音 + 词级对齐字幕 + 素材拼接 -> 成片。

设计目标：不依赖任何第三方 API（除了免费的 edge-tts），纯 ffmpeg 出片。
参考视频的"形式"（时长结构、镜头节奏、字幕样式）通过参数或脚本调，不复制原片画面与音频。

用法：
  python tools/make_video.py --script script.txt --media media/ --out out/demo.mp4 \
      --ratio 9:16 --voice zh-CN-XiaoxiaoNeural --rate +8% [--bgm bgm.mp3] [--transition fade]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

WORK = Path(__file__).resolve().parent.parent
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
VIDEO_EXT = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
RATIOS = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080), "4:3": (1440, 1080), "3:4": (1080, 1440)}
PUNCT = "，。！？、；：""''（）《》…—,.!?;:\"'()[]{}<>~·-　 \t\r\n"


def run(cmd: list[str], cwd: Path | None = None, quiet: bool = True, timeout: float = 180):
    """跑一条命令。timeout 必须有：ffmpeg 遇到损坏素材会空转而不是报错退出。"""
    try:
        p = subprocess.run(cmd, cwd=str(cwd) if cwd else None,
                           stdout=subprocess.PIPE if quiet else None,
                           stderr=subprocess.STDOUT if quiet else None, text=True,
                           timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            f"命令超时（{timeout:.0f}s），已强制结束：{' '.join(cmd[:4])}…\n"
            "常见原因：素材文件损坏或不是真正的图片/视频。"
        ) from exc
    if p.returncode != 0:
        tail = (p.stdout or "")[-2500:]
        raise RuntimeError(f"命令失败 ({p.returncode}): {' '.join(cmd[:6])}...\n{tail}")
    return p.stdout or ""


def is_decodable(p: Path) -> bool:
    """真的解出一帧，才算这个素材能用。

    为什么不能只问 ffprobe 有没有视频流：ffprobe 会**按扩展名**认格式 ——
    一个 2048 字节的垃圾文件只要叫 .jpg，它就会报告 codec_type=video 并以 0 退出
    （只在内层日志里写一句 "No JPEG data found in image"）。拿这种文件去渲染，
    `-loop 1` 永远产生不了帧，`-t` 和 `-frames:v` 双双失效，ffmpeg 无限空转，
    任务就永远停在"进行中"。

    所以这里必须实际解码一帧：坏文件 ffmpeg 退出码 69，正常图片/视频是 0。
    只解一帧，对大视频也很快。
    """
    try:
        run(["ffmpeg", "-v", "error", "-nostdin", "-i", str(p),
             "-frames:v", "1", "-f", "null", "-"], timeout=45)
        return True
    except Exception:
        return False


def ffprobe_duration(path: Path) -> float:
    out = run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
               "-of", "default=nw=1:nk=1", str(path)])
    return float(out.strip())


# ---------------------------------------------------------------- 文案解析

def parse_script(path: Path) -> list[str]:
    """一行一段。以 # 开头的行为注释，空行忽略。"""
    segs = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        segs.append(s)
    if not segs:
        raise SystemExit("文案是空的")
    return segs


def normalize(s: str) -> str:
    """去掉标点空白，只留下用于对齐的实义字符。"""
    return "".join(ch for ch in s if ch not in PUNCT and not ch.isspace())


# ---------------------------------------------------------------- TTS

@dataclass
class Word:
    start: float
    end: float
    text: str


async def _tts_async(text: str, voice: str, rate: str, out_mp3: Path):
    import edge_tts

    comm = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
    words: list[Word] = []
    sentences: list[Word] = []
    audio = bytearray()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            audio += chunk["data"]
        elif chunk["type"] == "WordBoundary":
            st = chunk["offset"] / 1e7
            words.append(Word(st, st + chunk["duration"] / 1e7, chunk["text"]))
        elif chunk["type"] == "SentenceBoundary":
            st = chunk["offset"] / 1e7
            sentences.append(Word(st, st + chunk["duration"] / 1e7, chunk["text"]))
    out_mp3.write_bytes(bytes(audio))

    if not words and sentences:
        # 退化路径：拿不到词级时间轴时，把整句按字数等比切成 2 字伪词
        for s in sentences:
            chars = normalize(s.text)
            n = max(len(chars), 1)
            step = (s.end - s.start) / n
            for i in range(0, n, 2):
                piece = chars[i:i + 2]
                words.append(Word(s.start + i * step, s.start + (i + len(piece)) * step, piece))
    return words


def tts(text: str, voice: str, rate: str, out_mp3: Path) -> list[Word]:
    return asyncio.run(_tts_async(text, voice, rate, out_mp3))


# ---------------------------------------------------------------- 对齐

@dataclass
class Segment:
    text: str
    start: float = 0.0
    end: float = 0.0
    words: list[Word] = field(default_factory=list)

    @property
    def duration(self) -> float:
        return max(0.4, self.end - self.start)


def align(segments: list[str], words: list[Word]) -> list[Segment]:
    """把词级时间轴切给每一行文案（按归一化字符数匹配）。"""
    segs = [Segment(text=t) for t in segments]
    if not words:
        raise SystemExit("TTS 没有返回词级时间轴")

    # 每个词的归一化长度，累计出全局字符位置
    pos, cursor = [], 0
    for w in words:
        n = len(normalize(w.text))
        pos.append((cursor, cursor + max(n, 1)))
        cursor += max(n, 1)
    total = cursor

    # 每行文案在全局字符轴上的区间
    bounds, acc = [], 0
    for t in segments:
        n = len(normalize(t))
        bounds.append((acc, acc + n))
        acc += n
    if total <= 0:
        raise SystemExit("对齐失败：字符数为 0")

    scale = total / max(acc, 1)  # TTS 实际读出的字符数与文案不完全一致时做线性补偿
    for i, seg in enumerate(segs):
        a, b = bounds[i]
        a, b = a * scale, b * scale
        hit = [w for (wa, wb), w in zip(pos, words) if wb > a and wa < b]
        if not hit:
            f = a / max(total, 1)
            st = f * words[-1].end
            seg.start, seg.end = st, st + 1.5
        else:
            seg.start, seg.end = hit[0].start, hit[-1].end
            seg.words = hit
    return segs


# ---------------------------------------------------------------- 字幕

def ts_ass(t: float) -> str:
    t = max(0.0, t)
    h = int(t // 3600)
    m = int(t % 3600 // 60)
    s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def esc_ass(s: str) -> str:
    return s.replace("\\", "\\\\").replace("{", "(").replace("}", ")").replace("\n", "\\N")


def chunk_cues(seg: Segment, max_chars: int, max_sec: float) -> list[tuple[float, float, str]]:
    """把一行文案按词级时间轴切成短视频风格的短句字幕。

    两条规则：不超过 max_chars / max_sec；不留 1~2 个字的孤儿尾巴（并回上一句）。
    """
    if not seg.words:
        return [(seg.start, seg.end, seg.text)]

    pos = []
    for w in seg.words:  # 词在整行里的字符位置，用于算尾巴长度
        start = pos[-1][1] if pos else 0
        pos.append((start, start + len(w.text)))

    cues, buf, cue_start, cur_len, buf_start_idx = [], [], None, 0, 0
    n = len(seg.words)
    for i, w in enumerate(seg.words):
        if cue_start is None:
            cue_start, buf_start_idx = w.start, i
        buf.append(w)
        cur_len += len(w.text)
        rest = len(normalize(seg.text)) - pos[i][1]
        over_len = cur_len >= max_chars
        over_time = (w.end - cue_start) >= max_sec
        if (over_len or over_time) and rest > 2:
            cues.append((cue_start, w.end, "".join(x.text for x in buf)))
            buf, cue_start, cur_len = [], None, 0
    if buf:
        cues.append((cue_start if cue_start is not None else seg.start, seg.end,
                     "".join(x.text for x in buf)))
    return cues


def wrap(text: str, per_line: int) -> str:
    """两行以内尽量均分，优先在标点处断行，避免末行只剩一个字。"""
    text = text.strip()
    n = len(text)
    if n <= per_line:
        return text
    if n <= per_line * 2:
        lo, hi = max(1, n // 2 - 3), min(n - 1, n // 2 + 3)
        cut = None
        for i in range(lo, hi + 1):
            if text[i - 1] in "，。！？、；：":
                cut = i
                break
        if cut is None:
            cut = math.ceil(n / 2)
        return text[:cut] + "\\N" + text[cut:]
    lines, cur = [], ""
    for ch in text:
        cur += ch
        if len(cur) >= per_line and (ch in "，。！？、；：" or len(cur) >= per_line + 3):
            lines.append(cur)
            cur = ""
    if cur:
        if lines and len(cur) <= 2:
            lines[-1] += cur
        else:
            lines.append(cur)
    return "\\N".join(lines[:3])


def build_ass(segs: list[Segment], out: Path, w: int, h: int, font: str,
              size: int, max_chars: int, max_sec: float, margin_v: int, per_line: int):
    style = (f"Style: Main,{font},{size},&H00FFFFFF,&H000000FF,&H00202020,&H80000000,"
             f"-1,0,0,0,100,100,1,0,1,4,2,2,70,70,{margin_v},1")
    lines = ["[Script Info]", "ScriptType: v4.00+", f"PlayResX: {w}", f"PlayResY: {h}",
             "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
             "[V4+ Styles]",
             "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
             "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
             "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
             style, "", "[Events]",
             "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]
    for seg in segs:
        for st, en, text in chunk_cues(seg, max_chars, max_sec):
            if en - st < 0.12:
                en = st + 0.12
            lines.append(f"Dialogue: 0,{ts_ass(st)},{ts_ass(en)},Main,,0,0,0,,{wrap(esc_ass(text), per_line)}")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out


# ---------------------------------------------------------------- 素材与剪辑

def collect_media(d: Path) -> list[Path]:
    if not d or not d.exists():
        return []
    files = [p for p in sorted(d.iterdir()) if p.suffix.lower() in IMAGE_EXT | VIDEO_EXT]
    return files


def zoom_expr(idx: int, strength: float, fps: int) -> str:
    """奇偶交替的推近/拉远，避免每段都一样。"""
    step = strength / max(fps, 1)
    if idx % 2 == 0:
        return f"min(1+{step:.6f}*on,{1 + strength:.3f})"
    return f"max({1 + strength:.3f}-{step:.6f}*on,1.0)"


def render_clip(media: Path | None, dur: float, out: Path, w: int, h: int, fps: int,
                idx: int, transition: str, grade: bool):
    """渲染一个镜头。单个素材出问题不该毁掉整条片子，所以失败就退回纯色底。"""
    try:
        return _render_clip(media, dur, out, w, h, fps, idx, transition, grade)
    except RuntimeError as exc:
        name = getattr(media, 'name', media)
        print(f"  ! 素材 {name} 渲染失败，这一段改用纯色底：{str(exc).splitlines()[0]}")
        return _render_clip(None, dur, out, w, h, fps, idx, transition, grade)


def _render_clip(media: Path | None, dur: float, out: Path, w: int, h: int, fps: int,
                 idx: int, transition: str, grade: bool):
    big_w, big_h = int(w * 1.6), int(h * 1.6)
    frames = max(1, int(round(dur * fps)))
    vf: list[str] = []
    inputs: list[str] = []

    if media and media.suffix.lower() in IMAGE_EXT:
        inputs = ["-loop", "1", "-i", str(media)]
        vf.append(f"scale={big_w}:{big_h}:force_original_aspect_ratio=increase")
        vf.append(f"crop={big_w}:{big_h}")
        vf.append(f"zoompan=z='{zoom_expr(idx, 0.14, fps)}':x='iw/2-(iw/zoom/2)':"
                  f"y='ih/2-(ih/zoom/2)':d=1:s={w}x{h}:fps={fps}")
    elif media and media.suffix.lower() in VIDEO_EXT:
        inputs = ["-stream_loop", "-1", "-i", str(media)]
        vf.append(f"scale={w}:{h}:force_original_aspect_ratio=increase")
        vf.append(f"crop={w}:{h}")
        vf.append(f"fps={fps}")
    else:
        inputs = ["-f", "lavfi", "-i", f"color=c=0x1b1b1f:s={w}x{h}:r={fps}"]

    if grade:
        vf.append("eq=saturation=1.06:contrast=1.04")
    vf.append("format=yuv420p")

    cmd = ["ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error", *inputs,
           "-t", f"{dur:.3f}", "-vf", ",".join(vf),
           "-frames:v", str(frames), "-r", str(fps),
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-an", str(out)]
    run(cmd, timeout=300)
    return out


def build_fade(segs_dur: list[float], out: Path, w: int, h: int, fps: int, fade: float):
    """给每段首尾加淡入淡出（xfade 太吃内存，用逐段 fade 更稳）。"""
    return out


def concat(clips: list[Path], out: Path, tmp: Path):
    lst = tmp / "concat.txt"
    lst.write_text("".join(f"file '{c.as_posix()}'\n" for c in clips), encoding="utf-8")
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "concat",
         "-safe", "0", "-i", str(lst), "-c", "copy", str(out)])


def mix_audio(voice: Path, out: Path, bgm: Path | None, bgm_db: float, duck: bool, total: float):
    if bgm and bgm.exists():
        if duck:
            # 有人声时把 BGM 压下去（sidechaincompress）
            fc = ("[1:a]volume=" + str(bgm_db) + "dB[b];"
                  "[b][0:a]sidechaincompress=threshold=0.05:ratio=8:attack=5:release=250[bg];"
                  "[0:a][bg]amix=inputs=2:duration=first:dropout_transition=0[out]")
            run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(voice),
                 "-stream_loop", "-1", "-i", str(bgm), "-filter_complex", fc,
                 "-map", "[out]", "-t", f"{total:.3f}", "-c:a", "aac", "-b:a", "192k", str(out)])
        else:
            fc = f"[1:a]volume={bgm_db}dB[b];[0:a][b]amix=inputs=2:duration=first:dropout_transition=0[out]"
            run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(voice),
                 "-stream_loop", "-1", "-i", str(bgm), "-filter_complex", fc,
                 "-map", "[out]", "-t", f"{total:.3f}", "-c:a", "aac", "-b:a", "192k", str(out)])
    else:
        run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(voice),
             "-c:a", "aac", "-b:a", "192k", str(out)])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--script", required=True)
    ap.add_argument("--media", default=None, help="素材目录（图片/视频，按文件名排序循环使用）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--ratio", default="9:16", choices=list(RATIOS))
    ap.add_argument("--voice", default="zh-CN-XiaoxiaoNeural")
    ap.add_argument("--rate", default="+8%")
    ap.add_argument("--volume", default="+0%")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--max-chars", type=int, default=12, help="单条字幕最多几个字")
    ap.add_argument("--max-sec", type=float, default=2.6, help="单条字幕最长停留秒数")
    ap.add_argument("--per-line", type=int, default=8, help="字幕手动换行宽度")
    ap.add_argument("--font", default="Microsoft YaHei")
    ap.add_argument("--font-size", type=int, default=0, help="0 = 按画布宽度自动")
    ap.add_argument("--margin-v", type=int, default=0, help="0 = 按画布高度自动")
    ap.add_argument("--bgm", default=None)
    ap.add_argument("--bgm-db", type=float, default=-18.0)
    ap.add_argument("--no-duck", action="store_true")
    ap.add_argument("--no-grade", action="store_true")
    ap.add_argument("--keep-temp", action="store_true")
    ap.add_argument("--segments-json", default=None, help="输出分镜/时间轴 JSON，便于比对参考视频")
    args = ap.parse_args()

    w, h = RATIOS[args.ratio]
    font_size = args.font_size or round(w * 0.058)
    margin_v = args.margin_v or round(h * 0.13)

    script_path = Path(args.script).resolve()
    out_path = Path(args.out).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = WORK / "build" / out_path.stem
    if tmp.exists():
        shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)

    lines = parse_script(script_path)
    print(f"[1/6] 文案 {len(lines)} 段")

    voice_mp3 = tmp / "voice.mp3"
    words = tts("\n".join(lines), args.voice, args.rate, voice_mp3)
    total = ffprobe_duration(voice_mp3)
    print(f"[2/6] 配音完成 {total:.2f}s，词级时间轴 {len(words)} 个")

    segs = align(lines, words)
    # 铺满整条音轨：段首留白补到上一段尾巴，最后一段补到音轨结束
    if segs[0].start > 0:
        segs[0].start = 0.0
    segs[-1].end = max(segs[-1].end, total)
    for i in range(len(segs) - 1):
        if segs[i + 1].start < segs[i].start:
            segs[i + 1].start = segs[i].start
        if segs[i].end < segs[i + 1].start:
            segs[i].end = segs[i + 1].start
    print("[3/6] 分镜：" + " | ".join(f"{s.duration:.1f}s" for s in segs))

    media = collect_media(Path(args.media).resolve()) if args.media else []
    if media:
        bad = [m for m in media if not is_decodable(m)]
        if bad:
            media = [m for m in media if m not in bad]
            print(f"[4/6] 跳过 {len(bad)} 个解不出画面的文件（损坏或不是图片/视频）："
                  f"{[b.name for b in bad][:6]}")
    if media:
        print(f"[4/6] 素材 {len(media)} 个：{[m.name for m in media][:6]}{' ...' if len(media) > 6 else ''}")
    else:
        print("[4/6] 无可用的素材，使用纯色底 + 字幕")

    clips = []
    for i, seg in enumerate(segs):
        m = media[i % len(media)] if media else None
        clip = tmp / f"clip_{i:03d}.mp4"
        render_clip(m, seg.duration, clip, w, h, args.fps, i, "cut", not args.no_grade)
        clips.append(clip)
    silent = tmp / "silent.mp4"
    concat(clips, silent, tmp)
    print(f"[5/6] 画面拼接完成 {ffprobe_duration(silent):.2f}s")

    ass = build_ass(segs, tmp / "subs.ass", w, h, args.font, font_size,
                    args.max_chars, args.max_sec, margin_v, args.per_line)
    audio = tmp / "audio.m4a"
    mix_audio(voice_mp3, audio, Path(args.bgm).resolve() if args.bgm else None,
              args.bgm_db, not args.no_duck, total)

    # 用相对路径喂 ass 滤镜，避开中文路径的转义地狱
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
         "-i", str(silent), "-i", str(audio),
         "-vf", f"ass={ass.relative_to(WORK).as_posix()}",
         "-map", "0:v", "-map", "1:a", "-t", f"{total:.3f}",
         "-c:v", "libx264", "-preset", "medium", "-crf", "19",
         "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
         "-movflags", "+faststart", str(out_path)], cwd=WORK)

    if args.segments_json:
        Path(args.segments_json).write_text(json.dumps(
            [{"i": i, "text": s.text, "start": round(s.start, 3), "end": round(s.end, 3),
              "duration": round(s.duration, 3),
              "media": (media[i % len(media)].name if media else None)} for i, s in enumerate(segs)],
            ensure_ascii=False, indent=2), encoding="utf-8")
    if not args.keep_temp:
        shutil.rmtree(tmp, ignore_errors=True)
    dur = ffprobe_duration(out_path)
    size = out_path.stat().st_size / 1048576
    print(f"[6/6] 成片 {out_path}  {w}x{h}  {dur:.2f}s  {size:.1f}MB")


if __name__ == "__main__":
    main()
