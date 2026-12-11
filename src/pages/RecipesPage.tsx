import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  ChefHat,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Play,
  Plus,
  Save,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { call } from "../api";
import { parseKeyMatrix, keyMatrixReport } from "../lib/keyMatrix";
import { isDangerousCommand } from "../lib/safety";
import type {
  DictionaryInfo,
  Pm3Event,
  Recipe,
  RecipeBody,
  RecipeEvent,
  RecipeParam,
  RecipeStep,
} from "../types";

type Props = {
  t: (key: string) => string;
};

const STORAGE_LEGACY_KEY = "pm3workbench.recipes";

type RunStep = {
  status: string;
  label: string;
  command: string;
  message: string;
};

type RunState = {
  id: number | null;
  status: string;
  completed: number;
  total: number;
  message: string;
  steps: Record<number, RunStep>;
  startedAt: number;
  elapsedMs?: number;
};

type EditorState = {
  id?: string;
  name: string;
  category: string;
  description: string;
  commands: string;
};

function loadLegacyRecipes(): Recipe[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_LEGACY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Recipe[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (recipe) =>
        recipe &&
        typeof recipe.id === "string" &&
        recipe.body &&
        Array.isArray(recipe.body.steps),
    );
  } catch {
    return [];
  }
}

function placeholders(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/\{([A-Za-z0-9_-]+)\}/g)) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

function formatDuration(ms?: number): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} мс`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} с`;
  return `${Math.floor(ms / 60_000)} мин ${Math.round((ms % 60_000) / 1000)} с`;
}

function statusText(status: string, t: (key: string) => string): string {
  switch (status) {
    case "running":
      return t("recipes.running");
    case "waiting":
      return t("recipes.waiting");
    case "success":
      return t("recipes.success");
    case "error":
    case "timeout":
    case "aborted":
      return t("recipes.error");
    case "warning":
      return t("recipes.warning");
    case "skipped":
      return t("recipes.skipped");
    case "cancelled":
      return t("recipes.cancelled");
    default:
      return status;
  }
}

function isDictionaryParam(param: RecipeParam): boolean {
  const text = `${param.name} ${param.label ?? ""} ${param.hint ?? ""}`.toLowerCase();
  return /dict|словар|keys/.test(text);
}

function isDangerousRecipe(recipe: Recipe): boolean {
  return recipe.body.steps.some(
    (step) => step.kind === "command" && isDangerousCommand(step.command),
  );
}

export default function RecipesPage({ t }: Props) {
  const [builtin, setBuiltin] = useState<Recipe[]>([]);
  const [custom, setCustom] = useState<Recipe[]>([]);
  const [dictionaries, setDictionaries] = useState<DictionaryInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const [running, setRunning] = useState(false);
  const [consoleLines, setConsoleLines] = useState<string[]>([]);
  const [showConsole, setShowConsole] = useState(true);
  const [showKeys, setShowKeys] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [status, setStatus] = useState<{
    kind: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const recipes = useMemo(() => [...builtin, ...custom], [builtin, custom]);
  const selected = useMemo(
    () => recipes.find((recipe) => recipe.id === selectedId) ?? null,
    [recipes, selectedId],
  );
  const keyMatrix = useMemo(() => parseKeyMatrix(consoleLines), [consoleLines]);
  const expectsKeys = useMemo(
    () =>
      selected?.body.steps.some(
        (step) =>
          step.kind === "command" &&
          /hf mf (chk|autopwn|info)/i.test(step.command),
      ) ?? false,
    [selected],
  );
  const missingSectors = useMemo(() => {
    let missing = 0;
    for (let sector = 0; sector <= keyMatrix.maxSector; sector += 1) {
      if (!keyMatrix.keysA[sector] || !keyMatrix.keysB[sector]) missing += 1;
    }
    return missing;
  }, [keyMatrix]);
  const consoleRef = useRef<HTMLPreElement | null>(null);
  const savedDumpPath = useMemo(() => {
    for (let index = consoleLines.length - 1; index >= 0; index -= 1) {
      const match = consoleLines[index].match(
        /Saved .*? to binary file `([^`]+\.bin)`/i,
      );
      if (match?.[1]) return match[1];
    }
    return null;
  }, [consoleLines]);

  useEffect(() => {
    if (consoleRef.current) {
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
    }
  }, [consoleLines, showConsole]);

  const reloadCustom = useCallback(async () => {
    const list = await call<Recipe[]>("list_recipes");
    setCustom(list);
    return list;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await call<Recipe[]>("list_builtin_recipes");
        if (cancelled) return;
        setBuiltin(list);

        let users: Recipe[] = [];
        try {
          users = await call<Recipe[]>("list_recipes");
          const legacy = loadLegacyRecipes();
          if (legacy.length > 0) {
            for (const [index, recipe] of legacy.entries()) {
              await call<Recipe>("save_recipe", {
                recipe: {
                  ...recipe,
                  id: `user:legacy-${index}`,
                  builtin: false,
                },
              });
            }
            users = await call<Recipe[]>("list_recipes");
            window.localStorage.removeItem(STORAGE_LEGACY_KEY);
          }
        } catch {
          // Keep built-ins usable even if the database is unavailable.
        }
        if (cancelled) return;
        setCustom(users);
        const first = list[0]?.id ?? users[0]?.id ?? null;
        if (!selectedId && first) {
          setSelectedId(first);
        }
      } catch (cause) {
        if (!cancelled) {
          setStatus({
            kind: "error",
            text: cause instanceof Error ? cause.message : String(cause),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setValues({});
    setRun(null);
    setConsoleLines([]);
  }, [selectedId]);

  useEffect(() => {
    (async () => {
      try {
        const list = await call<DictionaryInfo[]>("list_dictionaries");
        setDictionaries(list);
      } catch {
        // The dictionary page can still load them later.
      }
    })();
  }, []);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    (async () => {
      try {
        const handler = await listen<RecipeEvent>("pm3-recipe", (event) => {
          const payload = event.payload;
          if (payload.type === "step") {
            setRun((previous) => {
              const base: RunState = previous ?? {
                id: payload.run_id,
                status: "running",
                completed: 0,
                total: payload.total,
                message: "",
                steps: {},
                startedAt: Date.now(),
              };
              return {
                ...base,
                id: payload.run_id,
                total: payload.total,
                status: payload.status === "waiting" ? "waiting" : base.status,
                steps: {
                  ...base.steps,
                  [payload.index]: {
                    status: payload.status,
                    label: payload.label ?? "",
                    command: payload.command ?? "",
                    message: payload.message ?? "",
                  },
                },
              };
            });
          } else {
            setRun((previous) => ({
              id: payload.run_id,
              status: payload.status,
              completed: payload.completed,
              total: payload.total,
              message: payload.message,
              steps: previous?.steps ?? {},
              startedAt: previous?.startedAt ?? Date.now(),
              elapsedMs: Date.now() - (previous?.startedAt ?? Date.now()),
            }));
            setRunning(false);
            setStatus({
              kind:
                payload.status === "success"
                  ? "success"
                  : payload.status === "warning" || payload.status === "cancelled"
                    ? "info"
                    : "error",
              text: payload.message,
            });
          }
        });
        if (disposed) {
          handler();
        } else {
          unlisten = handler;
        }
      } catch {
        // Browser preview: no Tauri event bridge.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    (async () => {
      try {
        const handler = await listen<Pm3Event>("pm3-event", (event) => {
          const payload = event.payload;
          if (payload.type !== "output") return;
          if (payload.stream === "echo") return;
          if (payload.line.includes("__PROXMARK_STUDIO_DONE_")) return;
            setConsoleLines((previous) => {
              const next = [...previous, payload.line];
              return next.length > 5000 ? next.slice(-5000) : next;
            });
        });
        if (disposed) {
          handler();
        } else {
          unlisten = handler;
        }
      } catch {
        // Browser preview: no Tauri event bridge.
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const runRecipe = useCallback(async () => {
    if (!selected) return;
    if (
      isDangerousRecipe(selected) &&
      !window.confirm(
        t("recipes.dangerConfirm").replace("{name}", selected.name),
      )
    ) {
      return;
    }
    setRunning(true);
    setStatus({ kind: "info", text: t("recipes.runStarted") });
    setConsoleLines([]);
    setShowConsole(true);
    setShowKeys(false);
    setRun({
      id: null,
      status: "running",
      completed: 0,
      total: selected.body.steps.length,
      message: "",
      steps: {},
      startedAt: Date.now(),
    });
    const payloadValues: Record<string, string> = {};
    for (const param of selected.body.params) {
      payloadValues[param.name] = values[param.name] ?? param.default ?? "";
    }
    try {
      const id = await call<number>("run_recipe", {
        body: selected.body,
        values: payloadValues,
        name: selected.name,
      });
      setRun((previous) =>
        previous ? { ...previous, id } : { id, status: "running", completed: 0, total: selected.body.steps.length, message: "", steps: {}, startedAt: Date.now() },
      );
    } catch (cause) {
      setRunning(false);
      setRun(null);
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [selected, t, values]);

  const stopRecipe = useCallback(async () => {
    if (!run?.id) return;
    try {
      await call("cancel_recipe", { runId: run.id });
      setRunning(false);
      setStatus({ kind: "info", text: t("recipes.cancelled") });
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [run?.id, t]);

  const resumeRecipe = useCallback(async () => {
    if (!run?.id) return;
    try {
      await call("resume_recipe", { runId: run.id });
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [run?.id]);

  const copyReport = useCallback(async () => {
    const text = [
      `Рецепт: ${selected?.name ?? "—"}`,
      `Статус: ${run?.status ?? "—"}`,
      `Шаги: ${run?.completed ?? 0} / ${run?.total ?? 0}`,
      `Время: ${formatDuration(run?.elapsedMs)}`,
      keyMatrixReport(keyMatrix),
      savedDumpPath ? `Дамп: ${savedDumpPath}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setStatus({ kind: "success", text: t("recipes.reportCopied") });
    } catch {
      setStatus({ kind: "error", text: t("recipes.reportCopyFailed") });
    }
  }, [keyMatrix, run, savedDumpPath, selected?.name, t]);

  const startNewEditor = useCallback(() => {
    setEditor({
      name: "",
      category: "Мои",
      description: "",
      commands: "",
    });
  }, []);

  const copyToMine = useCallback(
    async (recipe: Recipe) => {
      try {
        const copy = await call<Recipe>("save_recipe", {
          recipe: {
            ...recipe,
            id: "",
            name: `${recipe.name} (копия)`,
            builtin: false,
            updated_at: "",
          },
        });
        setCustom((previous) => [copy, ...previous]);
        setSelectedId(copy.id);
        setStatus({ kind: "success", text: t("recipes.copy") });
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [t],
  );

  const startEditing = useCallback((recipe: Recipe) => {
    setEditor({
      id: recipe.id.startsWith("user:") ? recipe.id : undefined,
      name: recipe.name,
      category: recipe.category,
      description: recipe.description,
      commands: recipe.body.steps
        .filter((step): step is Extract<RecipeStep, { kind: "command" }> => step.kind === "command")
        .map((step) => step.command)
        .join("\n"),
    });
  }, []);

  const saveEditor = useCallback(async () => {
    if (!editor) return;
    const commands = editor.commands
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (commands.length === 0) {
      setStatus({ kind: "error", text: t("recipes.emptyEditor") });
      return;
    }
    const names = placeholders(editor.commands);
    const existingParams = new Map(
      (selected?.body.params ?? []).map((param) => [param.name, param]),
    );
    const params: RecipeParam[] = names.map((name) => {
      const existing = existingParams.get(name);
      return (
        existing ?? {
          name,
          label: name,
          default: "",
          required: true,
          hint: "",
        }
      );
    });
    const steps: RecipeStep[] = commands.map((command) => ({
      kind: "command",
      command,
      continue_on_error: false,
      label: "",
    }));
    const recipe: Recipe = {
      id: editor.id ?? "",
      name: editor.name.trim() || "Мой рецепт",
      category: editor.category.trim() || "Мои",
      description: editor.description.trim(),
      builtin: false,
      body: { params, steps },
      updated_at: "",
    };
    try {
      const saved = await call<Recipe>("save_recipe", { recipe });
      setCustom((previous) => {
        const exists = previous.some((item) => item.id === saved.id);
        return exists
          ? previous.map((item) => (item.id === saved.id ? saved : item))
          : [saved, ...previous];
      });
      setSelectedId(saved.id);
      setEditor(null);
      setStatus({ kind: "success", text: t("recipes.save") });
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [editor, selected, t]);

  const deleteRecipe = useCallback(
    async (recipe: Recipe) => {
      if (
        !window.confirm(
          t("recipes.confirmDelete").replace("{name}", recipe.name),
        )
      ) {
        return;
      }
      try {
        await call("delete_recipe", { id: recipe.id });
        const next = custom.filter((item) => item.id !== recipe.id);
        setCustom(next);
        if (selectedId === recipe.id) {
          setSelectedId(builtin[0]?.id ?? next[0]?.id ?? null);
        }
        setStatus({ kind: "success", text: t("recipes.delete") });
      } catch (cause) {
        setStatus({
          kind: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [builtin, custom, selectedId, t],
  );

  const exportRecipes = useCallback(async () => {
    setTransferring(true);
    try {
      const path = await call<string | null>("export_recipes");
      if (path) {
        setStatus({
          kind: "success",
          text: t("recipes.exported").replace("{path}", path),
        });
      }
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setTransferring(false);
    }
  }, [t]);

  const importRecipes = useCallback(async () => {
    setTransferring(true);
    try {
      const count = await call<number | null>("import_recipes");
      if (count) {
        const list = await reloadCustom();
        const last = list[0]?.id ?? null;
        if (last) setSelectedId(last);
        setStatus({
          kind: "success",
          text: t("recipes.imported").replace("{count}", String(count)),
        });
      }
    } catch (cause) {
      setStatus({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setTransferring(false);
    }
  }, [reloadCustom, t]);

  const currentRun = run;
  const isWaiting =
    currentRun?.status === "waiting" ||
    Object.values(currentRun?.steps ?? {}).some(
      (step) => step.status === "waiting",
    );
  const progress =
    currentRun && currentRun.total > 0
      ? Math.round((currentRun.completed / currentRun.total) * 100)
      : 0;

  return (
    <div className="page recipes-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h3>{t("recipes.count").replace("{count}", String(recipes.length))}</h3>
            <p className="muted">{t("recipes.subtitle")}</p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => void importRecipes()}
              disabled={running || transferring}
            >
              <Upload size={15} />
              {t("recipes.import")}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => void exportRecipes()}
              disabled={running || transferring || custom.length === 0}
            >
              <Download size={15} />
              {t("recipes.export")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={startNewEditor}
              disabled={running}
            >
              <Plus size={15} />
              {t("recipes.new")}
            </button>
          </div>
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

        <div className="recipes-layout">
          <div className="recipe-list">
            {recipes.length === 0 ? (
              <div className="empty-state compact">
                <ChefHat size={28} />
                <p>{t("recipes.noRecipes")}</p>
              </div>
            ) : (
              recipes.map((recipe) => (
                <button
                  key={recipe.id}
                  type="button"
                  className={`recipe-row ${
                    selectedId === recipe.id ? "selected" : ""
                  }`}
                  disabled={running}
                  onClick={() => {
                    setSelectedId(recipe.id);
                    setEditor(null);
                  }}
                >
                  <ChefHat size={16} />
                  <span className="recipe-row-main">
                    <strong>{recipe.name}</strong>
                    <small>
                      {recipe.category || t("recipes.custom")} ·{" "}
                      {recipe.body.steps.length} {t("recipes.steps")}
                    </small>
                  </span>
                  {isDangerousRecipe(recipe) && (
                    <span className="badge tiny danger">
                      {t("recipes.danger")}
                    </span>
                  )}
                  <span className={`badge tiny ${recipe.builtin ? "" : "success"}`}>
                    {recipe.builtin ? t("recipes.builtin") : t("recipes.custom")}
                  </span>
                </button>
              ))
            )}
          </div>

          <aside className="recipe-detail">
            {editor ? (
              <div className="recipe-editor">
                <div className="card-head">
                  <div>
                    <h3>{editor.id ? t("recipes.edit") : t("recipes.new")}</h3>
                    <p className="muted">{t("recipes.editorHint")}</p>
                  </div>
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => setEditor(null)}
                  >
                    <X size={14} />
                    {t("recipes.cancel")}
                  </button>
                </div>
                <label className="field">
                  <span>{t("recipes.name")}</span>
                  <input
                    value={editor.name}
                    onChange={(event) =>
                      setEditor({ ...editor, name: event.target.value })
                    }
                  />
                </label>
                <div className="field-row">
                  <label className="field grow">
                    <span>{t("recipes.category")}</span>
                    <input
                      value={editor.category}
                      onChange={(event) =>
                        setEditor({ ...editor, category: event.target.value })
                      }
                    />
                  </label>
                  <label className="field grow">
                    <span>{t("recipes.description")}</span>
                    <input
                      value={editor.description}
                      onChange={(event) =>
                        setEditor({ ...editor, description: event.target.value })
                      }
                    />
                  </label>
                </div>
                <label className="field">
                  <span>{t("recipes.commands")}</span>
                  <textarea
                    rows={9}
                    value={editor.commands}
                    placeholder={t("recipes.commandsPlaceholder")}
                    onChange={(event) =>
                      setEditor({ ...editor, commands: event.target.value })
                    }
                  />
                  <small>{t("recipes.commandsHint")}</small>
                </label>
                <div className="auto-params">
                  <span>{t("recipes.autoParams")}:</span>
                  {placeholders(editor.commands).length === 0 ? (
                    <em>{t("common.none")}</em>
                  ) : (
                    placeholders(editor.commands).map((name) => (
                      <code key={name}>{name}</code>
                    ))
                  )}
                </div>
                <div className="actions">
                  <button type="button" className="btn primary" onClick={saveEditor}>
                    <Save size={15} />
                    {t("recipes.save")}
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => setEditor(null)}
                  >
                    {t("recipes.cancel")}
                  </button>
                </div>
              </div>
            ) : !selected ? (
              <div className="empty-state">
                <ChefHat size={34} />
                <p>{t("recipes.noSelection")}</p>
              </div>
            ) : (
              <>
                <div className="detail-head">
                  <div>
                    <span className="eyebrow">{selected.category}</span>
                    <h3>{selected.name}</h3>
                  </div>
                  <div className="detail-badges">
                    {isDangerousRecipe(selected) && (
                      <span className="badge danger">{t("recipes.danger")}</span>
                    )}
                    <span className={`badge ${selected.builtin ? "" : "success"}`}>
                      {selected.builtin
                        ? t("recipes.builtin")
                        : t("recipes.custom")}
                    </span>
                  </div>
                </div>
                <p className="description">
                  {selected.description || t("common.none")}
                </p>

                <div className="actions">
                  {running ? (
                    <>
                      {isWaiting && (
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => void resumeRecipe()}
                        >
                          <Play size={15} />
                          {t("recipes.resume")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn ghost danger"
                        onClick={() => void stopRecipe()}
                        disabled={!currentRun?.id}
                      >
                        <Square size={14} />
                        {t("recipes.stop")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => void runRecipe()}
                    >
                      <Play size={15} />
                      {t("recipes.run")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => copyToMine(selected)}
                  >
                    <Copy size={14} />
                    {t("recipes.copy")}
                  </button>
                  {!selected.builtin && (
                    <>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => startEditing(selected)}
                      >
                        {t("recipes.edit")}
                      </button>
                      <button
                        type="button"
                        className="btn ghost danger"
                        onClick={() => deleteRecipe(selected)}
                      >
                        <Trash2 size={14} />
                        {t("recipes.delete")}
                      </button>
                    </>
                  )}
                </div>

                <div className="recipe-body">
                  <div className="recipe-params">
                    <h4>{t("recipes.params")}</h4>
                    {selected.body.params.length === 0 ? (
                      <p className="muted">{t("recipes.noParams")}</p>
                    ) : (
                      selected.body.params.map((param) => (
                        <label className="field" key={param.name}>
                          <span>
                            {param.label || param.name}
                            {param.required ? ` *` : ""}
                          </span>
                          <input
                            value={values[param.name] ?? param.default ?? ""}
                            placeholder={param.default ?? ""}
                            onChange={(event) =>
                              setValues((previous) => ({
                                ...previous,
                                [param.name]: event.target.value,
                              }))
                            }
                          />
                          {isDictionaryParam(param) &&
                            dictionaries.length > 0 && (
                              <select
                                value={values[param.name] ?? param.default ?? ""}
                                onChange={(event) =>
                                  setValues((previous) => ({
                                    ...previous,
                                    [param.name]: event.target.value,
                                  }))
                                }
                              >
                                <option value="">
                                  {t("recipes.pickDictionary")}
                                </option>
                                {dictionaries.map((dictionary) => (
                                  <option
                                    key={dictionary.id}
                                    value={dictionary.path}
                                  >
                                    {dictionary.name} · {dictionary.key_count}
                                  </option>
                                ))}
                              </select>
                            )}
                          {param.hint && <small>{param.hint}</small>}
                        </label>
                      ))
                    )}
                  </div>

                  <div className="recipe-steps">
                    <h4>{t("recipes.steps")}</h4>
                    <div className="recipe-step-list">
                      {selected.body.steps.map((step, index) => {
                        const state = currentRun?.steps[index];
                        return (
                          <div
                            className={`recipe-step ${
                              state ? `status-${state.status}` : ""
                            }`}
                            key={`${selected.id}-${index}`}
                          >
                            <span className="step-number">{index + 1}</span>
                            <div>
                              <strong>
                                {step.kind === "command"
                                  ? step.label || step.command
                                  : step.kind === "pause"
                                    ? `Пауза ${step.delay_ms} мс`
                                    : step.message}
                              </strong>
                              {step.kind === "command" && step.label && (
                                <code>{step.command}</code>
                              )}
                            </div>
                            {state && (
                              <span className={`step-status ${state.status}`}>
                                {statusText(state.status, t)}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {currentRun && (
                  <div className="recipe-run">
                    <div className="run-head">
                      <div>
                        <span>{t("recipes.progress")}</span>
                        <strong>
                          {currentRun.completed} / {currentRun.total}
                        </strong>
                      </div>
                      <span className={`status-chip ${currentRun.status}`}>
                        {statusText(currentRun.status, t)}
                      </span>
                    </div>
                    <div className="progress-track">
                      <span style={{ width: `${progress}%` }} />
                    </div>
                    {currentRun.message && (
                      <p className="muted">{currentRun.message}</p>
                    )}
                    {isWaiting && (
                      <p className="callout warning">{t("recipes.promptHint")}</p>
                    )}
                  </div>
                )}

                {currentRun &&
                  (currentRun.status !== "running" ||
                    keyMatrix.foundA + keyMatrix.foundB > 0 ||
                    savedDumpPath) && (
                    <div className="recipe-report">
                      <div className="report-head">
                        <div>
                          <span>{t("recipes.report")}</span>
                          <strong>{formatDuration(currentRun.elapsedMs)}</strong>
                        </div>
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => void copyReport()}
                        >
                          <Copy size={13} />
                          {t("recipes.copyReport")}
                        </button>
                      </div>
                      <div className="report-stats">
                        {expectsKeys && (
                          <span>
                            {t("recipes.reportKeys")
                              .replace("{a}", String(keyMatrix.foundA))
                              .replace("{b}", String(keyMatrix.foundB))}
                          </span>
                        )}
                        {expectsKeys && (
                          <span>
                            {t("recipes.reportMissing").replace(
                              "{count}",
                              String(missingSectors),
                            )}
                          </span>
                        )}
                      </div>
                      {savedDumpPath && (
                        <p className="muted small-path">
                          {t("recipes.reportDump").replace(
                            "{path}",
                            savedDumpPath,
                          )}
                        </p>
                      )}
                    </div>
                  )}

                {currentRun && keyMatrix.foundA + keyMatrix.foundB > 0 && (
                  <div className="key-matrix-panel">
                    <div className="matrix-head">
                      <h4>{t("recipes.keysMatrix")}</h4>
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => setShowKeys((value) => !value)}
                      >
                        {showKeys ? t("recipes.hideKeys") : t("recipes.showKeys")}
                      </button>
                    </div>
                    <div className="key-matrix-scroll">
                      <table className="key-matrix">
                        <thead>
                          <tr>
                            <th />
                            {Array.from(
                              { length: keyMatrix.maxSector + 1 },
                              (_, sector) => (
                                <th key={sector}>{sector}</th>
                              ),
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {(["A", "B"] as const).map((side) => (
                            <tr key={side}>
                              <th>{t(`recipes.key${side}`)}</th>
                              {Array.from(
                                { length: keyMatrix.maxSector + 1 },
                                (_, sector) => {
                                  const key =
                                    side === "A"
                                      ? keyMatrix.keysA[sector]
                                      : keyMatrix.keysB[sector];
                                  return (
                                    <td
                                      key={sector}
                                      className={key ? "found" : "missing"}
                                      title={key ?? t("recipes.keyNotFound")}
                                    >
                                      {showKeys && key
                                        ? key
                                        : key
                                          ? "✓"
                                          : "✗"}
                                    </td>
                                  );
                                },
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {currentRun && (
                  <div className="recipe-console">
                    <div className="console-head">
                      <div>
                        <Terminal size={14} />
                        <span>{t("recipes.console")}</span>
                      </div>
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => setShowConsole((value) => !value)}
                      >
                        {showConsole ? (
                          <ChevronUp size={14} />
                        ) : (
                          <ChevronDown size={14} />
                        )}
                        {showConsole
                          ? t("recipes.hideConsole")
                          : t("recipes.showConsole")}
                      </button>
                    </div>
                    {showConsole && (
                      <pre ref={consoleRef} className="run-console">
                        {consoleLines.length > 0
                          ? consoleLines.slice(-600).join("\n")
                          : t("recipes.consoleEmpty")}
                      </pre>
                    )}
                  </div>
                )}

                {!currentRun && (
                  <p className="hint">{t("recipes.startHint")}</p>
                )}
              </>
            )}
          </aside>
        </div>
      </section>
    </div>
  );
}
