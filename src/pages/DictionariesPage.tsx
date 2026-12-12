import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Copy,
  Database,
  Download,
  FileText,
  FolderOpen,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { call } from "../api";
import KeysPage from "./KeysPage";
import type {
  DictionaryContent,
  DictionaryInfo,
  Page,
  RemoteDictionary,
  SessionState,
} from "../types";

type Props = {
  t: (key: string) => string;
  onOpenDataDir: () => void;
  session: SessionState | null;
  onConnect: () => void;
  onNavigate?: (page: Page) => void;
  initialTab?: "dictionaries" | "recovery";
  onInitialTabConsumed?: () => void;
  expert?: boolean;
};

type GitHubItem = {
  name: string;
  size: number;
  download_url: string | null;
  type: string;
};

const REMOTE_SOURCES = [
  {
    label: "Iceman / GitHub",
    url: "https://api.github.com/repos/RfidResearchGroup/proxmark3/contents/client/dictionaries?ref=master",
  },
  {
    label: "Iceman extras",
    url: "https://api.github.com/repos/RfidResearchGroup/proxmark3/contents/client/dictionaries/extras?ref=master",
  },
];

const MAX_VIEW_KEYS = 5000;

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchRemoteDictionaries(): Promise<RemoteDictionary[]> {
  const results = await Promise.allSettled(
    REMOTE_SOURCES.map(async (source) => {
      const text = await call<string>("fetch_text", { url: source.url });
      const items = JSON.parse(text) as GitHubItem[];
      return items
        .filter(
          (item) =>
            item.type === "file" &&
            item.name.toLowerCase().endsWith(".dic") &&
            item.download_url,
        )
        .map((item) => ({
          name: item.name,
          size: item.size,
          download_url: item.download_url as string,
          source: source.label,
        }));
    }),
  );

  const merged = results.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
  if (merged.length === 0) {
    throw new Error("GitHub API unavailable");
  }
  return merged.sort((a, b) => a.name.localeCompare(b.name));
}

export default function DictionariesPage({
  t,
  onOpenDataDir,
  session,
  onConnect,
  onNavigate,
  initialTab,
  onInitialTabConsumed,
  expert = false,
}: Props) {
  const [tab, setTab] = useState<"dictionaries" | "recovery">("dictionaries");
  useEffect(() => {
    if (!initialTab) return;
    setTab(initialTab);
    onInitialTabConsumed?.();
  }, [initialTab, onInitialTabConsumed]);
  useEffect(() => {
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }, [tab]);
  const [dictionaries, setDictionaries] = useState<DictionaryInfo[]>([]);
  const [remote, setRemote] = useState<RemoteDictionary[]>([]);
  const [viewer, setViewer] = useState<DictionaryContent | null>(null);
  const [viewerSearch, setViewerSearch] = useState("");
  const [remoteSearch, setRemoteSearch] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualText, setManualText] = useState("");
  const [url, setUrl] = useState("");
  const [urlName, setUrlName] = useState("");
  const [loading, setLoading] = useState(false);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [status, setStatus] = useState<{
    kind: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const totalKeys = useMemo(
    () => dictionaries.reduce((sum, item) => sum + item.key_count, 0),
    [dictionaries],
  );

  const filteredRemote = useMemo(() => {
    const query = remoteSearch.trim().toLowerCase();
    if (!query) return remote;
    return remote.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.source.toLowerCase().includes(query),
    );
  }, [remote, remoteSearch]);

  const filteredKeys = useMemo(() => {
    if (!viewer) return [];
    const query = viewerSearch.trim().toUpperCase();
    if (!query) return viewer.keys;
    return viewer.keys.filter((key) => key.includes(query));
  }, [viewer, viewerSearch]);

  const loadLocal = useCallback(async () => {
    setLoading(true);
    try {
      const list = await call<DictionaryInfo[]>("list_dictionaries");
      setDictionaries(list);
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRemote = useCallback(async () => {
    setRemoteLoading(true);
    setStatus(null);
    try {
      const list = await fetchRemoteDictionaries();
      setRemote(list);
    } catch (cause) {
      setStatus({
        kind: "error",
        text: `${t("dictionaries.remoteError")}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      });
    } finally {
      setRemoteLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadLocal();
    void loadRemote();
  }, [loadLocal, loadRemote]);

  const openViewer = useCallback(
    async (id: number) => {
      try {
        const content = await call<DictionaryContent>("read_dictionary", {
          id,
          limit: MAX_VIEW_KEYS,
        });
        setViewer(content);
        setViewerSearch("");
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [],
  );

  const saveText = useCallback(
    async (name: string, text: string, source: string, successText: string) => {
      const info = await call<DictionaryInfo>("add_dictionary_text", {
        name,
        text,
        source,
      });
      setDictionaries((previous) => [info, ...previous]);
      setStatus({ kind: "success", text: successText });
      await openViewer(info.id);
      return info;
    },
    [openViewer],
  );

  const addManual = useCallback(async () => {
    if (!manualText.trim()) {
      setStatus({ kind: "error", text: t("dictionaries.noKeys") });
      return;
    }
    setLoading(true);
    try {
      await saveText(
        manualName.trim() || t("dictionaries.manualSource"),
        manualText,
        "manual",
        t("dictionaries.added"),
      );
      setManualName("");
      setManualText("");
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setLoading(false);
    }
  }, [manualName, manualText, saveText, t]);

  const importFile = useCallback(async () => {
    try {
      const path = await call<string | null>("pick_dictionary_file");
      if (!path) return;
      setLoading(true);
      const info = await call<DictionaryInfo>("import_dictionary_file", {
        path,
        name: null,
      });
      setDictionaries((previous) => [info, ...previous]);
      setStatus({ kind: "success", text: t("dictionaries.imported") });
      await openViewer(info.id);
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setLoading(false);
    }
  }, [openViewer, t]);

  const downloadUrl = useCallback(
    async (downloadUrl: string, name: string, source: string) => {
      setDownloading(name);
      setStatus(null);
      try {
        const text = await call<string>("fetch_text", { url: downloadUrl });
        await saveText(name, text, source, t("dictionaries.downloaded"));
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        setDownloading(null);
      }
    },
    [saveText, t],
  );

  const downloadFromUrl = useCallback(async () => {
    if (!url.trim()) return;
    const name =
      urlName.trim() ||
      decodeURIComponent(url.split("/").pop() || "dictionary.dic");
    await downloadUrl(url.trim(), name, "URL");
    setUrl("");
    setUrlName("");
  }, [downloadUrl, url, urlName]);

  const removeDictionary = useCallback(
    async (info: DictionaryInfo) => {
      if (
        !window.confirm(
          t("dictionaries.confirmDelete").replace("{name}", info.name),
        )
      ) {
        return;
      }
      try {
        await call("delete_dictionary", { id: info.id });
        setDictionaries((previous) =>
          previous.filter((item) => item.id !== info.id),
        );
        if (viewer?.info.id === info.id) setViewer(null);
        setStatus({ kind: "success", text: t("dictionaries.deleted") });
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [t, viewer],
  );

  const copyPath = useCallback(
    async (info: DictionaryInfo) => {
      try {
        await navigator.clipboard.writeText(info.path);
        setStatus({ kind: "success", text: t("dictionaries.copied") });
      } catch {
        setStatus({ kind: "error", text: info.path });
      }
    },
    [t],
  );

  return (
    <div className="page dictionaries-page">
      <div className="tabs page-tabs">
        <button
          type="button"
          className={tab === "dictionaries" ? "active" : ""}
          onClick={() => setTab("dictionaries")}
        >
          <Database size={14} />
          {t("dictionaries.tab.dictionaries")}
        </button>
        <button
          type="button"
          className={tab === "recovery" ? "active" : ""}
          onClick={() => setTab("recovery")}
        >
          <ShieldAlert size={14} />
          {t("dictionaries.tab.recovery")}
        </button>
      </div>

      {tab === "recovery" ? (
        <KeysPage
          t={t}
          session={session}
          onConnect={onConnect}
          onNavigate={onNavigate}
          embedded
          expert={expert}
        />
      ) : (
        <>
          <div className="grid two">
        <section className="stat-card">
          <div className="stat-icon">
            <KeyRound size={22} />
          </div>
          <div>
            <span>{t("dictionaries.local")}</span>
            <strong>{dictionaries.length}</strong>
          </div>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void loadLocal()}
            disabled={loading}
          >
            <RefreshCw className={loading ? "spin" : ""} size={14} />
            {t("common.refresh")}
          </button>
        </section>
        <section className="stat-card">
          <div className="stat-icon">
            <Database size={22} />
          </div>
          <div>
            <span>{t("dictionaries.totalKeys")}</span>
            <strong>{totalKeys.toLocaleString()}</strong>
          </div>
          <button type="button" className="btn ghost small" onClick={onOpenDataDir}>
            <FolderOpen size={14} />
            {t("common.openFolder")}
          </button>
        </section>
      </div>

      {status && (
        <div className={`callout ${status.kind === "error" ? "warning" : "success"}`}>
          {status.text}
        </div>
      )}

      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("dictionaries.local")}</h3>
            <p className="muted">{t("dictionaries.subtitle")}</p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn primary small"
              onClick={() => void importFile()}
              disabled={loading}
            >
              <Upload size={14} />
              {t("dictionaries.importFile")}
            </button>
          </div>
        </div>

        {dictionaries.length === 0 ? (
          <div className="empty-state">
            <FileText size={36} />
            <p>{t("dictionaries.empty")}</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("dictionaries.name")}</th>
                  <th>{t("dictionaries.source")}</th>
                  <th>{t("dictionaries.keys")}</th>
                  <th>{t("dictionaries.created")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {dictionaries.map((info) => (
                  <tr key={info.id}>
                    <td>
                      <div className="file-cell">
                        <KeyRound size={15} />
                        <div>
                          <strong>{info.name}</strong>
                          <span>DIC</span>
                        </div>
                      </div>
                    </td>
                    <td className="muted">{info.source}</td>
                    <td className="mono">{info.key_count.toLocaleString()}</td>
                    <td className="muted">
                      {info.created_at
                        ? new Date(info.created_at).toLocaleString()
                        : "—"}
                    </td>
                    <td className="right">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => void openViewer(info.id)}
                        >
                          {t("dictionaries.open")}
                        </button>
                        <button
                          type="button"
                          className="btn ghost small icon-only"
                          title={t("dictionaries.copyPath")}
                          onClick={() => void copyPath(info)}
                        >
                          <Copy size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn ghost small danger icon-only"
                          title={t("dictionaries.delete")}
                          onClick={() => void removeDictionary(info)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("dictionaries.addManual")}</h3>
              <p className="muted">{t("dictionaries.importHint")}</p>
            </div>
            <Plus size={20} className="muted-icon" />
          </div>
          <label className="field">
            <span>{t("dictionaries.name")}</span>
            <input
              value={manualName}
              placeholder={t("dictionaries.namePlaceholder")}
              onChange={(event) => setManualName(event.target.value)}
            />
          </label>
          <label className="field">
            <span>{t("dictionaries.keysText")}</span>
            <textarea
              value={manualText}
              rows={7}
              placeholder={t("dictionaries.keysPlaceholder")}
              onChange={(event) => setManualText(event.target.value)}
            />
          </label>
          <div className="actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void addManual()}
              disabled={loading}
            >
              <Plus size={15} />
              {t("dictionaries.add")}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => void importFile()}
              disabled={loading}
            >
              <Upload size={15} />
              {t("dictionaries.importFile")}
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("dictionaries.fromUrl")}</h3>
              <p className="muted">{t("dictionaries.urlHint")}</p>
            </div>
            <Globe size={20} className="muted-icon" />
          </div>
          <label className="field">
            <span>{t("dictionaries.url")}</span>
            <input
              value={url}
              placeholder="https://raw.githubusercontent.com/..."
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <label className="field">
            <span>{t("dictionaries.name")}</span>
            <input
              value={urlName}
              placeholder={t("dictionaries.namePlaceholder")}
              onChange={(event) => setUrlName(event.target.value)}
            />
          </label>
          <div className="actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void downloadFromUrl()}
              disabled={!url.trim() || downloading !== null}
            >
              <Download size={15} />
              {t("dictionaries.download")}
            </button>
          </div>
          <p className="hint">{t("dictionaries.importHint")}</p>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("dictionaries.remote")}</h3>
            <p className="muted">{t("dictionaries.remoteHint")}</p>
          </div>
          <div className="actions">
            <label className="search-field compact-search">
              <Search size={14} />
              <input
                value={remoteSearch}
                placeholder={t("common.search")}
                onChange={(event) => setRemoteSearch(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void loadRemote()}
              disabled={remoteLoading}
            >
              <RefreshCw className={remoteLoading ? "spin" : ""} size={14} />
              {t("dictionaries.refreshRemote")}
            </button>
          </div>
        </div>

        {remote.length === 0 || filteredRemote.length === 0 ? (
          <div className="empty-state compact">
            <Globe size={28} />
            <p>
              {remoteLoading
                ? t("dictionaries.loading")
                : t("dictionaries.remoteEmpty")}
            </p>
          </div>
        ) : (
          <div className="remote-list">
            {filteredRemote.map((item) => (
              <div className="remote-row" key={item.download_url}>
                <FileText size={15} />
                <div className="remote-info">
                  <strong>{item.name}</strong>
                  <span>{item.source}</span>
                </div>
                <span className="muted mono">{formatSize(item.size)}</span>
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={downloading !== null}
                  onClick={() =>
                    void downloadUrl(item.download_url, item.name, item.source)
                  }
                >
                  {downloading === item.name ? (
                    <RefreshCw className="spin" size={13} />
                  ) : (
                    <Download size={13} />
                  )}
                  {t("dictionaries.download")}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {viewer && (
        <section className="card dict-viewer">
          <div className="card-head">
            <div>
              <h3>
                <KeyRound size={17} /> {viewer.info.name}
              </h3>
              <p className="muted">
                {t("dictionaries.shownKeys")
                  .replace("{shown}", viewer.keys.length.toLocaleString())
                  .replace("{total}", viewer.total.toLocaleString())}
                {" · "}
                {viewer.info.path}
              </p>
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void copyPath(viewer.info)}
              >
                <Copy size={14} />
                {t("dictionaries.copyPath")}
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setViewer(null)}
              >
                <X size={14} />
                {t("common.close")}
              </button>
            </div>
          </div>
          <label className="search-field dict-key-search">
            <Search size={15} />
            <input
              value={viewerSearch}
              placeholder={t("dictionaries.searchKeys")}
              onChange={(event) => setViewerSearch(event.target.value)}
            />
          </label>
          {filteredKeys.length === 0 ? (
            <p className="muted">{t("dictionaries.noKeys")}</p>
          ) : (
            <div className="key-grid">
              {filteredKeys.map((key) => (
                <code key={key}>{key}</code>
              ))}
            </div>
          )}
        </section>
      )}
        </>
      )}
    </div>
  );
}
