import type {
  AclFinding,
  AclFindingKind,
  AclSeverity,
  DumpAcl,
  SectorAcl,
} from "./acl";

export type SectorExplanation = {
  tone: AclSeverity;
  titleKey: string;
  lineKeys: string[];
};

const SEVERITY_RANK: Record<AclSeverity, number> = {
  info: 0,
  warn: 1,
  bad: 2,
};

const FINDING_KEYS: Record<AclFindingKind, string> = {
  invalid: "sectorMap.finding.invalid",
  transport: "sectorMap.finding.transport",
  keyBReadable: "sectorMap.finding.keyBReadable",
  readOnly: "sectorMap.finding.readOnly",
  noAccess: "sectorMap.finding.noAccess",
  keyBOnly: "sectorMap.finding.keyBOnly",
  defaultKeys: "sectorMap.finding.defaultKeys",
  valueBlock: "sectorMap.finding.valueBlock",
};

function worstSeverity(findings: readonly AclFinding[]): AclSeverity {
  let tone: AclSeverity = "info";
  for (const finding of findings) {
    if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[tone]) {
      tone = finding.severity;
    }
  }
  return tone;
}

function findingKeys(findings: readonly AclFinding[]): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    const key = FINDING_KEYS[finding.kind];
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

export function explainSector(sector: SectorAcl): SectorExplanation {
  return {
    tone: worstSeverity(sector.findings),
    titleKey: "sectorMap.findings",
    lineKeys: findingKeys(sector.findings),
  };
}

export function explainDump(acl: DumpAcl): {
  tone: AclSeverity;
  titleKey: string;
  lineKeys: string[];
} {
  if (acl.counts.bad > 0) {
    return {
      tone: "bad",
      titleKey: "sectorMap.summary.bad",
      lineKeys: findingKeys(acl.findings),
    };
  }
  if (acl.counts.warn > 0) {
    return {
      tone: "warn",
      titleKey: "sectorMap.summary.warn",
      lineKeys: findingKeys(acl.findings),
    };
  }
  return {
    tone: "info",
    titleKey: "sectorMap.summary.ok",
    lineKeys: findingKeys(acl.findings),
  };
}
