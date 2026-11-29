# -*- coding: utf-8 -*-
"""
启动.bat 交付前自查（无法在本机实测 cmd 时的替代验证路线）

四组检查：
  1) 字节级三铁律：GBK 可解码 / 无 BOM / 裸 LF 为 0
  2) goto 落穿检查：每个 :label 段是否在末尾显式跳走（goto / exit）
     —— 少了这一步会顺流执行下一段，打印出相反的结论
  3) 标签配对：所有 goto 的目标标签必须真的存在
  4) 引用完整性：bat 里提到的一切 %~dp0 相对路径是否真实存在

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

print()
print("=" * 60)
print("总体：" + ("全部通过 ✓" if ok else "存在失败项 ✗"))
print("=" * 60)
sys.exit(0 if ok else 1)
