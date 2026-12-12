# Proxmark Studio

[![CI](https://github.com/xvicd/proxmark-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/xvicd/proxmark-studio/actions/workflows/ci.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-lightgrey.svg)](#требования)
[![Version](https://img.shields.io/badge/version-0.4.1-green.svg)](CHANGELOG.md)

Графическая среда для **Proxmark3 Easy / RDV4** на Windows. Приложение не реализует RFID-протоколы само — оно запускает официальный клиент **Iceman** (`proxmark3.exe`) и работает с ним через stdin/stdout. Это даёт доступ ко всем командам клиента без дублирования RFID-стека.

[English overview](README.en.md) · [Документация](docs/README.md) · [Безопасность](SECURITY.md) · [Changelog](CHANGELOG.md)

> **Только свои метки и разрешённые системы.** Перед записью делайте backup. Ошибка в sector trailer, block 0 T5577 или прошивке может сделать карту/плату нерабочей.

## Скриншоты

![Запись и Safe Write](docs/screenshots/write.png)

![T5577 и инструменты](docs/screenshots/tools.png)

## Возможности

- **Устройство и диагностика** — `hw version`, `hw status`, `hw tune`, `hf search`, `lf search`; разбор в карточки: антенны, UID/ATQA/SAK, тип метки.
- **Консоль и команды** — полный каталог Iceman (1024 команды, 1025 записей справки), конструктор параметров, предупреждения для опасных команд.
- **Библиотека дампов** — HEX-просмотр, разметка MIFARE, сравнение двух дампов, карточки карт, экспорт в JSON для Chameleon Ultra GUI.
- **ACL-аудит** — проверка access bits, transport config, читаемого Key B и default-ключей в дампе MIFARE.
- **Словари → Восстановление ключей** — словарь, `autopwn`, `darkside`, `nested`, `hardnested`, `staticnested` с логом и сохранением ключей в словарь.
- **Safe Write** — backup + проверка размера/UID → запись → verify → откат при ошибке для MIFARE Classic и NDEF; при смене метки откат отменяется.
- **NDEF-редактор** — ссылка, текст, vCard, WiFi, сырой файл; запись на NTAG/Ultralight.
- **T5577/LF** — detect, dump, чтение/запись блока, restore, `--verify`.
- **Trace Viewer** — `trace list`, save/load, текст/hex, фильтр.
- **График сигналов** — `.bin`/`.pm3`, смещение и окно.
- **Рецепты** — встроенные сценарии и свои последовательности с параметрами, паузами, подтверждениями и живым отчётом.
- **Словари** — импорт, GitHub, ручное добавление, просмотр ключей.
- **Прошивка** — мастер bootrom/firmware с проверкой файлов и логом.
- **Удобство** — режим «Новичок/Эксперт», онбординг, мастер «Прочитать карту», мастер «Безопасная запись», command palette (кнопка поиска / `F2`), подсказки ошибок, визуальная карта секторов, HTML-отчёты и drag & drop.
- **RU/EN**, тёмная/светлая темы, прокручиваемый сайдбар.

## Автоматизация

- **`proxmark-studio-cli`** — headless-команды, дампы, ACL и словари с `--json`.
- **`proxmark-studio-mcp`** — локальный MCP-сервер по stdio для OpenCode и агентов: `pm3_run`, `hf_search`, `dump_*`, `acl_audit`, Safe Write, `key_recover`, словари. Записи требуют `confirm: true`.
- Подробнее: [docs/MCP.md](docs/MCP.md) и [docs/CLI.md](docs/CLI.md).

## Требования

- Windows 10 (1903+) / Windows 11, x64.
- WebView2 Runtime.
- Proxmark3 Easy или RDV4 (RDV4 не тестировался).
- Iceman-клиент **v4.23346** (capabilities **v11**) или совместимый.
- Драйвер USB-CDC.

Клиент и прошивка **не входят** в приложение: это отдельные компоненты Iceman под GPL-3.0.

## Быстрый старт

### Из релиза

1. Скачайте `Proxmark Studio_0.4.1_x64-setup.exe` (per-user, `%LOCALAPPDATA%`, без администратора) или `.msi` (per-machine, `Program Files`, нужен администратор).
2. Установите и запустите.
3. Укажите путь к `proxmark3.exe` и COM-порт в настройках.
4. Подключитесь и обновите каталог команд.

Установщики пока не подписаны — сверяйте SHA256 с релизом. Портативного ZIP в 0.4.1 нет.

### Из исходников

```powershell
npm install
npm run tauri:dev
```

Релизная сборка:

```powershell
npm run tauri:build
```

Скрипт сам выбирает MSVC или MinGW-w64. Подробнее — [docs/INSTALL.md](docs/INSTALL.md) и [docs/BUILD.md](docs/BUILD.md).

## Безопасность

- **Safe Write** делает backup, verify и откат, но не отменяет подтверждение опасной операции.
- **T5577 block 0** — конфигурация, **block 7** — пароль. Случайная запись может испортить метку.
- **NTAG CC/lock bits** — OTP/необратимы. Форматирование чистой NTAG требует отдельного backup.
- **MIFARE sector trailer** — неверные access bits/ключи могут закрыть сектор.
- **Прошивка** — не отключайте USB; используйте образы подходящей версии и платы.
- Приложение не собирает телеметрию; сеть используется только для GitHub API, релизов и словарей по URL. Подробнее — [SECURITY.md](SECURITY.md) и [docs/PRIVACY.md](docs/PRIVACY.md).

## Проверено на железе

| Компонент | Результат |
|---|---|
| Proxmark3 Easy, клиент v4.23346, capabilities v11 | `hw version`, `hw status`, `hw tune`, `hf search` |
| NTAG213 (144 B) | NDEF Text/vCard/WiFi, Safe Write, restore |
| T5577 (EM4100-совместимая) | detect, dump, read, write block с `--verify`, restore |
| MIFARE Classic 1K (Fudan FM11RF08S) | dump, Safe Write с key-файлом и без, restore, изменённый блок |

Подробнее — [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) и [docs/STATUS.md](docs/STATUS.md).

## Документация

- [Установка](docs/INSTALL.md)
- [Сборка](docs/BUILD.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [FAQ](docs/FAQ.md)
- [Архитектура](docs/ARCHITECTURE.md)
- [Инструменты](docs/TOOLS.md)
- [Запись и Safe Write](docs/WRITE.md)
- [Карты и дампы](docs/CARDS.md)
- [Рецепты](docs/RECIPES.md)
- [Словари](docs/DICTIONARIES.md)
- [Обновления](docs/UPDATES.md)
- [Публикация](docs/PUBLISHING.md)

## Структура

```text
crates/proxmark-studio-core     # адаптер клиента, каталог, SQLite, дампы, рецепты
crates/proxmark-studio-mock     # mock-клиент только для автотестов
src-tauri           # Tauri-команды, состояние, Safe Write
src                 # React UI
docs                # документация
scripts             # сборка и проверки для Windows
```

## Разработка

```powershell
npm run check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
npm audit --omit=dev
```

`proxmark-studio-mock` используется только в тестах и не входит в поставку. Для реальной работы нужен Iceman-клиент.

## Лицензия

Проект распространяется под **GPL-3.0-or-later**. Клиент Iceman — отдельная программа под GPL-3.0, не входит в репозиторий и не включается в установщик. См. [LICENSE](LICENSE) и [THIRD_PARTY.md](THIRD_PARTY.md).

## Contributing

См. [CONTRIBUTING.md](CONTRIBUTING.md) и [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Уязвимости — через GitHub Security Advisories, не в публичный issue.

---

**Disclaimer.** Проект предназначен для работы с собственными метками и системами, где у вас есть разрешение. Авторы не несут ответственности за использование против чужих систем, потерю данных или повреждение оборудования.
