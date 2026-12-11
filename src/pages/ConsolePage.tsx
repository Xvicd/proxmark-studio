import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  CornerDownLeft,
  Eraser,
  Play,
  Square,
  Terminal,
  Wifi,
  WifiOff,
} from "lucide-react";

import type { ConsoleLine, Job, Page, SessionState } from "../types";
import { collectHints } from "../lib/hints";

type Props = {
  lines: ConsoleLine[];
  jobs: Record<number, Job>;
  session: SessionState | null;
  t: (key: string) => string;
  draft: string;
  setDraft: (value: string) => void;
  onRun: (command: string, interactive: boolean) => void;
  onSendLine: (line: string) => void;
  onFinishInteractive: () => void;
  onStop: () => void;
  onClear: () => void;
  onConnect: () => void;
  onNavigate?: (page: Page) => void;
  interactiveJobId: number | null;
};

const quickCommands = [
  "hw version",
  "hw status",
  "hw tune",
  "hf search",
  "lf search",
  "hf mf info",
  "lf t55xx detect",
];

function lineClass(line: ConsoleLine): string {
  if (line.stream === "stderr") return "line stderr";
  if (line.stream === "command") return "line command";
  if (line.stream === "system") return "line system";
  if (line.text.startsWith("[+]")) return "line ok";
  if (line.text.startsWith("[-]")) return "line err";
  if (line.text.startsWith("[!]")) return "line warn";
  if (line.text.startsWith("[=]")) return "line info";
  if (line.text.startsWith("[#]")) return "line debug";
  return "line";
}

export default function ConsolePage({
  lines,
  jobs,
  session,
  t,
  draft,
  setDraft,
  onRun,
  onSendLine,
  onFinishInteractive,
  onStop,
  onClear,
  onConnect,
  onNavigate,
  interactiveJobId,
}: Props) {
  const [interactive, setInteractive] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const jobList = useMemo(
    () =>
      Object.values(jobs)
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, 6),
    [jobs],
  );
  const running = jobList.find((job) => job.status === "running");
  const hints = useMemo(() => {
    let start = -1;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].stream === "command") {
        start = index;
        break;
      }
    }
    const recent = start >= 0 ? lines.slice(start) : lines.slice(-80);
    return collectHints(recent.map((line) => line.text), 3);
  }, [lines]);

  useEffect(() => {
    if (!autoScroll) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lines, autoScroll]);

  const submit = () => {
    const value = draft.trim();
    if (!value) return;
    if (!session) {
      onConnect();
      return;
    }
    setHistory((previous) => [
      value,
      ...previous.filter((item) => item !== value),
    ].slice(0, 100));
    setHistoryIndex(-1);
    if (interactive) {
      if (interactiveJobId == null) {
        onRun(value, true);
      } else {
        onSendLine(value);
      }
    } else {
      onRun(value, false);
    }
    setDraft("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(next);
      setDraft(history[next] ?? "");
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = historyIndex - 1;
      if (next < 0) {
        setHistoryIndex(-1);
        setDraft("");
      } else {
        setHistoryIndex(next);
        setDraft(history[next] ?? "");
      }
    }
  };

  return (
    <div className="page console-page">
      <section className="card console-card">
        <div className="console-toolbar">
          <div className="console-status">
            {session ? (
              <>
                {session.status === "offline" ? (
                  <WifiOff size={16} className="warn-icon" />
                ) : (
                  <Wifi size={16} className="ok-icon" />
                )}
                <strong>
                  {session.port || t("device.portAuto")}
                  {session.status === "offline" ? " · OFFLINE" : ""}
                </strong>
              </>
            ) : (
              <>
                <WifiOff size={16} className="muted-icon" />
                <strong>{t("console.noSession")}</strong>
              </>
            )}
            {running && (
              <span className="running-pill">
                <span className="spinner" />
                {running.command}
              </span>
            )}
          </div>
          <div className="console-actions">
            <label className="check">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(event) => setAutoScroll(event.target.checked)}
              />
              <span>{t("console.autoScroll")}</span>
            </label>
            <button
              type="button"
              className="btn ghost small"
              onClick={onClear}
              disabled={lines.length === 0}
            >
              <Eraser size={15} />
              {t("console.clear")}
            </button>
            {session && (
              <button
                type="button"
                className="btn ghost small danger"
                onClick={onStop}
                title={t("console.stopHint")}
              >
                <Square size={14} />
                {t("common.stop")}
              </button>
            )}
          </div>
        </div>

        {hints.length > 0 && (
          <div className="console-hints">
            {hints.map((hint) => (
              <div className={`console-hint tone-${hint.tone}`} key={hint.id}>
                <div className="console-hint-copy">
                  <strong>{t(hint.titleKey)}</strong>
                  <span>{t(hint.bodyKey)}</span>
                </div>
                {hint.page && onNavigate ? (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => onNavigate(hint.page as Page)}
                  >
                    {t("common.open")}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}

        <div className="console-output">
          {lines.length === 0 ? (
            <div className="console-empty">
              <Terminal size={38} />
              <p>{session ? t("console.empty") : t("console.connectFirst")}</p>
              {!session && (
                <button type="button" className="btn primary" onClick={onConnect}>
                  <Play size={15} />
                  {t("device.connect")}
                </button>
              )}
            </div>
          ) : (
            lines.map((line) => (
              <div className={lineClass(line)} key={line.id}>
                {line.text}
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        <div className="console-input-area">
          <div className="console-input-row">
            <span className="prompt">pm3 &gt;</span>
            <input
              ref={inputRef}
              value={draft}
              placeholder={t("console.placeholder")}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
            />
            <button
              type="button"
              className="btn primary send-button"
              onClick={submit}
              disabled={!draft.trim()}
            >
              <CornerDownLeft size={16} />
              {t("console.send")}
            </button>
          </div>

          <div className="console-under">
            <label className="check" title={t("console.interactiveHint")}>
              <input
                type="checkbox"
                checked={interactive}
                onChange={(event) => setInteractive(event.target.checked)}
              />
              <span>{t("console.interactive")}</span>
            </label>
            {interactive && (
              <span className="hint inline">{t("console.interactiveHint")}</span>
            )}
            {interactiveJobId != null && (
              <button
                type="button"
                className="btn ghost small"
                onClick={onFinishInteractive}
              >
                <Square size={13} />
                {t("console.finish")}
              </button>
            )}
            <div className="quick-chips">
              {quickCommands.map((command) => (
                <button
                  key={command}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setDraft(command);
                    inputRef.current?.focus();
                  }}
                >
                  {command}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="card jobs-card">
        <div className="card-head">
          <div>
            <h3>{t("console.history")}</h3>
            <p className="muted">{t("console.rawHint")}</p>
          </div>
        </div>
        {jobList.length === 0 ? (
          <p className="muted">{t("common.none")}</p>
        ) : (
          <div className="job-list">
            {jobList.map((job) => (
              <div className="job-row" key={job.id}>
                <span className={`job-dot ${job.status}`} />
                <code>{job.command}</code>
                <span className={`job-status ${job.status}`}>
                  {job.status === "running"
                    ? t("console.running")
                    : job.status === "success"
                      ? t("console.jobDone")
                      : job.status === "timeout"
                        ? t("console.timeout")
                        : t("console.jobError")}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
