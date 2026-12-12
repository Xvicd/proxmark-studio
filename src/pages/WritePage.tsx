import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  FileDown,
  FileText,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Upload,
  Usb,
  X,
} from "lucide-react";

import { call } from "../api";
import { buildSafeWriteReport } from "../lib/report";
import SafeWriteWizard from "../components/SafeWriteWizard";
import type {
  DumpComparison,
  DumpFile,
  Job,
  Pm3Event,
  SessionState,
} from "../types";

type Props = {
  t: (key: string) => string;
  session: SessionState | null;
  jobs: Record<number, Job>;
  expert?: boolean;
  onConnect?: () => void;
  onOpenLibrary?: () => void;
};

type Status = { kind: "success" | "error" | "info"; text: string } | null;
type NdefKind = "file" | "url" | "text" | "vcard" | "wifi";

type SafeWriteStep = {
  label: string;
  command: string;
  ok: boolean;
  message: string;
};

type SafeWriteReport = {
  success: boolean;
  backup?: string | null;
  verify?: string | null;
  rolled_back: boolean;
  message: string;
  steps: SafeWriteStep[];
};

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function isMifareDump(dump: DumpFile): boolean {
  return (
    dump.extension.toLowerCase() === "bin" &&
    [320, 1024, 2048, 4096].includes(dump.size)
  );
}

export default function WritePage({
  t,
  session,
  jobs,
  expert = false,
  onConnect,
  onOpenLibrary,
}: Props) {
  const [dumps, setDumps] = useState<DumpFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState(false);
  const jobIdRef = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const [safeWrite, setSafeWrite] = useState(true);
  const [safeBusy, setSafeBusy] = useState(false);
  const safeBusyRef = useRef(false);
  const [safeReport, setSafeReport] = useState<SafeWriteReport | null>(null);
  const [comparison, setComparison] = useState<DumpComparison | null>(null);
  const [safeWizardOpen, setSafeWizardOpen] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [showConsole, setShowConsole] = useState(true);
  const consoleRef = useRef<HTMLPreElement | null>(null);

  const [dumpPath, setDumpPath] = useState("");
  const [keyPath, setKeyPath] = useState("");
  const [force, setForce] = useState(false);
  const [emId, setEmId] = useState("");

  const [ndefKind, setNdefKind] = useState<NdefKind>("url");
  const [ndefPath, setNdefPath] = useState("");
  const [ndefUri, setNdefUri] = useState("");
  const [ndefText, setNdefText] = useState("");
  const [ndefLang, setNdefLang] = useState("ru");
  const [vName, setVName] = useState("");
  const [vPhone, setVPhone] = useState("");
  const [vEmail, setVEmail] = useState("");
  const [vOrg, setVOrg] = useState("");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [wifiAuth, setWifiAuth] = useState("wpa2");

  const sessionReady = Boolean(session && session.status === "connected");
  const globalBusy =
    pending ||
    safeBusy ||
    Object.values(jobs).some((job) => job.status === "running");

  const mifareDumps = useMemo(() => dumps.filter(isMifareDump), [dumps]);
  const keyFiles = useMemo(
    () =>
      dumps.filter(
        (dump) =>
          dump.extension.toLowerCase() === "bin" &&
          /-key/i.test(dump.name) &&
          dump.size > 0 &&
          dump.size <= 512,
      ),
    [dumps],
  );
  const backups = useMemo(
    () =>
      dumps
        .filter((dump) => /^safe-mf-.*-backup\.bin$/i.test(dump.name))
        .slice(0, 20),
    [dumps],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setStatus(null);
    try {
      const list = await call<DumpFile[]>("list_dumps");
      setDumps(list);
      const candidates = list.filter(isMifareDump);
      setDumpPath((previous) =>
        candidates.some((dump) => dump.path === previous)
          ? previous
          : candidates[0]?.path ?? "",
      );
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (consoleRef.current) {
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
    }
  }, [lines, showConsole]);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    (async () => {
      try {
        const handler = await listen<Pm3Event>("pm3-event", (event) => {
          const payload = event.payload;
          if (payload.type === "job_started") {
            if (pendingRef.current && jobIdRef.current === null) {
              jobIdRef.current = payload.id;
              pendingRef.current = false;
              setPending(false);
            }
            return;
          }
          if (payload.type === "output") {
            if (payload.stream === "echo") return;
            if (payload.line.includes("__PROXMARK_STUDIO_DONE_")) return;
            setLines((previous) => {
              const next = [...previous, payload.line];
              return next.length > 800 ? next.slice(-800) : next;
            });
          } else if (payload.type === "job_finished") {
            if (payload.id !== jobIdRef.current) return;
            jobIdRef.current = null;
            pendingRef.current = false;
            setPending(false);
            setRunning(false);
            setStatus({
              kind: payload.success ? "success" : "error",
              text: payload.message,
            });
          } else if (payload.type === "job_timeout") {
            if (payload.id !== jobIdRef.current) return;
            jobIdRef.current = null;
            pendingRef.current = false;
            setPending(false);
            setRunning(false);
            setStatus({ kind: "error", text: t("write.timeout") });
          }
        });
        if (disposed) {
          handler();
        } else {
          unlisten = handler;
        }
      } catch {
        // Browser preview: no Tauri event bridge.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [t]);

  const start = useCallback(
    async (action: () => Promise<number>) => {
      if (!sessionReady) {
        setStatus({ kind: "error", text: t("write.offline") });
        return;
      }
      if (pendingRef.current || safeBusyRef.current || globalBusy) return;
      pendingRef.current = true;
      setPending(true);
      setRunning(true);
      setStatus({ kind: "info", text: t("write.started") });
      setLines([]);
      setShowConsole(true);
      jobIdRef.current = null;
      try {
        const id = await action();
        if (jobIdRef.current === null) jobIdRef.current = id;
        pendingRef.current = false;
        setPending(false);
      } catch (cause) {
        pendingRef.current = false;
        setPending(false);
        setRunning(false);
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [globalBusy, sessionReady, t],
  );

  const startSafe = useCallback(
    async (action: () => Promise<SafeWriteReport>) => {
      if (!sessionReady) {
        setStatus({ kind: "error", text: t("write.offline") });
        return;
      }
      if (
        safeBusyRef.current ||
        pendingRef.current ||
        Object.values(jobs).some((job) => job.status === "running")
      ) {
        return;
      }
      safeBusyRef.current = true;
      setSafeBusy(true);
      setSafeReport(null);
      setRunning(true);
      setStatus({ kind: "info", text: t("write.safeStarted") });
      setLines([]);
      setShowConsole(true);
      try {
        const report = await action();
        setSafeReport(report);
        setStatus({
          kind: report.success ? "success" : "error",
          text: report.message,
        });
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        safeBusyRef.current = false;
        setSafeBusy(false);
        setRunning(false);
      }
    },
    [jobs, sessionReady, t],
  );

  const writeMifare = useCallback(() => {
    if (!dumpPath) {
      setStatus({ kind: "error", text: t("write.needDump") });
      return;
    }
    if (!window.confirm(t("write.confirmMifare"))) return;
    if (safeWrite) {
      void startSafe(() =>
        call<SafeWriteReport>("safe_write_mifare", {
          dumpPath,
          keyPath: keyPath || null,
          force,
        }),
      );
    } else {
      void start(() =>
        call<number>("write_mifare_restore", {
          dumpPath,
          keyPath: keyPath || null,
          force,
        }),
      );
    }
  }, [dumpPath, force, keyPath, safeWrite, start, startSafe, t]);

  const compareBackup = useCallback(
    async (backup: DumpFile) => {
      if (!dumpPath) {
        setStatus({ kind: "error", text: t("write.needDump") });
        return;
      }
      try {
        const result = await call<DumpComparison>("compare_dumps", {
          left: dumpPath,
          right: backup.path,
          blockSize: 16,
          maxBlocks: 64,
        });
        setComparison(result);
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [dumpPath, t],
  );

  const restoreBackup = useCallback(
    (backup: DumpFile) => {
      if (
        !window.confirm(
          t("write.confirmRestoreBackup").replace("{name}", backup.name),
        )
      ) {
        return;
      }
      void start(() =>
        call<number>("write_mifare_restore", {
          dumpPath: backup.path,
          keyPath: keyPath || null,
          force: false,
        }),
      );
    },
    [keyPath, start, t],
  );

  const exportSafeReport = useCallback(async () => {
    if (!safeReport) return;
    try {
      const dumpName =
        dumps.find((dump) => dump.path === dumpPath)?.name ?? "Safe Write";
      const html = buildSafeWriteReport(safeReport, dumpName, false);
      const saved = await call<string | null>("save_report", {
        defaultName: "safe-write-report.html",
        content: html,
      });
      if (saved) setStatus({ kind: "success", text: t("report.saved") });
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [dumps, dumpPath, safeReport, t]);

  const writeEm = useCallback(() => {
    const id = emId.trim().replace(/\s+/g, "").toUpperCase();
    if (!/^[0-9A-F]{10}$/.test(id)) {
      setStatus({ kind: "error", text: t("write.invalidId") });
      return;
    }
    if (!window.confirm(t("write.confirmEm").replace("{id}", id))) return;
    void start(() => call<number>("write_em410x", { id }));
  }, [emId, start, t]);

  const pickNdef = useCallback(async () => {
    try {
      const path = await call<string | null>("pick_ndef_file");
      if (path) setNdefPath(path);
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, []);

  const ndefReady = useMemo(() => {
    switch (ndefKind) {
      case "file":
        return Boolean(ndefPath);
      case "url":
        return Boolean(ndefUri.trim());
      case "text":
        return Boolean(ndefText.trim());
      case "vcard":
        return Boolean(vName.trim());
      case "wifi":
        return Boolean(wifiSsid.trim());
    }
  }, [ndefKind, ndefPath, ndefText, ndefUri, vName, wifiSsid]);

  const writeNdef = useCallback(() => {
    if (!ndefReady) {
      setStatus({
        kind: "error",
        text:
          ndefKind === "file"
            ? t("write.needFile")
            : ndefKind === "url"
              ? t("write.needUri")
              : ndefKind === "text"
                ? t("write.needText")
                : ndefKind === "vcard"
                  ? t("write.needName")
                  : t("write.needSsid"),
      });
      return;
    }
    if (!window.confirm(t("write.confirmNdef"))) return;

    if (ndefKind === "file") {
      if (safeWrite) {
        void startSafe(() =>
          call<SafeWriteReport>("safe_write_ndef_file", { path: ndefPath }),
        );
      } else {
        void start(() => call<number>("write_ndef", { path: ndefPath }));
      }
      return;
    }

    const payload = {
      kind: ndefKind,
      text: ndefText,
      lang: ndefLang,
      url: ndefUri.trim(),
      name: vName,
      phone: vPhone,
      email: vEmail,
      org: vOrg,
      ssid: wifiSsid,
      password: wifiPassword,
      auth: wifiAuth,
    };
    if (safeWrite) {
      void startSafe(() =>
        call<SafeWriteReport>("safe_write_ndef_record", { payload }),
      );
    } else {
      void start(() =>
        call<number>("write_ndef_record", { payload }),
      );
    }
  }, [
    ndefKind,
    ndefLang,
    ndefPath,
    ndefReady,
    ndefText,
    ndefUri,
    safeWrite,
    start,
    startSafe,
    t,
    vEmail,
    vName,
    vOrg,
    vPhone,
    wifiAuth,
    wifiPassword,
    wifiSsid,
  ]);

  const formatNdef = useCallback(() => {
    if (!window.confirm(t("write.confirmNdefFormat"))) return;
    void start(() => call<number>("write_ndef_format"));
  }, [start, t]);

  const ndefTabs: Array<{ kind: NdefKind; label: string }> = [
    { kind: "url", label: t("ndef.url") },
    { kind: "text", label: t("ndef.text") },
    { kind: "vcard", label: t("ndef.vcard") },
    { kind: "wifi", label: t("ndef.wifi") },
    { kind: "file", label: t("ndef.file") },
  ];

  return (
    <div className="page write-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("write.title")}</h3>
            <p className="muted">{t("write.subtitle")}</p>
          </div>
          <div className="actions">
            {!sessionReady && (
              <span className="badge warning">
                <Usb size={12} />
                {t("write.noSession")}
              </span>
            )}
            <button
              type="button"
              className="btn primary small"
              onClick={() => setSafeWizardOpen(true)}
              disabled={globalBusy}
            >
              <ShieldCheck size={14} />
              {t("safeWizard.title")}
            </button>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className={loading ? "spin" : ""} size={14} />
              {t("write.refresh")}
            </button>
          </div>
        </div>

        {status && (
          <div
            className={`callout ${
              status.kind === "error"
                ? "warning"
                : status.kind === "success"
                  ? "success"
                  : ""
            }`}
          >
            {status.text}
          </div>
        )}

        <label className="safe-toggle">
          <div className="safe-toggle-text">
            <ShieldCheck size={18} />
            <div>
              <strong>{t("write.safeWrite")}</strong>
              <span className="muted">{t("write.safeWriteHint")}</span>
            </div>
          </div>
          <input
            type="checkbox"
            checked={safeWrite}
            onChange={(event) => setSafeWrite(event.target.checked)}
          />
        </label>

        <section className="ndef-editor">
          <div className="write-head">
            <FileText size={18} />
            <div>
              <h4>{t("write.ndef")}</h4>
              <p className="muted">{t("write.ndefHint")}</p>
            </div>
          </div>

          <div className="tabs ndef-tabs">
            {ndefTabs.map((tab) => (
              <button
                key={tab.kind}
                type="button"
                className={ndefKind === tab.kind ? "active" : ""}
                onClick={() => setNdefKind(tab.kind)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {ndefKind === "file" && (
            <label className="field">
              <span>{t("write.file")}</span>
              <div className="path-row">
                <input value={ndefPath} readOnly placeholder="ndef.bin" />
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void pickNdef()}
                >
                  {t("write.pickFile")}
                </button>
              </div>
            </label>
          )}

          {ndefKind === "url" && (
            <label className="field">
              <span>{t("write.uri")}</span>
              <input
                value={ndefUri}
                placeholder="https://example.com"
                onChange={(event) => setNdefUri(event.target.value)}
              />
            </label>
          )}

          {ndefKind === "text" && (
            <div className="ndef-text-row">
              <label className="field">
                <span>{t("ndef.textLabel")}</span>
                <textarea
                  value={ndefText}
                  rows={4}
                  placeholder={t("ndef.textPlaceholder")}
                  onChange={(event) => setNdefText(event.target.value)}
                />
              </label>
              <label className="field lang-field">
                <span>{t("ndef.lang")}</span>
                <input
                  value={ndefLang}
                  maxLength={8}
                  onChange={(event) => setNdefLang(event.target.value)}
                />
              </label>
            </div>
          )}

          {ndefKind === "vcard" && (
            <div className="form-grid">
              <label className="field">
                <span>{t("ndef.name")}</span>
                <input
                  value={vName}
                  onChange={(event) => setVName(event.target.value)}
                />
              </label>
              <label className="field">
                <span>{t("ndef.phone")}</span>
                <input
                  value={vPhone}
                  onChange={(event) => setVPhone(event.target.value)}
                />
              </label>
              <label className="field">
                <span>{t("ndef.email")}</span>
                <input
                  value={vEmail}
                  onChange={(event) => setVEmail(event.target.value)}
                />
              </label>
              <label className="field">
                <span>{t("ndef.org")}</span>
                <input
                  value={vOrg}
                  onChange={(event) => setVOrg(event.target.value)}
                />
              </label>
            </div>
          )}

          {ndefKind === "wifi" && (
            <div className="form-grid">
              <label className="field">
                <span>{t("ndef.ssid")}</span>
                <input
                  value={wifiSsid}
                  onChange={(event) => setWifiSsid(event.target.value)}
                />
              </label>
              <label className="field">
                <span>{t("ndef.auth")}</span>
                <select
                  value={wifiAuth}
                  onChange={(event) => setWifiAuth(event.target.value)}
                >
                  <option value="wpa2">{t("ndef.authWpa2")}</option>
                  <option value="wpa">{t("ndef.authWpa")}</option>
                  <option value="open">{t("ndef.authOpen")}</option>
                </select>
              </label>
              <label className="field">
                <span>{t("ndef.password")}</span>
                <input
                  type="password"
                  value={wifiPassword}
                  onChange={(event) => setWifiPassword(event.target.value)}
                  disabled={wifiAuth === "open"}
                />
              </label>
            </div>
          )}

          <button
            type="button"
            className="btn primary"
            onClick={writeNdef}
            disabled={globalBusy || !sessionReady || !ndefReady}
          >
            <Upload size={15} />
            {t("write.writeNdef")}
          </button>
        </section>

        <div className="write-grid">
          <section className="write-card">
            <div className="write-head">
              <FileText size={18} />
              <div>
                <h4>{t("write.mifare")}</h4>
                <p className="muted">{t("write.mifareHint")}</p>
              </div>
            </div>
            <label className="field">
              <span>{t("write.dump")}</span>
              <select
                value={dumpPath}
                onChange={(event) => setDumpPath(event.target.value)}
              >
                <option value="">{t("write.selectDump")}</option>
                {mifareDumps.map((dump) => (
                  <option key={dump.path} value={dump.path}>
                    {dump.name} · {formatSize(dump.size)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t("write.keyFile")}</span>
              <select
                value={keyPath}
                onChange={(event) => setKeyPath(event.target.value)}
              >
                <option value="">{t("write.noKey")}</option>
                {keyFiles.map((dump) => (
                  <option key={dump.path} value={dump.path}>
                    {dump.name}
                  </option>
                ))}
              </select>
            </label>
            {expert ? (
              <label className="toggle-row">
                <div>
                  <strong>{t("write.force")}</strong>
                  <span className="muted">{t("write.forceHint")}</span>
                </div>
                <input
                  type="checkbox"
                  checked={force}
                  onChange={(event) => setForce(event.target.checked)}
                />
              </label>
            ) : null}
            <p className="callout warning">{t("write.backupHint")}</p>
            <button
              type="button"
              className="btn primary"
              onClick={writeMifare}
              disabled={globalBusy || !sessionReady || !dumpPath}
            >
              <Upload size={15} />
              {t("write.writeMifare")}
            </button>
          </section>

          <section className="write-card">
            <div className="write-head">
              <KeyRound size={18} />
              <div>
                <h4>{t("write.em4100")}</h4>
                <p className="muted">{t("write.em4100Hint")}</p>
              </div>
            </div>
            <label className="field">
              <span>{t("write.id")}</span>
              <input
                value={emId}
                placeholder="0F12345678"
                maxLength={14}
                onChange={(event) => setEmId(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn primary"
              onClick={writeEm}
              disabled={globalBusy || !sessionReady || !emId.trim()}
            >
              <Upload size={15} />
              {t("write.cloneEm")}
            </button>
          </section>

          <section className="write-card">
            <div className="write-head">
              <RefreshCw size={18} />
              <div>
                <h4>{t("write.ndefFormat")}</h4>
                <p className="muted">{t("write.ndefFormatHint")}</p>
              </div>
            </div>
            <button
              type="button"
              className="btn danger"
              onClick={formatNdef}
              disabled={globalBusy || !sessionReady}
            >
              <RefreshCw size={15} />
              {t("write.formatNdef")}
            </button>
          </section>
        </div>

        <section className="card backup-history">
          <div className="card-head">
            <div>
              <h3>{t("write.backups")}</h3>
              <p className="muted">{t("write.backupsHint")}</p>
            </div>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className={loading ? "spin" : ""} size={14} />
              {t("write.refresh")}
            </button>
          </div>
          {backups.length === 0 ? (
            <p className="muted">{t("write.noBackups")}</p>
          ) : (
            <div className="backup-list">
              {backups.map((backup) => (
                <div className="backup-row" key={backup.path}>
                  <div className="backup-meta">
                    <strong>{backup.name}</strong>
                    <span>
                      {new Date(backup.modified).toLocaleString()} ·{" "}
                      {formatSize(backup.size)}
                    </span>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => void compareBackup(backup)}
                      disabled={!dumpPath || globalBusy}
                    >
                      {t("write.compare")}
                    </button>
                    <button
                      type="button"
                      className="btn ghost small danger"
                      onClick={() => restoreBackup(backup)}
                      disabled={globalBusy || !sessionReady}
                    >
                      {t("write.restore")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {comparison ? (
            <div className="backup-diff">
              <p className="muted">
                {t("write.diffSummary")
                  .replace("{blocks}", String(comparison.changed_blocks))
                  .replace("{bytes}", String(comparison.changed_bytes))}
              </p>
              {comparison.identical ? (
                <p className="callout success">{t("write.diffIdentical")}</p>
              ) : (
                <div className="backup-diff-list">
                  {comparison.blocks.slice(0, 6).map((block) => (
                    <div className="backup-diff-row" key={block.block}>
                      <span>#{block.block}</span>
                      <code>{block.before}</code>
                      <span>→</span>
                      <code>{block.after}</code>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </section>

        {safeReport && (
          <section className={`safe-report ${safeReport.success ? "ok" : "bad"}`}>
            <div className="card-head">
              <div>
                <h3>{t("write.safeReport")}</h3>
                <p className="muted">{safeReport.message}</p>
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => void exportSafeReport()}
                >
                  <FileDown size={14} />
                  {t("report.save")}
                </button>
                <span
                  className={`badge ${
                    safeReport.success ? "success" : "danger"
                  }`}
                >
                  {safeReport.success ? t("write.safeOk") : t("write.safeFail")}
                </span>
              </div>
            </div>
            <div className="safe-meta">
              <div>
                <span>{t("write.safeBackup")}</span>
                <code>{safeReport.backup ?? "—"}</code>
              </div>
              <div>
                <span>{t("write.safeVerify")}</span>
                <code>{safeReport.verify ?? "—"}</code>
              </div>
              <div>
                <span>{t("write.safeRollback")}</span>
                <strong>
                  {safeReport.rolled_back ? t("write.safeYes") : t("write.safeNo")}
                </strong>
              </div>
            </div>
            <div className="safe-steps">
              {safeReport.steps.map((step, index) => (
                <div
                  key={`${step.label}-${index}`}
                  className={`safe-step ${step.ok ? "ok" : "bad"}`}
                >
                  <span>{step.ok ? "✓" : "✗"}</span>
                  <div>
                    <strong>{step.label}</strong>
                    <code>{step.command}</code>
                    <span className="muted">{step.message}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {(running || lines.length > 0) && (
          <div className="recipe-console write-console">
            <div className="console-head">
              <div>
                <Usb size={14} />
                <span>{t("write.console")}</span>
              </div>
              <div className="actions">
                {running && <span className="spinner small" />}
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => setShowConsole((value) => !value)}
                >
                  {showConsole ? <X size={13} /> : <RefreshCw size={13} />}
                  {showConsole ? t("write.hideConsole") : t("write.showConsole")}
                </button>
              </div>
            </div>
            {showConsole && (
              <pre ref={consoleRef}>
                {lines.length ? lines.join("\n") : t("write.waiting")}
              </pre>
            )}
          </div>
        )}
      </section>

      {safeWizardOpen ? (
        <SafeWriteWizard
          open
          onClose={() => setSafeWizardOpen(false)}
          session={session}
          t={t}
          expert={expert}
          initialDumpPath={dumpPath || null}
          initialKeyPath={keyPath || null}
          busy={globalBusy}
          onConnect={onConnect ?? (() => {})}
          onOpenLibrary={() => {
            setSafeWizardOpen(false);
            onOpenLibrary?.();
          }}
        />
      ) : null}
    </div>
  );
}
