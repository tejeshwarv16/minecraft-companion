@echo off
rem Starts everything for playing: Ollama, the server and the bot. The bot comes back by itself.
cd /d "%~dp0"
title Minecraft companion
curl -s -m 2 -o nul http://127.0.0.1:11434/api/version || start "" /min "%LOCALAPPDATA%\Programs\Ollama\ollama app.exe"
call :listening || start "Minecraft server" /d "%~dp0..\minecraft-server" cmd /c .\start.cmd
echo Waiting for the server...
:wait
call :listening || (ping -n 3 127.0.0.1 >nul & goto wait)
echo Join in Minecraft 1.21.11: Multiplayer, Direct Connection, localhost
:bot
node --env-file-if-exists=.env index.js
echo The bot stopped and starts again in 5 seconds. Close this window to end it.
ping -n 6 127.0.0.1 >nul
goto bot

:listening
netstat -ano | findstr /r /c:":25565 .*LISTENING" >nul
exit /b %errorlevel%
