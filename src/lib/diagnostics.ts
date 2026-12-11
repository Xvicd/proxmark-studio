import type {
  ConsoleLine,
  DiagnosticCard,
  DiagnosticRow,
  DiagnosticTone,
} from "../types";

type Block = {
  command: string;
  line: number;
  lines: string[];
};

const COMMANDS = ["hw tune", "hf search", "lf search"];

function commandKind(command: string): DiagnosticCard["kind"] | null {
  const lower = command.trim().toLowerCase();
  if (lower.startsWith("hw tune")) return "tune";
  if (lower.startsWith("hf search")) return "hf";
  if (lower.startsWith("lf search")) return "lf";
  return null;
}

function clean(line: string): string {
  return line
    .replace(/^\[[=+\-!#]\]\s*/, "")
    .replace(/^\[[|]\]\s*/, "")
    .replace(/\.{2,}/g, ": ")
    .trim();
}

function splitBlocks(lines: ConsoleLine[]): Block[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  lines.forEach((line, index) => {
    if (line.stream === "command") {
      const command = line.text.replace(/^>\s*/, "").trim();
      if (commandKind(command)) {
        current = { command, line: index, lines: [] };
        blocks.push(current);
      } else {
        current = null;
      }
      return;
    }
    if (current) {
      current.lines.push(line.text);
    }
  });
  return blocks;
}

function lastPerKind(blocks: Block[]): Block[] {
  const result = new Map<DiagnosticCard["kind"], Block>();
  for (const block of blocks) {
    const kind = commandKind(block.command);
    if (kind) result.set(kind, block);
  }
  return Array.from(result.values()).sort((a, b) => a.line - b.line);
}

function toneOf(status: boolean | null): DiagnosticTone {
  if (status === null) return "info";
  return status ? "ok" : "bad";
}

function isBadStatus(value: string): boolean {
  return /(not\s+ok|poor|bad|fail|error|low|no\s+antenna)/i.test(value);
}

function isGoodStatus(value: string): boolean {
  return /(\bok\b|good|optimal|normal|success)/i.test(value);
}

type Measurement = {
  rank: number;
  label: string;
  volts: number;
  freq: number;
  unit: "kHz" | "MHz";
};

function measurementLabel(freq: number, unit: "kHz" | "MHz", optimal: boolean): {
  rank: number;
  label: string;
} {
  if (unit === "MHz") {
    return { rank: 40, label: "HF 13.56 МГц" };
  }
  if (optimal) {
    return { rank: 30, label: "LF оптимум" };
  }
  if (Math.abs(freq - 125) < 3) {
    return { rank: 10, label: "LF 125 кГц" };
  }
  if (Math.abs(freq - 134) < 4) {
    return { rank: 20, label: "LF 134 кГц" };
  }
  return { rank: 25, label: `LF ${freq.toFixed(2)} кГц` };
}

function parseTune(block: Block): DiagnosticCard {
  const rows = new Map<string, Measurement>();
  const tags: string[] = [];
  const notes: string[] = [];
  let lf: boolean | null = null;
  let hf: boolean | null = null;

  for (const raw of block.lines) {
    const text = clean(raw);
    if (!text) continue;

    if (/\bLF\b/i.test(text) && /(antenna|антенн)/i.test(text)) {
      if (isBadStatus(text)) lf = false;
      else if (isGoodStatus(text)) lf = true;
    }
    if (/\bHF\b/i.test(text) && /(antenna|антенн)/i.test(text)) {
      if (isBadStatus(text)) hf = false;
      else if (isGoodStatus(text)) hf = true;
    }

    const optimal = /optimal|optimum|оптиму/i.test(text);

    // Real Iceman: "LF antenna: 28.66 V @ 125.00 kHz".
    const at = text.match(
      /([\d.,]+)\s*V\s*@\s*([\d.,]+)\s*(k|M)Hz/i,
    );
    if (at) {
      const volts = Number.parseFloat(at[1].replace(",", "."));
      const freq = Number.parseFloat(at[2].replace(",", "."));
      const unit = at[3].toLowerCase() === "m" ? "MHz" : "kHz";
      const { rank, label } = measurementLabel(freq, unit, optimal);
      rows.set(label, { rank, label, volts, freq, unit });
      continue;
    }

    // Mock and some builds: "125.00 kHz: 29.36 V", "optimum: 121.21 kHz: 32.78 V".
    const colon = text.match(/^(.*?)[:]\s*([\d.,]+)\s*V\s*$/i);
    if (colon) {
      const freqMatch = colon[1].match(/([\d.,]+)\s*(k|M)Hz/i);
      if (freqMatch) {
        const volts = Number.parseFloat(colon[2].replace(",", "."));
        const freq = Number.parseFloat(freqMatch[1].replace(",", "."));
        const unit = freqMatch[2].toLowerCase() === "m" ? "MHz" : "kHz";
        const { rank, label } = measurementLabel(freq, unit, optimal);
        rows.set(label, { rank, label, volts, freq, unit });
        continue;
      }
    }

    if (optimal) {
      const volts = text.match(/([\d.,]+)\s*V/i);
      if (volts && !rows.has("LF оптимум")) {
        rows.set("LF оптимум", {
          rank: 30,
          label: "LF оптимум",
          volts: Number.parseFloat(volts[1].replace(",", ".")),
          freq: 0,
          unit: "kHz",
        });
        continue;
      }
    }

    if (/Q factor|bandwidth|peak|добротн/i.test(text)) {
      notes.push(text);
    }
  }

  const measurements = Array.from(rows.values()).sort((a, b) => a.rank - b.rank);
  const result: DiagnosticRow[] = measurements.map((item) => ({
    label: item.label,
    value: `${item.volts.toFixed(2)} В`,
    tone: "info",
  }));

  if (lf !== null) {
    tags.push(lf ? "LF: OK" : "LF: проблема");
  }
  if (hf !== null) {
    tags.push(hf ? "HF: OK" : "HF: проблема");
  }

  const hasLf = measurements.some((item) => item.unit === "kHz");
  const hasHf = measurements.some((item) => item.unit === "MHz");
  let tone: DiagnosticTone = "info";
  if (lf === false || hf === false) tone = "bad";
  else if (lf === true || hf === true) tone = "ok";
  else if (hasLf && hasHf) tone = "ok";
  else if (hasLf || hasHf) tone = "warn";

  if (measurements.length === 0) {
    notes.unshift("Клиент не вернул параметры антенн. Проверьте подключение платы.");
  }

  return {
    id: `tune-${block.line}`,
    kind: "tune",
    title: "Антенны",
    command: block.command,
    tone,
    rows: result,
    tags,
    notes: notes.slice(0, 4),
  };
}

function parseSearch(block: Block, kind: "hf" | "lf"): DiagnosticCard {
  const rows: DiagnosticRow[] = [];
  const tags: string[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  let uid = "";
  let type = "";
  let prng = "";
  let found = false;
  let negative = false;

  const pushRow = (label: string, value: string, tone: DiagnosticTone = "info") => {
    if (!value || seen.has(label)) return;
    seen.add(label);
    rows.push({ label, value, tone });
  };

  const entries = block.lines
    .map((raw) => ({ raw, text: clean(raw) }))
    .filter((entry) => entry.text.length > 0);
  let inTypes = false;
  for (let index = 0; index < entries.length; index += 1) {
    const { raw, text } = entries[index];
    if (/possible types/i.test(text)) {
      inTypes = true;
      continue;
    }
    if (inTypes) {
      if (/^\[[=!#]\]/.test(raw) || /^(UID|ATQA|SAK|TYPE|PRNG)\b/i.test(text)) {
        inTypes = false;
      } else {
        const name = text.replace(/\s*\([^)]*\)\s*$/, "").trim();
        if (name.length > 2) tags.push(name);
        continue;
      }
    }
    if (/no (known|supported)?\s*tag|not found|couldn.?t identify|no tag/i.test(text)) {
      negative = true;
    }
    if (/found/i.test(text) && /tag|card|метк/i.test(text)) {
      found = true;
    }

    const idMatch = text.match(/UID\s*:?\s*([0-9A-Fa-f]{2}(?:[\s:.-][0-9A-Fa-f]{2}){2,})/);
    if (idMatch?.[1] && !uid) {
      uid = idMatch[1].replace(/[\s:.-]+/g, " ").trim().toUpperCase();
      pushRow("UID", uid, "ok");
      found = true;
    }

    const em = text.match(/EM\s*410x?\s*(?:ID|UID)?\s*:?\s*((?:[0-9A-Fa-f]{2}[\s:.-]*){5})/i);
    if (em?.[1] && !uid) {
      const hex = em[1].replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
      uid = hex.match(/.{1,2}/g)?.join(" ") ?? hex;
      pushRow("UID", uid, "ok");
      found = true;
    }

    const atqa = text.match(/ATQA\s*:?\s*([0-9A-Fa-f ]{4,})/i);
    if (atqa?.[1]) pushRow("ATQA", atqa[1].trim().toUpperCase());

    const sak = text.match(/SAK\s*:?\s*([0-9A-Fa-f]{2}(?:\s*\[\d+\])?)/i);
    if (sak?.[1]) pushRow("SAK", sak[1].trim().toUpperCase());

    const prngMatch = text.match(/PRNG\s*:?\s*(.+)/i);
    if (prngMatch?.[1]) prng = prngMatch[1].trim();
    if (/prng detection/i.test(text)) prng = text.replace(/^.*?detection\s*:?\s*/i, "");

    const typeMatch = text.match(/(?:TYPE|Chipset|Chip)\s*:?\s*(.+)/i);
    if (typeMatch?.[1] && !type) {
      type = typeMatch[1].trim();
    }
    const chip = text.match(/\b(EM\s?4100|EM\s?410x|NTAG\d*|T5577|HID[^,(]*|Indala)\b/i);
    if (chip?.[1]) {
      tags.push(chip[1].replace(/\s+/g, " ").trim());
    }
    if (/Valid .* tag/i.test(text)) {
      found = true;
    }
    if (/MIFARE|NTAG|Ultralight|EM ?4100|T5577|HID|Indala|ISO14443|ISO15693|ICLASS|LEGIC/i.test(text)) {
      found = true;
    }
    if (/\b(weak|strong|static|hard)\b/i.test(text) && /prng/i.test(text)) {
      tags.push(`PRNG: ${prng || text}`);
    }
    if (/Found .*tag/i.test(text)) notes.push(text);
  }

  if (type) pushRow("Тип", type, found ? "ok" : "info");
  if (prng) pushRow("PRNG", prng, /weak/i.test(prng) ? "warn" : "info");

  const uniqueTags = Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean)));
  for (const tag of uniqueTags.slice(0, 4)) {
    if (!rows.some((row) => row.value === tag)) {
      rows.push({ label: kind === "hf" ? "Вариант" : "Метка", value: tag, tone: "ok" });
    }
  }

  let tone: DiagnosticTone = "info";
  if (negative && !found) tone = "bad";
  else if (found) tone = "ok";
  else if (uid) tone = "warn";

  if (!found && !negative) {
    notes.push("Метка не определена. Приложите карту к антенне и повторите поиск.");
  }

  return {
    id: `${kind}-${block.line}`,
    kind,
    title: kind === "hf" ? "HF поиск" : "LF поиск",
    command: block.command,
    tone,
    rows,
    tags: uniqueTags.slice(0, 4),
    notes: notes.slice(0, 3),
  };
}

export function parseDiagnostics(lines: ConsoleLine[]): DiagnosticCard[] {
  const blocks = lastPerKind(splitBlocks(lines));
  return blocks.map((block) => {
    const kind = commandKind(block.command);
    if (kind === "tune") return parseTune(block);
    return parseSearch(block, kind === "lf" ? "lf" : "hf");
  });
}
