import { runWithCurrencyMode } from "@/lib/currency-server";

/**
 * Mobile print layout — same currency guarantee as /print: documents that
 * leave the building always render exact figures, never the user's compact
 * screen preference. The mobile print routes re-export the /print page
 * components but do not pass through the /print layout, so the wrap is
 * repeated here rather than shared.
 */
export default function MobilePrintLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return runWithCurrencyMode("detailed", () => <>{children}</>);
}
