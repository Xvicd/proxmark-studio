import type { DumpAcl } from "./acl";

export type ReportSafeWriteStep = {
  label: string;
  command: string;
  ok: boolean;
  message: string;
};

export type ReportSafeWrite = {
  success: boolean;
  backup?: string | null;
  verify?: string | null;
  rolled_back: boolean;
  message: string;
  steps: ReportSafeWriteStep[];
};

export type DumpReportInput = {
  name: string;
  path: string;
  size: number;
  info: {
    uid?: string;
    sak?: string;
    atqa?: string;
    kind?: string;
    size?: number;
    keys?: number;
  } | null;
  acl: DumpAcl | null;
  redact: boolean;
};

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function redacted(value: string | undefined, redact: boolean): string {
  if (!value) return "—";
  return redact ? "••••••••" : value;
}

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;padding:32px;background:#f6f7fb;color:#172033;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
main{max-width:980px;margin:0 auto;background:#fff;border:1px solid #dde3ee;border-radius:16px;padding:28px 32px;box-shadow:0 12px 40px rgba(15,23,42,.08)}
h1{margin:0 0 4px;font-size:26px}
h2{margin:26px 0 10px;font-size:17px;border-bottom:1px solid #e6eaf2;padding-bottom:6px}
p{margin:6px 0}
.muted{color:#667085}
.badge{display:inline-block;padding:3px 9px;border-radius:999px;background:#eef2ff;color:#3730a3;font-size:12px;font-weight:600}
.badge.ok{background:#ecfdf3;color:#027a48}
.badge.bad{background:#fef3f2;color:#b42318}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:14px 0}
.item{border:1px solid #e6eaf2;border-radius:10px;padding:10px 12px;background:#fbfcfe}
.item span{display:block;color:#667085;font-size:11px;text-transform:uppercase;letter-spacing:.06em}
.item strong{display:block;margin-top:3px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;word-break:break-all}
table{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #edf0f6;vertical-align:top}
th{color:#667085;font-size:11px;text-transform:uppercase;letter-spacing:.05em}
code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.step{display:grid;grid-template-columns:22px 1fr;gap:8px;padding:7px 0;border-bottom:1px solid #edf0f6}
.step .mark{font-weight:700}
.ok{color:#027a48}.bad{color:#b42318}
footer{margin-top:28px;color:#98a2b3;font-size:11px}
@media print{body{background:#fff;padding:0}main{border:0;box-shadow:none;padding:0}}
</style>
</head>
<body><main>${body}<footer>Proxmark Studio · ${escapeHtml(new Date().toLocaleString())}</footer></main></body>
</html>`;
}

export function buildDumpReport(input: DumpReportInput): string {
  const info = input.info;
  const acl = input.acl;
  const summary = acl
    ? `Критичных: ${acl.counts.bad} · предупреждений: ${acl.counts.warn} · инфо: ${acl.counts.info}`
    : "ACL-аудит недоступен";
  const aclRows = acl
    ? acl.sectors
        .map(
          (sector) => `<tr>
<td>${sector.sector}</td>
<td>${sector.trailerBlock}</td>
<td><code>${escapeHtml(redacted(sector.keyA, input.redact))}</code></td>
<td><code>${escapeHtml(redacted(sector.keyB, input.redact))}</code></td>
<td><code>${escapeHtml(sector.access)}</code></td>
<td>${sector.findings.length === 0 ? "OK" : sector.findings.map((finding) => escapeHtml(finding.kind)).join(", ")}</td>
</tr>`,
        )
        .join("")
    : "";

  const body = `
<h1>Отчёт по дампу</h1>
<p class="muted">${escapeHtml(input.name)}</p>
<p><span class="badge ${acl && acl.counts.bad > 0 ? "bad" : acl && acl.counts.warn > 0 ? "" : "ok"}">${escapeHtml(summary)}</span></p>
<div class="grid">
<div class="item"><span>UID</span><strong>${escapeHtml(redacted(info?.uid, input.redact))}</strong></div>
<div class="item"><span>Тип</span><strong>${escapeHtml(info?.kind ?? "—")}</strong></div>
<div class="item"><span>ATQA / SAK</span><strong>${escapeHtml(info?.atqa ?? "—")} / ${escapeHtml(info?.sak ?? "—")}</strong></div>
<div class="item"><span>Размер</span><strong>${input.size} B</strong></div>
<div class="item"><span>Ключей найдено</span><strong>${info?.keys ?? "—"}</strong></div>
<div class="item"><span>Файл</span><strong>${escapeHtml(input.path)}</strong></div>
</div>
${input.redact ? '<p class="muted">UID и ключи скрыты по запросу.</p>' : ""}
<h2>Секторы и ACL</h2>
${acl ? `<table><thead><tr><th>Сектор</th><th>Trailer</th><th>Key A</th><th>Key B</th><th>Access</th><th>Находки</th></tr></thead><tbody>${aclRows}</tbody></table>` : "<p>Нет данных ACL.</p>"}
<h2>Что проверить</h2>
<ul>
<li>Сделайте backup перед любой записью.</li>
<li>Проверьте UID и размер: дамп должен соответствовать карте.</li>
<li>Сектора с критичными находками не стоит перезаписывать без понимания ACL.</li>
</ul>`;
  return shell(`Отчёт по дампу ${input.name}`, body);
}

export function buildSafeWriteReport(
  report: ReportSafeWrite,
  dumpName: string,
  redact: boolean,
): string {
  const steps = report.steps
    .map(
      (step) => `<div class="step"><span class="mark ${step.ok ? "ok" : "bad"}">${step.ok ? "✓" : "✕"}</span><div><strong>${escapeHtml(step.label)}</strong><br><code>${escapeHtml(step.command)}</code><br><span class="muted">${escapeHtml(step.message)}</span></div></div>`,
    )
    .join("");
  const body = `
<h1>Safe Write: отчёт</h1>
<p class="muted">${escapeHtml(dumpName)}</p>
<p><span class="badge ${report.success ? "ok" : "bad"}">${report.success ? "Успешно" : "Ошибка"}</span></p>
<div class="grid">
<div class="item"><span>Backup</span><strong>${escapeHtml(report.backup ?? "—")}</strong></div>
<div class="item"><span>Проверка</span><strong>${escapeHtml(report.verify ?? "—")}</strong></div>
<div class="item"><span>Откат</span><strong>${report.rolled_back ? "выполнен" : "не потребовался"}</strong></div>
<div class="item"><span>Сообщение</span><strong>${escapeHtml(report.message)}</strong></div>
</div>
${redact ? '<p class="muted">Ключи и UID в отчёте не выводятся.</p>' : ""}
<h2>Шаги</h2>
${steps || "<p>Нет шагов.</p>"}`;
  return shell("Safe Write report", body);
}
