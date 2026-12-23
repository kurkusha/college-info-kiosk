
chcp 65001 >nul

set "SHARE=......"
set "URL=http://127.0.0.1:8000/index.html"

rem 0. Ждём, пока сетевая папка станет доступной
:wait_share
if exist "%SHARE%\" goto share_ready
timeout /t 2 /nobreak >nul
goto wait_share

:share_ready
rem Переходим в сетевую папку
pushd "%SHARE%"


rem Останавливаем прошлый процесс на порту 8000, если он уже висит
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8000" ^| findstr "LISTENING"') do (
    taskkill /F /PID %%p >nul 2>&1
)

rem 1. Первичная генерация манифеста
py -3.15 generate_manifest.py 

rem 2. Запуск HTTP-сервера в фоне на 127.0.0.1:8000 (без окна консоли)
powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath 'py' -ArgumentList '-3.15', '-u', '-m', 'http.server', '8000', '--bind', '127.0.0.1', '--directory', '%SHARE%' -WindowStyle Hidden"

rem 3. Ждём, пока порт 8000 реально начнёт слушать
:wait_port
netstat -ano | findstr ":8000" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 goto port_ready
timeout /t 1 /nobreak >nul
goto wait_port

:port_ready
rem 4. Открываем страницу в браузере по умолчанию
start "" "%URL%"

popd