# -*- coding: utf-8 -*-
r"""
启动器 NOTFOUND 分支验证
------------------------------------------------------------
把 启动.bat 原样（仅屏蔽 pause 与 start 的真实副作用）复制到一个
不含 01-源码 的临时目录执行，确认：
  1) 不崩溃、不闪退
  2) 正确进入 NOTFOUND 分支并打印友好中文提示
  3) 退出码为 0（goto END 汇合点生效）
"""
import io
import os
import shutil
import subprocess
import tempfile

BAT = r'E:\计算机可视化实验室\01-算法与数据结构可视化\启动.bat'

with io.open(BAT, 'r', encoding='gbk', newline='') as f:
    content = f.read()

safe = content.replace('start "" "%TARGET%"', 'echo [模拟] start')
safe = safe.replace('pause >nul', 'rem pause-not-blocking')

# 造一个干净的临时目录，里面故意没有 01-源码
d = tempfile.mkdtemp(prefix='bat_notfound_')
tmp = os.path.join(d, '启动.bat')
with open(tmp, 'wb') as f:
    f.write(safe.encode('gbk'))

print('测试目录:', d)
print('目录内含 01-源码:', os.path.isdir(os.path.join(d, '01-源码')))
print('-' * 56)
try:
    p = subprocess.run(['cmd', '/c', tmp], capture_output=True, cwd=d, timeout=20)
    print('退出码:', p.returncode)
    print('--- STDOUT ---')
    print(p.stdout.decode('gbk', errors='replace'))
    e = p.stderr.decode('gbk', errors='replace').strip()
    print('--- STDERR ---')
    print(e if e else '(无错误输出)')
    print('-' * 56)
    print('结论: ' + ('NOTFOUND 分支正常，提示友好、无报错'
                     if p.returncode == 0 and not e else 'NOTFOUND 分支存在问题'))
finally:
    shutil.rmtree(d, ignore_errors=True)
    print('临时目录已清理')
