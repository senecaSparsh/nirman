"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ImportPanel } from "@/components/onboarding/import-panel";
import { IMPORT_ENTITIES, type ImportEntity } from "@/lib/import-sheet";
import { cn } from "@/lib/utils";

type Step = { key: string; label: string; done: boolean; count: number | null; href: string };
type Status = { complete: boolean; done: number; total: number; steps: Step[] };

export function OnboardingView({ allowed, initial }: { allowed: Record<ImportEntity, boolean>; initial?: ImportEntity }) {
  const entities = (Object.keys(IMPORT_ENTITIES) as ImportEntity[]).filter((e) => allowed[e]);
  const [active, setActive] = useState<ImportEntity | undefined>(initial ?? entities[0]);
  const [status, setStatus] = useState<Status | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (initial) setActive(initial);
  }, [initial]);

  useEffect(() => {
    let live = true;
    fetch("/api/onboarding/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((s: Status | null) => { if (live) setStatus(s); })
      .catch(() => {});
    return () => { live = false; };
  }, [version]);

  return (
    <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
      <Card>
        <CardHeader>
          <CardTitle>Setup progress</CardTitle>
          <CardDescription>{status ? `${status.done} of ${status.total} done` : "Loading…"}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2">
            {status?.steps.map((s) => (
              <li key={s.key} className="flex items-start gap-2 text-body">
                {s.done ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
                <Link href={s.href} className={cn("hover:underline", s.done && "text-muted-foreground")}>
                  {s.label}{s.count ? ` (${s.count})` : ""}
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <div role="tablist" aria-label="Which list" className="flex flex-wrap gap-2">
          {entities.map((e) => (
            <button
              key={e}
              type="button"
              role="tab"
              aria-selected={active === e}
              onClick={() => setActive(e)}
              className={cn(
                "rounded-md border px-3 py-1.5 text-body",
                active === e ? "border-brand bg-brand/10 font-medium" : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {IMPORT_ENTITIES[e].label}
            </button>
          ))}
        </div>
        {active && <ImportPanel key={active} entity={active} onImported={() => setVersion((v) => v + 1)} />}
      </div>
    </div>
  );
}
