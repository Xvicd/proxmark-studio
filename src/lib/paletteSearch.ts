import type { Page } from "../types";

export type PaletteItem = {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords?: string;
  command?: string;
  page?: Page;
  path?: string;
};

const WORD_BOUNDARY = /[\s\-_./:\\]/;

function scoreText(text: string, query: string): number {
  if (!text || !query) return 0;
  if (text === query) return 1000;
  if (text.startsWith(query)) return 900;

  const index = text.indexOf(query);
  if (index > 0) {
    return WORD_BOUNDARY.test(text.charAt(index - 1)) ? 800 : 700;
  }

  // Subsequence match: all query characters appear in order.
  let queryIndex = 0;
  let previous = -1;
  let gaps = 0;
  for (let i = 0; i < text.length && queryIndex < query.length; i += 1) {
    if (text.charAt(i) !== query.charAt(queryIndex)) continue;
    if (previous >= 0) gaps += i - previous - 1;
    previous = i;
    queryIndex += 1;
  }
  if (queryIndex !== query.length) return 0;
  return Math.max(1, 600 - Math.min(200, gaps));
}

export function scoreItem(item: PaletteItem, query: string): number {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return 1;

  const labelScore = scoreText(item.label.toLowerCase(), normalized);
  if (labelScore > 0) return labelScore;

  const secondary = [
    item.detail,
    item.keywords,
    item.command,
    item.path,
    item.group,
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();

  const secondaryScore = scoreText(secondary, normalized);
  return secondaryScore > 0 ? Math.max(1, secondaryScore - 400) : 0;
}

export function searchItems(
  items: PaletteItem[],
  query: string,
  limit = 20,
): PaletteItem[] {
  const boundedLimit = Math.max(0, Math.floor(limit));
  if (boundedLimit === 0) return [];

  const normalized = query.trim();
  if (!normalized) return items.slice(0, boundedLimit);

  const scored = items
    .map((item) => ({ item, score: scoreItem(item, normalized) }))
    .filter((entry) => entry.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || a.item.label.localeCompare(b.item.label),
    );

  const seen = new Set<string>();
  const results: PaletteItem[] = [];
  for (const entry of scored) {
    if (seen.has(entry.item.id)) continue;
    seen.add(entry.item.id);
    results.push(entry.item);
    if (results.length >= boundedLimit) break;
  }
  return results;
}
