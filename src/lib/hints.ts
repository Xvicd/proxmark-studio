import type { Page } from "../types";

export type HintTone = "info" | "warn" | "error";

export type Hint = {
  id: string;
  tone: HintTone;
  titleKey: string;
  bodyKey: string;
  command?: string;
  page?: Page;
};

type HintRule = {
  id: string;
  tone: HintTone;
  page: Page;
  test: (text: string) => boolean;
};

// CSI/OSC colour and cursor sequences emitted by some Proxmark3 clients.
const ANSI_PATTERN =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)|[@-_])/g;

function stripAnsi(line: string): string {
  return line.replace(ANSI_PATTERN, "").replace(/\r/g, "");
}

function hasAny(text: string, needles: readonly string[]): boolean {
  return needles.some((needle) => text.includes(needle));
}

function toHint(rule: HintRule): Hint {
  return {
    id: rule.id,
    tone: rule.tone,
    titleKey: `hints.${rule.id}.title`,
    bodyKey: `hints.${rule.id}.body`,
    page: rule.page,
  };
}

const RULES: readonly HintRule[] = [
  {
    id: "darkside",
    tone: "warn",
    page: "dictionaries",
    test: (text) =>
      text.includes("not vulnerable to darkside") ||
      (text.includes("darkside") && text.includes("not vulnerable")),
  },
  {
    id: "staticnested",
    tone: "warn",
    page: "dictionaries",
    test: (text) =>
      text.includes("normal nonce detected") ||
      (text.includes("staticnested") && text.includes("nonce")),
  },
  {
    id: "portBusy",
    tone: "error",
    page: "device",
    test: (text) =>
      hasAny(text, [
        "port is busy",
        "port busy",
        "access is denied",
        "could not open port",
        "failed to open port",
        "cannot open port",
      ]),
  },
  {
    id: "noTag",
    tone: "warn",
    page: "device",
    test: (text) =>
      hasAny(text, [
        "no tag found",
        "tag not found",
        "iso14443-a tag not found",
        "card not found",
        "no card found",
      ]),
  },
  {
    id: "auth",
    tone: "warn",
    page: "dictionaries",
    test: (text) =>
      hasAny(text, [
        "authentication failed",
        "auth failed",
        "wrong key",
        "unable to authenticate",
      ]),
  },
  {
    id: "offline",
    tone: "info",
    page: "device",
    test: (text) => text.includes("offline mode"),
  },
  {
    id: "timeout",
    tone: "error",
    page: "console",
    test: (text) => text.includes("timed out") || text.includes("timeout"),
  },
  {
    id: "firmware",
    tone: "warn",
    page: "updates",
    test: (text) =>
      text.includes("client and firmware") ||
      (text.includes("firmware") &&
        (text.includes("mismatch") || text.includes("version mismatch"))),
  },
  {
    id: "memory",
    tone: "error",
    page: "console",
    test: (text) =>
      hasAny(text, ["out of memory", "not enough memory"]),
  },
];

export function hintForLine(line: string): Hint | null {
  const text = stripAnsi(line).trim();
  if (!text) return null;

  const lower = text.toLowerCase();

  for (const rule of RULES) {
    if (rule.test(lower)) return toHint(rule);
  }

  if (
    text.startsWith("[-]") &&
    /error|fail|denied|cannot|unable|invalid|timeout|not found|no tag/i.test(text)
  ) {
    return {
      id: "generic",
      tone: "error",
      titleKey: "hints.generic.title",
      bodyKey: "hints.generic.body",
      page: "console",
    };
  }

  return null;
}

export function collectHints(lines: string[], limit = 5): Hint[] {
  const max = limit > 0 ? Math.floor(limit) : 0;
  if (max === 0) return [];

  const picked: Hint[] = [];
  const seen = new Set<string>();

  // Walk backwards so every id is represented by its newest line and the
  // result can be capped before reversing into chronological order.
  for (let index = lines.length - 1; index >= 0 && picked.length < max; index -= 1) {
    const hint = hintForLine(lines[index]);
    if (!hint || seen.has(hint.id)) continue;
    seen.add(hint.id);
    picked.push(hint);
  }

  return picked.reverse();
}
