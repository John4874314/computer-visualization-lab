# -*- coding: utf-8 -*-
"""
重新生成 启动.bat（GBK + CRLF + 无 BOM）
------------------------------------------------------------
用脚本文件承载 bat 全文，避免 shell 多层转义吃掉 \\01 这类片段。
"""
import io
import os

BAT_BODY = r'''@echo off
chcp 936 >nul 2>&1
title 算法与数据结构可视化系统 - 启动器
color 0B

cd /d "%~dp0"

set "TARGET=%CD%\01-源码\index.html"

echo.
echo ============================================================
echo           算法与数据结构可视化系统
echo ============================================================
echo.
echo   正在打开系统首页...
echo.

if exist "%TARGET%" goto OPEN
goto NOTFOUND

:OPEN
start "" "%TARGET%"
echo   已在默认浏览器中打开。
echo.
echo   如未自动弹出，请手动双击: 01-源码\index.html
echo.
goto END

:NOTFOUND
echo   [错误] 未找到 01-源码\index.html
echo.
echo   请确认 01-源码 文件夹与本脚本位于同一目录下。
echo.
echo   按回车键退出...
pause >nul
goto END

:END
exit /b 0
'''

p = r'E:\计算机可视化实验室\01-算法与数据结构可视化\启动.bat'
text = BAT_BODY.replace('\r\n', '\n').replace('\n', '\r\n')
with open(p, 'wb') as f:
    f.write(text.encode('gbk'))

raw = open(p, 'rb').read()
print('字节数:', len(raw))
print('CRLF:', raw.count(b'\r\n'), ' 裸LF:', raw.count(b'\n') - raw.count(b'\r\n'))
print('BOM:', raw[:3] == b'\xef\xbb\xbf')
print('-' * 50)
for i, l in enumerate(raw.decode('gbk').split('\r\n'), 1):
    if 'TARGET' in l or l.startswith(':') or l.startswith('goto') or l.startswith('if exist'):
        print('%2d | %s' % (i, l))
