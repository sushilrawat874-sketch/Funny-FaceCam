@echo off
rem Opens Funny Face Camera in your browser using this computer's webcam.
cd /d "%~dp0"
start "" http://localhost:8765/
python -m http.server 8765 --bind 127.0.0.1
