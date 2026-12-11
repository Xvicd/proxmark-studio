import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
  ListFilter,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Terminal,
  Wifi,
  WifiOff,
} from "lucide-react";

import { buildCommand, parseCommandHelp } from "../lib/commandOptions";
import { isDangerousCommand } from "../lib/safety";
import { call } from "../api";
import type { CatalogResult, CommandNode, DictionaryInfo } from "../types";

type Props = {
  catalog: CatalogResult | null;
  t: (key: string) => string;
  busy: boolean;
  onRefresh: (fullHelp: boolean) => void;
  onRun: (command: string) => void;
  onInsert: (command: string) => void;
};

export default function CommandsPage({
  catalog,
  t,
  busy,
  onRefresh,
  onRun,
  onInsert,
}: Props) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [offlineOnly, setOfflineOnly] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [extra, setExtra] = useState("");
  const [dictionaries, setDictionaries] = useState<DictionaryInfo[]>([]);
  const [dictionaryChoice, setDictionaryChoice] = useState("");
  const [dictionaryError, setDictionaryError] = useState<string | null>(null);

  const leaves = useMemo(
    () => (catalog?.commands ?? []).filter((node) => !node.is_group),
    [catalog],
  );
  const categories = useMemo(
    () =>
      Array.from(new Set(leaves.map((node) => node.category)))
        .filter(Boolean)
        .sort(),
    [leaves],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return leaves
      .filter((node) => {
        if (offlineOnly && !node.offline) return false;
        if (category && node.category !== category) return false;
        if (!query) return true;
        return (
          node.path.toLowerCase().includes(query) ||
          node.description.toLowerCase().includes(query)
        );
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [category, leaves, offlineOnly, search]);

  const selected: CommandNode | null =
    filtered.find((node) => node.path === selectedPath) ??
    leaves.find((node) => node.path === selectedPath) ??
    null;

  const parsed = useMemo(
    () => parseCommandHelp(selected?.help),
    [selected?.help],
  );
  const needsDictionary = Boolean(
    selected && /^hf (mf|mfu) (chk|fchk)\b/i.test(selected.path),
  );
  const dictionaryOption = useMemo(
    () =>
      parsed.options.find(
        (option) =>
          option.takesValue &&
          (option.kind === "file" ||
            /dict|dictionary|key.*file|file.*key/i.test(
              `${option.description} ${option.valueHint ?? ""}`,
            )),
      ) ?? null,
    [parsed.options],
  );
  const builtCommand = useMemo(
    () =>
      selected
        ? buildCommand(selected.path, parsed.options, values, extra)
        : "",
    [extra, parsed.options, selected, values],
  );
  const dangerous = selected
    ? isDangerousCommand(builtCommand || selected.path)
    : false;

  useEffect(() => {
    if (!needsDictionary) return;
    let cancelled = false;
    call<DictionaryInfo[]>("list_dictionaries")
      .then((items) => {
        if (!cancelled) setDictionaries(items);
      })
      .catch((error) => {
        if (!cancelled) {
          setDictionaryError(
            error instanceof Error ? error.message : String(error),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [needsDictionary]);

  const chooseDictionary = async (path: string) => {
    if (!dictionaryOption) return;
    setDictionaryChoice(path);
    setDictionaryError(null);
    if (!path) {
      setValue(dictionaryOption.id, "");
      return;
    }
    try {
      const short = await call<string>("short_path", { path });
      setValue(dictionaryOption.id, short);
    } catch (error) {
      setDictionaryError(
        error instanceof Error ? error.message : String(error),
      );
      setValue(dictionaryOption.id, path);
    }
  };

  useEffect(() => {
    setValues({});
    setExtra("");
    setDictionaryChoice("");
    setDictionaryError(null);
  }, [selectedPath]);

  const setValue = (id: string, value: string | boolean) =>
    setValues((previous) => ({ ...previous, [id]: value }));

  const sourceLabel =
    catalog?.source === "client"
      ? t("commands.client")
      : catalog?.source.startsWith("bundled")
        ? t("commands.bundled")
        : t("commands.builtin");

  return (
    <div className="page commands-page">
      <section className="card">
        <div className="card-head commands-head">
          <div>
            <h3>
              {leaves.length} {t("commands.count")}
            </h3>
            <p className="muted">
              {t("commands.source")}: {sourceLabel}
              {catalog?.generated_at
                ? ` · ${new Date(catalog.generated_at).toLocaleString()}`
                : ""}
            </p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => onRefresh(false)}
              disabled={busy}
            >
              <RefreshCw className={busy ? "spin" : ""} size={15} />
              {t("commands.refresh")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => onRefresh(true)}
              disabled={busy}
              title={t("commands.fullHelpHint")}
            >
              <BookOpen size={15} />
              {t("commands.refreshHelp")}
            </button>
          </div>
        </div>

        <div className="filter-bar">
          <label className="search-field">
            <Search size={16} />
            <input
              value={search}
              placeholder={t("commands.searchPlaceholder")}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className="select-field">
            <ListFilter size={15} />
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option value="">{t("commands.allCategories")}</option>
              {categories.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={offlineOnly}
              onChange={(event) => setOfflineOnly(event.target.checked)}
            />
            <span>{t("commands.offlineOnly")}</span>
          </label>
        </div>

        {busy && (
          <div className="loading-bar">
            <span className="spinner" />
            {t("commands.refreshing")}
          </div>
        )}

        <div className="commands-layout">
          <div className="command-list">
            {filtered.length === 0 ? (
              <div className="empty-state compact">
                <Search size={28} />
                <p>{t("commands.empty")}</p>
              </div>
            ) : (
              filtered.map((node) => {
                const nodeDangerous = isDangerousCommand(node.path);
                return (
                  <button
                    key={node.path}
                    type="button"
                    className={`command-row ${
                      selected?.path === node.path ? "selected" : ""
                    }`}
                    onClick={() => setSelectedPath(node.path)}
                  >
                    <ChevronRight size={14} className="row-chevron" />
                    <code>{node.path}</code>
                    <span className="row-description">
                      {node.description || t("common.none")}
                    </span>
                    {nodeDangerous && (
                      <span className="badge tiny danger">
                        <AlertTriangle size={11} />
                        {t("commands.danger")}
                      </span>
                    )}
                    <span
                      className={`badge tiny ${node.offline ? "success" : "warning"}`}
                    >
                      {node.offline ? (
                        <WifiOff size={11} />
                      ) : (
                        <Wifi size={11} />
                      )}
                      {node.offline
                        ? t("commands.offline")
                        : t("commands.online")}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <aside className="command-detail">
            {!selected ? (
              <div className="empty-state">
                <Terminal size={32} />
                <p>{t("commands.noSelection")}</p>
              </div>
            ) : (
              <>
                <div className="detail-head">
                  <div>
                    <span className="eyebrow">{selected.category}</span>
                    <h3>{selected.path}</h3>
                  </div>
                  <div className="detail-badges">
                    {dangerous && (
                      <span className="badge warning">
                        <AlertTriangle size={12} />
                        {t("commands.danger")}
                      </span>
                    )}
                    <span
                      className={`badge ${selected.offline ? "success" : "warning"}`}
                    >
                      {selected.offline ? (
                        <WifiOff size={12} />
                      ) : (
                        <Wifi size={12} />
                      )}
                      {selected.offline
                        ? t("commands.offline")
                        : t("commands.online")}
                    </span>
                  </div>
                </div>
                <p className="description">
                  {selected.description || t("common.none")}
                </p>

                <div className="command-builder">
                  <div className="builder-head">
                    <h4>{t("commands.parameters")}</h4>
                    {parsed.usage && <code>{parsed.usage}</code>}
                  </div>

                  {needsDictionary && dictionaryOption ? (
                    <label className="field">
                      <span>{t("commands.dictionary")}</span>
                      <select
                        value={dictionaryChoice}
                        onChange={(event) =>
                          void chooseDictionary(event.target.value)
                        }
                      >
                        <option value="">{t("commands.noDictionary")}</option>
                        {dictionaries.map((item) => (
                          <option key={item.id} value={item.path}>
                            {item.name} · {item.key_count}
                          </option>
                        ))}
                      </select>
                      <small>{t("commands.dictionaryHint")}</small>
                      {dictionaryError ? (
                        <small className="muted">{dictionaryError}</small>
                      ) : null}
                    </label>
                  ) : null}

                  {parsed.options.length === 0 ? (
                    <p className="hint">{t("commands.noOptions")}</p>
                  ) : (
                    <div className="option-list">
                      {parsed.options.map((option) => (
                        <div
                          className={`option-row ${option.takesValue ? "" : "flag"}`}
                          key={option.id}
                        >
                          {option.takesValue ? (
                            <>
                              <code className="option-flag">
                                {option.flag}
                                {option.valueHint
                                  ? ` ${option.valueHint}`
                                  : ""}
                              </code>
                              <input
                                type={
                                  option.kind === "number" ? "number" : "text"
                                }
                                value={
                                  typeof values[option.id] === "string"
                                    ? (values[option.id] as string)
                                    : ""
                                }
                                placeholder={option.valueHint ?? ""}
                                onChange={(event) =>
                                  setValue(option.id, event.target.value)
                                }
                              />
                            </>
                          ) : (
                            <label className="check option-check">
                              <input
                                type="checkbox"
                                checked={values[option.id] === true}
                                onChange={(event) =>
                                  setValue(option.id, event.target.checked)
                                }
                              />
                              <code className="option-flag">
                                {option.flag}
                              </code>
                            </label>
                          )}
                          <span className="option-desc">
                            {option.description}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <label className="field builder-extra">
                    <span>{t("commands.extraArgs")}</span>
                    <input
                      value={extra}
                      placeholder={t("commands.extraArgsHint")}
                      onChange={(event) => setExtra(event.target.value)}
                    />
                  </label>

                  <div className="command-preview">
                    <span>{t("commands.preview")}</span>
                    <code>{builtCommand}</code>
                  </div>

                  <div className="actions builder-actions">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => onInsert(builtCommand)}
                    >
                      <Terminal size={15} />
                      {t("common.insert")}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => onRun(builtCommand)}
                    >
                      <Play size={15} />
                      {t("common.run")}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => {
                        setValues({});
                        setExtra("");
                      }}
                    >
                      <RotateCcw size={14} />
                      {t("commands.resetForm")}
                    </button>
                  </div>
                </div>

                <div className="detail-help">
                  <h4>{t("commands.help")}</h4>
                  {selected.help ? (
                    <pre>{selected.help}</pre>
                  ) : (
                    <p className="muted">{t("commands.noHelp")}</p>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      </section>
    </div>
  );
}
