import { describe, it, expect } from "vitest";
import {
  canonicalUnit, chunk, detectDelimiter, guessMapping, needsAttention, normalizeRow, parseSheet, prepareRows, problemLines,
  resultsFromBatch, samePartyPhone, saveSummary, summarizePayload, toCsv, willSave,
} from "./import-sheet";

describe("parseSheet", () => {
  it("reads a comma CSV with a quoted comma and a multi-line cell", () => {
    expect(parseSheet('Name,Address\r\n"Sharma, Ramesh","Plot 4\nSector 9"\r\n')).toEqual([
      ["Name", "Address"],
      ["Sharma, Ramesh", "Plot 4\nSector 9"],
    ]);
  });

  it("reads a tab-separated paste from Excel even when cells contain commas", () => {
    const rows = parseSheet("Item\tUnit\tRate\r\nOPC 53, grade\tbag\t350\r\n");
    expect(rows[1]).toEqual(["OPC 53, grade", "bag", "350"]);
    expect(detectDelimiter("Item\tUnit, rate")).toBe("\t");
  });

  it("uses semicolons when they dominate the header line", () => {
    expect(parseSheet("Name;Phone\nRamesh;98765 43210")).toEqual([["Name", "Phone"], ["Ramesh", "98765 43210"]]);
  });

  it("strips a BOM, drops blank lines and trims cells", () => {
    expect(parseSheet("\uFEFFName,Unit\n  Cement , bag \n\n,\n")).toEqual([["Name", "Unit"], ["Cement", "bag"]]);
  });

  it("keeps an inch mark that is not at the start of a field", () => {
    expect(parseSheet('Name,Size\nPipe 4",4in')).toEqual([["Name", "Size"], ['Pipe 4"', "4in"]]);
  });
});

describe("guessMapping", () => {
  it("matches item headers and never uses one column twice", () => {
    expect(guessMapping("items", ["Item Name", "UOM", "Rate", "GST %", "Sr No"])).toMatchObject({
      name: 0, unit: 1, standardCost: 2, gstRate: 3, code: -1,
    });
  });

  it("matches supplier and customer headers", () => {
    expect(guessMapping("suppliers", ["Vendor", "Mobile", "GST No", "Email ID"])).toMatchObject({ name: 0, phone: 1, gstin: 2, email: 3 });
    expect(guessMapping("customers", ["Buyer Name", "Contact No"])).toMatchObject({ name: 0, phone: 1 });
  });

  it("maps a PAN column for customers", () => {
    expect(guessMapping("customers", ["Name", "PAN No"])).toMatchObject({ name: 0, pan: 1 });
  });
});

describe("normalizeRow", () => {
  it("only a missing name stops a row", () => {
    expect(normalizeRow("suppliers", { phone: "98765 43210" }).error).toBe("Name is missing");
    expect(normalizeRow("suppliers", { name: "Sharma Traders" }).error).toBeUndefined();
  });

  it("treats dash-like placeholders as empty, without a warning", () => {
    const r = normalizeRow("suppliers", { name: "Sharma Traders", phone: "-", email: "NA" });
    expect(r.value).toEqual({ name: "Sharma Traders" });
    expect(r.warnings).toEqual([]);
  });

  it("cleans phones from common Indian formats and keeps the first number", () => {
    expect(normalizeRow("customers", { name: "A", phone: "+91 98765 43210" }).value?.phone).toBe("9876543210");
    expect(normalizeRow("customers", { name: "A", phone: "98765 43210 / 98765 11111" }).value?.phone).toBe("9876543210");
    const bad = normalizeRow("customers", { name: "A", phone: "12345" });
    expect(bad.value?.phone).toBeUndefined();
    expect(bad.warnings[0]).toMatch(/10-digit/);
  });

  it("uppercases a valid GSTIN and leaves off one that fails the GST check, with a warning", () => {
    expect(normalizeRow("suppliers", { name: "A", gstin: " 07aaacr5055k1z9 " }).value?.gstin).toBe("07AAACR5055K1Z9");
    const bad = normalizeRow("suppliers", { name: "A", gstin: "27ABCDE1234F1Z5" });
    expect(bad.error).toBeUndefined();
    expect(bad.value?.gstin).toBeUndefined();
    expect(bad.warnings[0]).toMatch(/GST check/);
    expect(normalizeRow("suppliers", { name: "A", gstin: "GST-123" }).warnings[0]).toMatch(/GST check/);
  });

  it("uppercases a valid PAN and leaves off one that is malformed, with a warning", () => {
    expect(normalizeRow("customers", { name: "A", pan: "abcde1234f" }).value?.pan).toBe("ABCDE1234F");
    const bad = normalizeRow("customers", { name: "A", pan: "123" });
    expect(bad.value?.pan).toBeUndefined();
    expect(bad.warnings[0]).toMatch(/10 characters/);
  });

  it("parses rupee amounts and rejects non-numbers and rates over 100%", () => {
    expect(normalizeRow("items", { name: "A", standardCost: "₹ 1,250.50", gstRate: "28%" }).value).toMatchObject({ standardCost: 1250.5, gstRate: 28 });
    const r = normalizeRow("items", { name: "A", standardCost: "abc", gstRate: "150" });
    expect(r.value?.standardCost).toBeUndefined();
    expect(r.value?.gstRate).toBeUndefined();
    expect(r.warnings).toHaveLength(2);
  });

  it("defaults item category to General and canonicalises units", () => {
    expect(normalizeRow("items", { name: "Cement", unit: "bags" }).value).toEqual({ name: "Cement", unit: "BAG", categoryName: "General" });
  });
});

describe("canonicalUnit", () => {
  it("folds plurals and punctuation into the stored code", () => {
    expect(canonicalUnit("Nos.")).toBe("NOS");
    expect(canonicalUnit("sq. ft")).toBe("SQ FT");
    expect(canonicalUnit("metres")).toBe("MTR");
    expect(canonicalUnit("cu ft")).toBe("CFT");
    expect(canonicalUnit("sq. m")).toBe("SQM");
    expect(canonicalUnit("litres")).toBe("LTR");
    expect(canonicalUnit("kgs")).toBe("KG");
    expect(canonicalUnit("MT")).toBe("MT");
  });
});

describe("samePartyPhone", () => {
  it("compares the last ten digits, and passes when either side has no phone", () => {
    expect(samePartyPhone("+91 98765 43210", "9876543210")).toBe(true);
    expect(samePartyPhone("9876543210", "9123456789")).toBe(false);
    expect(samePartyPhone(undefined, "9123456789")).toBe(true);
    expect(samePartyPhone("", "")).toBe(true);
  });
});

describe("prepareRows", () => {
  it("numbers rows the way the spreadsheet shows them (header is row 1)", () => {
    const m = guessMapping("items", ["Item", "Category", "Unit"]);
    const rows = prepareRows("items", [["Item", "Category", "Unit"], ["Cement", "Cement", "bag"], ["", "Steel", "kg"]], m, true);
    expect(rows.map((r) => r.row)).toEqual([2, 3]);
    expect(rows[1]!.error).toBe("Name is missing");
  });

  it("flags a repeat of an earlier item by name, and keeps distinct codes apart", () => {
    const m = guessMapping("items", ["Item", "Code"]);
    const rows = prepareRows("items", [
      ["Item", "Code"],
      ["TMT 8mm", ""],
      ["tmt 8MM", ""],
      ["TMT 8mm", "TMT-8-A"],
      ["TMT 8mm", "TMT-8-B"],
    ], m, true);
    expect(rows.map((r) => r.duplicateOf)).toEqual([undefined, 2, undefined, undefined]);
  });

  it("keeps two suppliers with the same name when their phones differ", () => {
    const m = guessMapping("suppliers", ["Name", "Phone"]);
    const rows = prepareRows("suppliers", [
      ["Name", "Phone"],
      ["Ramesh Traders", "98765 43210"],
      ["Ramesh Traders", "91234 56789"],
      ["Ramesh Traders", ""],
    ], m, true);
    expect(rows.map((r) => r.duplicateOf)).toEqual([undefined, undefined, 2]);
  });
});

describe("chunk and toCsv", () => {
  it("splits into batches", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("escapes quotes and commas for the failed-rows download", () => {
    expect(toCsv([["row", "problem"], [3, 'Name "x", missing']])).toBe('row,problem\r\n3,"Name ""x"", missing"');
  });
});

describe("resultsFromBatch", () => {
  it("maps the server's batch-local row numbers back to the sheet rows that were sent", () => {
    const batch = [5, 7, 9].map((row) => ({ row, warnings: [] as string[] }));
    expect(resultsFromBatch(batch, { skippedRows: [{ row: 1 }], errors: [{ row: 2, error: "Name too long" }] }, "check")).toEqual({
      5: { status: "exists" },
      7: { status: "error", message: "Name too long" },
      9: { status: "ready" },
    });
    expect(resultsFromBatch(batch, { skippedRows: [{ row: 1 }] }, "import")[9]).toEqual({ status: "added" });
  });
});

describe("needsAttention, problemLines and saveSummary", () => {
  const sheet = [
    ["Name", "Phone", "GSTIN"],
    ["Ramesh Traders", "98765 43210", "bogus"],
    ["", "91234 56789", ""],
    ["Ramesh Traders", "98765 43210", ""],
  ];
  const rows = prepareRows("suppliers", sheet, guessMapping("suppliers", sheet[0]!), true);

  it("flags rows that need attention: a warning, a blank name or a repeat", () => {
    expect(rows.map((r) => needsAttention(r))).toEqual([true, true, true]);
  });

  it("lists only rows that cannot be saved, with the reason", () => {
    expect(problemLines(rows, {})).toEqual([[3, "", "Name is missing", ""]]);
  });

  it("counts each outcome", () => {
    expect(saveSummary({ 2: { status: "added" }, 3: { status: "exists" }, 4: { status: "error", message: "x" }, 5: { status: "added" } }))
      .toEqual({ added: 2, exists: 1, ready: 0, error: 1 });
  });
});

describe("willSave", () => {
  const sheet = [["Name", "Unit"], ["Cement", "bag"], ["Cement", "bag"], ["", "kg"]];
  const rows = prepareRows("items", sheet, guessMapping("items", sheet[0]!), true);

  it("describes only rows that will actually be written", () => {
    expect(willSave("items", rows[0]!)).toBe("code assigned on save · General · BAG");
    expect(willSave("items", rows[0]!, { status: "exists" })).toBe("");
    expect(willSave("items", rows[0]!, { status: "error", message: "x" })).toBe("");
    expect(willSave("items", rows[1]!)).toBe("");
    expect(willSave("items", rows[2]!)).toBe("");
  });
});

describe("summarizePayload", () => {
  it("shows what a row will save, with the defaults spelled out", () => {
    expect(summarizePayload("items", { name: "Cement", categoryName: "General", unit: "NOS" })).toBe("code assigned on save · General · NOS");
    expect(summarizePayload("items", { name: "TMT", code: "STL-1", categoryName: "Steel", unit: "KG", standardCost: 62, gstRate: 18 })).toBe("code STL-1 · Steel · KG · ₹62 · GST 18%");
    expect(summarizePayload("suppliers", { name: "Sharma", phone: "9876543210" })).toBe("9876543210");
    expect(summarizePayload("customers", { name: "Asha" })).toBe("");
  });
});
