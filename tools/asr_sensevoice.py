"""本地语音识别：SenseVoice ONNX + sherpa-onnx（完全离线，不花钱）。

模型是 DSH 自己下载的（~/.dsh/speech-to-text/sensevoice/），这里直接复用，
不需要任何 API key，也不联网。

用法（会自动切换到能跑 sherpa-onnx 的 Python 3.12 解释器）：
  python tools/asr_sensevoice.py --audio ref.mp4
  python tools/asr_sensevoice.py --audio ref.mp4 --out ref_analysis/transcript.md
  python tools/asr_sensevoice.py --audio ref.mp4 --no-vad     # 不分段，整段识别
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

WORK = Path(__file__).resolve().parent.parent
DSH_HOME = Path(os.environ.get("DSH_HOME", Path.home() / ".dsh")).expanduser()
PY312 = DSH_HOME / "dsh-runtimes" / "dsh-primary-runtime" / "dependencies" / "python" / "python.exe"
PYLIBS312 = WORK / "tools" / "pylibs312"
MODEL_DIR = DSH_HOME / "speech-to-text" / "sensevoice" / "models" / "sensevoice-onnx"
VAD_MODEL = DSH_HOME / "speech-to-text" / "sensevoice" / "models" / "silero" / "silero_vad.onnx"
SAMPLE_RATE = 16000


def ensure_runtime():
    """sherpa-onnx 只有 3.12 的轮子，这里自动换成 3.12 解释器再跑。"""
    try:
        import sherpa_onnx  # noqa: F401
        return
    except ImportError:
        pass
    if not PY312.exists():
        raise SystemExit(f"找不到 3.12 解释器：{PY312}")
    if Path(sys.executable).resolve() == PY312.resolve():
        raise SystemExit(
            "sherpa-onnx 装不上或路径不对。\n"
            f"请确认 {PYLIBS312} 存在，并用 PYTHONPATH 指向它。"
        )
    env = dict(os.environ)
    prev = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(PYLIBS312) + (os.pathsep + prev if prev else "")
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    # 用子进程接力而不是 os.execve：Windows 上 execve 换进程会让采集端丢输出
    rc = subprocess.run([str(PY312), str(Path(__file__).resolve()), *sys.argv[1:]],
                        env=env).returncode
    sys.exit(rc)


def to_wav(audio: Path, out: Path) -> Path:
    """统一转成 16k 单声道 16bit PCM——SenseVoice 只吃这个。"""
    out.parent.mkdir(parents=True, exist_ok=True)
    p = subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(audio),
         "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le", str(out)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if p.returncode != 0:
        raise SystemExit("ffmpeg 转码失败：\n" + p.stdout.decode("utf-8", "replace")[-1500:])
    return out


def read_wav(path: Path):
    with wave.open(str(path), "rb") as w:
        assert w.getnchannels() == 1 and w.getframerate() == SAMPLE_RATE
        n = w.getnframes()
        import array
        a = array.array("h")
        a.frombytes(w.readframes(n))
    return [s / 32768.0 for s in a]


def build_recognizer(use_itn: bool = True):
    import sherpa_onnx

    kwargs = dict(
        model=str(MODEL_DIR / "model.int8.onnx"),
        tokens=str(MODEL_DIR / "tokens.txt"),
        num_threads=4,
        use_itn=use_itn,
        debug=False,
    )
    for extra in ({"language": "zh"}, {}):
        try:
            return sherpa_onnx.OfflineRecognizer.from_sense_voice(**kwargs, **extra)
        except TypeError:
            continue
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(**kwargs)


def decode(recognizer, samples):
    s = recognizer.create_stream()
    s.accept_waveform(SAMPLE_RATE, samples)
    recognizer.decode_stream(s)
    return s.result.text.strip()


def segments_with_vad(samples):
    """用 silero VAD 切出说话段，顺便拿到每句的起止时间（拆解参考视频时很有用）。"""
    import sherpa_onnx

    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = str(VAD_MODEL)
    cfg.silero_vad.threshold = 0.5
    cfg.silero_vad.min_silence_duration = 0.25
    cfg.silero_vad.min_speech_duration = 0.25
    cfg.silero_vad.max_speech_duration = 20.0
    cfg.sample_rate = SAMPLE_RATE
    vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=60)

    win = 512
    out = []
    for i in range(0, len(samples), win):
        vad.accept_waveform(samples[i:i + win])
        while not vad.empty():
            seg = vad.front
            out.append((seg.start / SAMPLE_RATE, len(seg.samples) / SAMPLE_RATE, list(seg.samples)))
            vad.pop()
    vad.flush()
    while not vad.empty():
        seg = vad.front
        out.append((seg.start / SAMPLE_RATE, len(seg.samples) / SAMPLE_RATE, list(seg.samples)))
        vad.pop()
    return out


def fmt_ts(t: float) -> str:
    return f"{int(t // 60)}:{t % 60:05.2f}"


def main():
    ensure_runtime()

    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True, help="任意音视频文件（ffmpeg 能解的就行）")
    ap.add_argument("--out", help="把转写结果写成 markdown")
    ap.add_argument("--json", dest="json_out", help="把分段结果写成 json")
    ap.add_argument("--no-vad", action="store_true", help="不用 VAD 分段，整段送进模型")
    ap.add_argument("--no-itn", action="store_true", help="关闭数字/标点逆归一化")
    args = ap.parse_args()

    src = Path(args.audio).resolve()
    if not src.exists():
        raise SystemExit(f"找不到文件：{src}")
    if not MODEL_DIR.exists():
        raise SystemExit(f"找不到 SenseVoice 模型：{MODEL_DIR}")

    wav = WORK / "build" / "asr" / (src.stem + ".16k.wav")
    to_wav(src, wav)
    samples = read_wav(wav)
    dur = len(samples) / SAMPLE_RATE
    print(f"音频 {dur:.2f}s -> {wav}")

    recognizer = build_recognizer(use_itn=not args.no_itn)

    if args.no_vad or not VAD_MODEL.exists():
        text = decode(recognizer, samples)
        segs = [{"start": 0.0, "end": dur, "text": text}]
    else:
        raw = segments_with_vad(samples)
        print(f"VAD 切出 {len(raw)} 段")
        segs = []
        for st, length, s in raw:
            segs.append({"start": round(st, 2), "end": round(st + length, 2),
                         "text": decode(recognizer, s)})
        if not segs:
            segs = [{"start": 0.0, "end": dur, "text": decode(recognizer, samples)}]

    full = "".join(s["text"] for s in segs)
    print("\n--- 转写结果 ---")
    for s in segs:
        print(f"[{fmt_ts(s['start'])} - {fmt_ts(s['end'])}] {s['text']}")
    print(f"\n共 {len(full)} 字")

    if args.json_out:
        p = Path(args.json_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({"audio": str(src), "duration": round(dur, 2),
                                 "segments": segs, "text": full},
                                ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"已写出 {p}")
    if args.out:
        p = Path(args.out)
        p.parent.mkdir(parents=True, exist_ok=True)
        lines = [f"# 口播转写：{src.name}", "",
                 f"- 时长：{dur:.2f}s　说话段：{len(segs)}　字数：{len(full)}",
                 "- 模型：SenseVoice-Small (int8 ONNX) + silero VAD，本地推理，免费", "",
                 "| 入点 | 出点 | 文本 |", "|---|---|---|"]
        lines += [f"| {fmt_ts(s['start'])} | {fmt_ts(s['end'])} | {s['text']} |" for s in segs]
        lines += ["", "## 全文", "", full, ""]
        p.write_text("\n".join(lines), encoding="utf-8")
        print(f"已写出 {p}")


if __name__ == "__main__":
    main()
