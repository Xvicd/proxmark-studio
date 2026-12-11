export type KeyMatrix = {
  maxSector: number;
  keysA: Record<number, string>;
  keysB: Record<number, string>;
  foundA: number;
  foundB: number;
};

const EMPTY: KeyMatrix = {
  maxSector: 15,
  keysA: {},
  keysB: {},
  foundA: 0,
  foundB: 0,
};

function addKey(
  matrix: KeyMatrix,
  sector: number,
  side: "A" | "B",
  key: string,
) {
  if (!/^[0-9A-Fa-f]{6,32}$/.test(key)) return;
  if (sector > 39) return;
  const normalized = key.toUpperCase();
  matrix.maxSector = Math.min(39, Math.max(matrix.maxSector, sector));
  if (side === "A") {
    matrix.keysA[sector] = normalized;
  } else {
    matrix.keysB[sector] = normalized;
  }
}

export function parseKeyMatrix(lines: string[]): KeyMatrix {
  const matrix: KeyMatrix = {
    ...EMPTY,
    keysA: {},
    keysB: {},
  };

  for (const raw of lines) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, "").trim();

    // Table rows: `[+]  000 | 003 | FFFFFFFFFFFF | 1 | FFFFFFFFFFFF | 1`
    const row = line.match(
      /(\d{1,3})\s*\|\s*\d{1,3}\s*\|\s*([0-9A-Fa-f]{6,32}|-+)\s*\|\s*([01?])\s*\|\s*([0-9A-Fa-f]{6,32}|-+)\s*\|\s*([01?])/,
    );
    if (row) {
      const sector = Number(row[1]);
      if (row[3] === "1") addKey(matrix, sector, "A", row[2]);
      if (row[5] === "1") addKey(matrix, sector, "B", row[4]);
      continue;
    }

    // Autopwn progress: `Key sec 032 key B = 0000F0459AEF`
    const progress = line.match(
      /Key\s+sec\s+(\d{1,3})\s+key\s+([AB])\s*=\s*([0-9A-Fa-f]{6,32})/i,
    );
    if (progress) {
      addKey(
        matrix,
        Number(progress[1]),
        progress[2].toUpperCase() as "A" | "B",
        progress[3],
      );
      continue;
    }

    // `hf mf info`: `Sector 0 key A... FFFFFFFFFFFF`
    const info = line.match(
      /Sector\s+(\d{1,3})\s+key\s+([AB])\.\.\.\s*([0-9A-Fa-f]{6,32})/i,
    );
    if (info) {
      addKey(
        matrix,
        Number(info[1]),
        info[2].toUpperCase() as "A" | "B",
        info[3],
      );
    }
  }

  return {
    ...matrix,
    foundA: Object.keys(matrix.keysA).length,
    foundB: Object.keys(matrix.keysB).length,
  };
}

export function keyMatrixReport(matrix: KeyMatrix): string {
  const total = matrix.maxSector + 1;
  const lines = [
    `Ключи: A ${matrix.foundA}/${total}, B ${matrix.foundB}/${total}`,
  ];
  for (let sector = 0; sector <= matrix.maxSector; sector += 1) {
    const a = matrix.keysA[sector] ?? "—";
    const b = matrix.keysB[sector] ?? "—";
    lines.push(`Сектор ${sector}: A ${a} | B ${b}`);
  }
  return lines.join("\n");
}
