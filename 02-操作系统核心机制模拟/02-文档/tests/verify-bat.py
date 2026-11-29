# -*- coding: utf-8 -*-
r"""
两个项目的启动器真实执行验证
------------------------------------------------------------
关键教训（务必保留 newline=''）：
  io.open(path, 'r', encoding='gbk') 默认 newline=None 会触发 universal newlines，
  把 CRLF 静默转成 LF；再二进制写回后临时 bat 变成 LF-only，
  cmd 解析 goto 标签就会错乱（表现为标签名残缺、行首被吃掉）。
  读取时必须 newline='' 以保留原始 CRLF。
"""
import io
import os
import shutil
import subprocess
import tempfile

PROJECTS = [
    (r'E:\计算机可视化实验室\01-算法与数据结构可视化', '项目一 算法与数据结构可视化'),
    (r'E:\计算机可视化实验室\02-操作系统核心机制模拟', '项目二 操作系统核心机制模拟'),
]

results = []

for root, label in PROJECTS:
    bat = os.path.join(root, '启动.bat')
    target = os.path.join(root, '01-源码', 'index.html')

    print('=' * 62)
    print(label)
    print('=' * 62)
    print('  启动器存在:', os.path.exists(bat))
    print('  目标网页存在:', os.path.exists(target))
    if not (os.path.exists(bat) and os.path.exists(target)):
        results.append((label, False, '文件缺失'))
        continue

    with io.open(bat, 'r', encoding='gbk', newline='') as f:
        content = f.read()

    safe = content.replace('start "" "%TARGET%"', 'echo [模拟] 将打开: %TARGET%')
    safe = safe.replace('pause >nul', 'rem pause-not-blocking')

    # 场景 A：正常目录（走 OPEN 分支）
    tmpA = os.path.join(root, '_verify_open.bat')
    with open(tmpA, 'wb') as f:
        f.write(safe.encode('gbk'))
    rawA = open(tmpA, 'rb').read()
    crlf_ok = rawA.count(b'\n') == rawA.count(b'\r\n')

    ra = subprocess.run(['cmd', '/c', tmpA], capture_output=True, cwd=root, timeout=20)
    outA = ra.stdout.decode('gbk', errors='replace')
    errA = ra.stderr.decode('gbk', errors='replace').strip()
    os.remove(tmpA)

    open_ok = (ra.returncode == 0 and not errA and '01-源码' in outA)

    # 场景 B：缺 01-源码 的目录（走 NOTFOUND 分支）
    d = tempfile.mkdtemp(prefix='bat_nf_')
    tmpB = os.path.join(d, '启动.bat')
    with open(tmpB, 'wb') as f:
        f.write(safe.encode('gbk'))
    rb = subprocess.run(['cmd', '/c', tmpB], capture_output=True, cwd=d, timeout=20)
    outB = rb.stdout.decode('gbk', errors='replace')
    errB = rb.stderr.decode('gbk', errors='replace').strip()
    shutil.rmtree(d, ignore_errors=True)

    notfound_ok = (rb.returncode == 0 and not errB and '未找到' in outB)

    print()
    print('  [临时文件] CRLF 规范:', crlf_ok, ' 裸LF:', rawA.count(b'\n') - rawA.count(b'\r\n'))
    print('  [OPEN 分支] 退出码 %s，无 stderr: %s' % (ra.returncode, not errA))
    print('     输出摘录:', outA.strip().replace('\n', ' | ')[:90])
    print('  [NOTFOUND 分支] 退出码 %s，无 stderr: %s' % (rb.returncode, not errB))
    print('     输出摘录:', outB.strip().replace('\n', ' | ')[:90])
    print('  结论:', '通过' if (crlf_ok and open_ok and notfound_ok) else '不通过')
    results.append((label, crlf_ok and open_ok and notfound_ok, ''))

print()
print('=' * 62)
allok = all(r[1] for r in results)
for label, ok, why in results:
    print(('  ✓ ' if ok else '  ✗ ') + label + ('  ' + why if why else ''))
print()
print('总判定:', '两个启动器均正常' if allok else '存在异常')
