import { parsePngStructure } from "@factory/core";
import { pngChunk, rgbaPng, rgbaRows } from "@factory/testing";
import { describe, expect, test } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import { reencodePng } from "./png";

const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const withData = (width: number, height: number, idat: Uint8Array) =>
  Buffer.concat([SIGNATURE, pngChunk("IHDR", [...u32(width), ...u32(height), 8, 6, 0, 0, 0]), pngChunk("IDAT", idat), pngChunk("IEND")]);

function pixelsOf(png: Uint8Array): Buffer {
  const parsed = parsePngStructure(png);
  if (!parsed.ok) throw new Error(parsed.reason);
  return inflateSync(parsed.compressed);
}

describe("reencodePng", () => {
  const pixels = randomBytes(7 * 5 * 4);

  test("a real PNG comes back as one that decodes to the same pixels, as exactly IHDR, IDAT and IEND", () => {
    const original = rgbaPng(7, 5, pixels);
    const result = reencodePng(original);

    if (!result.ok) throw new Error(result.reason);
    expect({ width: result.width, height: result.height }).toEqual({ width: 7, height: 5 });
    expect(pixelsOf(result.png)).toEqual(rgbaRows(7, 5, pixels));
    const chunkTypes = [];
    for (let at = 8; at < result.png.length; ) {
      const length = new DataView(result.png.buffer, result.png.byteOffset).getUint32(at);
      chunkTypes.push(Buffer.from(result.png.subarray(at + 4, at + 8)).toString("latin1"));
      at += 12 + length;
    }
    expect(chunkTypes).toEqual(["IHDR", "IDAT", "IEND"]);
  });

  test("the same pixels give the same bytes, whatever compression or IDAT split the agent chose", () => {
    const once = reencodePng(rgbaPng(7, 5, pixels, 9));
    expect(reencodePng(rgbaPng(7, 5, pixels, 9))).toEqual(once);
    expect(reencodePng(rgbaPng(7, 5, pixels, 0))).toEqual(once);
    const stream = deflateSync(rgbaRows(7, 5, pixels), { level: 1 });
    const split = Buffer.concat([SIGNATURE, pngChunk("IHDR", [...u32(7), ...u32(5), 8, 6, 0, 0, 0]), pngChunk("IDAT", stream.subarray(0, 10)), pngChunk("IDAT", stream.subarray(10)), pngChunk("IEND")]);
    expect(reencodePng(split)).toEqual(once);
  });

  test.each([
    ["bytes after the zlib stream", Buffer.concat([deflateSync(rgbaRows(2, 2, new Uint8Array(16))), Buffer.from("trailing payload")])],
    ["a second zlib stream after the first", Buffer.concat([deflateSync(rgbaRows(2, 2, new Uint8Array(16))), deflateSync(Buffer.from("more"))])],
    ["data that inflates short of the header's size", deflateSync(rgbaRows(2, 1, new Uint8Array(8)))],
    ["data that inflates past the header's size", deflateSync(rgbaRows(2, 3, new Uint8Array(24)))],
    ["a stream cut short", deflateSync(rgbaRows(2, 2, new Uint8Array(16))).subarray(0, 8)],
    ["data that is not zlib at all", Buffer.from("plain text, not a zlib stream")],
    ["a scanline filter type past 4", deflateSync(Buffer.from([0, ...new Uint8Array(8), 5, ...new Uint8Array(8)]))],
  ])("rejects %s as corrupt_png", (_, idat) => {
    expect(reencodePng(withData(2, 2, idat))).toEqual({ ok: false, reason: "corrupt_png" });
  });

  test("structural rejections pass through from the parse", () => {
    expect(reencodePng(Buffer.from("not a png"))).toEqual({ ok: false, reason: "not_png" });
  });
});
