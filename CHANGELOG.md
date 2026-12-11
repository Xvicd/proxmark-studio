# Changelog

Все заметные изменения проекта. Формат — [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/),
версии — [Semantic Versioning](https://semver.org/lang/ru/).

## [Unreleased]

### Добавлено

- **Словари → Восстановление ключей**: словарь, `autopwn`, `darkside`, `nested`, `hardnested`, `staticnested` с логом, таймером и сохранением найденных ключей в словарь.
- **ACL-аудит** дампа MIFARE: проверка access bits, transport config, читаемого Key B, default-ключей и read-only секторов.
- Автоподстановка словаря в форму `hf mf chk` / `hf mfu chk` на странице «Команды».
- Single-instance guard: второе окно приложения не открывается.
- Проверен на железе CLI-сценарий новых проверок Safe Write: размер backup и UID метки (magic-карты, random-ключи, клонирование).

## [0.3.0] — 2026-12-11

### Добавлено

- **Safe Write** для MIFARE Classic и NDEF: backup → запись → verify → откат при ошибке, отчёт по шагам.
- **NDEF-редактор**: файл, ссылка, текст, vCard, WiFi.
- **T5577/LF-конфигуратор**: detect, dump, чтение/запись блока, restore.
- **Trace Viewer**: `trace list`, save/load, текст/hex, фильтр.
- **График сигналов** из `.bin`/`.pm3`.
- Рецепты NTAG/NDEF и T5577, проверка ключей, форматирование NTAG с backup.
- Экспорт дампа MIFARE Classic в JSON для Chameleon Ultra GUI.
- Диагностические карточки по `hw tune`, `hf search`, `lf search`.
- Каталог из 1024 команд Iceman v4.23346 и 1025 записей справки.
- RU/EN, тёмная/светлая темы, прокручиваемый сайдбар.
- GitHub-обвязка: CI, RustSec/npm audit, Dependabot, шаблоны issue/PR, политика безопасности.
- Строгий CSP и `freezePrototype` для WebView2; сетевые загрузки через Rust-прокси (HTTPS, блокировка приватных адресов, лимит 4 МБ).
- Проверка файлов прошивки: расширение `.elf`/`.bin`, размер до 4 МБ.
- Первый запуск показывает предупреждение о работе с реальными метками.
- `README.en.md`, индекс документации, install/troubleshooting/FAQ/compatibility/roadmap, скриншоты.

### Изменено

- Клиент, bootrom и прошивка обновлены до **v4.23346** (capabilities **v11**).
- Проект переименован в **Proxmark Studio**; данные автоматически мигрируют из `%LOCALAPPDATA%\PM3 Workbench`.
- Запись NDEF переведена на `nfc type2 write`; чтение — `hf mfu ndefread`.
- T5577 пишется с `--verify`; блок 0 и пароль помечены как опасные.
- Сохранение T5577-дампа, trace и сигналов идёт через временное имя в HOME клиента и копирование в выбранный путь.
- Safe Write MIFARE без key-файла автоматически создаёт временный key-файл с `FFFFFFFFFFFF`.
- Внутренние метки времени переведены с `chrono` на `time`.
- `cargo fmt` и `cargo clippy -D warnings` проходят без предупреждений.

### Исправлено

- Safe Write NDEF: относительные имена для save-команд и разбор TLV при verify.
- Safe Write MIFARE/NDEF: проверка размера backup и UID метки; откат отменяется, если метка сменилась.
- Миграция данных: перезапись старых абсолютных путей, marker завершения, защита от symlink-циклов.
- Сохранение дампов/trace/сигналов по абсолютным Windows-путям.
- T5577 dump/restore через приложение, включая пути с пробелами.
- Каталог команд: убраны служебные строки, исправлен разбор.

### Безопасность

- `npm audit --omit=dev` — 0 уязвимостей; `cargo audit` — 0 уязвимостей, transitive `chrono` warning подавлен в `.cargo/audit.toml`.
- Строгий CSP с script hash, `freezePrototype`, Tauri capabilities ограничены event listen/unlisten.
- Сетевые загрузки только по HTTPS через Rust-прокси: блокировка localhost/приватных IPv4/IPv6, trailing-dot и редиректов на приватные адреса; потоковый лимит 4 МБ.
- Опасные команды требуют подтверждения в UI; первый запуск показывает предупреждение.
- Добавлены `NOTICE`, `THIRD_PARTY.md` и `.github/secret_scanning.yml` для публичного тестового ключа из upstream.
- OFFLINE-гард и проверка capabilities.

## [0.2.0] — 2026-12-10

### Добавлено

- Библиотека дампов, просмотр HEX, сравнение дампов, карточки карт.
- Словари: импорт, GitHub, ручное добавление, просмотр.
- Рецепты: встроенные и пользовательские, паузы, подтверждения, отчёт.
- Мастер прошивки, диагностика, обновления.
- SQLite-хранилище настроек, операций, карточек, словарей и рецептов.

## [0.1.0] — 2026-12-09

### Добавлено

- Первый каркас Tauri 2 + React + TypeScript.
- Адаптер Iceman-клиента, каталог команд, консоль, настройки, выбор клиента и COM-порта.
