import { useCallback, useEffect, useRef, useState } from "react";

import { call } from "../api";
import type { DumpCardInfo, DumpFile, SessionState } from "../types";

export type SafeWriteReport = {
  success: boolean;
  backup?: string | null;
  verify?: string | null;
  rolled_back: boolean;
  message: string;
  steps: Array<{
    label: string;
    command: string;
    ok: boolean;
    message: string;
  }>;
};

export type SafeWriteWizardState = {
  dumps: DumpFile[];
  keyFiles: DumpFile[];
  dumpPath: string;
  keyPath: string;
  info: DumpCardInfo | null;
  keyCount: number | null;
  loading: boolean;
  writing: boolean;
  report: SafeWriteReport | null;
  error: string | null;
};

const MIFARE_SIZES = [320, 1024, 2048, 4096];

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isMifareDumpFile(dump: DumpFile): boolean {
  return (
    dump.extension.toLowerCase() === "bin" &&
    MIFARE_SIZES.includes(dump.size)
  );
}

function isKeyFile(dump: DumpFile): boolean {
  return (
    dump.extension.toLowerCase() === "bin" &&
    /-key/i.test(dump.name) &&
    dump.size > 0 &&
    dump.size <= 512
  );
}

export function useSafeWriteWizard(options: {
  session: SessionState | null;
  t: (key: string) => string;
  initialDumpPath?: string | null;
  initialKeyPath?: string | null;
}): {
  state: SafeWriteWizardState;
  setDumpPath: (path: string) => void;
  setKeyPath: (path: string) => void;
  refresh: () => void;
  write: () => Promise<void>;
  reset: () => void;
} {
  const { session, t, initialDumpPath, initialKeyPath } = options;

  const [dumps, setDumps] = useState<DumpFile[]>([]);
  const [keyFiles, setKeyFiles] = useState<DumpFile[]>([]);
  const [dumpPath, setDumpPath] = useState("");
  const [keyPath, setKeyPath] = useState("");
  const [info, setInfo] = useState<DumpCardInfo | null>(null);
  const [keyCount, setKeyCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [writing, setWriting] = useState(false);
  const [report, setReport] = useState<SafeWriteReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const listTokenRef = useRef(0);
  const detailTokenRef = useRef(0);
  const writingRef = useRef(false);
  const initialAppliedRef = useRef(false);
  const initialDumpPathRef = useRef<string>(initialDumpPath ?? "");
  const initialKeyAppliedRef = useRef(false);
  const initialKeyPathRef = useRef<string>(initialKeyPath ?? "");

  // Keep the initial path available until the first non-empty listing has had
  // a chance to apply it. After that, the user's current selection wins.
  useEffect(() => {
    if (!initialAppliedRef.current) {
      initialDumpPathRef.current = initialDumpPath ?? "";
    }
  }, [initialDumpPath]);

  useEffect(() => {
    if (!initialKeyAppliedRef.current) {
      initialKeyPathRef.current = initialKeyPath ?? "";
    }
  }, [initialKeyPath]);

  const load = useCallback(async () => {
    const token = listTokenRef.current + 1;
    listTokenRef.current = token;
    setLoading(true);

    try {
      const list = await call<DumpFile[]>("list_dumps");
      if (listTokenRef.current !== token) return;

      const mifareDumps = list.filter(isMifareDumpFile);
      const nextKeyFiles = list.filter(isKeyFile);
      setDumps(mifareDumps);
      setKeyFiles(nextKeyFiles);

      const initialKey = initialKeyPathRef.current;
      const initialKeyValid = Boolean(
        initialKey && nextKeyFiles.some((file) => file.path === initialKey),
      );
      const applyInitialKey = !initialKeyAppliedRef.current && initialKeyValid;
      setKeyPath((previous) => {
        if (applyInitialKey) return initialKey;
        if (nextKeyFiles.some((file) => file.path === previous)) {
          return previous;
        }
        return "";
      });
      if (applyInitialKey || nextKeyFiles.length > 0) {
        initialKeyAppliedRef.current = true;
      }

      const initial = initialDumpPathRef.current;
      const initialValid = Boolean(
        initial && mifareDumps.some((dump) => dump.path === initial),
      );
      const applyInitial = !initialAppliedRef.current && initialValid;
      const applyFirst =
        !initialAppliedRef.current && !initialValid && mifareDumps.length > 0;

      // Keep the updater pure so React StrictMode's double invocation cannot
      // consume the one-shot "initial path" state.
      setDumpPath((previous) => {
        if (applyInitial) return initial;
        if (applyFirst) return mifareDumps[0].path;
        if (mifareDumps.some((dump) => dump.path === previous)) {
          return previous;
        }
        return mifareDumps[0]?.path ?? "";
      });
      if (applyInitial || applyFirst) initialAppliedRef.current = true;
    } catch (cause) {
      if (listTokenRef.current !== token) return;
      setError(errorText(cause));
    } finally {
      if (listTokenRef.current === token) setLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  // Dump details are loaded independently of the list. A token guards against
  // a slower response for an older dump overwriting the current one.
  useEffect(() => {
    const token = detailTokenRef.current + 1;
    detailTokenRef.current = token;

    if (!dumpPath) {
      setInfo(null);
      setKeyCount(null);
      return;
    }

    setInfo(null);
    setKeyCount(null);

    void (async () => {
      try {
        const [nextInfo, keys] = await Promise.all([
          call<DumpCardInfo>("guess_dump", { path: dumpPath }),
          call<string[]>("extract_dump_keys", { path: dumpPath }),
        ]);
        if (detailTokenRef.current !== token) return;
        setInfo(nextInfo);
        setKeyCount(keys.length);
      } catch {
        if (detailTokenRef.current !== token) return;
        setInfo(null);
        setKeyCount(null);
      }
    })();
  }, [dumpPath]);

  const write = useCallback(async () => {
    if (writingRef.current) return;

    if (!session || session.status !== "connected") {
      setError(t("safeWizard.needSession"));
      return;
    }
    if (!dumpPath) {
      setError(t("safeWizard.needDump"));
      return;
    }

    writingRef.current = true;
    setWriting(true);
    setReport(null);
    setError(null);

    try {
      const result = await call<SafeWriteReport>("safe_write_mifare", {
        dumpPath,
        keyPath: keyPath || null,
        force: false,
      });
      setReport(result);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      writingRef.current = false;
      setWriting(false);
    }
  }, [dumpPath, keyPath, refresh, session, t]);

  const reset = useCallback(() => {
    setReport(null);
    setError(null);
  }, []);

  const publicRefresh = useCallback(() => {
    void refresh();
  }, [refresh]);

  return {
    state: {
      dumps,
      keyFiles,
      dumpPath,
      keyPath,
      info,
      keyCount,
      loading,
      writing,
      report,
      error,
    },
    setDumpPath,
    setKeyPath,
    refresh: publicRefresh,
    write,
    reset,
  };
}
