@echo off
setlocal

rem Run Samantha from this source checkout.
rem Portable: config and sessions stay inside this folder.
rem Override the config location by setting SAMANTHA_CODING_AGENT_DIR first.
if not defined SAMANTHA_CODING_AGENT_DIR set "SAMANTHA_CODING_AGENT_DIR=%~dp0.samantha"
if not exist "%SAMANTHA_CODING_AGENT_DIR%" mkdir "%SAMANTHA_CODING_AGENT_DIR%"

set "PI_SKIP_VERSION_CHECK=1"

rem Skills: only Samantha's own. --no-skills turns off discovery (the global
rem %USERPROFILE%\.agents\skills and the project's .pi\skills), and --skill
rem points the loader back at the selected portable config.
rem
rem Extensions: load one explicit portable copy. --no-extensions prevents a
rem .samantha directory inside a worktree from registering a second copy of
rem every command and tool. The built-ins are listed explicitly because
rem --no-extensions also disables their automatic discovery.
call "%~dp0pi-test.bat" --no-skills --skill "%SAMANTHA_CODING_AGENT_DIR%\skills" --no-extensions --extension "%SAMANTHA_CODING_AGENT_DIR%" -e builtin:llama.cpp -e builtin:codemode -e builtin:tool-search -e builtin:mcp %*
exit /b %ERRORLEVEL%
