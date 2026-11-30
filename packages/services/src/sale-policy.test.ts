import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { advanceCapApplies, requiresSaleAgreement, sumAcceptedSalePrincipalPayments } from "./sale-policy";

describe("sale agreement policy", () => {
  it("allows direct registry only for standalone land", () => {
    expect(requiresSaleAgreement("LAND", null)).toBe(false);
  });

  it.each(["LAND", "BUILT_UNIT", "PROJECT"])("requires an agreement for project-linked %s", assetType => {
    expect(requiresSaleAgreement(assetType, "project-1")).toBe(true);
  });

  it("does not treat missing project information on a unit as an exemption", () => {
    expect(requiresSaleAgreement("BUILT_UNIT", null)).toBe(true);
    expect(requiresSaleAgreement("UNKNOWN", null)).toBe(true);
  });

  it("keeps the cap until an agreement number, date and document are recorded", () => {
    const base = { assetType: "BUILT_UNIT", projectId: "project-1" };
    expect(advanceCapApplies({ ...base, atsDate: "2026-10-01" })).toBe(true);
    expect(advanceCapApplies({
      ...base, atsNo: "REG/ATS/123", atsDate: "2026-10-01", atsDocumentUrl: "https://files.test/ats.pdf",
    })).toBe(false);
    expect(advanceCapApplies({
      ...base, bbaNo: "REG/BBA/123", bbaDate: "2026-10-01", bbaDocumentUrl: "https://files.test/bba.pdf",
    })).toBe(false);
  });

  it("counts received principal, including pending cheques, but excludes void, bounced and interest", () => {
    const total = sumAcceptedSalePrincipalPayments([
      { amount: 600, status: "POSTED", chequeStatus: "PENDING" },
      { amount: 550, interestAmount: 50, status: "POSTED" },
      { amount: 200, status: "POSTED", chequeStatus: "BOUNCED" },
      { amount: 300, status: "VOID" },
    ]);
    expect(total.eq(new Decimal(1100))).toBe(true);
  });
});
