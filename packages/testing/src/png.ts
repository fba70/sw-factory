import { crc32, deflateSync } from "node:zlib";

const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const ONE_PIXEL_IDAT: readonly number[] = [0x78, 0x9c, 0x63, 0x60, 0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01];

export function pngChunk(type: string, data: Uint8Array | readonly number[] = []): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), Buffer.from(data)]);
  return Buffer.concat([u32(body.length - 4), body, u32(crc32(body))]);
}

export function pngWithIdat(idat: Uint8Array | readonly number[] = ONE_PIXEL_IDAT, ...ancillary: Buffer[]): Buffer {
  const ihdr = pngChunk("IHDR", [...u32(1), ...u32(1), 8, 6, 0, 0, 0]);
  return Buffer.concat([SIGNATURE, ihdr, ...ancillary, pngChunk("IDAT", idat), pngChunk("IEND")]);
}

export function rgbaRows(width: number, height: number, pixels: Uint8Array): Buffer {
  if (pixels.length !== width * height * 4) throw new Error(`${width}x${height} RGBA needs ${width * height * 4} bytes, got ${pixels.length}`);
  return Buffer.concat(Array.from({ length: height }, (_, row) => Buffer.concat([Buffer.from([0]), pixels.subarray(row * width * 4, (row + 1) * width * 4)])));
}

export function rgbaPng(width: number, height: number, pixels: Uint8Array = new Uint8Array(width * height * 4), level = 9): Buffer {
  const ihdr = pngChunk("IHDR", [...u32(width), ...u32(height), 8, 6, 0, 0, 0]);
  return Buffer.concat([SIGNATURE, ihdr, pngChunk("IDAT", deflateSync(rgbaRows(width, height, pixels), { level })), pngChunk("IEND")]);
}
