import { Fragment, useEffect, useId, useRef } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FolderOpen,
  KeyRound,
  Loader2,
  Radar,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";

import { collectHints } from "../lib/hints";
import { useReadCardWizard } from "../lib/readCardWizard";
import type { SessionState } from "../types";
import "./ReadCardWizard.css";

type Props = {
  open: boolean;
  onClose: () => void;
  session: SessionState | null;
  t: (key: string) => string;
  expert?: boolean;
  onConnect: () => void;
  onOpenLibrary: () => void;
  onOpenRecovery: () => void;
};

type StepVisual = {
  id: string;
  labelKey: string;
  state: "done" | "active" | "pending";
};

function displayValue(value?: string | null): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "—";
}

export default function ReadCardWizard({
  open,
  onClose,
  session,
  t,
  expert = false,
  onConnect,
  onOpenLibrary,
  onOpenRecovery,
}: Props) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const { state, running, start, reset } = useReadCardWizard({ session, t });

  const phase = state.phase;
  const card = state.card;
  const failed = phase === "error";
  const done = phase === "done";
  const hasError = Boolean(state.error);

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
      if (event.key !== "Escape" || running) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, running, onClose]);

  if (!open) return null;

  const steps: StepVisual[] = [
    {
      id: "scan",
      labelKey: "wizard.step.scan",
      state:
        card !== null || phase === "reading" || phase === "done"
          ? "done"
          : phase === "scanning"
            ? "active"
            : "pending",
    },
    {
      id: "read",
      labelKey: "wizard.step.read",
      state: state.dumpReady
        ? "done"
        : phase === "reading"
          ? "active"
          : "pending",
    },
    {
      id: "finish",
      labelKey: "wizard.step.finish",
      state:
        phase === "done" && state.dumpReady && !hasError ? "done" : "pending",
    },
  ];

  const cardRows: Array<{
    key: string;
    labelKey: string;
    value?: string;
    code?: boolean;
  }> = card
    ? [
        { key: "uid", labelKey: "wizard.uid", value: card.uid, code: true },
        { key: "type", labelKey: "wizard.type", value: card.type },
        { key: "prng", labelKey: "wizard.prng", value: card.prng },
        { key: "magic", labelKey: "wizard.magic", value: card.magic },
      ]
    : [];

  const hints = failed ? collectHints(state.logs, 2) : [];

  const retry = () => {
    reset();
    start();
  };

  const openRecovery = () => {
    if (card) {
      try {
        window.localStorage.setItem(
          "proxmarkstudio.pendingCard",
          JSON.stringify(card),
        );
      } catch {
        // The recovery page can still be opened; it will ask to scan again.
      }
    }
    onOpenRecovery();
  };

  const command = state.dumpCommand ?? "hf search";

  return (
    <div
      className="read-wizard-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !running) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="read-wizard-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="read-wizard-head">
          <div className="read-wizard-heading">
            <h2 id={titleId}>{t("wizard.title")}</h2>
            <p>{t("wizard.subtitle")}</p>
          </div>
          <button
            type="button"
            className="read-wizard-close"
            onClick={onClose}
            disabled={running}
            title={t("common.close")}
            aria-label={t("common.close")}
          >
            <X size={16} />
          </button>
        </header>

        <div className="read-wizard-body">
          <ol className="read-wizard-steps">
            {steps.map((step, index) => (
              <Fragment key={step.id}>
                {index > 0 ? (
                  <li
                    className={`read-wizard-step-line${
                      steps[index - 1].state === "done" ? " is-done" : ""
                    }`}
                    aria-hidden="true"
                  />
                ) : null}
                <li
                  className={`read-wizard-step is-${step.state}`}
                  aria-label={t(step.labelKey)}
                  aria-current={step.state === "active" ? "step" : undefined}
                >
                  <span className="read-wizard-step-dot" aria-hidden="true">
                    {step.state === "done" ? (
                      <Check size={13} strokeWidth={3} />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="read-wizard-step-label">
                    {t(step.labelKey)}
                  </span>
                </li>
              </Fragment>
            ))}
          </ol>

          {phase === "idle" ? (
            <section className="read-wizard-idle">
              <p className="read-wizard-idle-hint">{t("wizard.idleHint")}</p>
              {session ? (
                <button
                  type="button"
                  className="btn primary"
                  onClick={start}
                >
                  <Radar size={16} />
                  {t("wizard.start")}
                </button>
              ) : (
                <div className="read-wizard-idle-actions">
                  <button
                    type="button"
                    className="btn primary"
                    onClick={onConnect}
                  >
                    <Radar size={16} />
                    {t("wizard.connect")}
                  </button>
                  <p className="read-wizard-note">{t("wizard.needSession")}</p>
                </div>
              )}
            </section>
          ) : null}

          {phase === "scanning" || phase === "reading" ? (
            <section className="read-wizard-running">
              <div
                className="read-wizard-running-line"
                role="status"
                aria-live="polite"
              >
                <Loader2
                  className="read-wizard-spinner"
                  size={18}
                  aria-hidden="true"
                />
                <span>
                  {t(
                    phase === "reading"
                      ? "wizard.reading"
                      : "wizard.scanning",
                  )}
                </span>
              </div>
              {expert ? (
                <div className="read-wizard-command">
                  <span className="read-wizard-command-label">
                    {t("wizard.command")}
                  </span>
                  <code>{command}</code>
                </div>
              ) : null}
            </section>
          ) : null}

          {card ? (
            <section className="read-wizard-card">
              <h3>{t("wizard.card")}</h3>
              <dl>
                {cardRows.map((row) => (
                  <div key={row.key}>
                    <dt>{t(row.labelKey)}</dt>
                    <dd>
                      {row.code ? (
                        <code>{displayValue(row.value)}</code>
                      ) : (
                        displayValue(row.value)
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}

          {done && !hasError ? (
            <>
              <div className="read-wizard-callout success" role="status">
                <CheckCircle2 size={18} aria-hidden="true" />
                <p>{t("wizard.done")}</p>
              </div>
              <div className="read-wizard-actions">
                <button
                  type="button"
                  className="btn primary"
                  onClick={onOpenLibrary}
                >
                  <FolderOpen size={15} />
                  {t("wizard.openLibrary")}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={openRecovery}
                >
                  <KeyRound size={15} />
                  {t("wizard.checkKeys")}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={reset}
                >
                  <RefreshCw size={15} />
                  {t("wizard.again")}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={onClose}
                >
                  {t("common.close")}
                </button>
              </div>
            </>
          ) : null}

          {done && hasError ? (
            <>
              <div className="read-wizard-callout warning" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>{t("wizard.error")}</strong>
                  <p>{state.error}</p>
                </div>
              </div>
              <div className="read-wizard-actions">
                {session ? (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={retry}
                  >
                    <RefreshCw size={15} />
                    {t("wizard.retry")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn ghost"
                  onClick={onClose}
                >
                  {t("common.close")}
                </button>
              </div>
            </>
          ) : null}

          {failed ? (
            <>
              <div className="read-wizard-callout warning" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>{t("wizard.error")}</strong>
                  <p>{state.error ?? "—"}</p>
                </div>
              </div>
              {hints.length > 0 ? (
                <ul className="read-wizard-hints">
                  {hints.map((hint) => (
                    <li
                      key={hint.id}
                      className={`read-wizard-hint ${hint.tone}`}
                    >
                      <strong>{t(hint.titleKey)}</strong>
                      <p>{t(hint.bodyKey)}</p>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="read-wizard-actions">
                {session ? (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={retry}
                  >
                    <RefreshCw size={15} />
                    {t("wizard.retry")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={onConnect}
                  >
                    <Radar size={15} />
                    {t("wizard.connect")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  onClick={onClose}
                >
                  {t("common.close")}
                </button>
              </div>
            </>
          ) : null}

          {expert && (phase !== "idle" || state.logs.length > 0) ? (
            <details className="read-wizard-expert">
              <summary>
                <Terminal size={14} aria-hidden="true" />
                {t("wizard.expertLog")}
              </summary>
              <pre className="read-wizard-log">
                {state.logs.slice(-80).join("\n")}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    </div>
  );
}
