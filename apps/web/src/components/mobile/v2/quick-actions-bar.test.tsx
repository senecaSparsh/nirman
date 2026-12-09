// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Wallet, BookOpen } from "lucide-react";

const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};
let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/m/accounts",
  useSearchParams: () => mockSearchParams,
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

import { QuickActionsBar, type QuickActionTab } from "./quick-actions-bar";

const tabs: QuickActionTab[] = [
  {
    id: "cash",
    label: "Cash",
    icon: "💵",
    actions: [{ key: "payments", href: "/m/supplier-payments", icon: Wallet, label: "Payments" }],
  },
  {
    id: "books",
    label: "Books",
    icon: "📒",
    actions: [{ key: "ledger", href: "/m/books/gl", icon: BookOpen, label: "Ledger" }],
  },
];

describe("QuickActionsBar URL state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
  });

  it("stores quick-action tabs in qa, preserving the page's primary tab param", () => {
    mockSearchParams = new URLSearchParams("tab=payments");
    render(
      <QuickActionsBar
        module="accounts"
        persona="finance"
        tabs={tabs}
        savedLayouts={{}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Books" }));

    expect(mockRouter.replace).toHaveBeenCalled();
    const url = mockRouter.replace.mock.calls[0]![0] as string;
    expect(url).toContain("tab=payments");
    expect(url).toContain("qa=books");
    expect(url).not.toContain("tab=books");
  });

  it("reads the quick-action tab from qa rather than the page tab", () => {
    mockSearchParams = new URLSearchParams("tab=overview&qa=books");
    render(
      <QuickActionsBar
        module="accounts"
        persona="finance"
        tabs={tabs}
        savedLayouts={{}}
      />,
    );

    const books = screen.getByRole("button", { name: "Books" });
    expect(books.querySelector("span")).toHaveStyle({ fontWeight: 700 });
  });
});
