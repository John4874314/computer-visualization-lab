@echo off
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
