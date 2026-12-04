@echo off
setlocal EnableDelayedExpansion

rem InstallSamantha.cmd
rem
rem Global, uninstallable Windows installer for a Samantha source checkout.
rem
rem   Install global:
rem     - npm install --ignore-scripts
rem     - npm run build
rem     - create %LOCALAPPDATA%\Samantha\bin\Samantha.cmd shim calling this checkout
rem     - add that bin directory to the USER PATH (not system PATH)
rem
rem   Uninstall:
rem     - remove the shim and %LOCALAPPDATA%\Samantha
rem     - remove the bin directory from USER PATH
rem
rem It does NOT publish to npm, does NOT copy or delete .samantha,
rem does NOT delete credentials, sessions, profiles, or SAMANTHA_CODING_AGENT_DIR.
rem This is a global `Samantha` command shim to a checkout, not `npm install -g samantha`.

set "SCRIPT_DIR=%~dp0"
rem `%~dp0` ends in `\`. Keep it for calling Samantha.cmd, but use a no-trailing-slash
rem form for `npm --prefix` so `\"` does not escape the closing quote on Windows.
set "REPO_DIR=%SCRIPT_DIR%"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"
if not defined LOCALAPPDATA set "LOCALAPPDATA=%USERPROFILE%\AppData\Local"
set "INSTALL_ROOT=%LOCALAPPDATA%\Samantha"
set "BIN_DIR=%INSTALL_ROOT%\bin"
set "SHIM=%BIN_DIR%\Samantha.cmd"

:menu
cls
echo ============================================
echo  Samantha global installer
echo ============================================
echo.
echo  Source checkout: %SCRIPT_DIR%
echo  Global shim:     %SHIM%
echo  Config:          checkout .samantha, or SAMANTHA_CODING_AGENT_DIR
echo.
echo  1) Install global
echo  2) Uninstall / remove
echo  3) Cancel
echo.
set "choice="
set /p "choice=Choose 1, 2, or 3: "

if "%choice%"=="1" goto install
if "%choice%"=="2" goto uninstall
if "%choice%"=="3" goto cancel
goto menu

:install
echo.
echo Installing dependencies without lifecycle scripts...
call npm install --ignore-scripts --prefix "%REPO_DIR%" || (
  echo npm install failed.
  goto failed
)

echo.
echo Building Samantha...
call npm run build --prefix "%REPO_DIR%" || (
  echo npm run build failed.
  goto failed
)

if not exist "%BIN_DIR%" mkdir "%BIN_DIR%"

(
  echo @echo off
  echo setlocal
  echo rem Global shim. `Samantha.cmd` sets .samantha inside the source checkout unless SAMANTHA_CODING_AGENT_DIR is set.
  echo call "%SCRIPT_DIR%Samantha.cmd" %%*
  echo exit /b %%ERRORLEVEL%%
) > "%SHIM%"

echo.
echo Adding "%BIN_DIR%" to USER PATH if needed...
for /f "tokens=2*" %%A in ('reg query "HKCU\Environment" /v Path 2^>nul ^| find /i "Path"') do set "CURRENT_USER_PATH=%%B"
if not defined CURRENT_USER_PATH set "CURRENT_USER_PATH="

echo ;%CURRENT_USER_PATH%; | find /i ";%BIN_DIR%;" >nul
if errorlevel 1 (
  if defined CURRENT_USER_PATH (
    call powershell.exe -NoProfile -Command "[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User').TrimEnd(';') + ';%BIN_DIR%', 'User')"
  ) else (
    call powershell.exe -NoProfile -Command "[Environment]::SetEnvironmentVariable('Path', '%BIN_DIR%', 'User')"
  )
)

echo.
echo Installed global `Samantha`.
echo Open a NEW terminal and run: Samantha
echo Config is portable: checkout .samantha or SAMANTHA_CODING_AGENT_DIR.
echo Uninstall later with this script, option 2.
goto done

:uninstall
echo.
echo Removing global shim...
if exist "%SHIM%" del /f /q "%SHIM%"
if exist "%BIN_DIR%" rd /s /q "%BIN_DIR%"
if exist "%INSTALL_ROOT%" rd /s /q "%INSTALL_ROOT%"

echo Removing "%BIN_DIR%" from USER PATH...
call powershell.exe -NoProfile -Command "[Environment]::SetEnvironmentVariable('Path', ((([Environment]::GetEnvironmentVariable('Path','User') -split ';') | Where-Object { $_ -and $_ -ne '%BIN_DIR%' }) -join ';'), 'User')"

echo.
echo Uninstalled global `Samantha`.
echo Did NOT delete source, .samantha, credentials, sessions, profiles, or SAMANTHA_CODING_AGENT_DIR.
goto done

:failed
echo.
echo Installation failed. Nothing global was marked ready.
pause
endlocal
exit /b 1

:cancel
echo Canceled.
endlocal
exit /b 0

:done
echo.
pause
endlocal
exit /b 0
