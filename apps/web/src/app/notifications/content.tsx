import { prisma } from "@nirman/db";
import { requireUser } from "@/lib/server";
import { Page, Section } from "@/components/page";
import { PageHeader } from "@/components/page-header";
import { NotificationList, type NotificationItem } from "./notification-list";

/**
 * /notifications — the desktop notification archive. The bell drawer caps
 * at the latest 50; this page is the full history with deep links, the
 * same power /m/notifications gives the field. Until this page existed a
 * desktop user had no way to review anything older than the drawer window.
 */
export async function NotificationsContent() {
  const user = await requireUser();
  const notifications = await prisma.inAppNotification.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      title: true,
      message: true,
      link: true,
      isRead: true,
      createdAt: true,
      metadata: true,
    },
  });
  // The list is capped at 100 — the true unread count needs its own query
  // or the header lies whenever a busy owner crosses the cap.
  const trueUnread = await prisma.inAppNotification.count({
    where: { userId: user.id, isRead: false },
  });

  const urgency = (n: (typeof notifications)[number]) =>
    (n.metadata as { urgency?: string } | null)?.urgency;
  // Unread-urgent first, then everything else in recency order — same
  // ordering the mobile inbox uses, so the two surfaces agree.
  const ordered = [
    ...notifications.filter((n) => !n.isRead && urgency(n) === "IMMEDIATE"),
    ...notifications.filter((n) => n.isRead || urgency(n) !== "IMMEDIATE"),
  ];

  const items: NotificationItem[] = ordered.map((n) => ({
    id: n.id,
    title: n.title,
    message: n.message,
    link: n.link,
    isRead: n.isRead,
    createdAt: n.createdAt.toISOString(),
  }));

  return (
    <Page>
      <PageHeader
        title="Notifications"
        description={
          trueUnread > 0
            ? `${trueUnread} unread — the full record of what the system told you`
            : "The full record of what the system told you"
        }
      />
      <Section bare>
        <NotificationList items={items} trueUnread={trueUnread} />
      </Section>
    </Page>
  );
}
