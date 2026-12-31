"""统计 DSH 会话的真实 token 消耗与"模型空转"时段。

用法：
  python tools/session_usage.py                      # 自动找当前工作区最近的会话
  python tools/session_usage.py <session.v4.jsonl.zstd>
  python tools/session_usage.py --idle 300           # 空闲判定阈值（秒）

数据来源：~/.dsh/sessions/<工作区>/<会话id>/session.v4.jsonl.zstd
每条 assistant/message 都带 usage 字段：
  inputTokens     本次新增（未命中缓存）的输入 token
  outputTokens    本次生成 token（思考 + 正文）
  cacheReadTokens 命中缓存的输入 token（便宜得多）
  totalTokens     本次上下文总量 = 三者之和
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path


def decompress(path: Path) -> bytes:
    if path.suffix == ".zstd":
        from compression import zstd  # Python 3.14 内置
        return zstd.decompress(path.read_bytes())
    return path.read_bytes()


def session_root() -> Path:
    return Path(os.environ.get("USERPROFILE", Path.home())) / ".dsh" / "sessions"


def find_latest(workspace: Path) -> Path:
    """把工作区路径编码成 DSH 的目录名，再取最新写入的会话。"""
    drive = workspace.drive.rstrip(":").replace("\\", "")
    parts = [p for p in workspace.parts[1:] if p not in ("\\", "/")]
    # 非 ASCII 字符按 DSH 的规则转成 ~XXXX 形式
    enc = []
    for p in parts:
        out = ""
        for ch in p:
            if ch.isascii() and (ch.isalnum() or ch in "-_."):
                out += ch
            elif ch in ("\\", "/", " "):
                out += "-"
            else:
                out += "~" + format(ord(ch), "04X")
        enc.append(out)
    name = "--" + "-".join([drive] + enc) + "--"
    root = session_root() / name
    if not root.exists():
        cands = [d for d in session_root().iterdir() if d.is_dir()]
        raise SystemExit(f"找不到工作区会话目录：{root}\n现有：{chr(10).join(str(c) for c in cands)}")
    files = sorted(root.rglob("session.v4.jsonl*.zstd"), key=lambda p: p.stat().st_mtime)
    if not files:
        raise SystemExit(f"{root} 下没有会话文件")
    return files[-1]


def hm(ms: float) -> str:
    return datetime.fromtimestamp(ms / 1000).strftime("%H:%M:%S")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("session", nargs="?", help="session.v4.jsonl.zstd 或已解压的 jsonl")
    ap.add_argument("--idle", type=float, default=300, help="空闲判定阈值（秒），默认 300")
    ap.add_argument("--workspace", default=".", help="工作区路径，用于自动找会话")
    ap.add_argument("--timeline", action="store_true", help="打印每次调用的明细")
    args = ap.parse_args()

    path = Path(args.session).expanduser() if args.session else find_latest(Path(args.workspace).resolve())
    raw = decompress(path).decode("utf-8", "replace")

    calls = []          # 每次模型调用
    turns = {}
    for line in raw.splitlines():
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if obj.get("type") == "turn/start":
            d = obj.get("data", {})
            turns.setdefault(d.get("turn"), {})["start"] = obj.get("time")
        elif obj.get("type") == "turn/end":
            d = obj.get("data", {})
            turns.setdefault(d.get("turn"), {})["end"] = obj.get("time")
        elif obj.get("type") == "assistant/message":
            d = obj.get("data", {})
            u = d.get("usage")
            if not u:
                continue
            calls.append({
                "time": obj.get("time"),
                "turn": d.get("turn"),
                "step": d.get("step"),
                "in": u.get("inputTokens", 0),
                "out": u.get("outputTokens", 0),
                "cache": u.get("cacheReadTokens", 0),
                "ctx": u.get("totalTokens", 0),
            })

    if not calls:
        raise SystemExit("这个会话里没有带 usage 的记录")

    calls.sort(key=lambda c: c["time"] or 0)
    tot_in = sum(c["in"] for c in calls)
    tot_out = sum(c["out"] for c in calls)
    tot_cache = sum(c["cache"] for c in calls)
    peak = max(c["ctx"] for c in calls)

    print(f"会话文件：{path}")
    print(f"模型调用次数：{len(calls)}　时间跨度：{hm(calls[0]['time'])} → {hm(calls[-1]['time'])}\n")

    print("token 合计")
    print(f"  输出（含思考过程）：{tot_out:>9,}")
    print(f"  新增输入          ：{tot_in:>9,}")
    print(f"  缓存复用的输入     ：{tot_cache:>9,}   （命中缓存，单价低得多）")
    print(f"  上下文峰值         ：{peak:>9,} token")
    print(f"  全部计费量（新增输入+输出）：{tot_in + tot_out:,}\n")

    print("按轮次")
    for t in sorted(turns):
        cs = [c for c in calls if c["turn"] == t]
        if not cs:
            continue
        st, en = turns[t].get("start"), turns[t].get("end")
        cost = sum(c["in"] + c["out"] for c in cs)
        span = f"{(en - st) / 60000:.1f} 分钟" if st and en else "未结束"
        print(f"  turn {t}：调用 {len(cs):>3} 次　新增输入+输出 {cost:>8,}　{span}")

    # 空闲时段：相邻两次模型调用之间的长间隔 —— 这期间模型没有生成，不产生 token
    print(f"\n模型空转时段（间隔 > {args.idle:.0f} 秒，这段时间没有任何模型调用）")
    idle_total = 0.0
    found = False
    for a, b in zip(calls, calls[1:]):
        gap = (b["time"] - a["time"]) / 1000
        if gap > args.idle:
            found = True
            idle_total += gap
            print(f"  {hm(a['time'])} → {hm(b['time'])}　{gap / 60:.1f} 分钟"
                  f"　（前一次是 turn {a['turn']} step {a['step']}，之后直接跳到 step {b['step']}）")
    if not found:
        print("  无：模型调用之间没有出现过长时间空档")
    print(f"  空转合计：{idle_total / 60:.1f} 分钟，期间消耗 0 token")

    if args.timeline:
        print("\n调用明细")
        for c in calls:
            print(f"  {hm(c['time'])}  turn {c['turn']} step {c['step']:<3}"
                  f" 输入 {c['in']:>6,}  输出 {c['out']:>5,}  缓存 {c['cache']:>7,}  上下文 {c['ctx']:>7,}")


if __name__ == "__main__":
    main()
