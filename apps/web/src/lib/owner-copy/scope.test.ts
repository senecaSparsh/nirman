import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLEARED_IF_FOREIGN, OWNER_COPY_SCOPE, REDACTED_FIELDS, scopeWhere } from "./scope";

type Field = { type: string; list: boolean };
const schemaText = readFileSync(
  fileURLToPath(new URL("../../../../../packages/db/prisma/schema.prisma", import.meta.url)),
  "utf8",
);
const schema = new Map<string, Map<string, Field>>();
for (const match of schemaText.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
  const [, model = "", body = ""] = match;
  const fields = new Map<string, Field>();
  for (const raw of body.split("\n")) {
    const [name = "", type = ""] = raw.trim().split(/\s+/);
    if (!name || !type || name.startsWith("//") || name.startsWith("@@")) continue;
    fields.set(name, { type: type.replace(/[?[\]]/g, ""), list: type.endsWith("[]") });
  }
  schema.set(model, fields);
}

describe("owner copy scope", () => {
  it("classifies every schema model and nothing else", () => {
    expect(Object.keys(OWNER_COPY_SCOPE).sort()).toEqual([...schema.keys()].sort());
  });

  it("gives every shared and excluded model a reason", () => {
    const blank = Object.entries(OWNER_COPY_SCOPE)
      .filter(([, s]) => (s.kind === "shared" || s.kind === "excluded") && !s.reason.trim())
      .map(([model]) => model);
    expect(blank).toEqual([]);
  });

  it("scopes directly only models that carry companyId", () => {
    const bad = Object.entries(OWNER_COPY_SCOPE)
      .filter(([model, s]) => s.kind === "company" && !schema.get(model)?.has("companyId"))
      .map(([model]) => model);
    expect(bad).toEqual([]);
  });

  it("resolves every via path through real relations to a model that carries companyId", () => {
    const errors: string[] = [];
    for (const [model, scope] of Object.entries(OWNER_COPY_SCOPE)) {
      if (scope.kind !== "via") continue;
      for (const path of scope.paths) {
        let current = model;
        for (const seg of path) {
          const name = seg.replace(/\[\]$/, "");
          const field = schema.get(current)?.get(name);
          if (!field || !schema.has(field.type)) {
            errors.push(`${model}: ${current}.${name} is not a relation`);
            break;
          }
          if (field.list !== seg.endsWith("[]")) errors.push(`${model}: ${current}.${name} list marker is wrong`);
          current = field.type;
        }
        if (!schema.get(current)?.has("companyId")) {
          errors.push(`${model}: path ${path.join(".")} ends at ${current}, which has no companyId`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  it("names only real fields in the redaction and foreign-reference rules", () => {
    const missing = [...Object.entries(REDACTED_FIELDS), ...Object.entries(CLEARED_IF_FOREIGN)].flatMap(([model, fields]) =>
      fields.filter((f) => !schema.get(model)?.has(f)).map((f) => `${model}.${f}`),
    );
    expect(missing).toEqual([]);
  });

  it("builds company filters through direct, nested, optional and to-many relations", () => {
    expect(scopeWhere("Project", "C")).toEqual({ companyId: "C" });
    expect(scopeWhere("Company", "C")).toEqual({ id: "C" });
    expect(scopeWhere("PurchaseOrderLine", "C")).toEqual({ purchaseOrder: { companyId: "C" } });
    expect(scopeWhere("StockTransferLine", "C")).toEqual({ stockTransfer: { fromLocation: { companyId: "C" } } });
    expect(scopeWhere("Task", "C")).toEqual({ assignedTo: { memberships: { some: { companyId: "C" } } } });
    expect(scopeWhere("MaterialIssue", "C")).toEqual({
      OR: [{ project: { companyId: "C" } }, { department: { companyId: "C" } }],
    });
    expect(scopeWhere("User", "C")).toEqual({ OR: [{ companyId: "C" }, { memberships: { some: { companyId: "C" } } }] });
  });

  it("refuses to build a company filter for excluded models", () => {
    expect(() => scopeWhere("Session", "C")).toThrow(/excluded/);
  });
});
