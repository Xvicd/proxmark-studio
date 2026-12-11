export type OptionKind = "flag" | "text" | "number" | "hex" | "file";

export type CommandOption = {
  id: string;
  flag: string;
  short?: string;
  long?: string;
  takesValue: boolean;
  valueHint?: string;
  kind: OptionKind;
  description: string;
};

export type ParsedCommandHelp = {
  usage: string;
  options: CommandOption[];
};

function classifyKind(valueHint: string, description: string): OptionKind {
  const hint = `${valueHint} ${description}`.toLowerCase();
  if (/file|filename|path|dump|dict|image|script/.test(hint)) return "file";
  if (/hex|key|uid|data|bytes|nonce|mac|crc|aid|atqa|sak/.test(hint)) return "hex";
  if (/<n>|<num>|<dec>|blk|block|sector|page|count|ms|timeout|size|number/.test(hint)) {
    return "number";
  }
  return "text";
}

function parseOptionLine(raw: string): CommandOption | null {
  const line = raw.trim();
  if (!line.startsWith("-")) return null;
  if (/^-\s*(help|h)\b/i.test(line)) return null;

  const descMatch = line.match(/^(.+?)\s{2,}(.+)$/);
  const left = (descMatch ? descMatch[1] : line).trim();
  const description = descMatch ? descMatch[2].trim() : "";
  if (!left || left.startsWith("---")) return null;

  const tokens = left
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);

  let short: string | undefined;
  let long: string | undefined;
  let valueHint: string | undefined;

  for (const token of tokens) {
    const match = token.match(
      /^(--?[A-Za-z0-9][\w-]*)(?:\s*[= ]\s*(<[^>]+>|[A-Za-z0-9_<>-]+))?$/,
    );
    if (!match) continue;
    const flag = match[1];
    if (match[2]) valueHint = match[2];
    if (flag.startsWith("--")) long = flag;
    else short = flag;
  }

  if (!short && !long) return null;
  const flag = long ?? short!;
  if (flag === "--help" || flag === "-h") return null;
  const takesValue = Boolean(valueHint);

  return {
    id: flag,
    flag,
    short,
    long,
    takesValue,
    valueHint,
    kind: takesValue ? classifyKind(valueHint ?? "", description) : "flag",
    description,
  };
}

export function parseCommandHelp(help?: string | null): ParsedCommandHelp {
  if (!help) return { usage: "", options: [] };

  const lines = help.split(/\r?\n/);
  let usage = "";
  let usageIndex = lines.findIndex((line) => /^\s*usage:/i.test(line));
  if (usageIndex >= 0) {
    const rest = lines[usageIndex].replace(/^\s*usage:\s*/i, "").trim();
    if (rest) {
      usage = rest;
    } else {
      const parts: string[] = [];
      for (let i = usageIndex + 1; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line) {
          if (parts.length > 0) break;
          continue;
        }
        if (/^\w[\w-]*(?:\s+\w[\w-]*)*\s*(\[|$)/.test(line) || line.startsWith("-")) {
          parts.push(line);
        } else {
          break;
        }
      }
      usage = parts.join(" ");
    }
  }

  const options: CommandOption[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const option = parseOptionLine(line);
    if (!option || seen.has(option.id)) continue;
    seen.add(option.id);
    options.push(option);
    if (options.length >= 60) break;
  }

  return { usage, options };
}

export function buildCommand(
  path: string,
  options: CommandOption[],
  values: Record<string, string | boolean>,
  extra: string,
): string {
  const parts = [path];
  for (const option of options) {
    const value = values[option.id];
    if (option.takesValue) {
      if (typeof value === "string" && value.trim()) {
        parts.push(option.flag, value.trim());
      }
    } else if (value === true) {
      parts.push(option.flag);
    }
  }
  const suffix = extra.trim();
  if (suffix) parts.push(suffix);
  return parts.join(" ");
}
