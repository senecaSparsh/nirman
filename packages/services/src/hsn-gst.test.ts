/**
 * Unit tests for the pure HSN helpers.
 *
 *   scoreHsnDescription  — score an HSN description against search words
 *   extractSearchWords   — extract ≥3-char words from a query string
 */
import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { scoreHsnDescription, extractSearchWords, applyGstRateOverride, planMaterialRateUpdates } from "./hsn-gst";

describe("planMaterialRateUpdates", () => {
  const mat = (over: Partial<{
    id: string; code: string; name: string; hsnCode: string | null;
    gstRate: Decimal; categoryId: string;
  }> = {}) => ({
    id: "m1",
    code: "C1",
    name: "Mat",
    hsnCode: null,
    gstRate: new Decimal(0),
    categoryId: "cat1",
    ...over,
  });
  const hsnMap = new Map([["25232910", 18]]);
  const catChanges = new Map([["cat1", { oldRate: 28, newRate: 18 }]]);
  const catRates = new Map<string, number | null>([["cat1", 18]]);

  it("moves a material to the master rate for its own HSN", () => {
    const r = planMaterialRateUpdates(
      [mat({ hsnCode: "25232910", gstRate: new Decimal(28) })],
      hsnMap,
      new Map(),
      catRates,
    );
    expect(r.updates).toHaveLength(1);
    expect(r.changes[0]!.via).toBe("hsn");
    expect(r.changes[0]!.newRate).toBe(18);
  });

  it("moves a category follower from the old rate to the new rate", () => {
    const r = planMaterialRateUpdates([mat({ gstRate: new Decimal(28) })], hsnMap, catChanges, catRates);
    expect(r.updates).toHaveLength(1);
    expect(r.changes[0]!.via).toBe("category");
  });

  it("leaves a deliberate override alone and counts it", () => {
    const r = planMaterialRateUpdates([mat({ gstRate: new Decimal(5) })], hsnMap, catChanges, catRates);
    expect(r.updates).toHaveLength(0);
    expect(r.overrides).toBe(1);
  });

  it("does nothing when rates already match", () => {
    const r = planMaterialRateUpdates(
      [
        mat({ hsnCode: "25232910", gstRate: new Decimal(18) }),
        mat({ id: "m2", gstRate: new Decimal(18) }),
      ],
      hsnMap,
      catChanges,
      catRates,
    );
    expect(r.updates).toHaveLength(0);
    expect(r.overrides).toBe(0);
  });
});

describe("applyGstRateOverride", () => {
  it("corrects cement (heading 2523) to 18%", () => {
    expect(applyGstRateOverride("2523", 5)).toBe(18);
    expect(applyGstRateOverride("25232910", 5)).toBe(18);
  });

  it("leaves every other heading on the package rate", () => {
    expect(applyGstRateOverride("2505", 5)).toBe(5);
    expect(applyGstRateOverride("7214", 18)).toBe(18);
  });
});

describe("scoreHsnDescription", () => {
  it("scores +10 for each included word", () => {
    expect(scoreHsnDescription("TMT steel bars", ["steel"])).toBe(10);
    expect(scoreHsnDescription("TMT steel bars", ["steel", "bars"])).toBe(20);
  });

  it("scores +5 additional for startsWith match", () => {
    // "steel" is included (+10) AND description starts with "steel" (+5)
    expect(scoreHsnDescription("steel TMT bars", ["steel"])).toBe(15);
  });

  it("scores 0 when no words match", () => {
    expect(scoreHsnDescription("cement concrete", ["steel"])).toBe(0);
  });

  it("is case-insensitive (lowercases description)", () => {
    expect(scoreHsnDescription("TMT STEEL BARS", ["steel"])).toBe(10);
  });

  it("handles empty words array", () => {
    expect(scoreHsnDescription("steel bars", [])).toBe(0);
  });

  it("handles word that is included but not starts-with", () => {
    // "bars" is included but description starts with "TMT"
    expect(scoreHsnDescription("TMT steel bars", ["bars"])).toBe(10);
  });

  it("handles multiple words with mixed matches", () => {
    // "steel" → included (+10), not starts-with
    // "tmt" → included (+10) AND starts-with (+5) = 15
    expect(scoreHsnDescription("TMT steel bars", ["steel", "tmt"])).toBe(25);
  });
});

describe("extractSearchWords", () => {
  it("extracts words with ≥3 chars", () => {
    expect(extractSearchWords("TMT steel bars")).toEqual(["tmt", "steel", "bars"]);
  });

  it("filters out words shorter than 3 chars", () => {
    expect(extractSearchWords("TMT steel 2 bars")).toEqual(["tmt", "steel", "bars"]);
  });

  it("returns empty for empty string", () => {
    expect(extractSearchWords("")).toEqual([]);
  });

  it("returns empty for whitespace-only string", () => {
    expect(extractSearchWords("   ")).toEqual([]);
  });

  it("lowercases all words", () => {
    expect(extractSearchWords("STEEL BARS")).toEqual(["steel", "bars"]);
  });

  it("handles multiple spaces between words", () => {
    expect(extractSearchWords("steel    bars")).toEqual(["steel", "bars"]);
  });

  it("returns empty when all words are < 3 chars", () => {
    expect(extractSearchWords("a b c")).toEqual([]);
  });
});
