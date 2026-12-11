import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";

import { call } from "../api";
import type { Operation } from "../types";

type Props = {
  t: (key: string) => string;
  version: number;
  onClear: () => void;
  onRefresh: () => void;
};

function statusKey(status: string): string {
  switch (status) {
    case "success":
      return "operations.success";
    case "error":
      return "operations.error";
    case "timeout":
      return "operations.timeout";
    case "warning":
      return "operations.warning";
    case "cancelled":
      return "operations.cancelled";
    case "interrupted":
      return "operations.interrupted";
    default:
      return "operations.running";
  }
}

function StatusIcon({ status }: { status: string }) {
  if (status === "success") return <CheckCircle2 size={14} />;
  if (status === "error") return <XCircle size={14} />;
  if (status === "timeout" || status === "interrupted" || status === "warning")
    return <AlertTriangle size={14} />;
  if (status === "cancelled") return <XCircle size={14} />;
  return <span className="spinner small" />;
}

function formatDuration(ms?: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export default function OperationsPage({
  t,
  version,
  onClear,
  onRefresh,
}: Props) {
  const [operations, setOperations] = useState<Operation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await call<Operation[]>("list_operations", { limit: 200 });
      setOperations(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, version]);

  return (
    <div className="page operations-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h3>{operations.length}</h3>
            <p className="muted">{t("operations.subtitle")}</p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                onRefresh();
                void load();
              }}
              disabled={loading}
            >
              <RefreshCw className={loading ? "spin" : ""} size={15} />
              {t("operations.refresh")}
            </button>
            <button
              type="button"
              className="btn ghost danger"
              onClick={onClear}
              disabled={operations.length === 0}
            >
              <Trash2 size={15} />
              {t("operations.clear")}
            </button>
          </div>
        </div>

        {error && <p className="callout warning">{error}</p>}

        {operations.length === 0 ? (
          <div className="empty-state">
            <History size={36} />
            <p>{t("operations.empty")}</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("operations.command")}</th>
                  <th>{t("operations.status")}</th>
                  <th>{t("operations.started")}</th>
                  <th>{t("operations.duration")}</th>
                </tr>
              </thead>
              <tbody>
                {operations.map((operation) => (
                  <tr key={operation.id}>
                    <td>
                      <code className="command-cell">{operation.command}</code>
                      {operation.kind === "recipe" && (
                        <span className="badge tiny">{t("operations.recipe")}</span>
                      )}
                      {(operation.error || operation.result) && (
                        <span className="row-sub" title={operation.error ?? ""}>
                          {operation.error ?? operation.result}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`status-chip ${operation.status}`}>
                        <StatusIcon status={operation.status} />
                        {t(statusKey(operation.status))}
                      </span>
                    </td>
                    <td className="muted">
                      {operation.started_at
                        ? new Date(operation.started_at).toLocaleString()
                        : "—"}
                    </td>
                    <td className="muted">
                      <Clock size={13} />
                      {formatDuration(operation.duration_ms)}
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
