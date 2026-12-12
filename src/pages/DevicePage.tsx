import { useMemo, useState } from "react";
import {
  Activity,
  Cpu,
  CreditCard,
  FolderOpen,
  Power,
  PowerOff,
  Radar,
  Radio,
  RefreshCw,
  ScanLine,
  Search,
  Terminal,
  Usb,
  Waves,
  Zap,
} from "lucide-react";

import type {
  AppInfo,
  AppSettings,
  ConsoleLine,
  Page,
  PortInfo,
  SessionState,
} from "../types";
import { parseDeviceInfo } from "../lib/deviceInfo";
import { parseDiagnostics } from "../lib/diagnostics";
import Onboarding, { type OnboardingStep } from "../components/Onboarding";
import ReadCardWizard from "../components/ReadCardWizard";

type Props = {
  settings: AppSettings;
  onSettingsChange: (settings: AppSettings) => void;
  session: SessionState | null;
  ports: PortInfo[];
  appInfo: AppInfo | null;
  lines: ConsoleLine[];
  t: (key: string) => string;
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onRefreshPorts: () => void;
  onPickClient: () => void;
  onRun: (command: string) => void;
  onNavigate: (page: Page) => void;
  onOpenRecovery: () => void;
};

function portLabel(port: PortInfo): string {
  const vidpid =
    port.vid != null && port.pid != null
      ? ` [${port.vid.toString(16).padStart(4, "0")}:${port.pid
          .toString(16)
          .padStart(4, "0")}]`
      : "";
  return `${port.name} — ${port.description}${vidpid}`;
}

export default function DevicePage({
  settings,
  onSettingsChange,
  session,
  ports,
  appInfo,
  lines,
  t,
  busy,
  onConnect,
  onDisconnect,
  onRefreshPorts,
  onPickClient,
  onRun,
  onNavigate,
  onOpenRecovery,
}: Props) {
  const info = useMemo(() => parseDeviceInfo(lines), [lines]);
  const diagnostics = useMemo(() => parseDiagnostics(lines), [lines]);
  const offline = useMemo(
    () => lines.slice(-120).some((line) => line.text.includes("OFFLINE mode")),
    [lines],
  );
  const lastOutput = useMemo(
    () =>
      lines
        .filter((line) => line.stream !== "command")
        .slice(-18)
        .map((line) => line.text),
    [lines],
  );
  const update = (patch: Partial<AppSettings>) =>
    onSettingsChange({ ...settings, ...patch });

  const clientMissing = !appInfo?.client_found;
  const [showOnboarding, setShowOnboarding] = useState(() => {
    try {
      return window.localStorage.getItem("proxmarkstudio.onboarding") !== "1";
    } catch {
      return true;
    }
  });
  const [wizardOpen, setWizardOpen] = useState(false);

  const dismissOnboarding = () => {
    try {
      window.localStorage.setItem("proxmarkstudio.onboarding", "1");
    } catch {
      // localStorage may be unavailable; dismiss for this session.
    }
    setShowOnboarding(false);
  };

  const onboardingSteps: OnboardingStep[] = [
    {
      id: "client",
      labelKey: "onboarding.step.client",
      hintKey: "onboarding.step.clientHint",
      done: Boolean(appInfo?.client_found),
      actionLabelKey: "onboarding.action.setup",
      onAction: onPickClient,
    },
    {
      id: "connect",
      labelKey: "onboarding.step.connect",
      hintKey: "onboarding.step.connectHint",
      done: Boolean(session),
      actionLabelKey: "onboarding.action.connect",
      onAction: onConnect,
    },
    {
      id: "check",
      labelKey: "onboarding.step.check",
      hintKey: "onboarding.step.checkHint",
      done: lines.some((line) => /firmware|hardware version/i.test(line.text)),
      actionLabelKey: "onboarding.action.check",
      onAction: () => onRun("hw version"),
    },
  ];

  return (
    <div className="page device-page">
      <section className="hero-card">
        <div className="hero-copy">
          <span className="eyebrow">Proxmark3 Easy / RDV4</span>
          <h2>
            {session
              ? session.status === "offline"
                ? t("device.statusOffline")
                : t("device.statusReady")
              : t("device.title")}
          </h2>
          <p>{session ? session.message : t("device.subtitle")}</p>
          <div className="hero-badges">
            <span className="badge">
              <Usb size={13} />
              {session?.port || t("device.portAuto")}
            </span>
            {session && session.status === "offline" && (
              <span className="badge warning">{t("status.offline")}</span>
            )}
            {session && (
              <span className="badge success">
                v{appInfo?.version ?? "0.3.0"}
              </span>
            )}
          </div>
          <div className="hero-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => setWizardOpen(true)}
            >
              <Radar size={16} />
              {t("wizard.open")}
            </button>
          </div>
        </div>
        <div className={`device-orb ${session ? "online" : ""}`}>
          <Cpu size={42} />
          <span className="orb-ring" />
        </div>
      </section>

      {!settings.expert_mode && showOnboarding && (
        <Onboarding
          steps={onboardingSteps}
          t={t}
          onDismiss={dismissOnboarding}
        />
      )}

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("device.connection")}</h3>
              <p className="muted">{t("settings.client")}</p>
            </div>
            <span className={`dot ${session ? "online" : ""}`} />
          </div>

          <p className="hint">{t("device.realHint")}</p>

          <label className="field">
            <span>{t("device.clientPath")}</span>
            <div className="path-row">
              <input
                value={settings.client_path}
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
            <small>{t("device.clientPathHint")}</small>
          </label>

          <div className="field-row">
            <label className="field grow">
              <span>{t("device.port")}</span>
              <select
                value={settings.port}
                onChange={(event) => update({ port: event.target.value })}
              >
                <option value="">{t("device.portAuto")}</option>
                {ports.map((port) => (
                  <option key={port.name} value={port.name}>
                    {portLabel(port)}
                  </option>
                ))}
                {settings.port &&
                  !ports.some((port) => port.name === settings.port) && (
                    <option value={settings.port}>{settings.port}</option>
                  )}
              </select>
            </label>
            <button
              type="button"
              className="btn ghost icon-only"
              title={t("device.refreshPorts")}
              onClick={onRefreshPorts}
            >
              <RefreshCw size={16} />
            </button>
          </div>

          {clientMissing && (
            <p className="callout warning">
              <Cpu size={15} />
              {t("device.statusNoClient")}
            </p>
          )}
          {offline && (
            <p className="callout warning">
              <Usb size={15} />
              {t("device.offlineWarning")}
            </p>
          )}

          <div className="actions">
            {session ? (
              <button
                type="button"
                className="btn ghost"
                onClick={onDisconnect}
                disabled={busy}
              >
                <PowerOff size={16} />
                {t("device.disconnect")}
              </button>
            ) : (
              <button
                type="button"
                className="btn primary"
                onClick={onConnect}
                disabled={busy}
              >
                {busy ? (
                  <RefreshCw className="spin" size={16} />
                ) : (
                  <Power size={16} />
                )}
                {t("device.connect")}
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              onClick={() => onNavigate("console")}
            >
              <Terminal size={16} />
              {t("device.openConsole")}
            </button>
          </div>

          {session && (
            <div className="connection-meta">
              <span>
                {t("device.realMode")}
              </span>
              <span>{session.client_path.split("\\").pop()}</span>
              <span>
                {new Date(session.started_at).toLocaleTimeString()}
              </span>
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("device.info")}</h3>
              <p className="muted">{t("device.diagnostics")}</p>
            </div>
            <Cpu size={20} className="muted-icon" />
          </div>

          {info.length === 0 ? (
            <div className="empty-state compact">
              <Cpu size={30} />
              <p>{t("device.infoEmpty")}</p>
            </div>
          ) : (
            <div className="info-grid">
              {info.map((item) => (
                <div className="info-item" key={item.key}>
                  <span>{t(`device.${item.key}`)}</span>
                  <strong>{item.value}</strong>
                </div>
              ))}
            </div>
          )}

          <div className="diagnostic-grid">
            <button
              type="button"
              className="diag-button"
              onClick={() => onRun("hw version")}
            >
              <Cpu size={18} />
              <span>{t("device.hwVersion")}</span>
              <small>hw version</small>
            </button>
            <button
              type="button"
              className="diag-button"
              onClick={() => onRun("hw status")}
            >
              <Activity size={18} />
              <span>{t("device.hwStatus")}</span>
              <small>hw status</small>
            </button>
            <button
              type="button"
              className="diag-button"
              onClick={() => onRun("hw tune")}
            >
              <Radio size={18} />
              <span>{t("device.hwTune")}</span>
              <small>hw tune</small>
            </button>
            <button
              type="button"
              className="diag-button"
              onClick={() => onRun("hw ping")}
            >
              <Zap size={18} />
              <span>{t("device.hwPing")}</span>
              <small>hw ping</small>
            </button>
          </div>
        </section>
      </div>

      {diagnostics.length > 0 && (
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("device.diagnosticsTitle")}</h3>
              <p className="muted">{t("device.diagnosticsHint")}</p>
            </div>
            <Waves size={20} className="muted-icon" />
          </div>
          <div className="diagnostic-cards">
            {diagnostics.map((card) => (
              <article className={`diag-card tone-${card.tone}`} key={card.id}>
                <div className="diag-card-head">
                  <div>
                    <strong>{card.title}</strong>
                    <code>{card.command}</code>
                  </div>
                  <span className={`diag-tone ${card.tone}`}>
                    {t(`diagnostics.${card.tone}`)}
                  </span>
                </div>
                {card.rows.length > 0 && (
                  <div className="diag-rows">
                    {card.rows.map((row, index) => (
                      <div className="diag-row" key={`${card.id}-row-${index}`}>
                        <span>{row.label}</span>
                        <strong className={row.tone ? `tone-${row.tone}` : ""}>
                          {row.value}
                        </strong>
                      </div>
                    ))}
                  </div>
                )}
                {card.tags.length > 0 && (
                  <div className="diag-tags">
                    {card.tags.map((tag, index) => (
                      <span key={`${card.id}-tag-${index}`}>{tag}</span>
                    ))}
                  </div>
                )}
                {card.notes.length > 0 && (
                  <ul className="diag-notes">
                    {card.notes.map((note, index) => (
                      <li key={`${card.id}-note-${index}`}>{note}</li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("device.quickActions")}</h3>
              <p className="muted">{t("device.diagnostics")}</p>
            </div>
            <Waves size={20} className="muted-icon" />
          </div>
          <div className="quick-grid">
            <button
              type="button"
              className="quick-button"
              onClick={() => onRun("hf search")}
            >
              <Search size={20} />
              <div>
                <strong>{t("device.hfSearch")}</strong>
                <span>hf search</span>
              </div>
            </button>
            <button
              type="button"
              className="quick-button"
              onClick={() => onRun("lf search")}
            >
              <ScanLine size={20} />
              <div>
                <strong>{t("device.lfSearch")}</strong>
                <span>lf search</span>
              </div>
            </button>
            <button
              type="button"
              className="quick-button"
              onClick={() => onRun("hf mf info")}
            >
              <CreditCard size={20} />
              <div>
                <strong>MIFARE Classic</strong>
                <span>hf mf info</span>
              </div>
            </button>
            <button
              type="button"
              className="quick-button"
              onClick={() => onRun("lf t55xx detect")}
            >
              <Radio size={20} />
              <div>
                <strong>T5577</strong>
                <span>lf t55xx detect</span>
              </div>
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("device.lastOutput")}</h3>
              <p className="muted">{t("console.rawHint")}</p>
            </div>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => onNavigate("console")}
            >
              {t("device.openConsole")}
            </button>
          </div>
          {lastOutput.length === 0 ? (
            <div className="empty-state compact">
              <Terminal size={28} />
              <p>{t("console.empty")}</p>
            </div>
          ) : (
            <pre className="mini-console">{lastOutput.join("\n")}</pre>
          )}
        </section>
      </div>

      <ReadCardWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        session={session}
        t={t}
        expert={settings.expert_mode}
        onConnect={onConnect}
        onOpenLibrary={() => {
          setWizardOpen(false);
          onNavigate("library");
        }}
        onOpenRecovery={() => {
          setWizardOpen(false);
          onOpenRecovery();
        }}
      />
    </div>
  );
}
