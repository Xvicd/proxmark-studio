import { Fragment, useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";

import { useSafeWriteWizard } from "../lib/safeWriteWizard";
import type { SessionState } from "../types";
import "./SafeWriteWizard.css";

type Props = {
  open: boolean;
  onClose: () => void;
  session: SessionState | null;
  t: (key: string) => string;
  expert?: boolean;
  initialDumpPath?: string | null;
  initialKeyPath?: string | null;
  busy?: boolean;
  onConnect: () => void;
  onOpenLibrary: () => void;
};

type StepState = "done" | "active" | "pending";
type StepVisual = { id: string; labelKey: string; state: StepState };

function formatSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "—";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function displayValue(value?: string | number | null): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "—";
  }
  const trimmed = value?.trim();
  return trimmed ? trimmed : "—";
}

export default function SafeWriteWizard({
  open,
  onClose,
  session,
  t,
  expert = false,
  initialDumpPath,
  initialKeyPath,
  busy = false,
  onConnect,
  onOpenLibrary,
}: Props) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const { state, setDumpPath, setKeyPath, refresh, write, reset } =
    useSafeWriteWizard({
      session,
      t,
      initialDumpPath,
      initialKeyPath,
    });
  const [ack, setAck] = useState(false);
  const sessionReady = Boolean(session && session.status === "connected");

  const writing = state.writing;
  const report = state.report;

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      panelRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || writing) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, writing, onClose]);

  // A new dump or a closed wizard invalidates the previous acknowledgement.
  useEffect(() => {
    setAck(false);
  }, [state.dumpPath, open]);

  const hasDump = Boolean(state.dumpPath);
  const reviewed = hasDump && ack;
  const hasReport = report !== null;

  const steps: StepVisual[] = [
    {
      id: "select",
      labelKey: "safeWizard.step.select",
      state: hasDump ? "done" : "active",
    },
    {
      id: "review",
      labelKey: "safeWizard.step.review",
      state: reviewed ? "done" : hasDump ? "active" : "pending",
    },
    {
      id: "write",
      labelKey: "safeWizard.step.write",
      state: writing
        ? "active"
        : report
          ? report.success
            ? "done"
            : "pending"
          : "pending",
    },
    {
      id: "done",
      labelKey: "safeWizard.step.done",
      state: report?.success ? "done" : "pending",
    },
  ];

  const canWrite =
    sessionReady && hasDump && ack && !writing && !state.loading && !busy;

  const handleRetry = () => {
    setAck(false);
    reset();
    refresh();
  };

  const handleWrite = () => {
    if (!canWrite) return;
    if (!window.confirm(t("safeWizard.confirm"))) return;
    void write();
  };

  if (!open) return null;

  const keysFound = state.info
    ? (state.keyCount ?? state.info.keys)
    : null;
  const rollbackFailed = Boolean(report && !report.success && !report.rolled_back);
  const rollbackLabelKey = report
    ? report.success
      ? "safeWizard.notNeeded"
      : report.rolled_back
        ? "safeWizard.rolledBack"
        : "safeWizard.rollbackFailed"
    : "safeWizard.notNeeded";

  return (
    <div
      className="safe-wizard-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !writing) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="safe-wizard-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={writing}
        tabIndex={-1}
      >
        <header className="safe-wizard-head">
          <div className="safe-wizard-heading">
            <h2 id={titleId}>
              <ShieldCheck size={17} aria-hidden="true" />
              {t("safeWizard.title")}
            </h2>
            <p>{t("safeWizard.subtitle")}</p>
          </div>
          <button
            type="button"
            className="safe-wizard-close"
            onClick={onClose}
            disabled={writing}
            title={t("common.close")}
            aria-label={t("common.close")}
          >
            <X size={16} />
          </button>
        </header>

        <div className="safe-wizard-body">
          <ol className="safe-wizard-steps">
            {steps.map((step, index) => (
              <Fragment key={step.id}>
                {index > 0 ? (
                  <li
                    className={`safe-wizard-step-line${
                      steps[index - 1].state === "done" ? " is-done" : ""
                    }`}
                    aria-hidden="true"
                  />
                ) : null}
                <li
                  className={`safe-wizard-step is-${step.state}`}
                  aria-label={t(step.labelKey)}
                  aria-current={step.state === "active" ? "step" : undefined}
                >
                  <span className="safe-wizard-step-dot" aria-hidden="true">
                    {step.state === "done" ? (
                      <CheckCircle2 size={13} strokeWidth={3} />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="safe-wizard-step-label">
                    {t(step.labelKey)}
                  </span>
                </li>
              </Fragment>
            ))}
          </ol>

          {report ? (
            <section className="safe-wizard-report">
              <div
                className={`safe-wizard-callout ${
                  report.success ? "success" : "danger"
                }`}
                role={report.success ? "status" : "alert"}
              >
                {report.success ? (
                  <CheckCircle2 size={18} aria-hidden="true" />
                ) : (
                  <XCircle size={18} aria-hidden="true" />
                )}
                <div className="safe-wizard-callout-body">
                  <div className="safe-wizard-report-head">
                    <span
                      className={`safe-wizard-badge ${
                        report.success ? "is-ok" : "is-bad"
                      }`}
                    >
                      {t(
                        report.success
                          ? "safeWizard.done"
                          : "safeWizard.failed",
                      )}
                    </span>
                  </div>
                  <p>{report.message}</p>
                </div>
              </div>

              <dl className="safe-wizard-summary">
                <div>
                  <dt>{t("safeWizard.backup")}</dt>
                  <dd>
                    <code>{displayValue(report.backup)}</code>
                  </dd>
                </div>
                <div>
                  <dt>{t("safeWizard.verify")}</dt>
                  <dd>
                    <code>{displayValue(report.verify)}</code>
                  </dd>
                </div>
                <div>
                  <dt>{t("safeWizard.rollback")}</dt>
                  <dd>
                    <strong className={rollbackFailed ? "safe-wizard-bad" : ""}>
                      {t(rollbackLabelKey)}
                    </strong>
                  </dd>
                </div>
              </dl>

              {rollbackFailed ? (
                <p className="safe-wizard-note">{t("safeWizard.rollbackHint")}</p>
              ) : null}
              {state.error ? (
                <p className="safe-wizard-note">{state.error}</p>
              ) : null}

              {expert && report.steps.length > 0 ? (
                <ol className="safe-wizard-report-steps">
                  {report.steps.map((step, index) => (
                    <li
                      key={`${step.label}-${index}`}
                      className={`safe-wizard-report-step ${
                        step.ok ? "is-ok" : "is-bad"
                      }`}
                    >
                      {step.ok ? (
                        <CheckCircle2 size={14} aria-hidden="true" />
                      ) : (
                        <XCircle size={14} aria-hidden="true" />
                      )}
                      <div className="safe-wizard-report-step-body">
                        <strong>{step.label}</strong>
                        {step.command ? <code>{step.command}</code> : null}
                        {step.message ? <span>{step.message}</span> : null}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : null}

              <div className="safe-wizard-actions">
                <button
                  type="button"
                  className="btn primary"
                  onClick={onOpenLibrary}
                >
                  <FolderOpen size={15} />
                  {t("safeWizard.openLibrary")}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={handleRetry}
                  disabled={writing || rollbackFailed}
                >
                  <RefreshCw size={15} />
                  {t("safeWizard.again")}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={onClose}
                  disabled={writing}
                >
                  {t("common.close")}
                </button>
              </div>
            </section>
          ) : state.error ? (
            <section className="safe-wizard-error">
              <div className="safe-wizard-callout warning" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>{t("safeWizard.error")}</strong>
                  <p>{state.error}</p>
                </div>
              </div>
              <div className="safe-wizard-actions">
                {sessionReady ? (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={handleRetry}
                    disabled={writing}
                  >
                    <RefreshCw size={15} />
                    {t("safeWizard.retry")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={onConnect}
                  >
                    <ShieldCheck size={15} />
                    {t("safeWizard.connect")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  onClick={onClose}
                  disabled={writing}
                >
                  {t("common.close")}
                </button>
              </div>
            </section>
          ) : (
            <>
              <section className="safe-wizard-selection">
                <div className="safe-wizard-fields">
                  <label className="safe-wizard-field">
                    <span>
                      <HardDrive size={13} aria-hidden="true" />
                      {t("safeWizard.dump")}
                    </span>
                    <select
                      value={state.dumpPath}
                      onChange={(event) => setDumpPath(event.target.value)}
                      disabled={writing}
                    >
                      <option value="">{t("safeWizard.needDump")}</option>
                      {state.dumps.map((dump) => (
                        <option key={dump.path} value={dump.path}>
                          {dump.name} · {formatSize(dump.size)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="safe-wizard-field">
                    <span>
                      <KeyRound size={13} aria-hidden="true" />
                      {t("safeWizard.keyFile")}
                    </span>
                    <select
                      value={state.keyPath}
                      onChange={(event) => setKeyPath(event.target.value)}
                      disabled={writing}
                    >
                      <option value="">{t("safeWizard.defaultKey")}</option>
                      {state.keyFiles.map((file) => (
                        <option key={file.path} value={file.path}>
                          {file.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <p className="safe-wizard-hint">
                    {t("safeWizard.keyHint")}
                  </p>
                </div>

                {state.loading ? (
                  <div
                    className="safe-wizard-loading"
                    role="status"
                    aria-live="polite"
                  >
                    <Loader2
                      className="safe-wizard-spinner"
                      size={14}
                      aria-hidden="true"
                    />
                    <span>{t("safeWizard.loading")}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn ghost small safe-wizard-refresh"
                    onClick={refresh}
                    disabled={writing}
                  >
                    <RefreshCw size={13} />
                    {t("write.refresh")}
                  </button>
                )}
              </section>

              {state.info ? (
                <section className="safe-wizard-card">
                  <h3>
                    <HardDrive size={13} aria-hidden="true" />
                    {t("safeWizard.card")}
                  </h3>
                  <dl>
                    <div>
                      <dt>{t("safeWizard.uid")}</dt>
                      <dd>
                        <code>{displayValue(state.info.uid)}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>{t("safeWizard.type")}</dt>
                      <dd>{displayValue(state.info.kind)}</dd>
                    </div>
                    <div>
                      <dt>{t("safeWizard.size")}</dt>
                      <dd>{formatSize(state.info.size)}</dd>
                    </div>
                    <div>
                      <dt>{t("safeWizard.keys")}</dt>
                      <dd>{keysFound !== null ? String(keysFound) : "—"}</dd>
                    </div>
                  </dl>
                </section>
              ) : null}

              <section className="safe-wizard-review">
                <div className="safe-wizard-callout warning">
                  <ShieldCheck size={18} aria-hidden="true" />
                  <p>{t("safeWizard.reviewHint")}</p>
                </div>
                <div className="safe-wizard-callout warning">
                  <AlertTriangle size={18} aria-hidden="true" />
                  <p>{t("safeWizard.ownCard")}</p>
                </div>

                <label className="safe-wizard-ack">
                  <input
                    type="checkbox"
                    checked={ack}
                    disabled={writing}
                    onChange={(event) => setAck(event.target.checked)}
                  />
                  <span>{t("safeWizard.ack")}</span>
                </label>

                {!sessionReady ? (
                  <div className="safe-wizard-callout warning">
                    <AlertTriangle size={18} aria-hidden="true" />
                    <p>{t("safeWizard.needSession")}</p>
                  </div>
                ) : null}

                {!hasDump ? (
                  <p className="safe-wizard-note">
                    {t("safeWizard.needDump")}
                  </p>
                ) : null}
                {!ack ? (
                  <p className="safe-wizard-note">{t("safeWizard.needAck")}</p>
                ) : null}

                {writing ? (
                  <div
                    className="safe-wizard-running"
                    role="status"
                    aria-live="polite"
                  >
                    <Loader2
                      className="safe-wizard-spinner"
                      size={18}
                      aria-hidden="true"
                    />
                    <span>{t("safeWizard.writing")}</span>
                  </div>
                ) : null}

                <div className="safe-wizard-actions">
                  {!sessionReady ? (
                    <button
                      type="button"
                      className="btn primary"
                      onClick={onConnect}
                      disabled={writing}
                    >
                      <ShieldCheck size={15} />
                      {t("safeWizard.connect")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn primary"
                    onClick={handleWrite}
                    disabled={!canWrite}
                  >
                    {writing ? (
                      <Loader2
                        className="safe-wizard-spinner"
                        size={15}
                        aria-hidden="true"
                      />
                    ) : (
                      <ShieldCheck size={15} />
                    )}
                    {t("safeWizard.write")}
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={onClose}
                    disabled={writing}
                  >
                    {t("common.close")}
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
