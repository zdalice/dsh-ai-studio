@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"

if "%~1"=="" (
  echo.
  echo   Usage: drag a video/audio file onto this .cmd file,
  echo          or run it in a console with the file path as the argument.
  echo.
  echo   Output goes to:  <this folder>\analysis\<file name>\
  echo.
  pause
  exit /b 1
)

set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
set "NAME=%~n1"
set "OUT=%ROOT%analysis\%NAME%"

echo ============================================================
echo   Reference video breakdown
echo   Input : %~f1
echo   Output: %OUT%
echo ============================================================
echo.

echo [1/2] Speech to text (SenseVoice, local, offline)...
python "%ROOT%tools\asr_sensevoice.py" --audio "%~f1" --out "%OUT%\transcript.md" --json "%OUT%\transcript.json"
if errorlevel 1 (
  echo   ! transcription failed - maybe there is no speech in this clip.
  echo   ! continuing with shot detection anyway.
)

echo.
echo [2/2] Shots, pacing, contact sheet...
python "%ROOT%tools\probe_reference.py" --input "%~f1" --outdir "analysis/%NAME%"

echo.
echo ============================================================
echo   Done. Open this folder:
echo   %OUT%
echo ============================================================
pause
