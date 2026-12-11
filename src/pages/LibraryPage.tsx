import { useCallback, useEffect, useState } from "react";
import {
  Database,
  FileText,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";

import { call } from "../api";
import DumpViewer from "../components/DumpViewer";
import type { AppInfo, DumpContent, DumpFile } from "../types";

type Props = {
  appInfo: AppInfo | null;
  t: (key: string) => string;
  onOpenDataDir: () => void;
};

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export default function LibraryPage({ appInfo, t, onOpenDataDir }: Props) {
  const [dumps, setDumps] = useState<DumpFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<DumpContent | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await call<DumpFile[]>("list_dumps");
      setDumps(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openDump = useCallback(
    async (path: string) => {
      setError(null);
      try {
        const content = await call<DumpContent>("read_dump", { path });
        setViewer(content);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [],
  );

  const createDemo = useCallback(async () => {
    setCreating(true);
    setError(null);
    try {
      const content = await call<DumpContent>("create_demo_dump");
      setViewer(content);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  }, [load]);

  const removeDump = useCallback(
    async (dump: DumpFile) => {
      if (
        !window.confirm(
          t("library.confirmDelete").replace("{name}", dump.name),
        )
      ) {
        return;
      }
      setDeleting(dump.path);
      setError(null);
      try {
        await call("delete_dump", { path: dump.path });
        if (viewer?.path === dump.path) {
          setViewer(null);
        }
        await load();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setDeleting(null);
      }
    },
    [load, t, viewer?.path],
  );

  return (
    <div className="page library-page">
      <div className="grid two">
        <section className="stat-card">
          <div className="stat-icon">
            <Database size={22} />
          </div>
          <div>
            <span>{t("library.dumpsCount")}</span>
            <strong>{dumps.length}</strong>
          </div>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={loading ? "spin" : ""} size={14} />
            {t("library.scan")}
          </button>
        </section>
        <section className="stat-card">
          <div className="stat-icon">
            <HardDrive size={22} />
          </div>
          <div className="stat-path">
            <span>{t("library.dataDir")}</span>
            <strong title={appInfo?.data_dir}>{appInfo?.data_dir ?? "—"}</strong>
          </div>
          <button
            type="button"
            className="btn ghost small"
            onClick={onOpenDataDir}
          >
            <FolderOpen size={14} />
            {t("library.openFolder")}
          </button>
        </section>
      </div>

      {viewer && (
        <DumpViewer
          dump={viewer}
          t={t}
          onClose={() => setViewer(null)}
          compact
        />
      )}

      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("library.dumps")}</h3>
            <p className="muted">{t("library.emptyHint")}</p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn primary small"
              onClick={() => void createDemo()}
              disabled={creating}
            >
              {creating ? (
                <RefreshCw className="spin" size={14} />
              ) : (
                <Plus size={14} />
              )}
              {t("library.createDemo")}
            </button>
            <button
              type="button"
              className="btn ghost small"
              onClick={onOpenDataDir}
            >
              <FolderOpen size={15} />
              {t("library.openFolder")}
            </button>
          </div>
        </div>

        {error && <p className="callout warning">{error}</p>}

        {dumps.length === 0 ? (
          <div className="empty-state">
            <FileText size={36} />
            <p>{t("library.empty")}</p>
            <div className="actions">
              <button
                type="button"
                className="btn primary"
                onClick={() => void createDemo()}
                disabled={creating}
              >
                <Plus size={15} />
                {t("library.createDemo")}
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={onOpenDataDir}
              >
                <FolderOpen size={15} />
                {t("library.openFolder")}
              </button>
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("library.dumps")}</th>
                  <th>{t("common.size")}</th>
                  <th>{t("common.modified")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {dumps.map((dump) => (
                  <tr key={dump.path}>
                    <td>
                      <div className="file-cell">
                        <FileText size={15} />
                        <div>
                          <strong>{dump.name}</strong>
                          <span>{dump.extension.toUpperCase()}</span>
                        </div>
                      </div>
                    </td>
                    <td className="mono">{formatSize(dump.size)}</td>
                    <td className="muted">
                      {dump.modified
                        ? new Date(dump.modified).toLocaleString()
                        : "—"}
                    </td>
                    <td className="right">
                      <div className="actions">
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => void openDump(dump.path)}
                        >
                          {t("library.open")}
                        </button>
                        <button
                          type="button"
                          className="btn ghost small danger"
                          title={t("library.delete")}
                          disabled={deleting === dump.path}
                          onClick={() => void removeDump(dump)}
                        >
                          {deleting === dump.path ? (
                            <RefreshCw className="spin" size={14} />
                          ) : (
                            <Trash2 size={14} />
                          )}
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
    </div>
  );
}
