import { describe, expect, test } from "@factory/testing/test";
import { crc32, encodePng, parsePngStructure, ScreenshotClaims, ScreenshotName } from "./screenshots";

const ascii = (text: string) => new TextEncoder().encode(text);
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, data: number[] = [], crc?: number): number[] {
  const body = [...ascii(type), ...data];
  return [...u32(data.length), ...body, ...u32(crc ?? crc32(Uint8Array.from(body)))];
}

const ihdr = (width = 1, height = 1, depth = 8) => chunk("IHDR", [...u32(width), ...u32(height), depth, 6, 0, 0, 0]);
const onePixelIdat = chunk("IDAT", [0x78, 0x9c, 0x63, 0x60, 0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01]);
const iend = chunk("IEND");
const png = (...chunks: number[][]) => Uint8Array.from([...SIGNATURE, ...chunks.flat()]);
const valid = png(ihdr(), onePixelIdat, iend);

describe("crc32", () => {
  test("matches the published check values", () => {
    expect(crc32(ascii("123456789"))).toBe(0xcbf43926);
    expect(crc32(ascii("IEND"))).toBe(0xae426082);
  });
});

describe("parsePngStructure", () => {
  const PIXEL_DATA = Uint8Array.from([0x78, 0x9c, 0x63, 0x60, 0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01]);
  const header = (color: number, depth = 8) => chunk("IHDR", [...u32(1), ...u32(1), depth, color, 0, 0, 0]);

  test("hands back a valid 1x1 PNG's header, its joined image data and the size that data must inflate to", () => {
    expect(parsePngStructure(valid)).toEqual({ ok: true, width: 1, height: 1, depth: 8, color: 6, palette: null, transparency: null, compressed: PIXEL_DATA, inflatedSize: 1 + 4 });
    const split = png(ihdr(), chunk("IDAT", [...PIXEL_DATA.subarray(0, 4)]), chunk("IDAT", [...PIXEL_DATA.subarray(4)]), iend);
    expect(parsePngStructure(split)).toMatchObject({ ok: true, compressed: PIXEL_DATA });
  });

  test("inflatedSize packs sub-byte pixels per row", () => {
    const grey1 = png(chunk("IHDR", [...u32(9), ...u32(3), 1, 0, 0, 0, 0]), onePixelIdat, iend);
    expect(parsePngStructure(grey1)).toMatchObject({ ok: true, inflatedSize: 3 * (1 + 2) });
    const rgba16 = png(chunk("IHDR", [...u32(3), ...u32(2), 16, 6, 0, 0, 0]), onePixelIdat, iend);
    expect(parsePngStructure(rgba16)).toMatchObject({ ok: true, inflatedSize: 2 * (1 + 3 * 8) });
  });

  test("accepts a full-page image at maxEdge tall, and one at the pixel limit", () => {
    expect(parsePngStructure(png(ihdr(1280, 8192), onePixelIdat, iend))).toMatchObject({ ok: true, width: 1280, height: 8192 });
    expect(parsePngStructure(png(ihdr(4000, 4000), onePixelIdat, iend))).toMatchObject({ ok: true, width: 4000, height: 4000 });
  });

  test("keeps PLTE and tRNS, leaves every ancillary chunk behind, and encodePng rebuilds the PNG from the parts alone", () => {
    const plte = chunk("PLTE", [0, 0, 0]);
    const trns = chunk("tRNS", [0]);
    const dirty = png(header(3), chunk("tEXt", [...ascii("Comment"), 0, ...ascii("ghp_secret")]), plte, trns, chunk("eXIf", [1, 2, 3]), onePixelIdat, chunk("zzZz", [9]), iend);
    const parsed = parsePngStructure(dirty);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed).toMatchObject({ palette: Uint8Array.from([0, 0, 0]), transparency: Uint8Array.from([0]) });
    const rebuilt = encodePng(parsed);
    expect(rebuilt).toEqual(png(header(3), plte, trns, onePixelIdat, iend));
    expect(new TextDecoder().decode(rebuilt)).not.toContain("ghp_secret");
    expect(encodePng(parsed)).toEqual(rebuilt);
  });

  const withBadCrc = png(ihdr(), chunk("IDAT", [...PIXEL_DATA], 0xdeadbeef), iend);
  test.each([
    ["an empty file", new Uint8Array(), "not_png"],
    ["a JPEG signature", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, ...ihdr(), ...onePixelIdat, ...iend]), "not_png"],
    ["a bad CRC", withBadCrc, "corrupt_png"],
    ["a chunk cut short", valid.subarray(0, valid.length - 6), "corrupt_png"],
    ["a chunk whose length runs past the end", png(ihdr(), [...u32(1000), ...ascii("IDAT"), 1, 2, 3]), "corrupt_png"],
    ["IHDR not first", png(onePixelIdat, ihdr(), iend), "corrupt_png"],
    ["no IEND", png(ihdr(), onePixelIdat), "corrupt_png"],
    ["an IEND that carries data", png(ihdr(), onePixelIdat, chunk("IEND", [1, 2, 3])), "corrupt_png"],
    ["a second IHDR", png(ihdr(), ihdr(), onePixelIdat, iend), "corrupt_png"],
    ["bytes after IEND", Uint8Array.from([...valid, 0]), "corrupt_png"],
    ["no IDAT", png(ihdr(), iend), "corrupt_png"],
    ["IDAT chunks split by another chunk", png(ihdr(), onePixelIdat, chunk("tEXt", [65]), onePixelIdat, iend), "corrupt_png"],
    ["an unknown critical chunk", png(ihdr(), chunk("ABCD", [1]), onePixelIdat, iend), "corrupt_png"],
    ["a zero width", png(ihdr(0, 1), onePixelIdat, iend), "corrupt_png"],
    ["a bit depth the color type does not allow", png(chunk("IHDR", [...u32(1), ...u32(1), 4, 6, 0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["an interlaced image", png(chunk("IHDR", [...u32(1), ...u32(1), 8, 6, 0, 0, 1]), onePixelIdat, iend), "corrupt_png"],
    ["PLTE after IDAT", png(header(3), onePixelIdat, chunk("PLTE", [0, 0, 0]), iend), "corrupt_png"],
    ["a second PLTE", png(header(3), chunk("PLTE", [0, 0, 0]), chunk("PLTE", [0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["a palette image without PLTE", png(header(3), onePixelIdat, iend), "corrupt_png"],
    ["PLTE on a greyscale image", png(header(0), chunk("PLTE", [0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["PLTE on a greyscale-alpha image", png(header(4), chunk("PLTE", [0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["a PLTE not a multiple of 3", png(header(2), chunk("PLTE", [0, 0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["a PLTE over 256 entries", png(header(2), chunk("PLTE", Array.from({ length: 257 * 3 }, () => 0)), onePixelIdat, iend), "corrupt_png"],
    ["a PLTE with more entries than the bit depth reaches", png(header(3, 1), chunk("PLTE", [0, 0, 0, 1, 1, 1, 2, 2, 2]), onePixelIdat, iend), "corrupt_png"],
    ["a second tRNS", png(header(0), chunk("tRNS", [0, 0]), chunk("tRNS", [0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["tRNS before PLTE", png(header(3), chunk("tRNS", [0]), chunk("PLTE", [0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["tRNS after IDAT", png(header(0), onePixelIdat, chunk("tRNS", [0, 0]), iend), "corrupt_png"],
    ["a greyscale tRNS not 2 bytes", png(header(0), chunk("tRNS", [0, 0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["a truecolor tRNS not 6 bytes", png(header(2), chunk("tRNS", Array.from({ length: 4096 }, () => 0)), onePixelIdat, iend), "corrupt_png"],
    ["a palette tRNS longer than the palette", png(header(3), chunk("PLTE", [0, 0, 0]), chunk("tRNS", [0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["tRNS on an image with an alpha channel", png(header(6), chunk("tRNS", [0, 0]), onePixelIdat, iend), "corrupt_png"],
    ["a width over maxEdge", png(ihdr(8193, 1), onePixelIdat, iend), "oversized_image"],
    ["a height over maxEdge", png(ihdr(1, 8193), onePixelIdat, iend), "oversized_image"],
    ["more pixels than maxPixels", png(ihdr(4000, 4001), onePixelIdat, iend), "oversized_image"],
    ["more inflated bytes than inflatedSize", png(ihdr(4000, 4000, 16), onePixelIdat, iend), "oversized_image"],
  ] as const)("rejects %s as %s", (_, bytes, reason) => {
    expect(parsePngStructure(bytes)).toEqual({ ok: false, reason });
  });
});

describe("ScreenshotName", () => {
  test.each(["home.png", "home-after_2.png", "a.b.png", `${"a".repeat(96)}.png`])("accepts %p", (name) => {
    expect(ScreenshotName.safeParse(name).success).toBe(true);
  });

  test.each(["../a.png", "a/b.png", ".a.png", "a.jpg", "a.PNG", "", ".png", "a b.png", `${"a".repeat(97)}.png`])("refuses %p", (name) => {
    expect(ScreenshotName.safeParse(name).success).toBe(false);
  });
});

describe("ScreenshotClaims", () => {
  const claim = (file: string) => ({ file, caption: "The page" });

  test("takes up to six claims with distinct file names", () => {
    expect(ScreenshotClaims.safeParse(["1", "2", "3", "4", "5", "6"].map((n) => claim(`${n}.png`))).success).toBe(true);
  });

  test.each([
    ["seven claims", ["1", "2", "3", "4", "5", "6", "7"].map((n) => claim(`${n}.png`))],
    ["one file named twice", [claim("a.png"), claim("a.png")]],
    ["an empty caption", [{ file: "a.png", caption: "" }]],
    ["a caption over 300 characters", [{ file: "a.png", caption: "x".repeat(301) }]],
    ["an unknown field", [{ ...claim("a.png"), path: "/etc/passwd" }]],
  ])("refuses %s", (_, claims) => {
    expect(ScreenshotClaims.safeParse(claims).success).toBe(false);
  });
});
