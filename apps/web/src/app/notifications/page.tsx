import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { NotificationsContent } from "./content";

export const metadata = { title: "Notifications · Nirman" };

export default function NotificationsPage() {
  return (
    <div className="space-y-6">
      <Suspense fallback={<PageLoading label="Loading notifications…" />}>
        <NotificationsContent />
      </Suspense>
    </div>
  );
}
