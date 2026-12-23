@echo off
chcp 65001 >nul

rem Переходим в папку скрипта (автоматически монтирует UNC-путь как сетевой диск)
pushd "%~dp0"

rem Настройки сети и авторизации
set "SERVER_SHARE=........"
set "SHARE=...."


rem Путь к Python
set "PYTHONW_EXE=C:\Users\User\AppData\Local\Programs\Python\Python315\pythonw.exe"

rem Цикл ожидания сети и сетевой папки (проверка каждые 2 секунды)
:wait_share
if exist "%SHARE%\generate_manifest.py" goto share_ready

net use "%SERVER_SHARE%" "%NET_PASS%" /user:"%NET_USER%" /persistent:no >nul 2>&1
timeout /t 2 /nobreak >nul
goto wait_share


:share_ready
pause
pushd "%SHARE%"
"%PYTHONW_EXE%" generate_manifest.py
popd
popd
