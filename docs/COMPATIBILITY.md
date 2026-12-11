# Совместимость и проверенное железо

## Приложение

| Параметр | Значение |
|---|---|
| Версия | 0.3.0 |
| ОС | Windows 10 (1903+) / Windows 11, x64 |
| UI | WebView2, RU/EN, тёмная/светлая тема |
| Сборка | Tauri 2, Rust stable, MSVC или MinGW-w64 GNU-target |

## Proxmark3 и Iceman

| Компонент | Проверено |
|---|---|
| Proxmark3 Easy (generic) | да |
| Proxmark3 RDV4 | нет |
| Клиент Iceman | v4.23346 |
| Bootrom / OS | v4.23346 |
| Capabilities | v11 |
| COM-порт | USB-CDC, автоопределение по VID/PID `9AC4` |
| Каталог команд | 1024 команды, 1025 записей справки |

PM5/BWM-команды (`hw ant_pm5`, `hw qc_pm5`, `hw bwm ...`) на Easy не работают — это
ожидаемо.

## Проверенные метки

| Метка | Что проверено |
|---|---|
| **NTAG213** (144 B) | `hf mfu info`, `hf mfu ndefread`, Safe Write Text, vCard, WiFi, restore |
| **T5577** (EM4100-совместимая, block 0 `00148040`) | detect, dump, read, write block 3 с `--verify`, restore, dump через приложение |
| **MIFARE Classic 1K** (Fudan FM11RF08S, default keys) | dump, Safe Write с key-файлом и без, restore, изменённый block 4, независимый verify |

## Не проверено

- Proxmark3 RDV4 и внешние антенны.
- MIFARE Mini/2K/4K, DESFire, iCLASS, Hitag, LEGIC, FeliCa, ISO15693.
- Форматирование чистой NTAG с незаписанным CC.
- Реальный trace с ридера и сложные сигналы (save/load проверены).
- Recovery/DFU и мастер прошивки в UI (CLI-прошивка проверена).
- Linux и macOS.
- MSVC-релиз и код-сигнинг (текущая сборка — GNU/MinGW).

## Ограничения

- Приложение не реализует RFID-протоколы и не заменяет Iceman.
- UID обычных карт не меняется; magic-клоны требуют отдельных команд.
- Запись sector trailer/block 0 T5577 опасна и может сделать метку нерабочей.
- Форматирование NTAG необратимо (CC — OTP).
- Скорость и стабильность зависят от USB-кабеля, драйвера и положения метки.
