@echo off
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.local\bin;%PATH%"
echo Membuka dashboard StockAI di http://127.0.0.1:8000 ...
echo (Tutup jendela ini untuk mematikan dashboard)
start "" http://127.0.0.1:8000
uv run stockai web
pause
