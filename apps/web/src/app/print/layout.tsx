import { runWithCurrencyMode } from "@/lib/currency-server";

/**
 * Print layout — bare container (no AppShell).
 * Gray background with the white document page centered.
 * On print, the background becomes white and the page fills the page.
 *
 * Currency mode is forced to "detailed" for the whole print subtree:
 * compact notation (₹81.1K) rounds and is unverifiable on a printed legal
 * document — a PO totalling ₹81,090 must print ₹81,090.00, not ₹81.1K.
 * The user's display preference is a screen preference; a document that
 * leaves the building must be exact regardless of who prints it.
 */
export default function PrintLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return runWithCurrencyMode("detailed", () => (
    <div className="min-h-screen overflow-x-hidden bg-gray-100 print:overflow-visible print:bg-white">
      {children}
    </div>
  ));
}
