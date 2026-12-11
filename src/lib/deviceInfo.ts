import type { ConsoleLine } from "../types";

export type InfoItem = { key: string; value: string };

function looksLikeVersion(value: string): boolean {
  return /^(v?\d|Iceman|PM3 v)/i.test(value.trim());
}

function versionValue(value: string): string {
  const match = value.match(/v\d+\.\d+(?:-\d+)?/i);
  return match?.[0] ?? value.trim();
}

export function parseDeviceInfo(lines: ConsoleLine[]): InfoItem[] {
  const found = new Map<string, string>();
  let section = "";

  const set = (key: string, value: string) => {
    const clean = value.trim().replace(/^:\s*/, "");
    if (clean && clean !== "]") {
      found.set(key, clean);
    }
  };

  for (const line of lines) {
    const raw = line.text;
    const header = raw
      .replace(/^\[[=+\-!#]\]\s*/, "")
      .match(/^[-=\s]*\[\s*(client|model|arm|fpga|hardware|proxmark3)\s*\]/i);
    if (header) {
      section = header[1].toLowerCase();
      continue;
    }

    // The Iceman client uses `Key: value`, `Key...... value` and `--= Key: value`.
    const text = raw
      .replace(/^\[[=+\-!#]\]\s*/, "")
      .replace(/^--=\s*/, "")
      .replace(/\.{2,}/g, ": ")
      .trim();
    if (!text) continue;

    if (section === "client") {
      const client = text.match(/Iceman\/[^\s,]+/i);
      if (client?.[0]) set("client", versionValue(client[0]));
    }
    const clientVersion = text.match(/Client version\s*:\s*(v?\d[\w.\-]*)/i);
    if (clientVersion?.[1]) set("client", clientVersion[1]);

    if (section === "model") {
      const model = text.match(/^Firmware\s*:\s*(.+)/i);
      if (model?.[1]) set("model", model[1]);
    }

    const model = text.match(/^Model\s*:\s*(.+)/i);
    if (model?.[1]) set("model", model[1]);

    const firmware = text.match(/^(?:Firmware|OS)\s*:\s*(.+)/i);
    if (firmware?.[1]) {
      if (section === "arm" || looksLikeVersion(firmware[1])) {
        set("firmware", versionValue(firmware[1]));
      } else if (!found.has("model")) {
        set("model", firmware[1]);
      }
    }

    const bootrom = text.match(/^Bootrom\s*:\s*(.+)/i);
    if (bootrom?.[1]) set("bootrom", versionValue(bootrom[1]));

    if (section === "fpga") {
      const date = text.match(/(\d{2}[-.]\d{2}[-.]\d{4})/);
      if (date?.[1] && !found.has("fpga")) set("fpga", date[1]);
    }
    const fpga = text.match(/^FPGA\s*:\s*(.+)/i);
    if (fpga?.[1]) set("fpga", fpga[1]);

    const capabilities = text.match(/(?:Protocol capabilities|Capabilities)\s*:\s*(.+)/i);
    if (capabilities?.[1]) set("capabilities", capabilities[1]);

    const flash = text.match(/^Flash(?:\s+memory)?\s*:\s*(.+)/i);
    if (flash?.[1]) set("flash", flash[1]);
    const embeddedFlash = text.match(/Embedded flash memory\s+(.+)/i);
    if (embeddedFlash?.[1]) set("flash", embeddedFlash[1]);

    const mcu = text.match(/\b(?:MCU|uC|Microcontroller)\b\s*:\s*(.+)/i);
    if (mcu?.[1]) set("mcu", mcu[1]);

    const usb = text.match(/^USB\s*:\s*(.+)/i);
    if (usb?.[1]) set("usb", usb[1]);
    if (/Communicating with PM3 over/i.test(text)) {
      const transport = text.match(/over\s+(.+)/i);
      set("usb", transport?.[1] ?? "USB");
    }

    const standalone = text.match(/^Standalone\s*:\s*(.+)/i);
    if (standalone?.[1]) set("standalone", standalone[1]);

    const uid = text.match(
      /UID\s*:?\s*([0-9A-Fa-f]{2}(?:[\s:-][0-9A-Fa-f]{2}){3,})/i,
    );
    if (uid?.[1]) set("uid", uid[1]);
  }

  return Array.from(found.entries()).map(([key, value]) => ({ key, value }));
}

export function infoValue(info: InfoItem[], key: string): string {
  return info.find((item) => item.key === key)?.value ?? "";
}
