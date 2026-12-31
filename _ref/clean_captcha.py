"""把验证码图片做阈值处理，去掉彩色背景噪点，只保留深色主字符，并放大 4 倍。

用法：python clean_captcha.py <输入png> <输出前缀>
会输出 <前缀>-a.png / -b.png / -c.png 三种阈值，便于挑选最清晰的一张。
"""
import sys
from PIL import Image

src = sys.argv[1]
prefix = sys.argv[2]

im = Image.open(src).convert('RGB')
w, h = im.size
px = im.load()

# 三种阈值：(高阈值保留更多笔画, 低阈值只剩最深的笔画)
variants = [('a', 150), ('b', 115), ('c', 90)]

for tag, thr in variants:
    out = Image.new('RGB', (w, h), 'white')
    op = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            # 背景噪点是浅色彩色，主字符是深棕色/黑色
            if lum < thr:
                op[x, y] = (0, 0, 0)
            elif lum < thr + 35:
                op[x, y] = (170, 170, 170)
            else:
                op[x, y] = (255, 255, 255)
    out = out.resize((w * 4, h * 4), Image.LANCZOS)
    dst = f'{prefix}-{tag}.png'
    out.save(dst)
    print(f'{dst}  thr={thr}  size={out.size}')
