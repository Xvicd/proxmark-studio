export type AclSeverity = "info" | "warn" | "bad";

export type AclFindingKind =
  | "invalid"
  | "transport"
  | "keyBReadable"
  | "readOnly"
  | "noAccess"
  | "keyBOnly"
  | "defaultKeys"
  | "valueBlock";

export type AclFinding = {
  kind: AclFindingKind;
  severity: AclSeverity;
  sector: number;
  block?: number;
};

export type SectorAcl = {
  sector: number;
  trailerBlock: number;
  blocks: number;
  keyA: string;
  keyB: string;
  access: string;
  trailerCond: number;
  dataConds: number[];
  findings: AclFinding[];
};

export type DumpAcl = {
  sectors: SectorAcl[];
  findings: AclFinding[];
  counts: Record<AclSeverity, number>;
};

const DEFAULT_KEYS = new Set(["FFFFFFFFFFFF", "000000000000"]);

function hex(bytes: Uint8Array): string {
  return [...bytes]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function sectorCount(size: number): number | null {
  switch (size) {
    case 320:
      return 5;
    case 1024:
      return 16;
    case 2048:
      return 32;
    case 4096:
      return 40;
    default:
      return null;
  }
}

function blocksPerSector(sector: number): number {
  return sector < 32 ? 4 : 16;
}

function firstBlockOfSector(sector: number): number {
  return sector < 32 ? sector * 4 : 32 * 4 + (sector - 32) * 16;
}

function validAccessConditions(trailer: Uint8Array): boolean {
  const nd1 = trailer[6] & 0x0f;
  const nd2 = (trailer[6] >> 4) & 0x0f;
  const nd3 = trailer[7] & 0x0f;
  const d1 = (trailer[7] >> 4) & 0x0f;
  const d2 = trailer[8] & 0x0f;
  const d3 = (trailer[8] >> 4) & 0x0f;
  return nd1 === (d1 ^ 0x0f) && nd2 === (d2 ^ 0x0f) && nd3 === (d3 ^ 0x0f);
}

/**
 * Decode a MIFARE Classic access condition.
 * Mirrors mf_get_accesscondition() from the Iceman client: the three
 * trailer bytes are already stored inverted, and the high nibble of the
 * second byte carries C1, while the low/high nibbles of the third byte
 * carry C2/C3.
 */
function accessCondition(trailer: Uint8Array, group: number): number {
  const d1 = ((trailer[7] >> 4) & 0x0f) >> group;
  const d2 = (trailer[8] & 0x0f) >> group;
  const d3 = ((trailer[8] >> 4) & 0x0f) >> group;
  return ((d1 & 1) << 2) | ((d2 & 1) << 1) | (d3 & 1);
}

function addFinding(
  findings: AclFinding[],
  kind: AclFindingKind,
  severity: AclSeverity,
  sector: number,
  block?: number,
) {
  if (
    findings.some(
      (finding) =>
        finding.kind === kind &&
        finding.sector === sector &&
        finding.block === block,
    )
  ) {
    return;
  }
  findings.push({ kind, severity, sector, block });
}

/**
 * Audit MIFARE Classic dump access conditions.
 * Returns null for sizes that are not MIFARE Classic Mini/1K/2K/4K.
 */
export function auditMifareDump(bytes: Uint8Array): DumpAcl | null {
  const sectors = sectorCount(bytes.length);
  if (sectors == null) return null;

  const allFindings: AclFinding[] = [];
  const result: SectorAcl[] = [];

  for (let sector = 0; sector < sectors; sector += 1) {
    const blocks = blocksPerSector(sector);
    const first = firstBlockOfSector(sector);
    const trailerBlock = first + blocks - 1;
    const trailer = bytes.subarray(
      trailerBlock * 16,
      trailerBlock * 16 + 16,
    );
    const keyA = hex(trailer.subarray(0, 6));
    const keyB = hex(trailer.subarray(10, 16));
    const access = hex(trailer.subarray(6, 9));
    const valid = validAccessConditions(trailer);
    const trailerCond = accessCondition(trailer, 3);
    const dataConds: number[] = [];
    const findings: AclFinding[] = [];
    let hasValueBlock = false;

    if (!valid) {
      addFinding(findings, "invalid", "bad", sector, trailerBlock);
    }
    if (DEFAULT_KEYS.has(keyA) || DEFAULT_KEYS.has(keyB)) {
      addFinding(findings, "defaultKeys", "warn", sector);
    }
    if (access === "FF0780") {
      addFinding(findings, "transport", "warn", sector);
    }
    if (trailerCond <= 2) {
      addFinding(findings, "keyBReadable", "warn", sector, trailerBlock);
    }
    if (trailerCond === 2 || trailerCond === 6 || trailerCond === 7) {
      addFinding(findings, "readOnly", "info", sector, trailerBlock);
    }

    for (let index = 0; index < blocks - 1; index += 1) {
      const group = blocks === 4 ? index : Math.floor(index / 5);
      const cond = accessCondition(trailer, group);
      dataConds.push(cond);
      if (cond === 7) {
        addFinding(findings, "noAccess", "warn", sector, first + index);
      } else if (cond === 3 || cond === 5) {
        addFinding(findings, "keyBOnly", "info", sector, first + index);
      }
      if (cond === 2 || cond === 5) {
        addFinding(findings, "readOnly", "info", sector, first + index);
      }
      if (cond === 0 || cond === 1 || cond === 6) {
        hasValueBlock = true;
      }
    }

    if (hasValueBlock) {
      addFinding(findings, "valueBlock", "info", sector);
    }

    allFindings.push(...findings);
    result.push({
      sector,
      trailerBlock,
      blocks,
      keyA,
      keyB,
      access,
      trailerCond,
      dataConds,
      findings,
    });
  }

  const counts: Record<AclSeverity, number> = { info: 0, warn: 0, bad: 0 };
  for (const finding of allFindings) {
    counts[finding.severity] += 1;
  }

  return { sectors: result, findings: allFindings, counts };
}
