import { describe, it, expect } from "vitest";
import { detectMimeType } from "./file-signature";

const ftyp = (brand: string) =>
  Uint8Array.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, ...Array.from(brand, (c) => c.charCodeAt(0)), 0x00, 0x00, 0x00, 0x00]);

describe("detectMimeType", () => {
  it("recognises iPhone HEIC photos by their ftyp brand", () => {
    expect(detectMimeType(ftyp("heic"))).toBe("image/heic");
    expect(detectMimeType(ftyp("heix"))).toBe("image/heic");
  });

  it("recognises generic HEIF containers", () => {
    expect(detectMimeType(ftyp("mif1"))).toBe("image/heif");
  });

  it("does not let AVIF or MP4 through as images", () => {
    expect(detectMimeType(ftyp("avif"))).toBeNull();
    expect(detectMimeType(ftyp("isom"))).toBeNull();
  });

  it("keeps the existing signatures", () => {
    expect(detectMimeType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectMimeType(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe("application/pdf");
  });
});
