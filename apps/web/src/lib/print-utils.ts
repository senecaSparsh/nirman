/**
 * Print-document formatting — everything in `@/lib/utils`, except that
 * `formatCurrency` defaults to "detailed" mode.
 *
 * Printed documents are legal artefacts that leave the building: a PO
 * totalling ₹81,090 must print ₹81,090.00, never the rounded compact
 * "₹81.1K". The compact/detailed user preference is a screen preference
 * and must not leak onto paper. Print pages under `/app/print` import from
 * this module instead of `@/lib/utils` — same names, same behaviour,
 * except currency figures are exact unless a call site explicitly passes
 * a mode.
 */

// `export *` does not re-export names that are explicitly exported in this
// module, so the local formatCurrency below shadows the base one.
export * from "@/lib/utils";

import {
  formatCurrency as baseFormatCurrency,
  type CurrencyMode,
} from "@/lib/utils";

export function formatCurrency(
  value: number | string | null | undefined,
  currency = "INR",
  mode?: CurrencyMode,
) {
  return baseFormatCurrency(value, currency, mode ?? "detailed");
}
