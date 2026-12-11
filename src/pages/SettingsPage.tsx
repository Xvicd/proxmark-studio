import { useEffect, useState } from "react";
import {
  Clock,
  Database,
  FolderOpen,
  HardDrive,
  Languages,
  Moon,
  RefreshCw,
  RotateCcw,
  Save,
  Sun,
  Terminal,
} from "lucide-react";

import { defaultSettings } from "../defaults";
import type { AppInfo, AppSettings } from "../types";

type Props = {
  settings: AppSettings;
  appInfo: AppInfo | null;
  t: (key: string) => string;
  onSave: (settings: AppSettings) => void;
  onOpenDataDir: () => void;
  onPickClient: () => void;
};

export default function SettingsPage({
  settings,
  appInfo,
  t,
  onSave,
  onOpenDataDir,
  onPickClient,
}: Props) {
  const [form, setForm] = useState<AppSettings>(settings);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const update = (patch: Partial<AppSettings>) =>
    setForm((previous) => ({ ...previous, ...patch }));

  return (
    <div className="page settings-page">
      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("settings.general")}</h3>
              <p className="muted">{t("settings.subtitle")}</p>
            </div>
            <Languages size={20} className="muted-icon" />
          </div>

          <div className="form-grid">
            <label className="field">
              <span>{t("settings.language")}</span>
              <select
                value={form.language}
                onChange={(event) =>
                  update({ language: event.target.value as "ru" | "en" })
                }
              >
                <option value="ru">Русский</option>
                <option value="en">English</option>
              </select>
            </label>

            <label className="field">
              <span>{t("settings.theme")}</span>
              <div className="theme-switch">
                <button
                  type="button"
                  className={form.theme === "dark" ? "active" : ""}
                  onClick={() => update({ theme: "dark" })}
                >
                  <Moon size={14} />
                  {t("settings.dark")}
                </button>
                <button
                  type="button"
                  className={form.theme === "light" ? "active" : ""}
                  onClick={() => update({ theme: "light" })}
                >
                  <Sun size={14} />
                  {t("settings.light")}
                </button>
              </div>
            </label>

            <label className="field">
              <span>{t("settings.uiMode")}</span>
              <div className="theme-switch">
                <button
                  type="button"
                  className={!form.expert_mode ? "active" : ""}
                  onClick={() => update({ expert_mode: false })}
                >
                  {t("settings.beginner")}
                </button>
                <button
                  type="button"
                  className={form.expert_mode ? "active" : ""}
                  onClick={() => update({ expert_mode: true })}
                >
                  {t("settings.expert")}
                </button>
              </div>
              <small>{t("settings.uiModeHint")}</small>
            </label>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("settings.client")}</h3>
              <p className="muted">proxmark3.exe</p>
            </div>
            <Terminal size={20} className="muted-icon" />
          </div>

          <label className="field">
            <span>{t("settings.path")}</span>
            <div className="path-row">
              <input
                value={form.client_path}
                placeholder="C:\\ProxSpace\\pm3\\proxmark3.exe"
                onChange={(event) =>
                  update({ client_path: event.target.value })
                }
              />
              <button
                type="button"
                className="btn ghost"
                onClick={onPickClient}
              >
                <FolderOpen size={15} />
                {t("common.browse")}
              </button>
            </div>
            <small>{t("settings.pathHint")}</small>
          </label>

          <div className="field-row">
            <label className="field grow">
              <span>{t("settings.port")}</span>
              <input
                value={form.port}
                placeholder="COM8"
                onChange={(event) => update({ port: event.target.value })}
              />
            </label>
            <label className="field grow">
              <span>{t("settings.timeout")}</span>
              <input
                type="number"
                min={0}
                max={7200}
                value={form.command_timeout_secs}
                onChange={(event) =>
                  update({
                    command_timeout_secs: Number(event.target.value) || 0,
                  })
                }
              />
            </label>
          </div>

          <label className="field">
            <span>{t("settings.extraArgs")}</span>
            <input
              value={form.extra_args}
              placeholder="--ncpu 2"
              onChange={(event) => update({ extra_args: event.target.value })}
            />
            <small>{t("settings.extraArgsHint")}</small>
          </label>

          <div className="checks">
            <label className="check">
              <input
                type="checkbox"
                checked={form.incognito}
                onChange={(event) =>
                  update({ incognito: event.target.checked })
                }
              />
              <span>{t("settings.incognito")}</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.wait_for_port}
                onChange={(event) =>
                  update({ wait_for_port: event.target.checked })
                }
              />
              <span>{t("settings.waitPort")}</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.auto_refresh_catalog}
                onChange={(event) =>
                  update({ auto_refresh_catalog: event.target.checked })
                }
              />
              <span>{t("settings.autoCatalog")}</span>
            </label>
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("settings.data")}</h3>
            <p className="muted">{t("library.dataDir")}</p>
          </div>
          <Database size={20} className="muted-icon" />
        </div>

        <div className="data-grid">
          <div className="data-row">
            <Database size={16} />
            <div>
              <span>{t("settings.dataDir")}</span>
              <strong>{appInfo?.data_dir ?? "—"}</strong>
            </div>
          </div>
          <div className="data-row">
            <HardDrive size={16} />
            <div>
              <span>{t("settings.dumpsDir")}</span>
              <strong>{appInfo?.dumps_dir ?? "—"}</strong>
            </div>
          </div>
          <div className="data-row">
            <Terminal size={16} />
            <div>
              <span>{t("settings.client")}</span>
              <strong>{form.client_path || "—"}</strong>
            </div>
          </div>
        </div>

        <div className="actions">
          <button type="button" className="btn ghost" onClick={onOpenDataDir}>
            <FolderOpen size={15} />
            {t("settings.openData")}
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => setForm(defaultSettings)}
          >
            <RotateCcw size={15} />
            {t("settings.reset")}
          </button>
        </div>
      </section>

      <div className="save-bar">
        <div>
          <Clock size={15} />
          <span>{t("settings.needRestart")}</span>
        </div>
        <button
          type="button"
          className="btn primary"
          onClick={() => onSave(form)}
        >
          <Save size={16} />
          {t("common.save")}
        </button>
      </div>
    </div>
  );
}
