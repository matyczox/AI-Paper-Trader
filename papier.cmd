@echo off
chcp 65001 >nul
if /I "%~1"=="powtorka-5m" goto :replay
if /I "%~1"=="intraday" goto :live
node "%~dp0papier.mjs" %*
exit /b %ERRORLEVEL%
:replay
node "%~dp0powtorka-5m.mjs" %*
exit /b %ERRORLEVEL%
:live
node "%~dp0portfel-intraday.mjs" %*
