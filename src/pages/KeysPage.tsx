import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Database,
  Download,
  FolderOpen,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Square,
  Terminal,
  Upload,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { UnlistenFn } from "@tauri-apps/api/event";

import { call, isTauri, onPm3Event } from "../api";
import { collectHints } from "../lib/hints";
import { parseKeyMatrix, type KeyMatrix } from "../lib/keyMatrix";
import type { Card, DictionaryInfo, SessionState } from "../types";

type Props = {
  t: (key: string) => string;
  session: SessionState | null;
  onConnect: () => void;
  onNavigate?: (page: "library" | "write" | "cards") => void;
  embedded?: boolean;
  expert?: boolean;
};

type Mode =
  | "dictionary"
  | "autopwn"
  | "darkside"
  | "nested"
  | "hardnested"
  | "staticnested";

type Size = "1k" | "2k" | "4k" | "mini";
type KeyType = "A" | "B";

type CardInfo = {
  uid?: string;
  atqa?: string;
  sak?: string;
  type?: string;
  prng?: string;
  magic?: string;
};

type Status = {
  kind: "info" | "success" | "error";
  text: string;
};

const MODES: Array<{ id: Mode; labelKey: string; hintKey: string }> = [
  { id: "dictionary", labelKey: "keys.mode.dictionary", hintKey: "keys.mode.dictionary.hint" },
  { id: "autopwn", labelKey: "keys.mode.autopwn", hintKey: "keys.mode.autopwn.hint" },
  { id: "darkside", labelKey: "keys.mode.darkside", hintKey: "keys.mode.darkside.hint" },
  { id: "nested", labelKey: "keys.mode.nested", hintKey: "keys.mode.nested.hint" },
  { id: "hardnested", labelKey: "keys.mode.hardnested", hintKey: "keys.mode.hardnested.hint" },
  { id: "staticnested", labelKey: "keys.mode.staticnested", hintKey: "keys.mode.staticnested.hint" },
];

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function sizeFlag(size: Size): string {
  return `--${size}`;
}

function dumpCommandFor(card: CardInfo): string | null {
  const type = (card.type ?? "").toLowerCase();
  if (type.includes("mifare classic")) {
    if (type.includes("4k")) return "hf mf dump --4k";
    if (type.includes("2k")) return "hf mf dump --2k";
    if (type.includes("mini")) return "hf mf dump --mini";
    if (type.includes("1k")) return "hf mf dump --1k";
    return "hf mf dump";
  }
  if (type.includes("ntag") || type.includes("ultralight")) {
    return "hf mfu dump";
  }
  if (type.includes("t55")) {
    return "lf t55xx dump";
  }
  return null;
}

function buildCommand(options: {
  mode: Mode;
  size: Size;
  dictionaryPath: string;
  dumpKeys: boolean;
  inputBlock: string;
  inputKeyType: KeyType;
  knownKey: string;
  targetBlock: string;
  targetKeyType: KeyType;
  slow: boolean;
  extra: string;
}): string {
  const {
    mode,
    size,
    dictionaryPath,
    dumpKeys,
    inputBlock,
    inputKeyType,
    knownKey,
    targetBlock,
    targetKeyType,
    slow,
    extra,
  } = options;
  const sizeArg = sizeFlag(size);
  const keyTypeArg = inputKeyType === "A" ? "-a" : "-b";
  const targetKeyArg = targetKeyType === "A" ? "--ta" : "--tb";
  let command = "";

  switch (mode) {
    case "dictionary":
      command = `hf mf chk ${sizeArg}${
        dictionaryPath ? ` -f ${dictionaryPath}` : ""
      }${dumpKeys ? " --dump" : ""}`;
      break;
    case "autopwn":
      command = `hf mf autopwn ${sizeArg}`;
      break;
    case "darkside":
      command = "hf mf darkside";
      break;
    case "nested":
      command = `hf mf nested ${sizeArg} --blk ${inputBlock} ${keyTypeArg} -k ${knownKey} --tblk ${targetBlock} ${targetKeyArg}`;
      break;
    case "hardnested":
      command = `hf mf hardnested --blk ${inputBlock} ${keyTypeArg} -k ${knownKey} --tblk ${targetBlock} ${targetKeyArg}${
        slow ? " --slow" : ""
      }`;
      break;
    case "staticnested":
      command = `hf mf staticnested ${sizeArg} --blk ${inputBlock} ${keyTypeArg} -k ${knownKey}${
        dumpKeys ? " --dumpkeys" : ""
      }`;
      break;
  }

  const suffix = extra.trim();
  return suffix ? `${command} ${suffix}` : command;
}

function parseCard(lines: string[]): CardInfo {
  const text = lines.join("\n");
  const uid = text.match(/UID:\s*([0-9A-Fa-f ]{8,})/)?.[1]?.trim();
  const atqa = text.match(/ATQA:\s*([0-9A-Fa-f ]+)/)?.[1]?.trim();
  const sak = text.match(/SAK:\s*([0-9A-Fa-f]+)/)?.[1]?.trim();
  const type =
    text.match(/(MIFARE Classic [^\n]+)/)?.[1]?.trim() ??
    text.match(/Possible types:\s*\n\s*\[\+\]\s*([^\n]+)/)?.[1]?.trim();
  const prng = text.match(/Prng detection[.\s:]+(\w+)/i)?.[1];
  const magic = text.match(/Magic capabilities[.\s:]+([^\n]+)/i)?.[1]?.trim();
  return { uid, atqa, sak, type, prng, magic };
}

function parseFoundKeys(lines: string[]): string[] {
  const found = new Set<string>();
  for (const line of lines) {
    if (/^\s*\[usb\|script\]/i.test(line)) continue;
    if (/not set|known target key|file action|tests:|nonce/i.test(line)) continue;
    if (!/found|recovered|valid key|key found|found key/i.test(line)) continue;
    for (const match of line.matchAll(/\b([0-9A-Fa-f]{12})\b/g)) {
      const key = match[1].toUpperCase();
      if (key === "000000000000") continue;
      found.add(key);
    }
  }
  return [...found];
}

function lineClass(text: string): string {
  if (text.startsWith("[+]")) return "line ok";
  if (text.startsWith("[-]")) return "line err";
  if (text.startsWith("[!]")) return "line warn";
  if (text.startsWith("[=]")) return "line info";
  return "line";
}

export default function KeysPage({
  t,
  session,
  onConnect,
  onNavigate,
  embedded = false,
  expert = false,
}: Props) {
  const [mode, setMode] = useState<Mode>("dictionary");
  const [size, setSize] = useState<Size>("1k");
  const [dictionaries, setDictionaries] = useState<DictionaryInfo[]>([]);
  const [dictionaryPath, setDictionaryPath] = useState("");
  const [dumpKeys, setDumpKeys] = useState(true);
  const [inputBlock, setInputBlock] = useState("0");
  const [inputKeyType, setInputKeyType] = useState<KeyType>("A");
  const [knownKey, setKnownKey] = useState("FFFFFFFFFFFF");
  const [targetBlock, setTargetBlock] = useState("4");
  const [targetKeyType, setTargetKeyType] = useState<KeyType>("A");
  const [slow, setSlow] = useState(false);
  const [extra, setExtra] = useState("");
  const [running, setRunning] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState<Status | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [matrix, setMatrix] = useState<KeyMatrix | null>(null);
  const [card, setCard] = useState<CardInfo | null>(null);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);
  const [activeCommand, setActiveCommand] = useState("");
  const [dumpReady, setDumpReady] = useState(false);
  const [savingCard, setSavingCard] = useState(false);
  const visibleModes = expert
    ? MODES
    : MODES.filter((item) => item.id !== "staticnested");

  useEffect(() => {
    if (!expert && mode === "staticnested") setMode("dictionary");
  }, [expert, mode]);

  const logRef = useRef<string[]>([]);
  const captureRef = useRef(false);
  const activeJobRef = useRef<number | null>(null);
  const pendingCommandRef = useRef<string | null>(null);
  const kindRef = useRef<"scan" | "check" | "attack" | "dump" | null>(null);
  const startedRef = useRef<number | null>(null);
  const finishRef = useRef<(success: boolean, message: string) => void>(() => {});
  const tRef = useRef(t);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    call<DictionaryInfo[]>("list_dictionaries")
      .then(setDictionaries)
      .catch(() => {
        // Dictionaries are optional; the built-in default list still works.
      });
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("proxmarkstudio.pendingCard");
      if (!raw) return;
      window.localStorage.removeItem("proxmarkstudio.pendingCard");
      const parsed = JSON.parse(raw) as CardInfo;
      if (parsed && typeof parsed === "object" && (parsed.uid || parsed.type)) {
        setCard(parsed);
        setStatus({ kind: "success", text: t("keys.scanDone") });
      }
    } catch {
      // Ignore a malformed or stale pending card.
    }
  }, [t]);

  const appendLog = useCallback((line: string) => {
    const next = [...logRef.current, line].slice(-3000);
    logRef.current = next;
    setLog(next);
  }, []);

  const finish = useCallback(
    (success: boolean, message: string) => {
      const kind = kindRef.current;
      captureRef.current = false;
      pendingCommandRef.current = null;
      activeJobRef.current = null;
      kindRef.current = null;
      setRunning(false);
      setElapsed(startedRef.current ? Date.now() - startedRef.current : 0);

      if (kind === "scan") {
        setCard(parseCard(logRef.current));
        setStatus({
          kind: success ? "success" : "error",
          text: success ? t("keys.scanDone") : message,
        });
      } else if (kind === "check") {
        setMatrix(parseKeyMatrix(logRef.current));
        setStatus({
          kind: success ? "success" : "error",
          text: success ? t("keys.checkDone") : message,
        });
      } else if (kind === "dump") {
        if (success) setDumpReady(true);
        setStatus({
          kind: success ? "success" : "error",
          text: success ? t("keys.dumpDone") : message,
        });
      } else {
        setMatrix(parseKeyMatrix(logRef.current));
        setStatus({
          kind: success ? "success" : "error",
          text: success ? t("keys.finished") : message,
        });
      }
    },
    [t],
  );

  useEffect(() => {
    finishRef.current = finish;
  }, [finish]);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    onPm3Event((event) => {
      if (event.type === "job_started") {
        if (
          pendingCommandRef.current &&
          event.command === pendingCommandRef.current &&
          activeJobRef.current === null
        ) {
          activeJobRef.current = event.id;
          pendingCommandRef.current = null;
        }
        return;
      }
      if (event.type === "output") {
        if (captureRef.current) appendLog(event.line);
        return;
      }
      if (event.type === "job_finished") {
        if (event.id === activeJobRef.current) {
          finishRef.current(event.success, event.message);
        }
        return;
      }
      if (event.type === "job_timeout") {
        if (event.id === activeJobRef.current) {
          finishRef.current(false, tRef.current("keys.timeout"));
        }
        return;
      }
      if (event.type === "state") {
        if (event.status !== "connected" && event.status !== "offline") {
          if (captureRef.current) {
            finishRef.current(false, event.message);
          }
        }
      }
    })
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(() => {
        // Browser preview: no Tauri event bridge.
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [appendLog]);

  useEffect(() => {
    if (!running || startedAt == null) return;
    const timer = window.setInterval(() => {
      setElapsed(Date.now() - startedAt);
    }, 500);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [log]);

  const preview = useMemo(
    () =>
      buildCommand({
        mode,
        size,
        dictionaryPath,
        dumpKeys,
        inputBlock,
        inputKeyType,
        knownKey,
        targetBlock,
        targetKeyType,
        slow,
        extra,
      }),
    [
      dictionaryPath,
      dumpKeys,
      extra,
      inputBlock,
      inputKeyType,
      knownKey,
      mode,
      size,
      slow,
      targetBlock,
      targetKeyType,
    ],
  );

  const needsKnownKey =
    mode === "nested" || mode === "hardnested" || mode === "staticnested";
  const knownKeyValid = /^[0-9A-Fa-f]{12}$/.test(knownKey.trim());
  const canRun =
    Boolean(session) && !running && (!needsKnownKey || knownKeyValid);

  const foundKeys = useMemo(() => {
    const found = new Set<string>();
    if (matrix) {
      Object.values(matrix.keysA).forEach((key) => found.add(key));
      Object.values(matrix.keysB).forEach((key) => found.add(key));
    }
    for (const key of parseFoundKeys(log)) found.add(key);
    return [...found];
  }, [log, matrix]);

  const hints = useMemo(() => collectHints(log, 2), [log]);

  const totalSectors = matrix ? matrix.maxSector + 1 : 0;
  const allKeys = Boolean(
    matrix &&
      totalSectors > 0 &&
      matrix.foundA >= totalSectors &&
      matrix.foundB >= totalSectors,
  );
  const recommendation = useMemo<{
    mode: Mode | null;
    text: string;
    tone: "info" | "success" | "warning";
  }>(() => {
    if (!card) {
      return { mode: null, text: t("keys.recommend.scan"), tone: "info" };
    }
    const type = (card.type ?? "").toLowerCase();
    if (type && !type.includes("mifare")) {
      return {
        mode: null,
        text: t("keys.recommend.notMifare"),
        tone: "warning",
      };
    }
    const weak = /weak/i.test(card.prng ?? "");
    const magic = /gen\s*2|cuid|magic/i.test(card.magic ?? "");
    const magicNote = magic ? ` ${t("keys.recommend.magic")}` : "";
    if (allKeys) {
      return {
        mode: null,
        text: t("keys.recommend.allKeys"),
        tone: "success",
      };
    }
    if (foundKeys.length > 0) {
      return {
        mode: weak ? "nested" : "hardnested",
        text: `${t(
          weak
            ? "keys.recommend.weakWithKeys"
            : "keys.recommend.strongWithKeys",
        )}${magicNote}`,
        tone: "success",
      };
    }
    if (weak) {
      return {
        mode: "darkside",
        text: `${t("keys.recommend.weakNoKeys")}${magicNote}`,
        tone: "success",
      };
    }
    return {
      mode: "autopwn",
      text: `${t("keys.recommend.strongNoKeys")}${magicNote}`,
      tone: "warning",
    };
  }, [allKeys, card, foundKeys.length, t]);

  const recommendedMode = recommendation.mode;
  const dumpCommand = card ? dumpCommandFor(card) : null;

  const saveCard = useCallback(async () => {
    if (!card || savingCard) return;
    setSavingCard(true);
    try {
      const newCard: Card = {
        id: 0,
        name: `${card.type ?? "Карта"}${card.uid ? ` · ${card.uid}` : ""}`,
        uid: card.uid ?? "—",
        kind: card.type ?? "MIFARE Classic",
        notes: "",
        dump_path: null,
        created_at: "",
        updated_at: "",
      };
      await call<Card>("save_card", { card: newCard });
      setStatus({ kind: "success", text: t("keys.cardSaved") });
    } catch (error) {
      setStatus({ kind: "error", text: errorText(error) });
    } finally {
      setSavingCard(false);
    }
  }, [card, savingCard, t]);

  const start = useCallback(
    async (
      kind: "scan" | "check" | "attack" | "dump",
      rawCommand: string,
    ) => {
      if (!session) {
        setStatus({ kind: "error", text: t("keys.needSession") });
        return;
      }
      if (running) return;
      if (
        kind === "attack" &&
        !window.confirm(
          t("keys.dangerConfirm").replace("{cmd}", rawCommand),
        )
      ) {
        return;
      }

      let command = rawCommand;
      if (kind === "attack" && isTauri()) {
        try {
          command = await call<string>("build_key_recovery_command", {
            request: {
              mode,
              size,
              dictionary: dictionaryPath || null,
              block: inputBlock,
              key_type: inputKeyType,
              known_key: knownKey,
              target_block: targetBlock,
              target_key_type: targetKeyType,
              slow,
              dump_keys: dumpKeys,
              extra: extra.trim() || null,
            },
          });
        } catch (error) {
          setStatus({ kind: "error", text: errorText(error) });
          return;
        }
      }

      setRunning(true);
      setStatus({
        kind: "info",
        text:
          kind === "scan"
            ? t("keys.scanning")
            : kind === "check"
              ? t("keys.checkStarted")
              : kind === "dump"
                ? t("keys.dumpStarted")
                : t("keys.attackStarted"),
      });
      setActiveCommand(command);
      setLog([]);
      logRef.current = [];
      setMatrix(null);
      if (kind === "scan") setCard(null);
      if (kind === "dump") setDumpReady(false);
      setElapsed(0);
      startedRef.current = Date.now();
      setStartedAt(Date.now());
      captureRef.current = true;
      kindRef.current = kind;
      pendingCommandRef.current = command;

      try {
        const id = await call<number>("run_command", { command });
        if (activeJobRef.current === null) activeJobRef.current = id;
      } catch (error) {
        captureRef.current = false;
        pendingCommandRef.current = null;
        kindRef.current = null;
        setRunning(false);
        setStatus({ kind: "error", text: errorText(error) });
      }
    },
    [
      dictionaryPath,
      dumpKeys,
      extra,
      inputBlock,
      inputKeyType,
      knownKey,
      mode,
      running,
      session,
      size,
      slow,
      t,
      targetBlock,
      targetKeyType,
    ],
  );

  const stop = useCallback(async () => {
    if (!window.confirm(t("keys.stopConfirm"))) return;
    try {
      await call("kill_session", { reason: t("keys.stopped") });
      captureRef.current = false;
      pendingCommandRef.current = null;
      activeJobRef.current = null;
      kindRef.current = null;
      setRunning(false);
      setStatus({ kind: "info", text: t("keys.stopped") });
    } catch (error) {
      setStatus({ kind: "error", text: errorText(error) });
    }
  }, [t]);

  const saveDictionary = useCallback(async () => {
    if (foundKeys.length === 0) return;
    setSaving(true);
    try {
      const name = saveName.trim() || t("keys.defaultDictName");
      const info = await call<DictionaryInfo>("add_dictionary_text", {
        name,
        text: foundKeys.join("\n"),
        source: "key-recovery",
      });
      setStatus({
        kind: "success",
        text: t("keys.saved")
          .replace("{name}", info.name)
          .replace("{count}", String(info.key_count)),
      });
      setSaveName("");
      const next = await call<DictionaryInfo[]>("list_dictionaries");
      setDictionaries(next);
    } catch (error) {
      setStatus({ kind: "error", text: errorText(error) });
    } finally {
      setSaving(false);
    }
  }, [foundKeys, saveName, t]);

  const sizeSelect = (
    <label className="field grow">
      <span>{t("keys.size")}</span>
      <select
        value={size}
        disabled={running}
        onChange={(event) => setSize(event.target.value as Size)}
      >
        <option value="1k">MIFARE Classic 1K</option>
        <option value="2k">MIFARE Classic 2K</option>
        <option value="4k">MIFARE Classic 4K</option>
        <option value="mini">MIFARE Classic Mini</option>
      </select>
    </label>
  );

  return (
    <div className={embedded ? "keys-page" : "page keys-page"}>
      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <div>
              <h3>
                <Wifi size={17} /> {t("keys.card")}
              </h3>
              <p className="muted">{t("keys.scanHint")}</p>
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void start("scan", "hf search")}
                disabled={running || !session}
              >
                {running && kindRef.current === "scan" ? (
                  <RefreshCw className="spin" size={14} />
                ) : (
                  <Search size={14} />
                )}
                {t("keys.scan")}
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void start("check", `hf mf chk --${size}`)}
                disabled={running || !session}
              >
                {running && kindRef.current === "check" ? (
                  <RefreshCw className="spin" size={14} />
                ) : (
                  <KeyRound size={14} />
                )}
                {t("keys.checkKeys")}
              </button>
            </div>
          </div>

          {!session ? (
            <div className="empty-state compact">
              <WifiOff size={26} />
              <p>{t("keys.needSession")}</p>
              <button type="button" className="btn primary" onClick={onConnect}>
                {t("device.connect")}
              </button>
            </div>
          ) : session.status === "offline" ? (
            <p className="callout warning">{t("keys.offline")}</p>
          ) : card ? (
            <>
              <div className="info-grid">
                <div className="info-item">
                  <span>UID</span>
                  <strong>{card.uid ?? "—"}</strong>
                </div>
                <div className="info-item">
                  <span>{t("keys.type")}</span>
                  <strong>{card.type ?? "—"}</strong>
                </div>
                <div className="info-item">
                  <span>ATQA</span>
                  <strong>{card.atqa ?? "—"}</strong>
                </div>
                <div className="info-item">
                  <span>SAK</span>
                  <strong>{card.sak ?? "—"}</strong>
                </div>
                <div className="info-item">
                  <span>PRNG</span>
                  <strong>{card.prng ?? "—"}</strong>
                </div>
                <div className="info-item">
                  <span>{t("keys.magic")}</span>
                  <strong>{card.magic ?? "—"}</strong>
                </div>
              </div>
              <div className="card-actions">
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => dumpCommand && void start("dump", dumpCommand)}
                  disabled={running || !dumpCommand}
                  title={
                    dumpCommand
                      ? t("keys.readDumpHint")
                      : t("keys.dumpUnsupported")
                  }
                >
                  {running && kindRef.current === "dump" ? (
                    <RefreshCw className="spin" size={14} />
                  ) : (
                    <Download size={14} />
                  )}
                  {t("keys.readDump")}
                </button>
                {dumpReady ? (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => onNavigate?.("library")}
                  >
                    <FolderOpen size={14} />
                    {t("keys.openLibrary")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => onNavigate?.("write")}
                  disabled={!dumpReady}
                  title={
                    dumpReady
                      ? t("keys.safeWriteHint")
                      : t("keys.readDumpFirst")
                  }
                >
                  <Upload size={14} />
                  {t("keys.safeWrite")}
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => void saveCard()}
                  disabled={savingCard}
                >
                  <Save size={14} />
                  {t("keys.saveCard")}
                </button>
              </div>
            </>
          ) : (
            <p className="muted">{t("keys.noCard")}</p>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3>
                <ShieldAlert size={17} /> {t("keys.mode")}
              </h3>
              <p className="muted">{t("keys.onlyOwn")}</p>
            </div>
          </div>

          <div
            className={`callout recommendation ${
              recommendation.tone === "warning"
                ? "warning"
                : recommendation.tone === "success"
                  ? "success"
                  : ""
            }`}
          >
            <div className="recommendation-text">
              <strong>{t("keys.recommend")}</strong>
              <p>{recommendation.text}</p>
            </div>
            {recommendedMode ? (
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setMode(recommendedMode)}
              >
                {t("keys.recommend.apply")}
              </button>
            ) : null}
          </div>

          <div className="keys-modes">
            {visibleModes.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`chip ${mode === item.id ? "active" : ""}`}
                disabled={running}
                onClick={() => setMode(item.id)}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>
          <p className="hint">{t(MODES.find((item) => item.id === mode)?.hintKey ?? "")}</p>

          <div className="field-row">
            {mode !== "darkside" && mode !== "hardnested" ? sizeSelect : null}
            {mode === "dictionary" ? (
              <label className="field grow">
                <span>{t("keys.dictionary")}</span>
                <select
                  value={dictionaryPath}
                  disabled={running}
                  onChange={(event) => setDictionaryPath(event.target.value)}
                >
                  <option value="">{t("keys.builtinDefault")}</option>
                  {dictionaries.map((item) => (
                    <option key={item.id} value={item.path}>
                      {item.name} · {item.key_count}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          {needsKnownKey ? (
            <div className="field-row">
              <label className="field grow">
                <span>{t("keys.inputBlock")}</span>
                <input
                  value={inputBlock}
                  disabled={running}
                  onChange={(event) => setInputBlock(event.target.value)}
                />
              </label>
              <label className="field grow">
                <span>{t("keys.inputKeyType")}</span>
                <select
                  value={inputKeyType}
                  disabled={running}
                  onChange={(event) =>
                    setInputKeyType(event.target.value as KeyType)
                  }
                >
                  <option value="A">Key A</option>
                  <option value="B">Key B</option>
                </select>
              </label>
              <label className="field grow">
                <span>{t("keys.knownKey")}</span>
                <input
                  value={knownKey}
                  disabled={running}
                  spellCheck={false}
                  onChange={(event) => setKnownKey(event.target.value)}
                />
              </label>
            </div>
          ) : null}

          {mode === "nested" || mode === "hardnested" ? (
            <div className="field-row">
              <label className="field grow">
                <span>{t("keys.targetBlock")}</span>
                <input
                  value={targetBlock}
                  disabled={running}
                  onChange={(event) => setTargetBlock(event.target.value)}
                />
              </label>
              <label className="field grow">
                <span>{t("keys.targetKeyType")}</span>
                <select
                  value={targetKeyType}
                  disabled={running}
                  onChange={(event) =>
                    setTargetKeyType(event.target.value as KeyType)
                  }
                >
                  <option value="A">Key A</option>
                  <option value="B">Key B</option>
                </select>
              </label>
            </div>
          ) : null}

          {mode === "dictionary" || mode === "staticnested" ? (
            <label className="toggle-row">
              <div>
                <strong>{t("keys.dumpKeys")}</strong>
                <span className="muted">{t("keys.dumpKeysHint")}</span>
              </div>
              <input
                type="checkbox"
                checked={dumpKeys}
                disabled={running}
                onChange={(event) => setDumpKeys(event.target.checked)}
              />
            </label>
          ) : null}

          {expert && mode === "hardnested" ? (
            <label className="toggle-row">
              <div>
                <strong>{t("keys.slow")}</strong>
                <span className="muted">{t("keys.slowHint")}</span>
              </div>
              <input
                type="checkbox"
                checked={slow}
                disabled={running}
                onChange={(event) => setSlow(event.target.checked)}
              />
            </label>
          ) : null}

          {expert ? (
            <label className="field">
              <span>{t("keys.extra")}</span>
              <input
                value={extra}
                disabled={running}
                placeholder="--force"
                onChange={(event) => setExtra(event.target.value)}
              />
            </label>
          ) : null}

          <code className="keys-preview">{preview}</code>
          {needsKnownKey && !knownKeyValid ? (
            <p className="callout warning">{t("keys.invalidKey")}</p>
          ) : null}
          {expert && activeCommand ? (
            <p className="muted small-path">{activeCommand}</p>
          ) : null}

          <div className="actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void start("attack", preview)}
              disabled={!canRun}
            >
              {running ? (
                <RefreshCw className="spin" size={15} />
              ) : (
                <Play size={15} />
              )}
              {t("keys.run")}
            </button>
            {running ? (
              <button
                type="button"
                className="btn ghost danger"
                onClick={() => void stop()}
              >
                <Square size={14} />
                {t("keys.stop")}
              </button>
            ) : null}
          </div>
          {status ? (
            <p
              className={`callout ${
                status.kind === "error"
                  ? "warning"
                  : status.kind === "success"
                    ? "success"
                    : ""
              }`}
            >
              {status.text}
            </p>
          ) : null}
          {status?.kind === "error" && hints.length > 0 ? (
            <div className="console-hints keys-hints">
              {hints.map((hint) => (
                <div className={`console-hint tone-${hint.tone}`} key={hint.id}>
                  <div className="console-hint-copy">
                    <strong>{t(hint.titleKey)}</strong>
                    <span>{t(hint.bodyKey)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h3>
              <Terminal size={17} /> {t("keys.log")}
            </h3>
            <p className="muted">
              {running
                ? `${t("keys.running")} · ${Math.floor(elapsed / 1000)} s`
                : t("keys.logHint")}
            </p>
          </div>
          <div className="actions">
            {running ? (
              <span className="running-pill">
                <span className="spinner" />
                {t("keys.running")}
              </span>
            ) : null}
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                setLog([]);
                logRef.current = [];
              }}
              disabled={log.length === 0}
            >
              {t("keys.clear")}
            </button>
          </div>
        </div>
        <div className="console-output keys-log">
          {log.length === 0 ? (
            <div className="console-empty">
              <Terminal size={30} />
              <p>{t("keys.logEmpty")}</p>
            </div>
          ) : (
            log.map((line, index) => (
              <div className={lineClass(line)} key={`${index}-${line}`}>
                {line}
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h3>
              <KeyRound size={17} /> {t("keys.keys")}
            </h3>
            <p className="muted">{t("keys.keysHint")}</p>
          </div>
          <div className="actions">
            <input
              className="keys-save-name"
              value={saveName}
              disabled={saving}
              placeholder={t("keys.dictName")}
              onChange={(event) => setSaveName(event.target.value)}
            />
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void saveDictionary()}
              disabled={saving || foundKeys.length === 0}
            >
              {saving ? (
                <RefreshCw className="spin" size={14} />
              ) : (
                <Save size={14} />
              )}
              {t("keys.saveToDictionary")}
            </button>
          </div>
        </div>

        {matrix && matrix.foundA + matrix.foundB > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("keys.sector")}</th>
                  <th>Key A</th>
                  <th>Key B</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: matrix.maxSector + 1 }, (_, sector) => (
                  <tr key={sector}>
                    <td>{sector}</td>
                    <td className="mono">{matrix.keysA[sector] ?? "—"}</td>
                    <td className="mono">{matrix.keysB[sector] ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : foundKeys.length > 0 ? (
          <div className="keys-found">
            <p className="muted">{t("keys.foundKeys")}</p>
            <div className="keys-found-list">
              {foundKeys.map((key) => (
                <code key={key}>{key}</code>
              ))}
            </div>
          </div>
        ) : (
          <div className="empty-state compact">
            <Database size={26} />
            <p>{t("keys.noKeys")}</p>
          </div>
        )}

        {foundKeys.length > 0 ? (
          <p className="hint">
            {t("keys.foundCount").replace("{count}", String(foundKeys.length))}
          </p>
        ) : null}
      </section>

      <p className="hint keys-disclaimer">
        <AlertTriangle size={14} /> {t("keys.disclaimer")}
      </p>
    </div>
  );
}
