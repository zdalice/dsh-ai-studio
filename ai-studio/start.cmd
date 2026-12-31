@echo off
chcp 936 >nul
cd /d "%~dp0"

if not exist "apps\api\dist\main.js" goto nobuild

echo ================================================
echo   AI 创作台
echo.
echo   地址     http://127.0.0.1:3210
echo   管理员   admin / admin12345
echo.
echo   这个窗口就是服务本身，关掉它服务就停了。
echo ================================================
echo.

start "" http://127.0.0.1:3210
node "apps\api\dist\main.js"

echo.
echo 服务已退出。若提示端口被占用，说明已有一个窗口在运行，先关掉那个。
pause
exit /b 0

:nobuild
echo [!] 还没有构建产物。
echo     请先在本目录执行：pnpm install
echo     然后执行：        pnpm build
echo.
pause
exit /b 1
