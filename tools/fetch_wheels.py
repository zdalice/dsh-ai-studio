"""绕过 pip：直接从 PyPI 下载 wheel 并解包到目标目录。

本机 pip 在沙箱下写 `*.whl.metadata` 会被拒绝（Errno 13），故自行解析依赖。
用法：python tools/fetch_wheels.py --target tools/pylibs --wheel-dir tools/wheels yt-dlp edge-tts
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
import zipfile
from email.parser import Parser

PYPI = "https://pypi.org/pypi/{name}/json"
PY_VER = sys.version_info
PY_TAG = f"cp{PY_VER.major}{PY_VER.minor}"
PLATFORM = "win_amd64" if sys.maxsize > 2**32 else "win32"


def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "dsh-wheel-fetcher/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def version_key(v: str):
    parts = re.split(r"[.\-+]", v)
    out = []
    for p in parts:
        if p.isdigit():
            out.append((1, int(p), ""))
        else:
            m = re.match(r"^(\d+)(.*)$", p)
            if m:
                out.append((1, int(m.group(1)), m.group(2)))
            else:
                out.append((0, 0, p))
    return out


def parse_tags(filename: str):
    stem = filename[:-4]  # strip .whl
    bits = stem.split("-")
    if len(bits) < 5:
        return None
    pytag, abitag, plat = bits[-3], bits[-2], bits[-1]
    return pytag, abitag, plat


def wheel_rank(filename: str):
    """越小越好；None 表示不可用。"""
    t = parse_tags(filename)
    if not t:
        return None
    pytag, abitag, plat = t
    if plat not in ("any", PLATFORM):
        return None
    # 自由线程构建（cp3xx t）与本机 GIL 构建 ABI 不兼容，直接排除
    free_threaded = bool(__import__("sysconfig").get_config_var("Py_GIL_DISABLED"))
    if abitag.endswith("t") != free_threaded:
        return None
    py_opts = pytag.split(".")
    if "py3" in py_opts or "py2.py3" in py_opts:
        return 30
    cur = PY_VER.major * 100 + PY_VER.minor
    for p in py_opts:
        m = re.match(r"^cp(\d)(\d+)$", p)
        if not m:
            continue
        ver = int(m.group(1)) * 100 + int(m.group(2))
        if p == PY_TAG:
            return 0
        if abitag == "abi3" and ver <= cur:
            return 20
    return None


def pick_file(pkg_json: dict):
    version = pkg_json["info"]["version"]
    files = pkg_json.get("urls") or pkg_json["releases"].get(version, [])
    cands = []
    for f in files:
        if not f["filename"].endswith(".whl"):
            continue
        r = wheel_rank(f["filename"])
        if r is None:
            continue
        cands.append((r, version_key(version), f))
    if not cands:
        return None
    cands.sort(key=lambda c: (c[0], c[1]), reverse=False)
    # 同一 rank 取版本最高
    best_rank = cands[0][0]
    same = [c for c in cands if c[0] == best_rank]
    same.sort(key=lambda c: c[1], reverse=True)
    return same[0][2]


def requires_from_wheel(path: str):
    with zipfile.ZipFile(path) as z:
        meta = [n for n in z.namelist() if n.endswith(".dist-info/METADATA")]
        if not meta:
            return [], None, None
            # 返回 (依赖, 规范名, 版本)
        raw = z.read(meta[0]).decode("utf-8", "replace")
    msg = Parser().parsestr(raw)
    name = msg.get("Name")
    ver = msg.get("Version")
    deps = []
    for d in msg.get_all("Requires-Dist") or []:
        if "extra ==" in d:
            continue
        d = d.split(";")[0].strip()
        m = re.match(r"^([A-Za-z0-9._\-]+)", d)
        if m:
            deps.append(m.group(1))
    return deps, name, ver


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--wheel-dir", required=True)
    ap.add_argument("packages", nargs="+")
    args = ap.parse_args()

    target = os.path.abspath(args.target)
    wdir = os.path.abspath(args.wheel_dir)
    os.makedirs(target, exist_ok=True)
    os.makedirs(wdir, exist_ok=True)

    queue = list(args.packages)
    seen, wheels = set(), []

    while queue:
        raw = queue.pop(0)
        key = raw.lower().replace("_", "-")
        if key in seen:
            continue
        seen.add(key)
        try:
            pj = fetch_json(PYPI.format(name=raw))
        except Exception as e:
            print(f"  !! 查询失败 {raw}: {e}")
            continue
        f = pick_file(pj)
        if not f:
            print(f"  !! 找不到合适的 wheel: {raw} {pj['info']['version']}")
            continue
        dest = os.path.join(wdir, f["filename"])
        if not os.path.exists(dest):
            req = urllib.request.Request(f["url"], headers={"User-Agent": "dsh-wheel-fetcher/1.0"})
            with urllib.request.urlopen(req, timeout=180) as r, open(dest, "wb") as out:
                out.write(r.read())
        deps, name, ver = requires_from_wheel(dest)
        print(f"  OK {name} {ver}  ({f['filename']})  依赖 {len(deps)}")
        wheels.append(dest)
        for d in deps:
            if d.lower().replace("_", "-") not in seen:
                queue.append(d)

    print(f"\n解包 {len(wheels)} 个 wheel -> {target}")
    for w in wheels:
        with zipfile.ZipFile(w) as z:
            z.extractall(target)
    print("完成")


if __name__ == "__main__":
    main()
