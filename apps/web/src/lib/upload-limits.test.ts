import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, uploadTooLarge } from "./upload-limits";

describe("uploadTooLarge", () => {
  it("accepts a file exactly at the limit and rejects one byte more", () => {
    expect(uploadTooLarge(MAX_UPLOAD_BYTES)).toBe(false);
    expect(uploadTooLarge(MAX_UPLOAD_BYTES + 1)).toBe(true);
  });
});
