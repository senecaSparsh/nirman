import Decimal from "decimal.js";

export function requiresSaleAgreement(assetType: string, projectId?: string | null): boolean {
  return assetType !== "LAND" || !!projectId;
}

/** RERA Section 13: cap collections until a registered ATS or BBA is recorded. */
export const RERA_PRE_AGREEMENT_CAP = "0.10";

export function advanceCapApplies(input: {
  assetType: string;
  projectId?: string | null;
  atsNo?: string | null;
  atsDate?: Date | string | null;
  atsDocumentUrl?: string | null;
  bbaNo?: string | null;
  bbaDate?: Date | string | null;
  bbaDocumentUrl?: string | null;
}): boolean {
  if (!requiresSaleAgreement(input.assetType, input.projectId)) return false;
  const hasRegisteredAts = Boolean(input.atsNo?.trim() && input.atsDate && input.atsDocumentUrl?.trim());
  const hasRegisteredBba = Boolean(input.bbaNo?.trim() && input.bbaDate && input.bbaDocumentUrl?.trim());
  return !hasRegisteredAts && !hasRegisteredBba;
}

export function sumAcceptedSalePrincipalPayments(payments: {
  amount: Decimal | string | number;
  interestAmount?: Decimal | string | number | null;
  status: string;
  chequeStatus?: string | null;
}[]): Decimal {
  return payments.reduce((sum, payment) => {
    if (payment.status === "VOID" || payment.chequeStatus === "BOUNCED") return sum;
    return sum.plus(Decimal.max(0, new Decimal(payment.amount).minus(payment.interestAmount ?? 0)));
  }, new Decimal(0));
}
