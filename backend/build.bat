@echo off
setlocal EnableExtensions DisableDelayedExpansion

pushd "%~dp0.." || exit /b 1
set "BUILD_EXIT=1"
set "BUILD_STAGE="
set "STAGE_CREATED="
set "TARGET_TRIPLE="
for /f "tokens=2" %%A in ('rustc -Vv ^| findstr /b "host:"') do set "TARGET_TRIPLE=%%A"
if not defined TARGET_TRIPLE goto failed

REM Stage only the public template. Never read, overwrite or delete either
REM the root .env or backend\.env, which may contain real credentials.
:choose_stage
set "BUILD_STAGE=%TEMP%\guangji-backend-build-%RANDOM%-%RANDOM%"
if exist "%BUILD_STAGE%" goto choose_stage
mkdir "%BUILD_STAGE%" || goto failed
set "STAGE_CREATED=1"
copy /Y ".env.example" "%BUILD_STAGE%\.env" >nul || goto failed

echo Building GuangjiBackend (%TARGET_TRIPLE%)...
call pyinstaller ^
  -y ^
  --name GuangjiBackend ^
  --paths "%CD%\backend" ^
  --distpath "%CD%\guangji_frontend\src-tauri\bin" ^
  --workpath "%BUILD_STAGE%\work" ^
  --specpath "%BUILD_STAGE%" ^
  --hidden-import uvicorn ^
  --hidden-import fastapi ^
  --hidden-import starlette ^
  --add-data "%CD%\backend\app\db\builtin_providers.json;." ^
  --add-data "%CD%\backend\app\db\builtin_providers.json;app\db" ^
  --add-data "%BUILD_STAGE%\.env;." ^
  "%CD%\backend\main.py"
set "BUILD_EXIT=%ERRORLEVEL%"
if not "%BUILD_EXIT%"=="0" goto cleanup

REM Both resource destinations support the current frozen lookup paths.
move /Y "guangji_frontend\src-tauri\bin\GuangjiBackend\GuangjiBackend.exe" "guangji_frontend\src-tauri\bin\GuangjiBackend\GuangjiBackend-%TARGET_TRIPLE%.exe" >nul
set "BUILD_EXIT=%ERRORLEVEL%"
if not "%BUILD_EXIT%"=="0" goto cleanup
echo PyInstaller build completed.
goto cleanup

:failed
echo Backend build preparation failed. 1>&2
set "BUILD_EXIT=1"

:cleanup
if defined STAGE_CREATED if exist "%BUILD_STAGE%" rmdir /s /q "%BUILD_STAGE%"
popd
endlocal & exit /b %BUILD_EXIT%
