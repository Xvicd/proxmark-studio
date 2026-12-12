import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GraduationCap, Info, RefreshCw, Search } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import {
  call,
  isTauri,
  onCatalogUpdated,
  onOperationsUpdated,
  onPm3Event,
} from "./api";
import { defaultSettings } from "./defaults";
import { makeT } from "./i18n";
import { isDangerousCommand } from "./lib/safety";
import type {
  AppInfo,
  AppSettings,
  CatalogResult,
  ConsoleLine,
  Job,
  Page,
  Pm3Event,
  PortInfo,
  SessionState,
  ToastKind,
} from "./types";
import Sidebar from "./components/Sidebar";
import Toast from "./components/Toast";
import CommandPalette from "./components/CommandPalette";
import DevicePage from "./pages/DevicePage";
import ConsolePage from "./pages/ConsolePage";
import CardsPage from "./pages/CardsPage";
import CommandsPage from "./pages/CommandsPage";
import DictionariesPage from "./pages/DictionariesPage";
import LibraryPage from "./pages/LibraryPage";
import OperationsPage from "./pages/OperationsPage";
import RecipesPage from "./pages/RecipesPage";
import SettingsPage from "./pages/SettingsPage";
import UpdatesPage from "./pages/UpdatesPage";
import WritePage from "./pages/WritePage";
import ToolsPage from "./pages/ToolsPage";

const pageKeys: Record<Page, { title: string; subtitle: string }> = {
  device: { title: "device.title", subtitle: "device.subtitle" },
  console: { title: "console.title", subtitle: "console.subtitle" },
  commands: { title: "commands.title", subtitle: "commands.subtitle" },
  library: { title: "library.title", subtitle: "library.subtitle" },
  cards: { title: "cards.title", subtitle: "cards.subtitle" },
  dictionaries: { title: "dictionaries.title", subtitle: "dictionaries.subtitle" },
  recipes: { title: "recipes.title", subtitle: "recipes.subtitle" },
  write: { title: "write.title", subtitle: "write.subtitle" },
  tools: { title: "tools.title", subtitle: "tools.subtitle" },
  updates: { title: "updates.title", subtitle: "updates.subtitle" },
  operations: { title: "operations.title", subtitle: "operations.subtitle" },
  settings: { title: "settings.title", subtitle: "settings.subtitle" },
};

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [session, setSession] = useState<SessionState | null>(null);
  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [jobs, setJobs] = useState<Record<number, Job>>({});
  const [page, setPage] = useState<Page>("device");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pendingDump, setPendingDump] = useState<string | null>(null);
  const [dictTab, setDictTab] = useState<"dictionaries" | "recovery" | null>(
    null,
  );
  const [catalog, setCatalog] = useState<CatalogResult | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{
    kind: ToastKind;
    message: string;
  } | null>(null);
  const [consoleDraft, setConsoleDraft] = useState("");
  const [interactiveJobId, setInteractiveJobId] = useState<number | null>(null);
  const [operationsVersion, setOperationsVersion] = useState(0);
  const [browser] = useState(() => !isTauri());
  const [showDisclaimer, setShowDisclaimer] = useState(() => {
    try {
      return window.localStorage.getItem("proxmarkstudio.disclaimer") !== "1";
    } catch {
      return true;
    }
  });

  const acceptDisclaimer = useCallback(() => {
    try {
      window.localStorage.setItem("proxmarkstudio.disclaimer", "1");
    } catch {
      // localStorage may be unavailable; still close the dialog for this session.
    }
    setShowDisclaimer(false);
  }, []);

  const lineId = useRef(0);
  const interactiveRequest = useRef(false);

  const lang = settings.language === "en" ? "en" : "ru";
  const t = useMemo(() => makeT(lang), [lang]);

  const showToast = useCallback((kind: ToastKind, message: string) => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.lang = settings.language;
  }, [settings.theme, settings.language]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F2" && event.code !== "F2") {
        return;
      }
      event.preventDefault();
      if (!showDisclaimer) {
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showDisclaimer]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type !== "drop" || event.payload.paths.length === 0) {
          return;
        }
        const path = event.payload.paths[0];
        setPendingDump(path);
        setPage("library");
        showToast(
          "info",
          t("drop.opened").replace(
            "{name}",
            path.split(/[\\/]/).pop() ?? path,
          ),
        );
      })
      .then((cleanup) => {
        unlisten = cleanup;
      })
      .catch(() => {
        // Drag and drop is optional; ignore permission/runtime errors.
      });
    return () => {
      unlisten?.();
    };
  }, [showToast, t]);

  const appendLine = useCallback((stream: string, text: string) => {
    setLines((previous) => {
      const next = [
        ...previous,
        {
          id: ++lineId.current,
          stream,
          text,
          time: new Date().toISOString(),
        },
      ];
      return next.length > 2500 ? next.slice(next.length - 2500) : next;
    });
  }, []);

  const handleEvent = useCallback(
    (event: Pm3Event) => {
      switch (event.type) {
        case "output": {
          if (event.stream === "echo") return;
          if (event.line.includes("__PROXMARK_STUDIO_DONE_")) return;
          appendLine(event.stream, event.line);
          break;
        }
        case "state": {
          if (event.status === "connected" || event.status === "offline") {
            setSession({
              status: event.status,
              message: event.message,
              port: event.port,
              client_path: event.client_path,
              mock: event.mock,
              started_at: new Date().toISOString(),
            });
            appendLine("system", event.message);
          } else {
            setSession(null);
            setInteractiveJobId(null);
            appendLine("system", event.message);
          }
          break;
        }
        case "job_started": {
          setJobs((previous) => ({
            ...previous,
            [event.id]: {
              id: event.id,
              command: event.command,
              status: "running",
              startedAt: Date.now(),
            },
          }));
          appendLine("command", `> ${event.command}`);
          if (interactiveRequest.current) {
            interactiveRequest.current = false;
            setInteractiveJobId(event.id);
          }
          break;
        }
        case "job_finished": {
          setJobs((previous) => ({
            ...previous,
            [event.id]: {
              ...(previous[event.id] ?? {
                id: event.id,
                command: "",
                startedAt: Date.now(),
              }),
              status: event.success ? "success" : "error",
              message: event.message,
            },
          }));
          setInteractiveJobId((current) =>
            current === event.id ? null : current,
          );
          showToast(
            event.success ? "success" : "error",
            event.success
              ? t("toast.commandDone")
              : `${t("toast.commandError")}: ${event.message}`,
          );
          setOperationsVersion((version) => version + 1);
          break;
        }
        case "job_timeout": {
          setJobs((previous) => ({
            ...previous,
            [event.id]: {
              ...(previous[event.id] ?? {
                id: event.id,
                command: event.command,
                startedAt: Date.now(),
              }),
              status: "timeout",
              message: event.command,
            },
          }));
          setInteractiveJobId((current) =>
            current === event.id ? null : current,
          );
          showToast("error", t("toast.commandTimeout"));
          setOperationsVersion((version) => version + 1);
          break;
        }
        case "error": {
          showToast("error", event.message);
          break;
        }
      }
    },
    [appendLine, showToast, t],
  );

  useEffect(() => {
    if (!isTauri()) return;
    const eventPromise = onPm3Event(handleEvent);
    const operationsPromise = onOperationsUpdated(() =>
      setOperationsVersion((version) => version + 1),
    );
    const catalogPromise = onCatalogUpdated((next) => setCatalog(next));
    return () => {
      eventPromise.then((unlisten) => unlisten());
      operationsPromise.then((unlisten) => unlisten());
      catalogPromise.then((unlisten) => unlisten());
    };
  }, [handleEvent]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    (async () => {
      try {
        const [loadedSettings, info, loadedCatalog, loadedPorts, loadedSession] =
          await Promise.all([
            call<AppSettings>("get_settings"),
            call<AppInfo>("get_app_info"),
            call<CatalogResult>("get_catalog"),
            call<PortInfo[]>("list_ports"),
            call<SessionState | null>("get_session_state"),
          ]);
        if (cancelled) return;
        setSettings(loadedSettings);
        setAppInfo(info);
        setCatalog(loadedCatalog);
        setPorts(loadedPorts);
        setSession(loadedSession);
      } catch (error) {
        if (!cancelled) showToast("error", errorText(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const refreshInfo = useCallback(async () => {
    try {
      const info = await call<AppInfo>("get_app_info");
      setAppInfo(info);
    } catch {
      // Non-critical.
    }
  }, []);

  const connect = useCallback(async () => {
    setBusy(true);
    try {
      const state = await call<SessionState>("connect", { settings });
      setSession(state);
      showToast("success", t("toast.connected"));
      try {
        const saved = await call<AppSettings>("get_settings");
        setSettings(saved);
      } catch {
        // Non-critical: keep the local form values.
      }
      try {
        await call<number>("run_command", { command: "hw version" });
      } catch {
        // The client may not be ready yet; the user can run it manually.
      }
      await refreshInfo();
      if (settings.auto_refresh_catalog) {
        try {
          const next = await call<CatalogResult>("refresh_catalog", {
            fullHelp: false,
          });
          setCatalog(next);
          showToast("success", t("toast.catalogLoaded"));
        } catch {
          // Catalog can be refreshed manually.
        }
      }
    } catch (error) {
      showToast("error", errorText(error));
    } finally {
      setBusy(false);
    }
  }, [refreshInfo, settings, showToast, t]);

  const disconnect = useCallback(async () => {
    setBusy(true);
    try {
      await call("disconnect");
      setSession(null);
      setInteractiveJobId(null);
      showToast("info", t("toast.disconnected"));
    } catch (error) {
      showToast("error", errorText(error));
    } finally {
      setBusy(false);
    }
  }, [showToast, t]);

  const stopSession = useCallback(async () => {
    setBusy(true);
    try {
      await call("kill_session", { reason: t("console.stopHint") });
      setSession(null);
      setInteractiveJobId(null);
      showToast("info", t("toast.disconnected"));
    } catch (error) {
      showToast("error", errorText(error));
    } finally {
      setBusy(false);
    }
  }, [showToast, t]);

  const runCommand = useCallback(
    async (command: string, interactive = false) => {
      const value = command.trim();
      if (!value) return;
      if (!session) {
        showToast("info", t("toast.noSession"));
        setPage("device");
        return;
      }
      if (isDangerousCommand(value)) {
        const confirmed = window.confirm(
          t("console.dangerConfirm").replace("{cmd}", value),
        );
        if (!confirmed) return;
      }
      try {
        if (interactive) {
          interactiveRequest.current = true;
          await call<number>("run_interactive", { command: value });
        } else {
          await call<number>("run_command", { command: value });
        }
      } catch (error) {
        interactiveRequest.current = false;
        showToast("error", errorText(error));
      }
    },
    [session, showToast, t],
  );

  const sendTerminalLine = useCallback(
    async (line: string) => {
      if (!session) {
        showToast("info", t("toast.noSession"));
        return;
      }
      const value = line.trim();
      if (!value) return;
      if (isDangerousCommand(value)) {
        const confirmed = window.confirm(
          t("console.dangerConfirm").replace("{cmd}", value),
        );
        if (!confirmed) return;
      }
      try {
        appendLine("command", `> ${line}`);
        await call("send_terminal_line", { line });
      } catch (error) {
        showToast("error", errorText(error));
      }
    },
    [appendLine, session, showToast, t],
  );

  const finishInteractive = useCallback(async () => {
    if (interactiveJobId == null) return;
    try {
      await call("finish_interactive", {
        id: interactiveJobId,
        success: true,
      });
      setInteractiveJobId(null);
    } catch (error) {
      showToast("error", errorText(error));
    }
  }, [interactiveJobId, showToast]);

  const refreshCatalog = useCallback(
    async (fullHelp = false) => {
      setBusy(true);
      try {
        const next = await call<CatalogResult>("refresh_catalog", {
          fullHelp,
        });
        setCatalog(next);
        showToast("success", t("toast.catalogLoaded"));
      } catch (error) {
        showToast("error", errorText(error));
      } finally {
        setBusy(false);
      }
    },
    [showToast, t],
  );

  const refreshPorts = useCallback(async () => {
    try {
      const next = await call<PortInfo[]>("list_ports");
      setPorts(next);
    } catch (error) {
      showToast("error", errorText(error));
    }
  }, [showToast]);

  const pickClientFile = useCallback(async () => {
    try {
      const path = await call<string | null>("pick_client_file");
      if (path) {
        setSettings((previous) => ({
          ...previous,
          client_path: path,
          use_mock: false,
        }));
      }
    } catch (error) {
      showToast("error", errorText(error));
    }
  }, [showToast]);

  const saveSettings = useCallback(
    async (next: AppSettings) => {
      try {
        const saved = await call<AppSettings>("save_settings", {
          settings: next,
        });
        setSettings(saved);
        showToast("success", t("settings.saved"));
        await refreshInfo();
      } catch (error) {
        showToast("error", errorText(error));
      }
    },
    [refreshInfo, showToast, t],
  );

  const openDataDir = useCallback(async () => {
    try {
      await call("open_data_dir");
    } catch (error) {
      showToast("error", errorText(error));
    }
  }, [showToast]);

  const clearOperations = useCallback(async () => {
    try {
      await call("clear_operations");
      setOperationsVersion((version) => version + 1);
      showToast("success", t("toast.operationCleared"));
    } catch (error) {
      showToast("error", errorText(error));
    }
  }, [showToast, t]);

  const insertCommand = useCallback((command: string) => {
    setConsoleDraft(command);
    setPage("console");
  }, []);

  const runFromCatalog = useCallback(
    (command: string) => {
      setPage("console");
      void runCommand(command);
    },
    [runCommand],
  );

  const pageMeta = pageKeys[page];

  useEffect(() => {
    if (
      !settings.expert_mode &&
      (page === "commands" || page === "operations")
    ) {
      setPage("device");
    }
  }, [page, settings.expert_mode]);

  return (
    <div className="app-shell">
      <Sidebar
        page={page}
        onNavigate={setPage}
        session={session}
        appInfo={appInfo}
        t={t}
        expert={settings.expert_mode}
      />

      <main className="main">
        <header className="topbar">
          <div className="topbar-title">
            <h1>{t(pageMeta.title)}</h1>
            <p>{t(pageMeta.subtitle)}</p>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn ghost icon-only"
              title={t("palette.open")}
              onClick={() => setPaletteOpen(true)}
            >
              <Search size={15} />
            </button>
            <button
              type="button"
              className="btn ghost mode-toggle"
              title={t("mode.switchHint")}
              onClick={() =>
                void saveSettings({
                  ...settings,
                  expert_mode: !settings.expert_mode,
                })
              }
            >
              <GraduationCap size={15} />
              <span className="mode-toggle-label">
                {settings.expert_mode ? t("mode.expert") : t("mode.beginner")}
              </span>
            </button>
            <span
              className={`status-pill ${
                session
                  ? session.status === "offline"
                    ? "warning"
                    : "online"
                  : "offline"
              }`}
              title={session?.message ?? t("status.disconnected")}
            >
              <span className="status-dot" />
              {session
                ? session.status === "offline"
                  ? t("status.offline")
                  : t("status.connected")
                : busy
                  ? t("status.connecting")
                  : t("status.disconnected")}
            </span>
            {session ? (
              <button
                className="btn ghost"
                onClick={() => void disconnect()}
                disabled={busy}
              >
                {busy ? <RefreshCw className="spin" size={15} /> : null}
                {t("device.disconnect")}
              </button>
            ) : (
              <button
                className="btn primary"
                onClick={() => void connect()}
                disabled={busy}
              >
                {busy ? <RefreshCw className="spin" size={15} /> : null}
                {t("device.connect")}
              </button>
            )}
          </div>
        </header>

        {browser && (
          <div className="browser-banner">
            <Info size={17} />
            <span>{t("app.browser")}</span>
          </div>
        )}

        <div className={`content ${page === "console" ? "content-console" : ""}`}>
          {page === "device" && (
            <DevicePage
              settings={settings}
              onSettingsChange={setSettings}
              session={session}
              ports={ports}
              appInfo={appInfo}
              lines={lines}
              t={t}
              busy={busy}
              onConnect={() => void connect()}
              onDisconnect={() => void disconnect()}
              onRefreshPorts={() => void refreshPorts()}
              onPickClient={() => void pickClientFile()}
              onRun={(command) => void runCommand(command)}
              onNavigate={setPage}
              onOpenRecovery={() => {
                setDictTab("recovery");
                setPage("dictionaries");
              }}
            />
          )}
          {page === "console" && (
            <ConsolePage
              lines={lines}
              jobs={jobs}
              session={session}
              t={t}
              draft={consoleDraft}
              setDraft={setConsoleDraft}
              onRun={(command, interactive) =>
                void runCommand(command, interactive)
              }
              onSendLine={(line) => void sendTerminalLine(line)}
              onFinishInteractive={() => void finishInteractive()}
              onStop={() => void stopSession()}
              onClear={() => setLines([])}
              onConnect={() => setPage("device")}
              onNavigate={setPage}
              interactiveJobId={interactiveJobId}
            />
          )}
          {page === "commands" && (
            <CommandsPage
              catalog={catalog}
              t={t}
              busy={busy}
              onRefresh={(fullHelp) => void refreshCatalog(fullHelp)}
              onRun={runFromCatalog}
              onInsert={insertCommand}
            />
          )}
          {page === "library" && (
            <LibraryPage
              appInfo={appInfo}
              t={t}
              onOpenDataDir={() => void openDataDir()}
              initialPath={pendingDump}
              onInitialOpened={() => setPendingDump(null)}
            />
          )}
          {page === "cards" && <CardsPage t={t} />}
          {page === "dictionaries" && (
            <DictionariesPage
              t={t}
              onOpenDataDir={() => void openDataDir()}
              session={session}
              onConnect={() => setPage("device")}
              onNavigate={setPage}
              initialTab={dictTab ?? undefined}
              onInitialTabConsumed={() => setDictTab(null)}
              expert={settings.expert_mode}
            />
          )}
          {page === "recipes" && <RecipesPage t={t} />}
          {page === "write" && (
            <WritePage
              t={t}
              session={session}
              jobs={jobs}
              expert={settings.expert_mode}
              onConnect={() => void connect()}
              onOpenLibrary={() => setPage("library")}
            />
          )}
          {page === "tools" && (
            <ToolsPage
              t={t}
              session={session}
              lines={lines}
              onRun={(command) => void runCommand(command)}
            />
          )}
          {page === "updates" && (
            <UpdatesPage
              t={t}
              lines={lines}
              session={session}
              onRun={(command) => void runCommand(command)}
            />
          )}
          {page === "operations" && (
            <OperationsPage
              t={t}
              version={operationsVersion}
              onClear={() => void clearOperations()}
              onRefresh={() => setOperationsVersion((version) => version + 1)}
            />
          )}
          {page === "settings" && (
            <SettingsPage
              settings={settings}
              appInfo={appInfo}
              t={t}
              onSave={(next) => void saveSettings(next)}
              onOpenDataDir={() => void openDataDir()}
              onPickClient={() => void pickClientFile()}
            />
          )}
        </div>
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={setPage}
        onRun={runFromCatalog}
        onOpenDump={(path) => {
          setPendingDump(path);
          setPage("library");
        }}
        catalog={catalog}
        t={t}
        expert={settings.expert_mode}
      />

      {showDisclaimer && (
        <div className="modal-backdrop">
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="disclaimer-title"
          >
            <h2 id="disclaimer-title">{t("disclaimer.title")}</h2>
            <p>{t("disclaimer.body")}</p>
            <button type="button" className="btn primary" onClick={acceptDisclaimer}>
              {t("disclaimer.accept")}
            </button>
          </div>
        </div>
      )}

      {toast && <Toast kind={toast.kind} message={toast.message} />}
    </div>
  );
}
