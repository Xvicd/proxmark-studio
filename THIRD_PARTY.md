# Third-party components

Proxmark Studio — оболочка. Она не содержит исходников Iceman и не реализует RFID-протоколы.

## Iceman / Proxmark3

- Клиент `proxmark3.exe`, прошивка bootrom/fullimage и официальные словари принадлежат
  проекту [RfidResearchGroup/proxmark3](https://github.com/RfidResearchGroup/proxmark3)
  и распространяются под **GPL-3.0**.
- Приложение запускает клиент как отдельный процесс через stdin/stdout и **не включает**
  его бинарники в репозиторий или установщик. Пользователь устанавливает клиент отдельно.
- Словари, загруженные из GitHub, сохраняются локально и подчиняются лицензии исходного
  проекта.
- Снимок `--fulltext` может содержать публичные примеры из upstream, включая тестовый
  EC private key для `hf gst read`. Это не секрет проекта; файл исключён из GitHub secret
  scanning в `.github/secret_scanning.yml`.

## Библиотеки

- Rust-зависимости перечислены в `Cargo.lock`; их лицензии — в метаданных crates.io.
- npm-зависимости перечислены в `package-lock.json`; основные: Tauri, React, Vite,
  lucide-react.
- Tauri (MIT/Apache-2.0), React (MIT), Vite (MIT), lucide-react (ISC).
- Rust: `serde` (MIT/Apache-2.0), `reqwest`/`rustls` (MIT/Apache-2.0/ISC),
  `rusqlite`/SQLite (MIT/public domain), `rfd` (MIT), `base64` (MIT/Apache-2.0),
  `time` (MIT/Apache-2.0), `serialport` (MIT), `windows-sys` (MIT/Apache-2.0).
- `chrono` 0.4 попадает транзитивно через Tauri; RustSec отмечает его как unmaintained
  (`RUSTSEC-2026-0543`), см. `.cargo/audit.toml`.
- WebView2 — компонент Microsoft, распространяется по лицензии Microsoft; приложение использует системный runtime и не включает его в репозиторий.
- Файл `NOTICE` и этот документ включаются в установщик как ресурсы; полные тексты лицензий
  доступны в метаданных пакетов и в исходном репозитории.

## Иконки и оформление

Иконки приложения лежат в `src-tauri/icons`. Если вы заменяете их, убедитесь, что у вас
есть права на новые изображения. Иконки lucide-react используются по лицензии ISC.

## Данные и дампы

Демо-дампы и тестовые данные в репозитории синтетические. Реальные дампы, ключи и
словари пользователей не должны попадать в git.
