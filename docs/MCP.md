# MCP-сервер Proxmark Studio

`proxmark-studio-mcp` — локальный MCP-сервер по stdio. Он даёт агенту типизированные инструменты для Proxmark Studio без UI-автоматизации и без сетевого порта.

## Сборка

Из корня репозитория:

```powershell
npm install
cargo build -p proxmark-studio-mcp --release
```

Если MSVC-линкер не установлен, используйте MinGW-окружение проекта:

```powershell
$mingw = Join-Path $env:TEMP "mingw\mingw64\bin"
$env:PATH = "$mingw;$env:PATH"
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-gnu"
$env:CARGO_BUILD_TARGET = "x86_64-pc-windows-gnu"
cargo build -p proxmark-studio-mcp --release --target x86_64-pc-windows-gnu
```

Бинарник:

```text
target\x86_64-pc-windows-gnu\release\proxmark-studio-mcp.exe
```

## Подключение к OpenCode

Добавьте сервер в `opencode.jsonc` (V2):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "proxmark-studio": {
        "type": "local",
        "command": [
          "D:/Git Cloned/OpenCode/Proxmark3/target/x86_64-pc-windows-gnu/release/proxmark-studio-mcp.exe"
        ],
        "protocol": "legacy"
      }
    }
  }
}
```

`protocol: "legacy"` обязателен: сервер использует классический MCP `initialize`, а не ревизию 2026-07-28.

Проверка:

```powershell
opencode mcp list
```

В OpenCode сервер будет доступен как `proxmark-studio`, инструменты — `proxmark_studio_*` (в Code Mode — `tools.proxmark_studio.*`).

## Инструменты

| Инструмент | Что делает |
|---|---|
| `device_status` | Настройки, COM-порты, состояние сессии |
| `ports_list` | Список последовательных портов |
| `settings_get` | Сохранённые настройки |
| `pm3_run` | Одна команда Iceman; записи и неизвестные команды требуют `confirm: true` |
| `hf_search` / `lf_search` | Поиск HF/LF |
| `dump_list` | Список дампов |
| `dump_read` | Дамп, UID/SAK/ATQA, ACL-аудит |
| `dump_compare` | Побайтовое сравнение |
| `dump_export_cu` | JSON для Chameleon Ultra GUI |
| `dump_extract_keys` | Ключи из sector trailer |
| `dump_guess` | UID/SAK/ATQA/тип по дампу |
| `acl_audit` | ACL-аудит MIFARE |
| `dictionary_list` / `dictionary_read` / `dictionary_add` | Словари |

## Безопасность

- Только stdio, без TCP-порта.
- `pm3_run` отклоняет `!`-команды и `quit`/`exit`.
- Read-only команды выполняются сразу; записи (`restore`, `wrbl`, `format`, `clone`, `flash`, `script` и т.п.) и неизвестные команды требуют `confirm: true`.
- Операции пишутся в журнал `operations` той же SQLite-базы, что и GUI.
- MCP-сервер и GUI не могут одновременно держать COM-порт. Если GUI подключён, отключите его или используйте что-то одно.
- Сервер работает с настройками Proxmark Studio из `%LOCALAPPDATA%\Proxmark Studio`.

## Ограничения

- Пока нет отдельных MCP-инструментов для Safe Write, NDEF и восстановления ключей. Они появятся после переноса этих операций в `proxmark-studio-ops`.
- `pm3_run` возвращает сырые строки клиента; сложный вывод парсится вызывающей стороной.
- Один экземпляр сервера использует одну сессию Iceman; параллельные вызовы сериализуются.
