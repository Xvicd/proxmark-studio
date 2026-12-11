import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  FileText,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  Usb,
} from "lucide-react";

import { call } from "../api";
import type { ConsoleLine, DumpContent, SessionState } from "../types";

type Tab = "t5577" | "trace" | "signals";
type Status = { kind: "success" | "error" | "info"; text: string } | null;
type TraceView = "auto" | "text" | "hex";
type SaveReport = { success: boolean; path: string | null; message: string };

type Props = {
  t: (key: string) => string;
  session: SessionState | null;
  lines: ConsoleLine[];
  onRun: (command: string) => void;
};

function decodeBase64(value: string): Uint8Array {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

function printableRatio(bytes: Uint8Array): number {
  if (!bytes.length) return 0;
  let printable = 0;
  for (const byte of bytes) {
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte <= 126)) {
      printable += 1;
    }
  }
  return printable / bytes.length;
}

function hexRows(bytes: Uint8Array, limit = 4000): string[] {
  const rows: string[] = [];
  for (let offset = 0; offset < bytes.length && rows.length < limit; offset += 16) {
    const chunk = bytes.slice(offset, offset + 16);
    const hex = Array.from(chunk, (byte) => byte.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(chunk, (byte) =>
      byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".",
    ).join("");
    rows.push(`${offset.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }
  return rows;
}

function normalizeHex(value: string): string {
  return value.trim().replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function parseBlock(value: string): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 7 ? number : null;
}

export default function ToolsPage({ t, session, lines, onRun }: Props) {
  const [tab, setTab] = useState<Tab>("t5577");
  const [status, setStatus] = useState<Status>(null);
  const sessionReady = Boolean(session && session.status === "connected");

  const [block, setBlock] = useState("0");
  const [data, setData] = useState("");
  const [password, setPassword] = useState("");
  const [verifyT5577, setVerifyT5577] = useState(true);
  const [savedPath, setSavedPath] = useState("");

  const [traceProtocol, setTraceProtocol] = useState("14a");
  const [traceName, setTraceName] = useState("");
  const [traceBytes, setTraceBytes] = useState<Uint8Array | null>(null);
  const [traceFilter, setTraceFilter] = useState("");
  const [traceView, setTraceView] = useState<TraceView>("auto");

  const [signalName, setSignalName] = useState("");
  const [samples, setSamples] = useState<number[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [windowSize, setWindowSize] = useState(512);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const consoleTail = useMemo(
    () => lines.slice(-90).map((line) => line.text),
    [lines],
  );

  const pickOpen = useCallback(async (): Promise<string | null> => {
    try {
      return await call<string | null>("pick_data_file");
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
      return null;
    }
  }, []);

  const pickSave = useCallback(
    async (defaultName?: string): Promise<string | null> => {
      try {
        return await call<string | null>("pick_data_save_file", {
          defaultName: defaultName ?? null,
        });
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
        return null;
      }
    },
    [],
  );

  const shortPath = useCallback(async (path: string): Promise<string | null> => {
    try {
      return await call<string>("short_path", { path });
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
      return null;
    }
  }, []);

  const readFile = useCallback(
    async (path: string): Promise<DumpContent | null> => {
      try {
        return await call<DumpContent>("read_dump", { path });
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
        return null;
      }
    },
    [],
  );

  const requireSession = useCallback((): boolean => {
    if (!sessionReady) {
      setStatus({ kind: "error", text: t("tools.noSession") });
      return false;
    }
    return true;
  }, [sessionReady, t]);

  const run = useCallback(
    (command: string) => {
      if (!requireSession()) return;
      setStatus({ kind: "info", text: command });
      onRun(command);
    },
    [onRun, requireSession],
  );

  const saveWithBackend = useCallback(
    async (command: string, args: Record<string, unknown>): Promise<void> => {
      if (!requireSession()) return;
      setStatus({ kind: "info", text: t("tools.saving") });
      try {
        const report = await call<SaveReport>(command, args);
        if (report.success) {
          setStatus({ kind: "success", text: report.message });
          if (report.path) setSavedPath(report.path);
        } else {
          setStatus({ kind: "error", text: report.message });
        }
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [requireSession, t],
  );

  const t5577Detect = useCallback(() => {
    run("lf t55xx detect");
  }, [run]);

  const t5577Dump = useCallback(async () => {
    if (!requireSession()) return;
    const pwd = normalizeHex(password);
    if (pwd && pwd.length !== 8) {
      setStatus({ kind: "error", text: t("tools.invalidPassword") });
      return;
    }
    const path = await pickSave("pm3-t55xx.bin");
    if (!path) return;
    await saveWithBackend("t5577_dump", {
      path,
      password: pwd || null,
    });
  }, [password, pickSave, requireSession, saveWithBackend, t]);

  const t5577Read = useCallback(() => {
    const blk = parseBlock(block);
    const pwd = normalizeHex(password);
    if (blk === null) {
      setStatus({ kind: "error", text: t("tools.invalidBlock") });
      return;
    }
    if (pwd && pwd.length !== 8) {
      setStatus({ kind: "error", text: t("tools.invalidPassword") });
      return;
    }
    let command = `lf t55xx read -b ${blk}`;
    if (pwd) command += ` --pwd ${pwd}`;
    run(command);
  }, [block, password, run, t]);

  const t5577Write = useCallback(() => {
    const blk = parseBlock(block);
    const hex = normalizeHex(data);
    const pwd = normalizeHex(password);
    if (blk === null) {
      setStatus({ kind: "error", text: t("tools.invalidBlock") });
      return;
    }
    if (hex.length !== 8) {
      setStatus({ kind: "error", text: t("tools.invalidData") });
      return;
    }
    if (pwd && pwd.length !== 8) {
      setStatus({ kind: "error", text: t("tools.invalidPassword") });
      return;
    }
    if (!window.confirm(t("tools.confirmWrite"))) return;
    let command = `lf t55xx write -b ${blk} -d ${hex}`;
    if (pwd) command += ` --pwd ${pwd}`;
    if (verifyT5577) command += " --verify";
    run(command);
  }, [block, data, password, run, t, verifyT5577]);

  const t5577Restore = useCallback(async () => {
    if (!requireSession()) return;
    const path = await pickOpen();
    if (!path) return;
    const short = await shortPath(path);
    if (!short) return;
    const pwd = normalizeHex(password);
    if (pwd && pwd.length !== 8) {
      setStatus({ kind: "error", text: t("tools.invalidPassword") });
      return;
    }
    if (!window.confirm(t("tools.confirmRestore"))) return;
    setSavedPath(path);
    let command = `lf t55xx restore -f ${short}`;
    if (pwd) command += ` --pwd ${pwd}`;
    run(command);
  }, [password, pickOpen, requireSession, run, shortPath, t]);

  const traceList = useCallback(() => {
    run(`trace list -t ${traceProtocol}`);
  }, [run, traceProtocol]);

  const traceSave = useCallback(async () => {
    if (!requireSession()) return;
    const path = await pickSave("pm3-trace.trace");
    if (!path) return;
    await saveWithBackend("trace_save", { path });
  }, [pickSave, requireSession, saveWithBackend]);

  const traceClear = useCallback(() => {
    run("trace clear");
  }, [run]);

  const loadTraceFile = useCallback(async () => {
    const path = await pickOpen();
    if (!path) return;
    const content = await readFile(path);
    if (!content) return;
    setTraceBytes(decodeBase64(content.data_b64));
    setTraceName(content.name);
    setTraceFilter("");
    setStatus({
      kind: "success",
      text: `${content.name} · ${content.size} B`,
    });
  }, [pickOpen, readFile]);

  const traceDecoded = useMemo(() => {
    if (!traceBytes) return null;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(traceBytes);
    const textMode =
      traceView === "text" ||
      (traceView === "auto" && printableRatio(traceBytes) > 0.82);
    if (textMode) {
      const all = text.split(/\r?\n/);
      const filtered = traceFilter
        ? all.filter((line) => line.toLowerCase().includes(traceFilter.toLowerCase()))
        : all;
      return {
        mode: "text" as const,
        lines: filtered.slice(0, 4000),
        total: filtered.length,
      };
    }
    const all = hexRows(traceBytes);
    const filtered = traceFilter
      ? all.filter((line) => line.toLowerCase().includes(traceFilter.toLowerCase()))
      : all;
    return {
      mode: "hex" as const,
      lines: filtered.slice(0, 4000),
      total: filtered.length,
    };
  }, [traceBytes, traceFilter, traceView]);

  const loadSignalFile = useCallback(async () => {
    const path = await pickOpen();
    if (!path) return;
    const content = await readFile(path);
    if (!content) return;
    const bytes = decodeBase64(content.data_b64);
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    let values = Array.from(bytes);
    if (printableRatio(bytes) > 0.9) {
      const parsed = text
        .split(/\s+/)
        .filter(Boolean)
        .map((token) => Number(token))
        .filter((value) => Number.isFinite(value));
      if (parsed.length > 10) values = parsed;
    }
    setSamples(values);
    setSignalName(content.name);
    setOffset(0);
    setWindowSize(Math.min(512, Math.max(64, values.length)));
    setStatus({ kind: "success", text: `${content.name} · ${content.size} B` });
  }, [pickOpen, readFile]);

  const saveBuffer = useCallback(async () => {
    if (!requireSession()) return;
    const path = await pickSave("pm3-signal.pm3");
    if (!path) return;
    await saveWithBackend("data_save", { path });
  }, [pickSave, requireSession, saveWithBackend]);

  useEffect(() => {
    if (!samples || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = 900;
    const height = 220;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const start = Math.min(offset, Math.max(0, samples.length - 1));
    const count = Math.min(windowSize, samples.length - start);
    const slice = samples.slice(start, start + count);
    if (!slice.length) return;

    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const value of slice) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const span = Math.max(1, max - min);

    ctx.fillStyle = "rgba(148, 163, 184, 0.04)";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    for (let line = 1; line < 5; line += 1) {
      const y = (height / 5) * line;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    slice.forEach((value, index) => {
      const x = count <= 1 ? 0 : (index / (count - 1)) * width;
      const y = height - ((value - min) / span) * (height - 20) - 10;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
    ctx.font = "11px monospace";
    ctx.fillText(`min ${min}`, 8, 14);
    ctx.fillText(`max ${max}`, 8, 27);
  }, [offset, samples, windowSize]);

  const tabs: Array<{ id: Tab; label: string; icon: typeof KeyRound }> = [
    { id: "t5577", label: t("tools.t5577"), icon: KeyRound },
    { id: "trace", label: t("tools.trace"), icon: Activity },
    { id: "signals", label: t("tools.signals"), icon: FileText },
  ];

  return (
    <div className="page tools-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("tools.title")}</h3>
            <p className="muted">{t("tools.subtitle")}</p>
          </div>
          <div className="actions">
            {!sessionReady && (
              <span className="badge warning">
                <Usb size={12} />
                {t("tools.noSession")}
              </span>
            )}
          </div>
        </div>

        <div className="tabs">
          {tabs.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={tab === item.id ? "active" : ""}
                onClick={() => setTab(item.id)}
              >
                <Icon size={14} />
                {item.label}
              </button>
            );
          })}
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

        {tab === "t5577" && (
          <section className="tool-panel">
            <div className="tool-head">
              <KeyRound size={18} />
              <div>
                <h4>{t("tools.t5577Title")}</h4>
                <p className="muted">{t("tools.t5577Hint")}</p>
              </div>
            </div>
            <div className="tool-actions">
              <button type="button" className="btn primary" onClick={t5577Detect}>
                <Search size={14} /> {t("tools.detect")}
              </button>
              <button type="button" className="btn ghost" onClick={() => void t5577Dump()}>
                <Save size={14} /> {t("tools.dump")}
              </button>
              <button type="button" className="btn ghost" onClick={() => void t5577Restore()}>
                <Upload size={14} /> {t("tools.restore")}
              </button>
            </div>
            <div className="tool-grid">
              <label className="field">
                <span>{t("tools.block")}</span>
                <input value={block} onChange={(event) => setBlock(event.target.value)} />
              </label>
              <label className="field">
                <span>{t("tools.data")}</span>
                <input
                  value={data}
                  placeholder="00148040"
                  onChange={(event) => setData(event.target.value)}
                />
              </label>
              <label className="field">
                <span>{t("tools.password")}</span>
                <input
                  value={password}
                  placeholder="FFFFFFFF"
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <label className="toggle-row">
                <div>
                  <strong>{t("tools.verify")}</strong>
                  <span className="muted">{t("tools.verifyHint")}</span>
                </div>
                <input
                  type="checkbox"
                  checked={verifyT5577}
                  onChange={(event) => setVerifyT5577(event.target.checked)}
                />
              </label>
            </div>
            <div className="tool-actions">
              <button type="button" className="btn ghost" onClick={t5577Read}>
                <Play size={14} /> {t("tools.read")}
              </button>
              <button type="button" className="btn primary" onClick={t5577Write}>
                <Upload size={14} /> {t("tools.write")}
              </button>
            </div>
            {savedPath && (
              <p className="muted small-text">
                {t("tools.savedTo")}: <code>{savedPath}</code>
              </p>
            )}
            <p className="callout warning">{t("tools.t5577Warning")}</p>
          </section>
        )}

        {tab === "trace" && (
          <section className="tool-panel">
            <div className="tool-head">
              <Activity size={18} />
              <div>
                <h4>{t("tools.traceTitle")}</h4>
                <p className="muted">{t("tools.traceHint")}</p>
              </div>
            </div>
            <div className="tool-actions">
              <label className="field compact-field">
                <span>{t("tools.protocol")}</span>
                <select
                  value={traceProtocol}
                  onChange={(event) => setTraceProtocol(event.target.value)}
                >
                  <option value="raw">raw</option>
                  <option value="14a">ISO14443-A</option>
                  <option value="14b">ISO14443-B</option>
                  <option value="15">ISO15693</option>
                  <option value="7816">ISO7816</option>
                </select>
              </label>
              <button type="button" className="btn primary" onClick={traceList}>
                <Play size={14} /> {t("tools.traceList")}
              </button>
              <button type="button" className="btn ghost" onClick={() => void traceSave()}>
                <Save size={14} /> {t("tools.traceSave")}
              </button>
              <button type="button" className="btn ghost" onClick={() => void loadTraceFile()}>
                <Upload size={14} /> {t("tools.loadFile")}
              </button>
              <button type="button" className="btn ghost" onClick={traceClear}>
                <Trash2 size={14} /> {t("tools.traceClear")}
              </button>
            </div>

            <div className="trace-toolbar">
              <label className="field compact-field">
                <span>{t("tools.filter")}</span>
                <input
                  value={traceFilter}
                  onChange={(event) => setTraceFilter(event.target.value)}
                  placeholder={t("tools.filterPlaceholder")}
                />
              </label>
              <div className="segmented">
                {(["auto", "text", "hex"] as TraceView[]).map((view) => (
                  <button
                    key={view}
                    type="button"
                    className={traceView === view ? "active" : ""}
                    onClick={() => setTraceView(view)}
                  >
                    {t(`tools.view.${view}`)}
                  </button>
                ))}
              </div>
            </div>

            {traceName && (
              <p className="muted small-text">
                {traceName} · {traceBytes?.length ?? 0} B
                {traceDecoded && traceDecoded.total > traceDecoded.lines.length
                  ? ` · ${t("tools.truncated")}`
                  : ""}
              </p>
            )}

            {traceDecoded ? (
              <pre className="trace-view">
                {traceDecoded.lines.length
                  ? traceDecoded.lines.join("\n")
                  : t("tools.nothingFound")}
              </pre>
            ) : (
              <p className="callout">{t("tools.noTraceFile")}</p>
            )}
          </section>
        )}

        {tab === "signals" && (
          <section className="tool-panel">
            <div className="tool-head">
              <FileText size={18} />
              <div>
                <h4>{t("tools.signalsTitle")}</h4>
                <p className="muted">{t("tools.signalsHint")}</p>
              </div>
            </div>
            <div className="tool-actions">
              <button type="button" className="btn primary" onClick={() => void loadSignalFile()}>
                <Upload size={14} /> {t("tools.loadSamples")}
              </button>
              <button type="button" className="btn ghost" onClick={() => void saveBuffer()}>
                <Save size={14} /> {t("tools.saveBuffer")}
              </button>
            </div>

            {samples ? (
              <>
                <div className="signal-meta">
                  <span>
                    {signalName} · {samples.length} B
                  </span>
                  <label className="field compact-field">
                    <span>{t("tools.offset")}</span>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, samples.length - 1)}
                      value={offset}
                      onChange={(event) =>
                        setOffset(
                          Math.max(
                            0,
                            Math.min(
                              samples.length - 1,
                              Number(event.target.value) || 0,
                            ),
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="field compact-field">
                    <span>{t("tools.window")}</span>
                    <select
                      value={windowSize}
                      onChange={(event) => setWindowSize(Number(event.target.value))}
                    >
                      {[64, 128, 256, 512, 1024, 2048, 4096].map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <canvas ref={canvasRef} className="signal-canvas" />
              </>
            ) : (
              <p className="callout">{t("tools.noSamples")}</p>
            )}
          </section>
        )}
      </section>

      <section className="card tools-console">
        <div className="card-head">
          <div>
            <h3>{t("tools.output")}</h3>
            <p className="muted">{t("tools.outputHint")}</p>
          </div>
          <RefreshCw size={15} />
        </div>
        <pre>{consoleTail.length ? consoleTail.join("\n") : t("tools.outputEmpty")}</pre>
      </section>
    </div>
  );
}
