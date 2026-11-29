@echo off
chcp 936 >nul 2>&1
title 机器学习可视化 - 启动器
color 0B

cd /d "%~dp0"

rem ---------- 定位首页 ----------
rem 三种情形都要照顾到：
rem   1) 双击本目录下的 启动.bat（最常见）
rem   2) 把本脚本单独拖到实验室根目录，这时得去找 07 开头的子目录
rem   3) 子目录被改过名，只要名字里还带「机器学习」也能认出来
set "TARGET="
if exist "%~dp001-源码\index.html" set "TARGET=%~dp001-源码\index.html"
if defined TARGET goto OPEN

for /d %%d in ("%~dp007-*") do if exist "%%d\01-源码\index.html" set "TARGET=%%d\01-源码\index.html"
if defined TARGET goto OPEN

for /d %%d in ("%~dp0*机器学习*") do if exist "%%d\01-源码\index.html" set "TARGET=%%d\01-源码\index.html"
if defined TARGET goto OPEN

goto NOTFOUND

:OPEN
echo.
echo ============================================================
echo            机器学习可视化
echo ============================================================
echo.
echo   正在打开系统首页...
echo.
start "" "%TARGET%"
echo   已在默认浏览器中打开。
echo.
echo   如果浏览器没有自动弹出，请手动双击:
echo       01-源码\index.html
echo.
echo   五个页面：梯度下降 / 神经网络 / 卷积网络 /
echo             经典算法 / 说明
echo   全部图形都是原生 Canvas 自绘，断网、无任何依赖也能跑。
echo.
echo   本窗口 5 秒后自动关闭，或按任意键立即关闭。
timeout /t 5 >nul 2>&1
if errorlevel 1 pause >nul
goto END

:NOTFOUND
echo.
echo ============================================================
echo            机器学习可视化
echo ============================================================
echo.
echo   [错误] 没有找到 01-源码\index.html
echo.
echo   请确认满足下面任一条：
echo     1) 01-源码 文件夹与本脚本在同一个目录下
echo     2) 本脚本放在实验室根目录，且子目录名以 07- 开头
echo.
echo   按回车键退出...
pause >nul
goto END

:END
exit /b 0
