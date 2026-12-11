import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  DownloadCloud,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Usb,
} from "lucide-react";

import { call } from "../api";
import { infoValue, parseDeviceInfo } from "../lib/deviceInfo";
import type { ConsoleLine, DiagnosticTone, SessionState } from "../types";

type Props = {
  t: (key: string) => string;
  lines: ConsoleLine[];
  session: SessionState | null;
  onRun: (command: string) => void;
};

type GitHubRelease = {
  tag_name: string;
  name: string;
  html_url: string;
  published_at: string;
  prerelease: boolean;
  body?: string;
  assets?: Array<{
    name: string;
    browser_download_url: string;
    size: number;
  }>;
};

type CompatCheck = {
  label: string;
  current: string;
  expected: string;
  status: DiagnosticTone;
  note: string;
};

const RELEASE_URL =
  "https://api.github.com/repos/RfidResearchGroup/proxmark3/releases/latest";
const RELEASES_PAGE = "https://github.com/RfidResearchGroup/proxmark3/releases";

function versionInfo(value: string): { label: string; number: number } | null {
  const match = value.match(/v?(\d+)\.(\d+)/i);
  if (!match) return null;
  return {
    label: `v${match[1]}.${match[2]}`,
    number: Number(match[1]) * 100000 + Number(match[2]),
  };
}

function shortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function statusLabel(status: DiagnosticTone, t: (key: string) => string): string {
  return t(`diagnostics.${status}`);
}

export default function UpdatesPage({ t, lines, session, onRun }: Props) {
  const [release, setRelease] = useState<GitHubRelease | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [bootromFile, setBootromFile] = useState("");
  const [firmwareFile, setFirmwareFile] = useState("");
  const [unlockBootloader, setUnlockBootloader] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [flashLog, setFlashLog] = useState("");
  const [flashError, setFlashError] = useState<string | null>(null);

  const info = useMemo(() => parseDeviceInfo(lines), [lines]);
  const client = infoValue(info, "client");
  const firmware = infoValue(info, "firmware");
  const capabilities = infoValue(info, "capabilities");
  const model = infoValue(info, "model");
  const bootrom = infoValue(info, "bootrom");
  const fpga = infoValue(info, "fpga");

  const loadRelease = useCallback(async () => {
    setChecking(true);
    setReleaseError(null);
    try {
      const text = await call<string>("fetch_text", { url: RELEASE_URL });
      const payload = JSON.parse(text) as GitHubRelease;
      setRelease(payload);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setReleaseError(
        message.includes("HTTP 403")
          ? "GitHub ограничил число запросов. Повторите позже или откройте страницу релизов вручную."
          : message,
      );
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadRelease();
  }, [loadRelease]);

  const clientVersion = versionInfo(client);
  const firmwareVersion = versionInfo(firmware);
  const latestVersion = release ? versionInfo(release.tag_name) : null;

  const checks: CompatCheck[] = useMemo(() => {
    const result: CompatCheck[] = [];

    if (clientVersion && firmwareVersion) {
      const same = clientVersion.label === firmwareVersion.label;
      result.push({
        label: t("updates.clientFirmware"),
        current: `${clientVersion.label} / ${firmwareVersion.label}`,
        expected: t("updates.sameRelease"),
        status: same ? "ok" : "bad",
        note: same
          ? t("updates.clientFirmwareOk")
          : t("updates.clientFirmwareMismatch"),
      });
    } else {
      result.push({
        label: t("updates.clientFirmware"),
        current: client || firmware || t("updates.noData"),
        expected: t("updates.sameRelease"),
        status: "info",
        note: t("updates.runHwVersion"),
      });
    }

    if (clientVersion && latestVersion) {
      if (latestVersion.number > clientVersion.number) {
        result.push({
          label: t("updates.clientLatest"),
          current: clientVersion.label,
          expected: latestVersion.label,
          status: "warn",
          note: t("updates.clientOutdated"),
        });
      } else if (latestVersion.number === clientVersion.number) {
        result.push({
          label: t("updates.clientLatest"),
          current: clientVersion.label,
          expected: latestVersion.label,
          status: "ok",
          note: t("updates.clientActual"),
        });
      } else {
        result.push({
          label: t("updates.clientLatest"),
          current: clientVersion.label,
          expected: latestVersion.label,
          status: "info",
          note: t("updates.clientNewer"),
        });
      }
    } else {
      result.push({
        label: t("updates.clientLatest"),
        current: clientVersion?.label ?? t("updates.noData"),
        expected: latestVersion?.label ?? t("updates.notChecked"),
        status: "info",
        note: releaseError ?? t("updates.runHwVersion"),
      });
    }

    if (firmwareVersion && latestVersion) {
      const same = firmwareVersion.number === latestVersion.number;
      result.push({
        label: t("updates.firmwareLatest"),
        current: firmwareVersion.label,
        expected: latestVersion.label,
        status: same ? "ok" : "warn",
        note: same ? t("updates.firmwareActual") : t("updates.firmwareOutdated"),
      });
    } else if (firmwareVersion) {
      result.push({
        label: t("updates.firmwareLatest"),
        current: firmwareVersion.label,
        expected: t("updates.notChecked"),
        status: "info",
        note: t("updates.connectForFirmware"),
      });
    }

    if (capabilities) {
      const match = capabilities.match(/\d+/);
      const version = match ? Number(match[0]) : null;
      const isCurrent = version === 11;
      const isOlder = version !== null && version < 11;
      result.push({
        label: t("updates.capabilities"),
        current: capabilities,
        expected: "v11",
        status: isCurrent ? "ok" : isOlder ? "info" : "warn",
        note: isCurrent
          ? t("updates.capabilitiesOk")
          : isOlder
            ? t("updates.capabilitiesOld")
            : t("updates.capabilitiesNew"),
      });
    }

    if (model) {
      const supported = /Easy|RDV4|GENERIC/i.test(model);
      result.push({
        label: t("updates.board"),
        current: model,
        expected: "Easy / RDV4",
        status: supported ? "ok" : "info",
        note: supported ? t("updates.boardOk") : t("updates.boardUnknown"),
      });
    }

    return result;
  }, [
    capabilities,
    clientVersion,
    firmwareVersion,
    latestVersion,
    model,
    releaseError,
    t,
  ]);

  const overall: DiagnosticTone = useMemo(() => {
    if (checks.some((check) => check.status === "bad")) return "bad";
    if (checks.some((check) => check.status === "warn")) return "warn";
    if (checks.some((check) => check.status === "ok")) return "ok";
    return "info";
  }, [checks]);

  const openRelease = () => {
    const url = release?.html_url ?? RELEASES_PAGE;
    void call("open_url", { url }).catch(() => {
      window.open(url, "_blank", "noopener");
    });
  };

  const pickFirmware = useCallback(async (setter: (path: string) => void) => {
    try {
      const path = await call<string | null>("pick_firmware_file");
      if (path) setter(path);
    } catch (cause) {
      setFlashError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  const flash = useCallback(async () => {
    if (!firmwareFile) return;
    if (!window.confirm(t("updates.flashConfirm"))) return;
    setFlashing(true);
    setFlashError(null);
    setFlashLog("");
    try {
      const log = await call<string>("flash_firmware", {
        firmware: firmwareFile,
        bootrom: bootromFile || null,
        unlockBootloader,
      });
      setFlashLog(log);
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : String(cause);
      setFlashError(text);
      setFlashLog(text);
    } finally {
      setFlashing(false);
    }
  }, [bootromFile, firmwareFile, t, unlockBootloader]);

  return (
    <div className="page updates-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("updates.current")}</h3>
            <p className="muted">{t("updates.currentHint")}</p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => onRun("hw version")}
              disabled={!session}
            >
              <Usb size={15} />
              {t("updates.readVersions")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void loadRelease()}
              disabled={checking}
            >
              <RefreshCw size={15} className={checking ? "spin" : ""} />
              {t("updates.check")}
            </button>
          </div>
        </div>

        <div className="version-grid">
          <div className="version-item">
            <span>{t("updates.client")}</span>
            <strong>{client || t("updates.noData")}</strong>
            <small>{session?.client_path.split("\\").pop() ?? t("updates.noSession")}</small>
          </div>
          <div className="version-item">
            <span>{t("updates.firmware")}</span>
            <strong>{firmware || t("updates.noData")}</strong>
            <small>{bootrom ? `Bootrom ${bootrom}` : t("updates.firmwareHint")}</small>
          </div>
          <div className="version-item">
            <span>{t("updates.latest")}</span>
            <strong>{release?.tag_name ?? (checking ? "…" : t("updates.noData"))}</strong>
            <small>{release ? shortDate(release.published_at) : RELEASES_PAGE}</small>
          </div>
          <div className={`version-item tone-${overall}`}>
            <span>{t("updates.verdict")}</span>
            <strong>{statusLabel(overall, t)}</strong>
            <small>{fpga ? `FPGA ${fpga}` : t("updates.verdictHint")}</small>
          </div>
        </div>

        {releaseError && (
          <div className="callout warning">
            {releaseError}
            <button type="button" className="btn ghost small" onClick={openRelease}>
              <ExternalLink size={13} />
              GitHub
            </button>
          </div>
        )}
      </section>

      <div className="grid two updates-grid">
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("updates.matrix")}</h3>
              <p className="muted">{t("updates.matrixHint")}</p>
            </div>
            <ShieldCheck size={20} className="muted-icon" />
          </div>
          <div className="compat-table">
            <div className="compat-row compat-head">
              <span>{t("updates.component")}</span>
              <span>{t("updates.now")}</span>
              <span>{t("updates.expected")}</span>
              <span>{t("updates.status")}</span>
            </div>
            {checks.map((check) => (
              <div className="compat-row" key={check.label}>
                <span>
                  <strong>{check.label}</strong>
                  <small>{check.note}</small>
                </span>
                <code>{check.current}</code>
                <code>{check.expected}</code>
                <span className={`diag-tone ${check.status}`}>
                  {statusLabel(check.status, t)}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("updates.about")}</h3>
              <p className="muted">{t("updates.aboutHint")}</p>
            </div>
            <DownloadCloud size={20} className="muted-icon" />
          </div>

          {release ? (
            <div className="release-box">
              <div className="release-head">
                <div>
                  <span>{t("updates.latest")}</span>
                  <strong>{release.name || release.tag_name}</strong>
                </div>
                {release.prerelease && <span className="badge warning">{t("updates.prerelease")}</span>}
              </div>
              <div className="release-meta">
                <span>{release.tag_name}</span>
                <span>{shortDate(release.published_at)}</span>
              </div>
              <button type="button" className="btn primary" onClick={openRelease}>
                <ExternalLink size={15} />
                {t("updates.openRelease")}
              </button>
              {release.assets && release.assets.length > 0 && (
                <div className="release-assets">
                  <span>{t("updates.assets")}</span>
                  {release.assets
                    .filter((asset) =>
                      /\.(zip|exe|msi|elf|bin)$/i.test(asset.name),
                    )
                    .slice(0, 8)
                    .map((asset) => (
                      <button
                        key={asset.name}
                        type="button"
                        className="btn ghost small"
                        onClick={() =>
                          void call("open_url", {
                            url: asset.browser_download_url,
                          })
                        }
                      >
                        <DownloadCloud size={13} />
                        {asset.name}
                      </button>
                    ))}
                </div>
              )}
            </div>
          ) : (
            <div className="empty-state compact">
              {checking ? (
                <RefreshCw size={26} className="spin" />
              ) : (
                <CircleAlert size={26} />
              )}
              <p>{checking ? t("updates.checking") : t("updates.notChecked")}</p>
            </div>
          )}

          <ul className="updates-rules">
            <li>
              <CheckCircle2 size={14} />
              {t("updates.ruleSameRelease")}
            </li>
            <li>
              <CheckCircle2 size={14} />
              {t("updates.ruleBackup")}
            </li>
            <li>
              <CheckCircle2 size={14} />
              {t("updates.ruleUsb")}
            </li>
            <li>
              <CircleAlert size={14} />
              {t("updates.ruleBootrom")}
            </li>
          </ul>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("updates.flashTitle")}</h3>
            <p className="muted">{t("updates.flashHint")}</p>
          </div>
          <Usb size={20} className="muted-icon" />
        </div>

        <div className="callout warning">{t("updates.flashWarning")}</div>
        <p className="muted">
          {t("updates.board")}: {model || t("updates.noData")}
        </p>

        <div className="write-grid">
          <div className="write-card">
            <label className="field">
              <span>{t("updates.bootromFile")}</span>
              <div className="path-row">
                <input value={bootromFile} readOnly placeholder="bootrom.elf" />
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void pickFirmware(setBootromFile)}
                >
                  {t("updates.pickFile")}
                </button>
              </div>
            </label>
            <label className="field">
              <span>{t("updates.firmwareFile")}</span>
              <div className="path-row">
                <input
                  value={firmwareFile}
                  readOnly
                  placeholder="fullimage.elf"
                />
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void pickFirmware(setFirmwareFile)}
                >
                  {t("updates.pickFile")}
                </button>
              </div>
            </label>
            <label className="toggle-row">
              <div>
                <strong>{t("updates.unlockBootloader")}</strong>
                <span className="muted">{t("updates.unlockHint")}</span>
              </div>
              <input
                type="checkbox"
                checked={unlockBootloader}
                onChange={(event) => setUnlockBootloader(event.target.checked)}
              />
            </label>
            <button
              type="button"
              className="btn primary"
              onClick={() => void flash()}
              disabled={flashing || !firmwareFile}
            >
              {flashing ? (
                <RefreshCw className="spin" size={15} />
              ) : (
                <Usb size={15} />
              )}
              {flashing ? t("updates.flashing") : t("updates.flashButton")}
            </button>
          </div>
          <div className="write-card">
            <h4>{t("updates.flashLog")}</h4>
            {flashError && <p className="callout warning">{flashError}</p>}
            <pre className="run-console">
              {flashLog || t("updates.flashLogEmpty")}
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
