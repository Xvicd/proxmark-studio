import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  CreditCard,
  Eye,
  FileText,
  KeyRound,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { call } from "../api";
import DumpViewer from "../components/DumpViewer";
import type {
  Card,
  DumpCardInfo,
  DumpComparison,
  DumpContent,
  DumpDiffBlock,
  DumpFile,
} from "../types";

type Props = {
  t: (key: string) => string;
};

type Tab = "compare" | "cards";

type Draft = {
  id: number;
  name: string;
  uid: string;
  kind: string;
  notes: string;
  dump_path: string;
};

const emptyDraft = (): Draft => ({
  id: 0,
  name: "",
  uid: "",
  kind: "",
  notes: "",
  dump_path: "",
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.[^.]+$/, "");
}

function HexDiff({
  value,
  changed,
}: {
  value: string;
  changed: number[];
}) {
  if (!value) return <span className="muted">—</span>;
  const tokens = value.split(" ");
  return (
    <code className="diff-hex">
      {tokens.map((token, index) => (
        <span
          key={`${token}-${index}`}
          className={changed.includes(index) ? "diff-changed" : ""}
        >
          {token}
        </span>
      ))}
    </code>
  );
}

function DiffRow({ row }: { row: DumpDiffBlock }) {
  return (
    <tr>
      <td>{row.block}</td>
      <td className="mono muted">
        0x{row.offset.toString(16).toUpperCase().padStart(4, "0")}
      </td>
      <td>
        <HexDiff value={row.before} changed={row.changed} />
      </td>
      <td>
        <HexDiff value={row.after} changed={row.changed} />
      </td>
    </tr>
  );
}

export default function CardsPage({ t }: Props) {
  const [tab, setTab] = useState<Tab>("compare");
  const [dumps, setDumps] = useState<DumpFile[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [query, setQuery] = useState("");
  const filteredCards = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return cards;
    return cards.filter(
      (card) =>
        card.name.toLowerCase().includes(needle) ||
        card.uid.toLowerCase().includes(needle) ||
        card.kind.toLowerCase().includes(needle),
    );
  }, [cards, query]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [comparison, setComparison] = useState<DumpComparison | null>(null);
  const [comparing, setComparing] = useState(false);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editing, setEditing] = useState(false);
  const [guessing, setGuessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewer, setViewer] = useState<DumpContent | null>(null);

  const dumpOptions = useMemo(
    () =>
      dumps.map((dump) => ({
        path: dump.path,
        label: `${dump.name} · ${formatSize(dump.size)}`,
      })),
    [dumps],
  );

  const selectedCard = useMemo(
    () => cards.find((card) => card.id === selectedId) ?? null,
    [cards, selectedId],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dumpList, cardList] = await Promise.all([
        call<DumpFile[]>("list_dumps"),
        call<Card[]>("list_cards"),
      ]);
      setDumps(dumpList);
      setCards(cardList);
      setLeft((previous) => previous || dumpList[0]?.path || "");
      setRight(
        (previous) =>
          previous || dumpList[1]?.path || dumpList[0]?.path || "",
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runCompare = useCallback(async () => {
    if (!left || !right) return;
    setComparing(true);
    setError(null);
    setStatus(null);
    try {
      const result = await call<DumpComparison>("compare_dumps", {
        left,
        right,
      });
      setComparison(result);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setComparing(false);
    }
  }, [left, right]);

  const swap = useCallback(() => {
    setLeft(right);
    setRight(left);
    setComparison(null);
  }, [left, right]);

  const createDemo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await call<DumpContent>("create_demo_dump");
      await loadAll();
      setStatus(t("cards.demoCreated"));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [loadAll, t]);

  const startNew = useCallback(() => {
    setEditing(true);
    setSelectedId(null);
    setDraft(emptyDraft());
    setStatus(null);
  }, []);

  const startEdit = useCallback((card: Card) => {
    setEditing(true);
    setSelectedId(card.id);
    setDraft({
      id: card.id,
      name: card.name,
      uid: card.uid,
      kind: card.kind,
      notes: card.notes,
      dump_path: card.dump_path ?? "",
    });
    setStatus(null);
  }, []);

  const stopEdit = useCallback(() => {
    setEditing(false);
    setDraft(emptyDraft());
    setSelectedId(null);
  }, []);

  const applyGuess = useCallback(async (path: string, current: Draft) => {
    if (!path) return;
    setGuessing(true);
    try {
      const info = await call<DumpCardInfo>("guess_dump", { path });
      setDraft((previous) => {
        if (previous !== current) return previous;
        return {
          ...previous,
          uid: info.uid || previous.uid,
          kind: info.kind || previous.kind,
          name: previous.name.trim() ? previous.name : fileStem(path),
        };
      });
    } catch {
      // A dump may be too short or not a MIFARE dump; fields stay editable.
    } finally {
      setGuessing(false);
    }
  }, []);

  const changeDump = useCallback(
    (path: string) => {
      const next = { ...draft, dump_path: path };
      setDraft(next);
      void applyGuess(path, next);
    },
    [applyGuess, draft],
  );

  const save = useCallback(async () => {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const saved = await call<Card>("save_card", {
        card: {
          id: draft.id,
          name: draft.name,
          uid: draft.uid,
          kind: draft.kind,
          notes: draft.notes,
          dump_path: draft.dump_path || null,
          created_at: "",
          updated_at: "",
        },
      });
      setCards((previous) => {
        const exists = previous.some((card) => card.id === saved.id);
        return exists
          ? previous.map((card) => (card.id === saved.id ? saved : card))
          : [saved, ...previous];
      });
      setSelectedId(saved.id);
      setEditing(false);
      setDraft(emptyDraft());
      setStatus(t("cards.saved"));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }, [draft, t]);

  const remove = useCallback(
    async (card: Card) => {
      if (!window.confirm(t("cards.confirmDelete").replace("{name}", card.name))) {
        return;
      }
      try {
        await call("delete_card", { id: card.id });
        setCards((previous) => previous.filter((item) => item.id !== card.id));
        if (selectedId === card.id) {
          setSelectedId(null);
          setEditing(false);
        }
        setStatus(t("cards.deleted"));
      } catch (cause) {
        setError(errorText(cause));
      }
    },
    [selectedId, t],
  );

  const openDump = useCallback(async (path: string) => {
    setError(null);
    try {
      const content = await call<DumpContent>("read_dump", { path });
      setViewer(content);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, []);

  const keysToDictionary = useCallback(
    async (path: string) => {
      setError(null);
      setStatus(null);
      try {
        const dictionary = await call<{ key_count: number }>("save_dump_keys", {
          path,
        });
        setStatus(
          t("cards.keysSaved").replace("{count}", String(dictionary.key_count)),
        );
      } catch (cause) {
        setError(errorText(cause));
      }
    },
    [t],
  );

  return (
    <div className="page cards-page">
      <div className="tabs">
        <button
          type="button"
          className={tab === "compare" ? "active" : ""}
          onClick={() => setTab("compare")}
        >
          <ArrowLeftRight size={14} />
          {t("cards.compareTab")}
        </button>
        <button
          type="button"
          className={tab === "cards" ? "active" : ""}
          onClick={() => setTab("cards")}
        >
          <CreditCard size={14} />
          {t("cards.cardsTab")}
        </button>
      </div>

      {error && <div className="callout warning">{error}</div>}
      {status && <div className="callout success">{status}</div>}

      {tab === "compare" && (
        <>
          <section className="card">
            <div className="card-head">
              <div>
                <h3>{t("cards.compareTitle")}</h3>
                <p className="muted">{t("cards.compareHint")}</p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void loadAll()}
                disabled={loading}
              >
                <RefreshCw className={loading ? "spin" : ""} size={14} />
                {t("cards.refresh")}
              </button>
            </div>

            {dumps.length === 0 ? (
              <div className="empty-state compact">
                <FileText size={28} />
                <p>{t("cards.noDumps")}</p>
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => void createDemo()}
                  disabled={loading}
                >
                  <Plus size={14} />
                  {t("cards.createDemo")}
                </button>
              </div>
            ) : (
              <>
                <div className="compare-pickers">
                  <label className="field grow">
                    <span>{t("cards.dumpA")}</span>
                    <select
                      value={left}
                      onChange={(event) => {
                        setLeft(event.target.value);
                        setComparison(null);
                      }}
                    >
                      {dumpOptions.map((dump) => (
                        <option key={dump.path} value={dump.path}>
                          {dump.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn ghost compare-swap"
                    onClick={swap}
                    title={t("cards.swap")}
                  >
                    <ArrowLeftRight size={15} />
                  </button>
                  <label className="field grow">
                    <span>{t("cards.dumpB")}</span>
                    <select
                      value={right}
                      onChange={(event) => {
                        setRight(event.target.value);
                        setComparison(null);
                      }}
                    >
                      {dumpOptions.map((dump) => (
                        <option key={dump.path} value={dump.path}>
                          {dump.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void runCompare()}
                    disabled={comparing || !left || !right}
                  >
                    {comparing ? (
                      <RefreshCw className="spin" size={15} />
                    ) : (
                      <ArrowLeftRight size={15} />
                    )}
                    {t("cards.compare")}
                  </button>
                </div>

                {!comparison && (
                  <p className="hint">{t("cards.compareStart")}</p>
                )}

                {comparison && (
                  <>
                    <div className="compare-summary">
                      <div>
                        <span>{t("cards.blocks")}</span>
                        <strong>{comparison.total_blocks}</strong>
                      </div>
                      <div className={comparison.changed_blocks > 0 ? "warn" : "ok"}>
                        <span>{t("cards.changedBlocks")}</span>
                        <strong>{comparison.changed_blocks}</strong>
                      </div>
                      <div className={comparison.changed_bytes > 0 ? "warn" : "ok"}>
                        <span>{t("cards.changedBytes")}</span>
                        <strong>{comparison.changed_bytes}</strong>
                      </div>
                      <div>
                        <span>{t("cards.sizes")}</span>
                        <strong>
                          {formatSize(comparison.left.size)} /{" "}
                          {formatSize(comparison.right.size)}
                        </strong>
                      </div>
                    </div>

                    {comparison.identical ? (
                      <div className="callout success">{t("cards.identical")}</div>
                    ) : (
                      <>
                        {(comparison.only_left_blocks > 0 ||
                          comparison.only_right_blocks > 0) && (
                          <p className="hint">
                            {t("cards.sizeDiff")
                              .replace(
                                "{left}",
                                String(comparison.only_left_blocks),
                              )
                              .replace(
                                "{right}",
                                String(comparison.only_right_blocks),
                              )}
                          </p>
                        )}
                        <div className="table-wrap diff-wrap">
                          <table className="diff-table">
                            <thead>
                              <tr>
                                <th>{t("cards.block")}</th>
                                <th>{t("cards.offset")}</th>
                                <th>{t("cards.before")}</th>
                                <th>{t("cards.after")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {comparison.blocks.map((row) => (
                                <DiffRow key={row.block} row={row} />
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {comparison.truncated && (
                          <p className="hint">{t("cards.truncated")}</p>
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </>
      )}

      {tab === "cards" && (
        <section className="card">
          <div className="card-head">
            <div>
              <h3>{t("cards.listTitle")}</h3>
              <p className="muted">{t("cards.listHint")}</p>
            </div>
            <div className="actions">
              <label className="search-field">
                <Search size={14} />
                <input
                  value={query}
                  placeholder={t("cards.searchPlaceholder")}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void loadAll()}
                disabled={loading}
              >
                <RefreshCw className={loading ? "spin" : ""} size={14} />
                {t("cards.refresh")}
              </button>
              <button type="button" className="btn primary small" onClick={startNew}>
                <Plus size={14} />
                {t("cards.new")}
              </button>
            </div>
          </div>

          <div className="cards-layout">
            <div className="card-list">
              {cards.length === 0 ? (
                <div className="empty-state compact">
                  <CreditCard size={28} />
                  <p>{t("cards.noCards")}</p>
                </div>
              ) : filteredCards.length === 0 ? (
                <p className="muted">{t("cards.noMatches")}</p>
              ) : (
                filteredCards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className={`saved-card ${selectedId === card.id ? "selected" : ""}`}
                    onClick={() => startEdit(card)}
                  >
                    <CreditCard size={16} />
                    <span>
                      <strong>{card.name}</strong>
                      <small>
                        {card.uid} · {card.kind}
                      </small>
                    </span>
                  </button>
                ))
              )}
            </div>

            <div className="card-detail">
              {editing ? (
                <div className="card-form">
                  <label className="field">
                    <span>{t("cards.name")}</span>
                    <input
                      value={draft.name}
                      onChange={(event) =>
                        setDraft({ ...draft, name: event.target.value })
                      }
                      placeholder={t("cards.namePlaceholder")}
                    />
                  </label>
                  <label className="field">
                    <span>{t("cards.dump")}</span>
                    <select
                      value={draft.dump_path}
                      onChange={(event) => changeDump(event.target.value)}
                    >
                      <option value="">{t("cards.noDump")}</option>
                      {dumpOptions.map((dump) => (
                        <option key={dump.path} value={dump.path}>
                          {dump.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {guessing && (
                    <small className="muted">{t("cards.guessing")}</small>
                  )}
                  <div className="field-row">
                    <label className="field grow">
                      <span>UID</span>
                      <input
                        value={draft.uid}
                        onChange={(event) =>
                          setDraft({ ...draft, uid: event.target.value })
                        }
                      />
                    </label>
                    <label className="field grow">
                      <span>{t("cards.type")}</span>
                      <input
                        value={draft.kind}
                        onChange={(event) =>
                          setDraft({ ...draft, kind: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <label className="field">
                    <span>{t("cards.notes")}</span>
                    <textarea
                      rows={4}
                      value={draft.notes}
                      onChange={(event) =>
                        setDraft({ ...draft, notes: event.target.value })
                      }
                      placeholder={t("cards.notesPlaceholder")}
                    />
                  </label>
                  <div className="actions">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => void save()}
                      disabled={saving}
                    >
                      <Save size={15} />
                      {t("cards.save")}
                    </button>
                    <button type="button" className="btn ghost" onClick={stopEdit}>
                      <X size={15} />
                      {t("cards.cancel")}
                    </button>
                  </div>
                </div>
              ) : selectedCard ? (
                <div className="card-preview">
                  <div className="detail-head">
                    <div>
                      <span className="eyebrow">{selectedCard.kind}</span>
                      <h3>{selectedCard.name}</h3>
                    </div>
                    <CreditCard size={22} className="muted-icon" />
                  </div>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>UID</span>
                      <strong>{selectedCard.uid}</strong>
                    </div>
                    <div className="info-item">
                      <span>{t("cards.type")}</span>
                      <strong>{selectedCard.kind}</strong>
                    </div>
                  </div>
                  {selectedCard.notes && (
                    <p className="description">{selectedCard.notes}</p>
                  )}
                  {selectedCard.dump_path && (
                    <p className="muted small-path">{selectedCard.dump_path}</p>
                  )}
                  <div className="actions">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => startEdit(selectedCard)}
                    >
                      <Save size={14} />
                      {t("cards.edit")}
                    </button>
                    {selectedCard.dump_path && (
                      <>
                        <button
                          type="button"
                          className="btn ghost"
                          onClick={() => void openDump(selectedCard.dump_path!)}
                        >
                          <Eye size={14} />
                          {t("cards.openDump")}
                        </button>
                        <button
                          type="button"
                          className="btn ghost"
                          onClick={() =>
                            void keysToDictionary(selectedCard.dump_path!)
                          }
                        >
                          <KeyRound size={14} />
                          {t("cards.keysToDictionary")}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn ghost danger"
                      onClick={() => void remove(selectedCard)}
                    >
                      <Trash2 size={14} />
                      {t("cards.delete")}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="empty-state">
                  <CreditCard size={34} />
                  <p>{t("cards.selectHint")}</p>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {viewer && (
        <DumpViewer dump={viewer} t={t} onClose={() => setViewer(null)} />
      )}
    </div>
  );
}
