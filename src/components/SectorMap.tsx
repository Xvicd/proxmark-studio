import { useState } from "react";
import { Info, ShieldAlert, ShieldCheck } from "lucide-react";

import type { DumpAcl } from "../lib/acl";
import { explainDump, explainSector } from "../lib/dumpExplain";
import "./SectorMap.css";

type Props = {
  acl: DumpAcl;
  t: (key: string) => string;
  onSelectSector?: (sector: number) => void;
};

const SEVERITIES = ["bad", "warn", "info"] as const;

export default function SectorMap({ acl, t, onSelectSector }: Props) {
  const [selectedSector, setSelectedSector] = useState<number | null>(null);
  const summary = explainDump(acl);
  const selected =
    acl.sectors.find((sector) => sector.sector === selectedSector) ??
    acl.sectors[0];
  const explanation = selected ? explainSector(selected) : null;
  const SummaryIcon = summary.tone === "info" ? ShieldCheck : ShieldAlert;

  const selectSector = (sector: number) => {
    setSelectedSector(sector);
    onSelectSector?.(sector);
  };

  return (
    <section className="sector-map" aria-label={t("sectorMap.title")}>
      <div className="sector-map-head">
        <div className="sector-map-head-copy">
          <h4 className={`sector-map-title tone-${summary.tone}`}>
            <SummaryIcon size={14} />
            {t("sectorMap.title")}
          </h4>
          <p className={`sector-map-summary tone-${summary.tone}`}>
            {t(summary.titleKey)}
          </p>
        </div>
        <div className="sector-map-legend">
          {SEVERITIES.map((tone) => (
            <span
              className={`sector-map-legend-item tone-${tone}`}
              key={tone}
            >
              <span className="sector-map-dot" />
              <span>{t(`sectorMap.severity.${tone}`)}</span>
              <strong>{acl.counts[tone]}</strong>
            </span>
          ))}
        </div>
      </div>

      {acl.sectors.length === 0 ? (
        <p className="sector-map-empty">{t("sectorMap.empty")}</p>
      ) : (
        <>
          <div className="sector-map-grid">
            {acl.sectors.map((sector) => {
              const tone = explainSector(sector).tone;
              const active = selected?.sector === sector.sector;
              return (
                <button
                  type="button"
                  key={sector.sector}
                  className={`sector-map-cell tone-${tone} ${
                    active ? "is-selected" : ""
                  }`}
                  aria-pressed={active}
                  onClick={() => selectSector(sector.sector)}
                >
                  <span className="sector-map-cell-head">
                    <span className="sector-map-cell-num">
                      #{sector.sector}
                    </span>
                    <span className="sector-map-dot" />
                  </span>
                  <span className="sector-map-key">
                    <span className="sector-map-key-label">
                      {t("sectorMap.keyA")}
                    </span>
                    <code>{sector.keyA}</code>
                  </span>
                  <span className="sector-map-key">
                    <span className="sector-map-key-label">
                      {t("sectorMap.keyB")}
                    </span>
                    <code>{sector.keyB}</code>
                  </span>
                </button>
              );
            })}
          </div>

          {selected && explanation && (
            <div
              className={`sector-map-details tone-${explanation.tone}`}
              aria-live="polite"
            >
              <div className="sector-map-details-head">
                <h4 className="sector-map-details-title">
                  {t("sectorMap.sector")} {selected.sector}
                </h4>
                <span className="sector-map-status">
                  <span className="sector-map-dot" />
                  {t(`sectorMap.severity.${explanation.tone}`)}
                </span>
              </div>

              <div className="sector-map-facts">
                <div className="sector-map-fact">
                  <span>{t("sectorMap.trailerBlock")}</span>
                  <strong>{selected.trailerBlock}</strong>
                </div>
                <div className="sector-map-fact">
                  <span>{t("sectorMap.blocks")}</span>
                  <strong>{selected.blocks}</strong>
                </div>
                <div className="sector-map-fact">
                  <span>{t("sectorMap.keyA")}</span>
                  <code>{selected.keyA}</code>
                </div>
                <div className="sector-map-fact">
                  <span>{t("sectorMap.keyB")}</span>
                  <code>{selected.keyB}</code>
                </div>
                <div className="sector-map-fact">
                  <span>{t("sectorMap.access")}</span>
                  <code>{selected.access}</code>
                </div>
              </div>

              <div className="sector-map-findings">
                <h5>
                  <Info size={12} />
                  {t(explanation.titleKey)}
                </h5>
                {explanation.lineKeys.length === 0 ? (
                  <p className="sector-map-no-findings">
                    {t("sectorMap.noFindings")}
                  </p>
                ) : (
                  <ul>
                    {explanation.lineKeys.map((key) => (
                      <li key={key}>{t(key)}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
