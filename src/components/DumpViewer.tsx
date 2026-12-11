import { useEffect, useMemo, useState } from "react";
import {
  Box,
  Cpu,
  FileDown,
  FileText,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from "lucide-react";

import { call, isTauri } from "../api";
import { auditMifareDump, type DumpAcl } from "../lib/acl";
import { buildDumpReport } from "../lib/report";
import SectorMap from "./SectorMap";
import {
  asciiOf,
  bytesToHex,
  chunkRows,
  decodeBase64,
  parseMifareBlocks,
  parseMifareInfo,
} from "../lib/dump";
import type { DumpContent } from "../types";

type Props = {
  dump: DumpContent;
  t: (key: string) => string;
  onClose: () => void;
  compact?: boolean;
};

type Tab = "hex" | "blocks" | "details" | "acl";

export default function DumpViewer({
  dump,
  t,
  onClose,
  compact = false,
}: Props) {
  const [tab, setTab] = useState<Tab>("hex");
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [redact, setRedact] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportMessage, setReportMessage] = useState<string | null>(null);
  const bytes = useMemo(() => decodeBase64(dump.data_b64), [dump.data_b64]);
  const rows = useMemo(() => chunkRows(bytes, 16), [bytes]);
  const blocks = useMemo(() => parseMifareBlocks(bytes), [bytes]);
  const info = useMemo(() => parseMifareInfo(bytes), [bytes]);
  const fallbackAcl = useMemo(() => auditMifareDump(bytes), [bytes]);
  const [remoteAcl, setRemoteAcl] = useState<DumpAcl | null>(null);
  const acl = remoteAcl ?? fallbackAcl;

  useEffect(() => {
    if (!isTauri()) {
      setRemoteAcl(null);
      return;
    }
    setRemoteAcl(null);
    let cancelled = false;
    call<DumpAcl>("audit_dump_acl", { dataB64: dump.data_b64 })
      .then((next) => {
        if (!cancelled) setRemoteAcl(next);
      })
      .catch(() => {
        if (!cancelled) setRemoteAcl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [dump.data_b64]);

  const canExportCu = bytes.length >= 16 && bytes.length % 16 === 0;

  const exportForCu = async () => {
    setExporting(true);
    setExportMessage(null);
    setExportError(null);
    try {
      const path = await call<string | null>("export_dump_for_cu", {
        path: dump.path,
      });
      if (path) {
        setExportMessage(t("library.exportCuSaved").replace("{path}", path));
      }
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setExporting(false);
    }
  };

  const saveReport = async () => {
    setReportBusy(true);
    setReportMessage(null);
    try {
      const keys = acl
        ? acl.sectors.reduce(
            (count, sector) =>
              count +
              (sector.keyA && !sector.keyA.startsWith("-") ? 1 : 0) +
              (sector.keyB && !sector.keyB.startsWith("-") ? 1 : 0),
            0,
          )
        : undefined;
      const html = buildDumpReport({
        name: dump.name,
        path: dump.path,
        size: bytes.length,
        info: info
          ? {
              uid: info.uid,
              sak: info.sak,
              atqa: info.atqa,
              kind: info.size,
              size: bytes.length,
              keys,
            }
          : null,
        acl,
        redact,
      });
      const saved = await call<string | null>("save_report", {
        defaultName: `${dump.name.replace(/\.[^.]+$/, "")}-report.html`,
        content: html,
      });
      if (saved) setReportMessage(t("report.saved"));
    } catch (cause) {
      setReportMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <section className={`card dump-viewer ${compact ? "compact" : ""}`}>
      <div className="card-head">
        <div>
          <h3>
            <FileText size={17} /> {dump.name}
          </h3>
          <p className="muted">
            {bytes.length} B · {dump.path}
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn ghost small" onClick={onClose}>
            <X size={15} />
            {t("common.close")}
          </button>
        </div>
      </div>

      <div className="dump-actions">
        {canExportCu && (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void exportForCu()}
            disabled={exporting}
            title={t("library.exportCuHint")}
          >
            {exporting ? (
              <RefreshCw className="spin" size={14} />
            ) : (
              <Upload size={14} />
            )}
            {t("library.exportCu")}
          </button>
        )}
        <label className="check report-redact" title={t("report.redactHint")}>
          <input
            type="checkbox"
            checked={redact}
            onChange={(event) => setRedact(event.target.checked)}
          />
          <span>{t("report.redact")}</span>
        </label>
        <button
          type="button"
          className="btn ghost small"
          onClick={() => void saveReport()}
          disabled={reportBusy}
          title={t("report.saveHint")}
        >
          {reportBusy ? (
            <RefreshCw className="spin" size={14} />
          ) : (
            <FileDown size={14} />
          )}
          {t("report.save")}
        </button>
      </div>

      {exportMessage && <p className="callout success">{exportMessage}</p>}
      {exportError && <p className="callout warning">{exportError}</p>}
      {reportMessage && <p className="callout">{reportMessage}</p>}

      <div className="tabs">
        <button
          type="button"
          className={tab === "hex" ? "active" : ""}
          onClick={() => setTab("hex")}
        >
          <Box size={14} />
          HEX
        </button>
        <button
          type="button"
          className={tab === "blocks" ? "active" : ""}
          onClick={() => setTab("blocks")}
        >
          <Cpu size={14} />
          {t("library.blocks")}
        </button>
        <button
          type="button"
          className={tab === "details" ? "active" : ""}
          onClick={() => setTab("details")}
        >
          <KeyRound size={14} />
          {t("library.details")}
        </button>
        <button
          type="button"
          className={tab === "acl" ? "active" : ""}
          onClick={() => setTab("acl")}
        >
          <ShieldAlert size={14} />
          {t("library.acl")}
        </button>
      </div>

      {tab === "hex" && (
        <div className="hex-view">
          <div className="hex-head">
            <span>OFFSET</span>
            <span>00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F</span>
            <span>ASCII</span>
          </div>
          {rows.map((row) => {
            const blockIndex = Math.floor(row.offset / 16);
            return (
              <div
                className={`hex-row ${
                  blockIndex > 0 && blockIndex % 4 === 3 ? "trailer" : ""
                }`}
                key={row.offset}
              >
                <span className="hex-offset">
                  {row.offset.toString(16).padStart(8, "0").toUpperCase()}
                </span>
                <span className="hex-bytes">{bytesToHex(row.bytes)}</span>
                <span className="hex-ascii">{asciiOf(row.bytes)}</span>
              </div>
            );
          })}
        </div>
      )}

      {tab === "blocks" && (
        <div className="dump-blocks">
          {blocks.map((block) => (
            <div className={`dump-block ${block.kind}`} key={block.index}>
              <div className="block-head">
                <span className="block-index">
                  #{block.index.toString().padStart(3, "0")}
                </span>
                <span className="block-kind">
                  {block.kind === "manufacturer"
                    ? t("library.manufacturer")
                    : block.kind === "trailer"
                      ? t("library.trailer")
                      : t("library.data")}
                </span>
                <code>{bytesToHex(block.bytes)}</code>
                <span className="block-ascii">{asciiOf(block.bytes)}</span>
              </div>
              {block.kind === "trailer" && (
                <div className="block-keys">
                  <span>
                    Key A <code>{block.keyA}</code>
                  </span>
                  <span>
                    Access <code>{block.accessBits}</code>
                  </span>
                  <span>
                    Key B <code>{block.keyB}</code>
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "details" && (
        <div className="dump-details">
          {info ? (
            <>
              <div className="info-grid">
                <div className="info-item">
                  <span>UID</span>
                  <strong>{info.uid}</strong>
                </div>
                <div className="info-item">
                  <span>BCC</span>
                  <strong>{info.bcc}</strong>
                </div>
                <div className="info-item">
                  <span>SAK</span>
                  <strong>{info.sak}</strong>
                </div>
                <div className="info-item">
                  <span>ATQA</span>
                  <strong>{info.atqa}</strong>
                </div>
                <div className="info-item">
                  <span>{t("common.size")}</span>
                  <strong>{info.size}</strong>
                </div>
                <div className="info-item">
                  <span>{t("library.sectors")}</span>
                  <strong>{info.sectors}</strong>
                </div>
              </div>
              <p className="hint">{t("library.dumpHint")}</p>
            </>
          ) : (
            <p className="muted">{t("library.notMifare")}</p>
          )}
        </div>
      )}

      {tab === "acl" && (
        <div className="dump-acl">
          {acl ? (
            <>
              <p
                className={`callout ${
                  acl.counts.bad > 0
                    ? "warning"
                    : acl.counts.warn > 0
                      ? ""
                      : "success"
                }`}
              >
                {acl.counts.bad > 0 || acl.counts.warn > 0
                  ? t("acl.summary")
                      .replace("{bad}", String(acl.counts.bad))
                      .replace("{warn}", String(acl.counts.warn))
                  : t("acl.noIssues")}
              </p>
              <SectorMap acl={acl} t={t} />
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t("acl.sector")}</th>
                      <th>{t("acl.trailer")}</th>
                      <th>Key A</th>
                      <th>Key B</th>
                      <th>{t("acl.access")}</th>
                      <th>{t("acl.findings")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {acl.sectors.map((sector) => (
                      <tr key={sector.sector}>
                        <td>{sector.sector}</td>
                        <td>{sector.trailerBlock}</td>
                        <td className="mono">{sector.keyA}</td>
                        <td className="mono">{sector.keyB}</td>
                        <td className="mono">{sector.access}</td>
                        <td>
                          <div className="acl-badges">
                            {sector.findings.length === 0 ? (
                              <span className="badge tiny success">
                                {t("acl.ok")}
                              </span>
                            ) : (
                              sector.findings.map((finding, index) => (
                                <span
                                  key={`${finding.kind}-${finding.block ?? "sector"}-${index}`}
                                  className={`badge tiny ${
                                    finding.severity === "bad"
                                      ? "danger"
                                      : finding.severity === "warn"
                                        ? "warning"
                                        : ""
                                  }`}
                                >
                                  {t(`acl.kind.${finding.kind}`)}
                                  {finding.block != null
                                    ? ` · ${finding.block}`
                                    : ""}
                                </span>
                              ))
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="muted">{t("library.notMifare")}</p>
          )}
        </div>
      )}
    </section>
  );
}
