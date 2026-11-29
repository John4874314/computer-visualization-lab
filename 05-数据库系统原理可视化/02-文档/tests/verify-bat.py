# -*- coding: utf-8 -*-
"""
启动.bat 交付前自查（无法在本机实测 cmd 时的替代验证路线）

四组检查：
  1) 字节级三铁律：GBK 可解码 / 无 BOM / 裸 LF 为 0
     —— 三者缺一，双击就可能一闪而过（见 windows-bat-launcher 技能）
  2) goto 落穿检查：每个 :label 段是否在末尾显式跳走（goto / exit）
     —— 少了这一步会顺流执行下一段，打印出相反的结论
  3) 标签配对：所有 goto 的目标标签必须真的存在
  4) 引用完整性：bat 里提到的一切 %~dp0 相对路径是否真实存在

（第五组的「目录兜底」检查已并入第四组：把 for /d 的 %~dp0NN-* 
 通配目录也当成一条引用去校验，兜底那条路断了会直接走进 NOTFOUND。）

用法：直接在本目录下运行本脚本即可，路径全部相对于脚本自身推导。
"""
import os, re, sys

# 本文件在 <项目>/02-文档/tests/ 下，往上三级就是项目根
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
PROJ_DIR = os.path.dirname(os.path.dirname(TESTS_DIR))
BAT = os.path.join(PROJ_DIR, "启动.bat")

ok = True
def chk(name, cond, detail=""):
    global ok
    print(("  [OK]   " if cond else "  [FAIL] ") + name + (("  -> " + detail) if detail else ""))
    if not cond:
        ok = False

if not os.path.isfile(BAT):
    print("[FAIL] 找不到启动.bat：" + BAT)
    sys.exit(1)

raw = open(BAT, "rb").read()

print("=" * 60)
print("一、字节级三铁律")
print("=" * 60)
chk("无 BOM", raw[:3] != b"\xef\xbb\xbf", repr(raw[:3]))
chk("裸 LF 为 0（全为 CRLF）", raw.count(b"\n") == raw.count(b"\r\n"),
    "LF=%d CRLF=%d" % (raw.count(b"\n"), raw.count(b"\r\n")))
try:
    text = raw.decode("gbk")
    chk("GBK 可解码", True, "共 %d 字符" % len(text))
except Exception as e:
    chk("GBK 可解码", False, str(e))
    sys.exit(1)

lines = text.split("\r\n")

print()
print("=" * 60)
print("二、goto 落穿检查（每段末尾必须显式跳走）")
print("=" * 60)
segs, cur = [], None
for ln in lines:
    s = ln.strip()
    if s.startswith(":") and not s.startswith("::"):
        cur = {"label": s, "body": []}
        segs.append(cur)
    elif cur is not None:
        cur["body"].append(s)
for sg in segs:
    body = [b for b in sg["body"] if b and not b.lower().startswith("rem")]
    tail = body[-1].lower() if body else ""
    good = tail.startswith("goto ") or tail.startswith("exit")
    chk("段 %-12s 末尾为跳转指令" % sg["label"], good,
        "实际末行: %s" % (body[-1] if body else "(空)"))

print()
print("=" * 60)
print("三、标签配对（goto 目标必须存在）")
print("=" * 60)
defined = set(sg["label"].lower().lstrip(":") for sg in segs)
targets = set()
for ln in lines:
    s = ln.strip().lower()
    if s.startswith("goto ") and not s.startswith("goto :eof"):
        targets.add(s[5:].strip().lstrip(":"))
for t in sorted(targets):
    chk("goto %-10s 有对应标签" % t, t in defined, "已定义: " + ", ".join(sorted(defined)))
missing = [t for t in targets if t not in defined]
chk("无悬空 goto", not missing, ", ".join(missing))

print()
print("=" * 60)
print("四、引用完整性（%~dp0 相对路径是否存在）")
print("=" * 60)
refs = set()
for ln in lines:
    for m in re.findall(r'%~dp0([^"\\]+\\[^"]+\.html)', ln):
        refs.add(m)
    for m in re.findall(r'"%%d\\([^"]+\\[^"]+\.html)"', ln):
        refs.add(m)
for r in sorted(refs):
    p = os.path.join(PROJ_DIR, r)
    chk("路径存在 %-26s" % r, os.path.isfile(p), p)

# for /d 里用的通配目录：本脚本会被拖到实验室根目录当兜底用，
# 这条路上如果匹配不到目录就会掉进 NOTFOUND。
# 注意不能只看项目目录内部——那里 `05-*` 会命中「05-构建产物」，
# 而它里面并没有 01-源码\index.html。真正该满足的条件是：
# 「在项目目录 或 它的上一级里，能找到一个以该前缀开头、且内部有首页的目录」。
#
# 坑：原先的正则写成 r'%~dp0([^"\\]*\*)'，星号落在捕获组之外，
# 于是 `%~dp004-*` 捕获到的是 `04-`，后面 `^\d\d-\*$` 永远匹配不上，
# 每次只会打印一条 [INFO] 跳过 —— 这条检查其实是失效的。
# 通配符必须包进捕获组，检查才真的在跑。
pats = set()
for ln in lines:
    for m in re.findall(r'%~dp0(\d\d-\*)', ln):
        pats.add(m)
for p in sorted(pats):
    if not re.match(r"^\d\d-\*$", p):
        print("  [INFO] 通配 %s 是模糊兜底，跳过严格校验" % p)
        continue
    hits = []
    for root, where in ((PROJ_DIR, "项目内"), (os.path.dirname(PROJ_DIR), "上一级")):
        if not os.path.isdir(root):
            continue
        for d in os.listdir(root):
            if d.startswith(p[:2]) and os.path.isfile(os.path.join(root, d, "01-源码", "index.html")):
                hits.append(where + "/" + d)
    chk("通配目录 %-6s 能指向真正的首页" % p, len(hits) > 0, "命中: " + (", ".join(hits) or "(无)"))

print()
print("=" * 60)
print("总体：" + ("全部通过 ✓" if ok else "存在失败项 ✗"))
print("=" * 60)
sys.exit(0 if ok else 1)
