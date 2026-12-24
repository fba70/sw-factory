import { z } from "zod";

export const SCREENSHOT_LIMITS = {
  count: 6,
  fileBytes: 3 * 1024 * 1024,
  totalBytes: 12 * 1024 * 1024,
  maxEdge: 8192,
  maxPixels: 16_000_000,
  rawBytes: 64 * 1024 * 1024,
} as const;

export const SCREENSHOT_CAPTION_MAX = 300;

export const SCREENSHOT_REF_PREFIX = "refs/factory/evidence/";

export const ScreenshotName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\.png$/, "name a PNG file directly inside the screenshot directory, such as home-after.png")
  .brand<"ScreenshotName">();
export type ScreenshotName = z.infer<typeof ScreenshotName>;

export const ScreenshotClaim = z.strictObject({
  file: ScreenshotName.describe("A PNG you saved in the screenshot directory."),
  caption: z.string().min(1).max(SCREENSHOT_CAPTION_MAX).describe("What the screenshot shows: the page, the state, and what to look for."),
});
export type ScreenshotClaim = z.infer<typeof ScreenshotClaim>;

export const ScreenshotClaims = z
  .array(ScreenshotClaim)
  .max(SCREENSHOT_LIMITS.count)
  .refine((claims) => new Set(claims.map((c) => c.file)).size === claims.length, "name each file once");
export type ScreenshotClaims = z.infer<typeof ScreenshotClaims>;

export const PNG_REJECTIONS = ["not_png", "corrupt_png", "oversized_image"] as const;
export type PngRejection = (typeof PNG_REJECTIONS)[number];

export const READ_REJECTIONS = ["missing", "not_regular", "too_large", "over_total", "unreadable"] as const;
export type ReadRejection = (typeof READ_REJECTIONS)[number];

export const SCREENSHOT_REJECTIONS = [...READ_REJECTIONS, ...PNG_REJECTIONS, "secret", "store_refused"] as const;
export type ScreenshotRejection = (typeof SCREENSHOT_REJECTIONS)[number];

export const ScreenshotReadout = z.strictObject({
  accepted: z.array(z.strictObject({ file: ScreenshotName, base64: z.base64().max(Math.ceil(SCREENSHOT_LIMITS.fileBytes / 3) * 4) })).max(SCREENSHOT_LIMITS.count),
  rejected: z.array(z.strictObject({ file: ScreenshotName, reason: z.enum(READ_REJECTIONS) })).max(SCREENSHOT_LIMITS.count),
});
export type ScreenshotReadout = z.infer<typeof ScreenshotReadout>;

export interface PngParts {
  width: number;
  height: number;
  depth: number;
  color: number;
  palette: Uint8Array | null;
  transparency: Uint8Array | null;
  compressed: Uint8Array;
  inflatedSize: number;
}

export type ParsedPng = ({ ok: true } & PngParts) | { ok: false; reason: PngRejection };

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PIXEL_CHUNKS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS"]);
const CHUNK_LENGTH_MAX = 0x7fffffff;
const BIT_DEPTHS: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PALETTE_BYTES_MAX = 256 * 3;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

type Chunk = { type: string; data: Uint8Array };

const isLetter = (byte: number) => (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
const isCritical = (type: string) => type.charCodeAt(0) <= 0x5a;

function readChunks(bytes: Uint8Array): Chunk[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Chunk[] = [];
  let at = SIGNATURE.length;
  while (at < bytes.length) {
    if (at + 12 > bytes.length) return null;
    const length = view.getUint32(at);
    if (length > CHUNK_LENGTH_MAX || at + 12 + length > bytes.length) return null;
    const typeBytes = bytes.subarray(at + 4, at + 8);
    if (!typeBytes.every(isLetter)) return null;
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length)) return null;
    const type = String.fromCharCode(...typeBytes);
    chunks.push({ type, data: bytes.subarray(at + 8, at + 8 + length) });
    if (type === "IEND") return length === 0 && at + 12 === bytes.length ? chunks : null;
    at += 12 + length;
  }
  return null;
}

type Header = { width: number; height: number; depth: number; color: number };

function readHeader(chunk: Chunk | undefined): Header | null {
  if (chunk?.type !== "IHDR" || chunk.data.length !== 13) return null;
  const view = new DataView(chunk.data.buffer, chunk.data.byteOffset, 13);
  const width = view.getUint32(0);
  const height = view.getUint32(4);
  const [depth, color, compression, filter, interlace] = chunk.data.subarray(8);
  if (width === 0 || height === 0 || width > CHUNK_LENGTH_MAX || height > CHUNK_LENGTH_MAX) return null;
  if (!BIT_DEPTHS[color!]?.includes(depth!) || compression !== 0 || filter !== 0 || interlace !== 0) return null;
  return { width, height, depth: depth!, color: color! };
}

function pixelChunks(chunks: readonly Chunk[], header: Header): { palette: Uint8Array | null; transparency: Uint8Array | null; compressed: Uint8Array } | null {
  const types = chunks.map((c) => c.type);
  const firstData = types.indexOf("IDAT");
  const lastData = types.lastIndexOf("IDAT");
  if (firstData < 0 || types.slice(firstData, lastData + 1).some((t) => t !== "IDAT")) return null;
  if (types.lastIndexOf("IHDR") !== 0 || !types.every((t) => PIXEL_CHUNKS.has(t) || !isCritical(t))) return null;
  const at = (type: string) => (types.indexOf(type) === types.lastIndexOf(type) ? types.indexOf(type) : null);
  const paletteAt = at("PLTE");
  const transparencyAt = at("tRNS");
  if (paletteAt === null || transparencyAt === null || paletteAt > firstData || transparencyAt > firstData) return null;
  const palette = paletteAt < 0 ? null : chunks[paletteAt]!.data;
  const transparency = transparencyAt < 0 ? null : chunks[transparencyAt]!.data;
  if (header.color === 3 ? !palette : palette && (header.color === 0 || header.color === 4)) return null;
  if (palette && (palette.length === 0 || palette.length % 3 !== 0 || palette.length > PALETTE_BYTES_MAX || (header.color === 3 && palette.length / 3 > 2 ** header.depth))) return null;
  if (transparency) {
    if (palette && transparencyAt < paletteAt) return null;
    const fits = { 0: transparency.length === 2, 2: transparency.length === 6, 3: transparency.length >= 1 && transparency.length <= (palette?.length ?? 0) / 3 }[header.color];
    if (!fits) return null;
  }
  const data = chunks.slice(firstData, lastData + 1).map((c) => c.data);
  const compressed = new Uint8Array(data.reduce((sum, d) => sum + d.length, 0));
  let offset = 0;
  for (const d of data) {
    compressed.set(d, offset);
    offset += d.length;
  }
  return { palette, transparency, compressed };
}

export function parsePngStructure(bytes: Uint8Array): ParsedPng {
  if (bytes.length < SIGNATURE.length || SIGNATURE.some((b, i) => bytes[i] !== b)) return { ok: false, reason: "not_png" };
  const chunks = readChunks(bytes);
  const header = chunks && readHeader(chunks[0]);
  const pixels = chunks && header && pixelChunks(chunks, header);
  if (!header || !pixels) return { ok: false, reason: "corrupt_png" };
  const { width, height } = header;
  if (width > SCREENSHOT_LIMITS.maxEdge || height > SCREENSHOT_LIMITS.maxEdge || width * height > SCREENSHOT_LIMITS.maxPixels) {
    return { ok: false, reason: "oversized_image" };
  }
  const inflatedSize = height * (1 + Math.ceil((width * header.depth * CHANNELS[header.color]!) / 8));
  if (inflatedSize > SCREENSHOT_LIMITS.rawBytes) return { ok: false, reason: "oversized_image" };
  return { ok: true, ...header, ...pixels, inflatedSize };
}

function chunkBytes(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export function encodePng(parts: Omit<PngParts, "inflatedSize">): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, parts.width);
  view.setUint32(4, parts.height);
  header.set([parts.depth, parts.color, 0, 0, 0], 8);
  const chunks = [
    chunkBytes("IHDR", header),
    ...(parts.palette ? [chunkBytes("PLTE", parts.palette)] : []),
    ...(parts.transparency ? [chunkBytes("tRNS", parts.transparency)] : []),
    chunkBytes("IDAT", parts.compressed),
    chunkBytes("IEND", new Uint8Array()),
  ];
  const png = new Uint8Array(SIGNATURE.length + chunks.reduce((sum, c) => sum + c.length, 0));
  png.set(SIGNATURE);
  let at = SIGNATURE.length;
  for (const chunk of chunks) {
    png.set(chunk, at);
    at += chunk.length;
  }
  return png;
}
