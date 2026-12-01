"use client";

import dynamic from "next/dynamic";
import { PageLoading } from "@/components/page-loading";

// Client-only: the view's useFetch states (loading vs empty) can't match
// between server render and client hydration — SSR produced a hydration
// mismatch and double render. Interactive review tools gain nothing from
// SSR. `ssr: false` is only legal inside a client component, hence this
// thin wrapper.
const MobileDprReconciliationView = dynamic(
  () => import("./MobileDprReconciliationView").then((m) => m.MobileDprReconciliationView),
  { ssr: false, loading: () => <PageLoading label="Loading reconciliation…" /> },
);

export function ViewLoader() {
  return <MobileDprReconciliationView />;
}
