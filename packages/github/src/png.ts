import { encodePng, parsePngStructure, type PngRejection } from "@factory/core";
import { constants, deflateSync, inflateSync } from "node:zlib";

export type ReencodedPng = { ok: true; png: Uint8Array; width: number; height: number } | { ok: false; reason: PngRejection };

const DEFLATE = { level: 6, memLevel: 8, windowBits: 15, strategy: constants.Z_DEFAULT_STRATEGY } as const;
const FILTER_TYPES = 5;

/** @types/node types `inflateSync` as returning a Buffer even with `info: true`, which also returns the engine. */
type InflateInfo = { buffer: Buffer; engine: { bytesWritten: number } };

function inflateExactly(compressed: Uint8Array, size: number): Buffer | null {
  try {
    const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: size }) as unknown as InflateInfo;
    return buffer.length === size && engine.bytesWritten === compressed.length ? buffer : null;
  } catch {
    return null;
  }
}

function filtersValid(raw: Buffer, rows: number, rowBytes: number): boolean {
  for (let row = 0; row < rows; row++) if (raw[row * rowBytes]! >= FILTER_TYPES) return false;
  return true;
}

export function reencodePng(bytes: Uint8Array): ReencodedPng {
  const parsed = parsePngStructure(bytes);
  if (!parsed.ok) return parsed;
  const raw = inflateExactly(parsed.compressed, parsed.inflatedSize);
  if (!raw || !filtersValid(raw, parsed.height, parsed.inflatedSize / parsed.height)) return { ok: false, reason: "corrupt_png" };
  return { ok: true, png: encodePng({ ...parsed, compressed: deflateSync(raw, DEFLATE) }), width: parsed.width, height: parsed.height };
}
