import { useCallback, useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";

import { call, onPm3Event } from "../api";
import type { SessionState } from "../types";

export type WizardCard = {
  uid?: string;
  atqa?: string;
  sak?: string;
  type?: string;
  prng?: string;
  magic?: string;
};

export type WizardPhase = "idle" | "scanning" | "reading" | "done" | "error";

export type WizardState = {
  phase: WizardPhase;
  card: WizardCard | null;
  logs: string[];
  error: string | null;
  dumpCommand: string | null;
  dumpReady: boolean;
};

type Stage = "scan" | "dump";

const MAX_LOG_LINES = 600;
const SCAN_COMMAND = "hf search";

const INITIAL_STATE: WizardState = {
  phase: "idle",
  card: null,
  logs: [],
  error: null,
  dumpCommand: null,
  dumpReady: false,
};

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function parseCardInfo(lines: string[]): WizardCard {
  const text = lines.join("\n");
  const uid = text.match(/UID:\s*([0-9A-Fa-f ]{8,})/)?.[1]?.trim();
  const atqa = text.match(/ATQA:\s*([0-9A-Fa-f ]+)/)?.[1]?.trim();
  const sak = text.match(/SAK:\s*([0-9A-Fa-f]+)/)?.[1]?.trim();
  const type =
    text.match(/(MIFARE Classic [^\n]+)/)?.[1]?.trim() ??
    text.match(/Possible types:\s*\n\s*\[\+\]\s*([^\n]+)/)?.[1]?.trim();
  const prng = text.match(/Prng detection[.\s:]+(\w+)/i)?.[1];
  const magic = text.match(/Magic capabilities[.\s:]+([^\n]+)/i)?.[1]?.trim();

  const card: WizardCard = {};
  if (uid) card.uid = uid;
  if (atqa) card.atqa = atqa;
  if (sak) card.sak = sak;
  if (type) card.type = type;
  if (prng) card.prng = prng;
  if (magic) card.magic = magic;
  return card;
}

export function dumpCommandFor(card: WizardCard | null): string | null {
  if (!card) return null;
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

export function useReadCardWizard(options: {
  session: SessionState | null;
  t: (key: string) => string;
}): {
  state: WizardState;
  running: boolean;
  start: () => void;
  reset: () => void;
} {
  const { session, t } = options;
  const [state, setState] = useState<WizardState>(INITIAL_STATE);

  const logRef = useRef<string[]>([]);
  const captureRef = useRef(false);
  const activeJobRef = useRef<number | null>(null);
  const pendingCommandRef = useRef<string | null>(null);
  const stageRef = useRef<Stage | null>(null);
  const tokenRef = useRef(0);
  const runningRef = useRef(false);
  const watchdogRef = useRef<number | null>(null);
  const tRef = useRef(t);
  const finishRef = useRef<(success: boolean, message: string) => void>(
    () => {},
  );

  const running = state.phase === "scanning" || state.phase === "reading";

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  const appendLog = useCallback((line: string) => {
    if (
      line.includes("__PROXMARK_STUDIO_DONE_") ||
      line.includes("pm3 -->")
    ) {
      return;
    }
    const next = [...logRef.current, line].slice(-MAX_LOG_LINES);
    logRef.current = next;
    setState((prev) => ({ ...prev, logs: next }));
  }, []);

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearWatchdog();
  }, [clearWatchdog]);

  const launch = useCallback((command: string, stage: Stage) => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    stageRef.current = stage;
    pendingCommandRef.current = command;
    activeJobRef.current = null;
    captureRef.current = true;
    runningRef.current = true;
    clearWatchdog();
    watchdogRef.current = window.setTimeout(
      () => {
        if (tokenRef.current !== token || stageRef.current !== stage) return;
        captureRef.current = false;
        pendingCommandRef.current = null;
        activeJobRef.current = null;
        stageRef.current = null;
        tokenRef.current += 1;
        runningRef.current = false;
        watchdogRef.current = null;
        setState((prev) => ({
          ...prev,
          phase: "error",
          error: tRef.current("wizard.timeout"),
        }));
      },
      stage === "scan" ? 60_000 : 120_000,
    );

    call<number>("run_command", { command })
      .then((id) => {
        // A completed/aborted run bumps the token, so ignore late replies.
        if (tokenRef.current !== token) return;
        if (activeJobRef.current === null) {
          activeJobRef.current = id;
          pendingCommandRef.current = null;
        }
      })
      .catch((error) => {
        if (tokenRef.current !== token) return;
        clearWatchdog();
        captureRef.current = false;
        pendingCommandRef.current = null;
        activeJobRef.current = null;
        stageRef.current = null;
        tokenRef.current += 1;
        runningRef.current = false;
        setState((prev) => ({
          ...prev,
          phase: "error",
          error: errorText(error),
        }));
      });
  }, [clearWatchdog]);

  const finish = useCallback(
    (success: boolean, message: string) => {
      const stage = stageRef.current;
      clearWatchdog();
      captureRef.current = false;
      pendingCommandRef.current = null;
      activeJobRef.current = null;
      stageRef.current = null;
      tokenRef.current += 1;
      runningRef.current = false;

      if (stage === "scan") {
        if (!success) {
          setState((prev) => ({
            ...prev,
            phase: "error",
            error: message,
            dumpReady: false,
          }));
          return;
        }

        const card = parseCardInfo(logRef.current);
        const dumpCommand = dumpCommandFor(card);
        if ((!card.uid && !card.type) || !dumpCommand) {
          setState((prev) => ({
            ...prev,
            phase: "done",
            card,
            error: tRef.current("wizard.unsupported"),
            dumpCommand,
            dumpReady: false,
          }));
          return;
        }

        setState((prev) => ({
          ...prev,
          phase: "reading",
          card,
          error: null,
          dumpCommand,
          dumpReady: false,
        }));
        launch(dumpCommand, "dump");
        return;
      }

      if (stage === "dump") {
        if (success) {
          setState((prev) => ({
            ...prev,
            phase: "done",
            error: null,
            dumpReady: true,
          }));
        } else {
          setState((prev) => ({
            ...prev,
            phase: "error",
            error: message,
          }));
        }
        return;
      }
    },
    [clearWatchdog, launch],
  );

  useEffect(() => {
    finishRef.current = finish;
  }, [finish]);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;

    onPm3Event((event) => {
      if (event.type === "output") {
        if (captureRef.current) appendLog(event.line);
        return;
      }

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

      if (event.type === "job_finished") {
        if (event.id === activeJobRef.current) {
          finishRef.current(event.success, event.message);
        }
        return;
      }

      if (event.type === "job_timeout") {
        if (event.id === activeJobRef.current) {
          finishRef.current(false, tRef.current("wizard.timeout"));
        }
        return;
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

  const start = useCallback(() => {
    if (runningRef.current) return;

    if (!session) {
      setState((prev) => ({
        ...prev,
        phase: "error",
        error: tRef.current("wizard.needSession"),
      }));
      return;
    }

    logRef.current = [];
    captureRef.current = false;
    activeJobRef.current = null;
    pendingCommandRef.current = null;
    stageRef.current = null;
    tokenRef.current += 1;
    runningRef.current = true;

    setState({
      phase: "scanning",
      card: null,
      logs: [],
      error: null,
      dumpCommand: null,
      dumpReady: false,
    });

    launch(SCAN_COMMAND, "scan");
  }, [launch, session]);

  const reset = useCallback(() => {
    clearWatchdog();
    captureRef.current = false;
    activeJobRef.current = null;
    pendingCommandRef.current = null;
    stageRef.current = null;
    tokenRef.current += 1;
    logRef.current = [];
    runningRef.current = false;
    setState(INITIAL_STATE);
  }, [clearWatchdog]);

  return { state, running, start, reset };
}
