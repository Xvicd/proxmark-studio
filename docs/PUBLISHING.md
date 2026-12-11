# Публикация на GitHub

## 1. Проверьте имя репозитория

Метаданные сейчас используют:

```text
https://github.com/Gindullin/proxmark-studio
```

Если ваш GitHub-логин или имя репозитория другие, замените URL в:

- `package.json` (`repository`, `homepage`, `bugs`);
- `Cargo.toml` (`workspace.package.repository`);
- `README.md`, `README.en.md`, `.github/ISSUE_TEMPLATE/config.yml`.

## 2. Инициализация git

Если репозиторий уже инициализирован (как в текущей рабочей копии), этот шаг и первый коммит можно пропустить — сразу переходите к remote/push.

```powershell
git init
git add .
git status
```

Убедитесь, что в индекс не попали:

- `target/`, `node_modules/`, `dist/`;
- `*.bin`, `*.trace`, `*.pm3`, `*.mfd`, `*.dic`;
- `dictionaries/`, `*.db-wal`, `*.db-shm`;
- `.proxmark3/`, `.proxmarkstudio/`, вложенные клиентские HOME;
- `id_rsa`, `id_ed25519`, `*.jks`, `*.keystore`, сертификаты;
- установщики `.exe`/`.msi` (они должны быть в Releases, не в git).

`.gitignore` уже это исключает. Если нужен файл, который случайно игнорируется,
добавьте его через `git add -f` осознанно.

## 3. Коммит и push

```powershell
git commit -m "chore: prepare Proxmark Studio 0.3.0 for public release"
git branch -M main
git remote add origin https://github.com/<owner>/proxmark-studio.git
git push -u origin main
```

## 4. Настройки репозитория

- Description: `Graphical studio for Proxmark3 with Safe Write, dumps, recipes and diagnostics.`
- Topics: `proxmark3`, `rfid`, `nfc`, `mifare`, `ntag`, `t5577`, `tauri`, `iceman`.
- Включите **Actions**, **Dependabot alerts**, **Private vulnerability reporting**.
- Создайте labels `bug` и `enhancement` (их используют шаблоны issue).
- Включите **Require a pull request before merging** для `main`.
- Включите **Require status checks**: `CI / check`, `Security / audit`.

## 5. Релиз 0.3.0

1. Соберите установщики: `npm run tauri:build`.
2. Проверьте `hw version`, `hw tune`, Safe Write на тестовой метке.
3. Создайте тег `v0.3.0` и GitHub Release.
4. Приложите:
   - `Proxmark Studio_0.3.0_x64-setup.exe` — per-user, `%LOCALAPPDATA%`, без администратора;
   - `Proxmark Studio_0.3.0_x64_en-US.msi` — per-machine, `Program Files`, требует администратора;
   - `SHA256SUMS.txt`.
5. Не прикладывайте клиент Iceman и прошивку, если не готовы выполнить требования GPL
   и не хотите поддерживать их распространение. Ссылайтесь на upstream.

Пример SHA256:

```powershell
Get-FileHash "Proxmark Studio_0.3.0_x64-setup.exe" -Algorithm SHA256
```

## 6. Скриншоты

В репозитории уже есть 2 изображения в `docs/screenshots/` (Запись и Инструменты). При желании добавьте:

- устройство/диагностика;
- T5577/LF;
- NDEF-редактор;
- библиотека дампов.

Перед публикацией уберите реальные UID, ключи, пути и персональные данные. Вставьте
изображения в README.

## 7. После публикации

- Проверьте, что CI зелёный.
- Проверьте ссылки в README и docs.
- Создайте issue с шаблоном bug report для самопроверки.
- Добавьте релиз в CHANGELOG.
- Если меняли URL, обновите бейджи и `config.yml`.

## 8. Безопасность

- Не коммитьте `.env`, ключи, токены, сертификаты.
- Не публикуйте реальные дампы и словари.
- Для уязвимостей используйте Security Advisories, не публичные issues.
- Установщики без подписи: предупредите пользователей и публикуйте SHA256.
