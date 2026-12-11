# CLI Proxmark Studio

`proxmark-studio-cli` — headless-доступ к тем же операциям, что использует GUI и MCP-сервер.

## Сборка

```powershell
cargo build -p proxmark-studio-cli --release
```

С MinGW:

```powershell
$mingw = Join-Path $env:TEMP "mingw\mingw64\bin"
$env:PATH = "$mingw;$env:PATH"
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-gnu"
$env:CARGO_BUILD_TARGET = "x86_64-pc-windows-gnu"
cargo build -p proxmark-studio-cli --release --target x86_64-pc-windows-gnu
```

Бинарник: `target\x86_64-pc-windows-gnu\release\proxmark-studio-cli.exe`.

## Примеры

```powershell
# Настройки, порты и сессия
proxmark-studio-cli status
proxmark-studio-cli status --json

# Команды Iceman
proxmark-studio-cli run "hw version"
proxmark-studio-cli run "hf search"
proxmark-studio-cli run "hf mf chk --1k"

# Запись требует --confirm
proxmark-studio-cli run "hf mf restore --1k -f dump.bin" --confirm

# Дампы
proxmark-studio-cli dumps list
proxmark-studio-cli dumps read "C:\path\dump.bin"
proxmark-studio-cli dumps compare "a.bin" "b.bin"
proxmark-studio-cli dumps export-cu "dump.bin" --output "cu-BA1A3633.json"

# ACL
proxmark-studio-cli acl "C:\path\dump.bin"

# Safe Write
proxmark-studio-cli safe-write mifare "C:\path\dump.bin" --confirm
proxmark-studio-cli safe-write mifare "C:\path\dump.bin" --key "C:\path\key.bin" --force --confirm
proxmark-studio-cli safe-write ndef "C:\path\ndef.bin" --confirm

# Словари
proxmark-studio-cli dict list
proxmark-studio-cli dict read 1 --limit 100
proxmark-studio-cli dict add "Мои ключи" FFFFFFFFFFFF A0A1A2A3A4A5
```

`--json` можно добавлять к любой команде — вывод будет машиночитаемым.

## Безопасность

- `!`-команды и `quit`/`exit` запрещены.
- Записи и неизвестные команды требуют `--confirm`.
- Операции пишутся в журнал `operations`.
- GUI и CLI не могут одновременно держать COM-порт: отключите GUI или используйте что-то одно.
