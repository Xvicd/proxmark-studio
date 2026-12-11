# Сборка и запуск

## Требования

- Windows 10 1903+ / Windows 11, x64
- Node.js 20+ и npm
- Rust stable (MSVC **или** GNU/MinGW-w64 toolchain)
- Для MSVC: Visual Studio Build Tools 2022 с компонентом **Desktop development with C++** и Windows SDK
- Для GNU: MinGW-w64 (скрипты используют `%TEMP%\mingw\mingw64`)
- WebView2 Runtime (обычно уже установлен на Windows 10/11)

Проверка Rust:

```powershell
rustc --version
cargo --version
```

Если `cargo` пишет `linker link.exe not found`, установите Build Tools:

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact
```

В установщике выберите **Desktop development with C++** и Windows 10/11 SDK. После установки перезапустите терминал или используйте «x64 Native Tools Command Prompt for VS 2022».

## Установка зависимостей

```powershell
npm install
```

`proxmark-studio-mock` используется только автотестами (`npm run check`). В поставку он не входит, демо-режима в приложении нет.

## Запуск в режиме разработки

```powershell
npm run tauri:dev
```

Скрипт `scripts/tauri.ps1` сам выбирает MSVC, если найден `link.exe`, иначе использует MinGW-w64 из `%TEMP%\mingw` и GNU-target. Обычный `npm run tauri dev` тоже работает, если терминал запущен из окружения Visual Studio.

Для работы нужен реальный `proxmark3.exe` и подключённая плата. Для проверки интерфейса без платы используйте `npm run check` — там mock запускается только в тестах.

## Подключение реального устройства

1. Укажите путь к `proxmark3.exe` в настройках или на странице «Устройство».
2. Выберите COM-порт или оставьте «Автоопределение» — приложение найдёт плату по VID/PID.
3. Нажмите «Подключиться».
4. На странице «Команды» нажмите «Обновить каталог» — приложение снимет `proxmark3.exe -t`.

Клиент и прошивка должны иметь одинаковую capabilities version. Приложение показывает версии и предупреждает о расхождении.

## Сборка установщика

```powershell
npm run tauri:build
```

Артефакты появятся в `target\release\bundle`.

Для установщика без прав администратора используйте per-user NSIS-сборку Tauri. WebView2 можно скачать и установить отдельно, если рантайма нет.

## Сборка клиента и прошивки Proxmark3

Приложение использует реальный Iceman-клиент. Если готового пакета нужной версии нет (например, у релиза `v4.23346` нет бинарных ассетов), клиент и образы можно собрать из исходников.

Проверено на Windows 11 x64:

- Git Bash;
- MinGW-w64 GCC 16.2 и `mingw32-make` (каталог `mingw64\bin` добавлен в `PATH`);
- портативный ARM-тулчейн xPack GNU Arm Embedded GCC 15.2.1 (`arm-none-eabi-gcc` в `PATH`);
- dev-библиотеки LZ4 и bzip2 для MinGW: заголовки в `mingw64\include`, статические `liblz4.a` и `libbz2.a` в `mingw64\lib`.

Исходники:

```bash
git clone --depth 1 --branch v4.23346 https://github.com/RfidResearchGroup/proxmark3.git
cd proxmark3
cp Makefile.platform.sample Makefile.platform
# В Makefile.platform: PLATFORM=PM3GENERIC и LED_ORDER=PM3EASY
```

Клиент (без Qt GUI, с linenoise вместо readline):

```bash
# Распаковать client/deps/linenoise-ng-1.0.1.zip в client/deps/linenoise
# и создать client/deps/linenoise/Makefile по образцу client/deps/get_linenoise.sh.
mingw32-make client SKIPQT=1 SKIPREADLINE=1 SKIPPYTHON=1 CC=gcc CXX=g++ -j6
```

Прошивка:

```bash
mingw32-make fpga_compress CC=gcc CXX=g++ -j4
# MinGW создаёт fpga_compress.exe, а Makefile ждёт имя без расширения:
cp tools/fpga_compress/fpga_compress.exe tools/fpga_compress/fpga_compress
mingw32-make bootrom PLATFORM=PM3GENERIC LED_ORDER=PM3EASY -j6
mingw32-make fullimage PLATFORM=PM3GENERIC LED_ORDER=PM3EASY CC=gcc CXX=g++ -j6
```

Результат:

- `client/proxmark3.exe`;
- `bootrom/obj/bootrom.elf`;
- `armsrc/obj/fullimage.elf`.

Прошивка bootrom и fullimage одной сессией:

```powershell
proxmark3.exe -p COM8 --flash --unlock-bootloader --image bootrom.elf --image fullimage.elf
```

Сообщение `Your bootloader is outdated, but this operation will update it` ожидаемо: bootrom обновляется в той же сессии. После перезагрузки проверьте `hw version` — клиент, `Bootrom` и `OS` должны быть одной версии. Клиент без Qt GUI полностью подходит для Proxmark Studio: приложение работает через CLI.

## Частые проблемы

### `link.exe not found`

Не установлены MSVC Build Tools или терминал не видит Visual Studio. Установите Build Tools и перезапустите терминал.

### Порт занят

Закройте другие клиенты Proxmark3, ProxSpace, PM3 GUI и терминалы, которые держат COM-порт. Приложение покажет ошибку клиента.

### Клиент и прошивка несовместимы

Проверьте `hw version`. Capabilities version клиента и прошивки должны совпадать. Обновляйте клиент и прошивку парой.
