"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/utils";

export type NotificationItem = {
  id: string;
  title: string;
  message: string | null;
  link: string | null;
  isRead: boolean;
  createdAt: string;
};

export function NotificationList({
  items,
  trueUnread,
}: {
  items: NotificationItem[];
  trueUnread: number;
}) {
  const router = useRouter();
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [markingAll, setMarkingAll] = useState(false);

  const isRead = (n: NotificationItem) => n.isRead || readIds.has(n.id);

  async function markAsRead(id: string) {
    setReadIds((prev) => new Set(prev).add(id));
    try {
      const res = await fetch("/api/notifications/in-app", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error();
    } catch {
      toast.error("Failed to mark notification as read");
    }
  }

  async function markAllAsRead() {
    setMarkingAll(true);
    try {
      const res = await fetch("/api/notifications/in-app", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ markAll: true }),
      });
      if (!res.ok) throw new Error();
      toast.success("All notifications marked as read");
      router.refresh();
    } catch {
      toast.error("Failed to mark all as read");
    } finally {
      setMarkingAll(false);
    }
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <Bell className="size-8 text-muted-foreground/40" />
        <div>
          <p className="font-medium">Nothing yet</p>
          <p className="text-caption text-muted-foreground">
            When the system needs your attention, it writes here — approvals,
            receipts, reminders, escalations.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {trueUnread > 0 && (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={markAllAsRead} disabled={markingAll}>
            <CheckCheck className="size-3.5" />
            {markingAll ? "Marking…" : "Mark all read"}
          </Button>
        </div>
      )}
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {items.map((n) => {
          const read = isRead(n);
          const inner = (
            <div className="flex items-start gap-3 px-4 py-3">
              {!read && (
                <span
                  className="mt-1.5 size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: "var(--color-brand)" }}
                />
              )}
              <div className={`min-w-0 flex-1 ${read ? "pl-5" : ""}`}>
                <p className={`text-body leading-snug ${read ? "font-medium text-muted-foreground" : "font-semibold"}`}>
                  {n.title}
                </p>
                {n.message && (
                  <p className="text-caption mt-0.5 line-clamp-2 text-muted-foreground">{n.message}</p>
                )}
                <p className="text-caption mt-1 text-muted-foreground/70">
                  {formatRelativeTime(new Date(n.createdAt))}
                </p>
              </div>
            </div>
          );
          if (n.link) {
            return (
              <Link
                key={n.id}
                href={n.link}
                className="block transition-colors hover:bg-subtle"
                onClick={() => { if (!read) markAsRead(n.id); }}
              >
                {inner}
              </Link>
            );
          }
          return (
            <div
              key={n.id}
              role="button"
              tabIndex={0}
              aria-label={read ? "Notification (read)" : "Mark notification as read"}
              className="cursor-pointer transition-colors hover:bg-subtle"
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (!read) markAsRead(n.id);
                }
              }}
              onClick={() => { if (!read) markAsRead(n.id); }}
            >
              {inner}
            </div>
          );
        })}
      </div>
      {items.length >= 100 && (
        <p className="text-center text-caption text-muted-foreground">
          Showing the latest 100 — older entries are retained in the system.
        </p>
      )}
    </div>
  );
}
