import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Search } from "lucide-react";

import { call, isTauri } from "../api";
import { searchItems, type PaletteItem } from "../lib/paletteSearch";
import type {
  Card,
  CatalogResult,
  DictionaryInfo,
  DumpFile,
  Page,
  Recipe,
} from "../types";
import "./CommandPalette.css";

type Props = {
  open: boolean;
  onClose: () => void;
  onNavigate: (page: Page) => void;
  onRun: (command: string) => void;
  onOpenDump?: (path: string) => void;
  catalog: CatalogResult | null;
  t: (key: string) => string;
  expert?: boolean;
};

const PAGES: Page[] = [
  "device",
  "console",
  "commands",
  "library",
  "cards",
  "dictionaries",
  "recipes",
  "write",
  "tools",
  "updates",
  "operations",
  "settings",
];

const MAX_RESULTS = 30;

type GroupedResults = Array<{
  label: string;
  entries: Array<{ item: PaletteItem; index: number }>;
}>;

export default function CommandPalette({
  open,
  onClose,
  onNavigate,
  onRun,
  onOpenDump,
  catalog,
  t,
  expert = false,
}: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [dumps, setDumps] = useState<DumpFile[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [dictionaries, setDictionaries] = useState<DictionaryInfo[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const items = useMemo<PaletteItem[]>(() => {
    const pages = expert
      ? PAGES
      : PAGES.filter(
          (page) => page !== "commands" && page !== "operations",
        );
    const pageItems: PaletteItem[] = pages.map((page) => ({
      id: `page:${page}`,
      group: t("palette.group.pages"),
      label: t(`nav.${page}`),
      keywords: page,
      page,
    }));

    const commandItems: PaletteItem[] = expert
      ? (catalog?.commands ?? [])
          .filter((command) => !command.is_group)
          .map((command) => ({
            id: `command:${command.path}`,
            group: t("palette.group.commands"),
            label: command.path,
            detail: command.description || undefined,
            keywords: [command.name, command.category].filter(Boolean).join(" "),
            command: command.path,
          }))
      : [];

    const dumpItems: PaletteItem[] = dumps.map((dump) => ({
      id: `dump:${dump.path}`,
      group: t("palette.group.dumps"),
      label: dump.name,
      detail: dump.path,
      keywords: dump.extension,
      path: dump.path,
    }));

    const cardItems: PaletteItem[] = cards.map((card) => ({
      id: `card:${card.id}`,
      group: t("palette.group.cards"),
      label: card.name,
      detail: card.uid || card.kind,
      keywords: [card.notes, card.dump_path].filter(Boolean).join(" "),
      page: "cards",
    }));

    const dictionaryItems: PaletteItem[] = dictionaries.map((dictionary) => ({
      id: `dictionary:${dictionary.id}`,
      group: t("palette.group.dictionaries"),
      label: dictionary.name,
      detail: `${dictionary.key_count} keys`,
      keywords: [dictionary.source, dictionary.path].join(" "),
      page: "dictionaries",
    }));

    const recipeItems: PaletteItem[] = recipes.map((recipe) => ({
      id: `recipe:${recipe.id}`,
      group: t("palette.group.recipes"),
      label: recipe.name,
      detail: recipe.description,
      keywords: recipe.category,
      page: "recipes",
    }));

    return [
      ...pageItems,
      ...commandItems,
      ...dumpItems,
      ...cardItems,
      ...dictionaryItems,
      ...recipeItems,
    ];
  }, [cards, catalog, dictionaries, dumps, expert, recipes, t]);

  const results = useMemo(
    () => searchItems(items, query, MAX_RESULTS),
    [items, query],
  );

  const groups = useMemo<GroupedResults>(() => {
    const order: string[] = [];
    const byGroup = new Map<
      string,
      Array<{ item: PaletteItem; index: number }>
    >();

    results.forEach((item, index) => {
      let entries = byGroup.get(item.group);
      if (!entries) {
        entries = [];
        byGroup.set(item.group, entries);
        order.push(item.group);
      }
      entries.push({ item, index });
    });

    return order.map((label) => ({
      label,
      entries: byGroup.get(label) ?? [],
    }));
  }, [results]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!isTauri()) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const load = <T,>(command: string, apply: (value: T) => void) =>
      call<T>(command)
        .then((value) => {
          if (!cancelled) apply(value);
        })
        .catch(() => undefined);

    const requests = [
      load<DumpFile[]>("list_dumps", setDumps),
      load<Card[]>("list_cards", setCards),
      load<DictionaryInfo[]>("list_dictionaries", setDictionaries),
      load<Recipe[]>("list_recipes", setRecipes),
    ];

    void Promise.all(requests).then(() => {
      if (!cancelled) setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    setSelected((current) => {
      if (results.length === 0) return 0;
      return Math.min(current, results.length - 1);
    });
  }, [results]);

  useEffect(() => {
    if (!open) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${selected}"]`,
    );
    row?.scrollIntoView({ block: "nearest" });
  }, [open, results, selected]);

  const activate = useCallback(
    (item: PaletteItem) => {
      onClose();
      if (item.command) {
        onRun(item.command);
        return;
      }
      if (item.path) {
        if (onOpenDump) onOpenDump(item.path);
        else onNavigate("library");
        return;
      }
      if (item.page) onNavigate(item.page);
    },
    [onClose, onNavigate, onOpenDump, onRun],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (results.length === 0) return;
        setSelected((current) => (current + 1) % results.length);
        return;
      case "ArrowUp":
        event.preventDefault();
        if (results.length === 0) return;
        setSelected(
          (current) => (current - 1 + results.length) % results.length,
        );
        return;
      case "Enter": {
        event.preventDefault();
        const item = results[selected];
        if (item) activate(item);
        return;
      }
      case "Escape":
        event.preventDefault();
        onClose();
        return;
      default:
        return;
    }
  };

  if (!open) return null;

  return (
    <div
      className="command-palette-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="command-palette-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.placeholder")}
        onKeyDown={handleKeyDown}
      >
        <div className="command-palette-search">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            className="command-palette-input"
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
            }}
            placeholder={t("palette.placeholder")}
            autoComplete="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-controls="command-palette-results"
            aria-activedescendant={
              results[selected]
                ? `command-palette-result-${selected}`
                : undefined
            }
          />
        </div>

        <div
          ref={listRef}
          id="command-palette-results"
          className="command-palette-list"
          role="listbox"
          aria-label={t("palette.placeholder")}
        >
          {results.length === 0 ? (
            <div className="command-palette-empty">
              {loading ? t("common.loading") : t("palette.empty")}
            </div>
          ) : (
            groups.map((group) => (
              <div
                key={group.label}
                className="command-palette-group"
                role="group"
                aria-label={group.label}
              >
                <div className="command-palette-group-title">
                  {group.label}
                </div>
                {group.entries.map(({ item, index }) => (
                  <button
                    key={item.id}
                    id={`command-palette-result-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === selected}
                    className={`command-palette-item ${
                      index === selected ? "selected" : ""
                    }`}
                    data-palette-index={index}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => activate(item)}
                  >
                    <span className="command-palette-item-label">
                      {item.label}
                    </span>
                    {item.detail ? (
                      <span className="command-palette-item-detail">
                        {item.detail}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>

        <div className="command-palette-footer">
          <span className="command-palette-hint">
            <kbd className="command-palette-kbd">↑</kbd>
            <kbd className="command-palette-kbd">↓</kbd>
            {t("palette.hint.move")}
          </span>
          <span className="command-palette-hint">
            <kbd className="command-palette-kbd">Enter</kbd>
            {t("palette.hint.open")}
          </span>
          <span className="command-palette-hint">
            <kbd className="command-palette-kbd">Esc</kbd>
            {t("palette.hint.close")}
          </span>
        </div>
      </div>
    </div>
  );
}
