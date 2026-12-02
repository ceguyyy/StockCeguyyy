@echo off
cd /d "%~dp0"
echo === StockAI installer ===
where uv >nul 2>nul
if errorlevel 1 (
  echo [1/4] Install uv...
  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
  set "PATH=%USERPROFILE%\.local\bin;%PATH%"
) else (
  echo [1/4] uv sudah ada.
)
echo [2/4] Install dependency (versi persis dari uv.lock, bisa 1-2 GB)...
uv sync --frozen --python 3.12
if errorlevel 1 ( echo GAGAL install dependency. & pause & exit /b 1 )
if not exist .env (
  copy .env.example .env >nul
  echo [3/4] File .env dibuat.
) else (
  echo [3/4] .env sudah ada.
)
echo [4/4] Setup AI: pilih provider (9router / gemini) dan model...
uv run stockai llm setup
if errorlevel 1 (
  echo Setup AI belum selesai. Nyalakan 9router lalu jalankan: uv run stockai llm setup
)
echo.
uv run stockai --help
echo.
echo Selesai! Jalankan dari folder ini: uv run stockai ^<command^>
echo Ganti model AI kapan saja: uv run stockai llm models / uv run stockai llm use ^<model^>
pause
