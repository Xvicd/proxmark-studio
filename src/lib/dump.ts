export function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toHex(byte: number): string {
  return byte.toString(16).padStart(2, "0").toUpperCase();
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, toHex).join(" ");
}

export function asciiOf(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) =>
    byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".",
  ).join("");
}

export function chunkRows(bytes: Uint8Array, width = 16) {
  const rows: Array<{ offset: number; bytes: Uint8Array }> = [];
  for (let offset = 0; offset < bytes.length; offset += width) {
    rows.push({
      offset,
      bytes: bytes.slice(offset, offset + width),
    });
  }
  return rows;
}

export type MifareBlock = {
  index: number;
  offset: number;
  bytes: Uint8Array;
  kind: "manufacturer" | "data" | "trailer";
  sector: number;
  keyA?: string;
  keyB?: string;
  accessBits?: string;
};

export function parseMifareBlocks(bytes: Uint8Array): MifareBlock[] {
  const blocks: MifareBlock[] = [];
  const count = Math.floor(bytes.length / 16);
  for (let index = 0; index < count; index += 1) {
    const offset = index * 16;
    const block = bytes.slice(offset, offset + 16);
    const kind =
      index === 0 ? "manufacturer" : index % 4 === 3 ? "trailer" : "data";
    const sector = Math.floor(index / 4);
    const parsed: MifareBlock = {
      index,
      offset,
      bytes: block,
      kind,
      sector,
    };
    if (kind === "trailer") {
      parsed.keyA = bytesToHex(block.slice(0, 6));
      parsed.accessBits = bytesToHex(block.slice(6, 10));
      parsed.keyB = bytesToHex(block.slice(10, 16));
    }
    blocks.push(parsed);
  }
  return blocks;
}

export type MifareInfo = {
  uid: string;
  bcc: string;
  sak: string;
  atqa: string;
  size: string;
  sectors: number;
};

export function parseMifareInfo(bytes: Uint8Array): MifareInfo | null {
  if (bytes.length < 16) return null;
  const uid = bytes.slice(0, 4);
  const bcc = bytes[4];
  const sak = bytes[5];
  const atqa = bytes.slice(6, 8);
  return {
    uid: bytesToHex(uid),
    bcc: toHex(bcc),
    sak: toHex(sak),
    atqa: bytesToHex(atqa),
    size:
      bytes.length === 1024
        ? "1 KB (MIFARE Classic 1K)"
        : bytes.length === 4096
          ? "4 KB (MIFARE Classic 4K)"
          : `${bytes.length} B`,
    sectors: Math.floor(bytes.length / 64),
  };
}
