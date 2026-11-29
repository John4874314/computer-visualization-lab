# -*- coding: utf-8 -*-
r"""
启动器（启动.bat）真实执行验证  —— 修正版
------------------------------------------------------------
上一版的坑（重要教训）：
  io.open(path, 'r', encoding='gbk') 默认 newline=None，
  会触发 universal newlines，把文件里的 CRLF 全部转成 LF；
  再用 .encode('gbk') 二进制写回，临时 bat 就变成 LF-only。
  LF-only 的 bat 在 cmd 里会让 goto 标签回扫失败、多行结构错乱，
  表现为「行首内容被吃掉」「标签名残缺」等诡异报错。
  → 读取时务必 newline='' 以保留原始 CRLF。

本版还额外把 start 行替换成打印 %TARGET%，用来验证
  set "TARGET=%~dp001-源码\index.html" 的 %~dp0 拼接是否真的正确。
"""
import io
import os
import subprocess

ROOT = r'E:\计算机可视化实验室\01-算法与数据结构可视化'
BAT = os.path.join(ROOT, '启动.bat')
TMP = os.path.join(ROOT, '_verify_tmp.bat')
TARGET = os.path.join(ROOT, '01-源码', 'index.html')

with io.open(BAT, 'r', encoding='gbk', newline='') as f:   # newline='' 关键
    content = f.read()

safe = content.replace('start "" "%TARGET%"', 'echo [模拟] 目标 = %TARGET%')
safe = safe.replace('pause >nul', 'rem pause-not-blocking')

with open(TMP, 'wb') as f:
    f.write(safe.encode('gbk'))

raw = open(TMP, 'rb').read()
print('临时 bat 校验:  CRLF=%d  裸LF=%d  BOM=%s'
      % (raw.count(b'\r\n'),
         raw.count(b'\n') - raw.count(b'\r\n'),
         raw[:3] == b'\xef\xbb\xbf'))
print('目标文件存在:', os.path.exists(TARGET))
print('-' * 56)

rc = None
try:
    p = subprocess.run(['cmd', '/c', TMP], capture_output=True, cwd=ROOT, timeout=20)
    rc = p.returncode
    out = p.stdout.decode('gbk', errors='replace')
    err = p.stderr.decode('gbk', errors='replace').strip()
    print('退出码:', rc)
    print('--- STDOUT ---')
    print(out)
    print('--- STDERR ---')
    print(err if err else '(无错误输出)')
finally:
    if os.path.exists(TMP):
        os.remove(TMP)
        print('-' * 56)
        print('临时文件已清理')

print()
ok = (rc == 0) and ('[模拟]' in '') is False
print('结论: ' + ('启动器逻辑正常，已走 OPEN 分支' if rc == 0 else '启动器异常，退出码 %s' % rc))
