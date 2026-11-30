import { describe, it, expect, beforeEach, vi } from "vitest";

const photos = vi.hoisted(() => new Map<string, { blob: Blob; fileName: string }>());

vi.mock("./photo-store", () => ({
  getPendingPhoto: async (id: string) => photos.get(id) ?? null,
  deletePendingPhoto: async (id: string) => {
    photos.delete(id);
  },
}));

import { enqueue, listQueue, MAX_AUTO_RETRY, pendingQueue, syncQueue } from "./queue";

type Row = { id?: unknown; [key: string]: unknown };

const databases = new Map<string, Map<string, Map<unknown, Row>>>();

function dateOf(payload: unknown) {
  return (payload as { date: string }).date;
}

function request<T>(run: () => T) {
  const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
  setTimeout(() => {
    try {
      req.result = run();
      req.onsuccess?.();
    } catch (error) {
      req.error = error;
      req.onerror?.();
    }
  }, 0);
  return req;
}

function store(map: Map<unknown, Row>) {
  return {
    add: (row: Row) =>
      request(() => {
        if (map.has(row.id)) throw new Error("ConstraintError");
        map.set(row.id, structuredClone(row));
        return row.id;
      }),
    put: (row: Row) =>
      request(() => {
        map.set(row.id, structuredClone(row));
        return row.id;
      }),
    getAll: () => request(() => [...map.values()].map((row) => structuredClone(row))),
    delete: (key: unknown) =>
      request(() => {
        map.delete(key);
        return undefined;
      }),
    clear: () =>
      request(() => {
        map.clear();
        return undefined;
      }),
  };
}

const fakeIndexedDB = {
  open(name: string) {
    const req: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = {};
    setTimeout(() => {
      const isNew = !databases.has(name);
      if (isNew) databases.set(name, new Map());
      const stores = databases.get(name)!;
      req.result = {
        objectStoreNames: { contains: (s: string) => stores.has(s) },
        createObjectStore: (s: string) => {
          stores.set(s, new Map());
          return { createIndex: () => undefined };
        },
        transaction: (s: string) => ({ objectStore: () => store(stores.get(s)!) }),
        close: () => undefined,
      };
      if (isNew) req.onupgradeneeded?.();
      req.onsuccess?.();
    }, 0);
    return req;
  },
};

describe("offline queue sync", () => {
  beforeEach(() => {
    databases.clear();
    photos.clear();
    photos.set("ph-1", { blob: new Blob(["jpeg"], { type: "image/jpeg" }), fileName: "site.jpg" });
    vi.stubGlobal("indexedDB", fakeIndexedDB);
  });

  it("a retry after a lost response sends the same body, so the server can dedupe it", async () => {
    const calls: { url: string; body: string | undefined }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
      if (url === "/api/uploads") {
        return new Response(JSON.stringify({ url: "https://cdn.test/site.jpg" }), { status: 200 });
      }
      if (calls.filter((c) => c.url === "/api/dprs").length === 1) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });
    await enqueue("dpr", { projectId: "p1", date: "2026-11-02", photoUrls: [], pendingPhotoIds: ["ph-1"] });

    const result = await syncQueue(fetchImpl as unknown as typeof fetch);
    const dprBodies = calls.filter((c) => c.url === "/api/dprs").map((c) => c.body);

    expect(result.completed).toBe(1);
    expect(dprBodies).toHaveLength(2);
    expect(dprBodies[1]).toBe(dprBodies[0]);
  });

  it("a busy server (503) keeps the op pending instead of parking it as FAILED", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "Server is busy — please retry shortly", retryable: true }), { status: 503 }),
    );
    await enqueue("dpr", { projectId: "p1", date: "2026-11-02", photoUrls: [] });

    await syncQueue(fetchImpl as unknown as typeof fetch);
    const op = (await listQueue())[0];

    expect(op?.status).toBe("PENDING");
    expect(op?.error).toContain("busy");
    expect(op?.attempts).toBe(0);
  });

  it("a same-key request still in flight on the server defers without spending its retry budget", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "already in flight" }), { status: 409, headers: { "Retry-After": "1" } }),
    );
    await enqueue("dpr", { projectId: "p1", date: "2026-11-02", photoUrls: [] });

    for (let i = 0; i < 10; i++) await syncQueue(fetchImpl as unknown as typeof fetch);
    const op = (await listQueue())[0];

    expect(op?.status).toBe("PENDING");
    expect(op?.attempts).toBe(0);
  });

  it("a request whose outcome is unknown is parked for review at once and never re-sent", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "outcome unknown", outcomeUnknown: true }), { status: 409 }),
    );
    await enqueue("dpr", { projectId: "p1", date: "2026-11-02", photoUrls: [] });

    await syncQueue(fetchImpl as unknown as typeof fetch);
    await syncQueue(fetchImpl as unknown as typeof fetch);
    const op = (await listQueue())[0];

    expect(op?.status).toBe("FAILED");
    expect(op?.attempts).toBe(MAX_AUTO_RETRY);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await pendingQueue()).toHaveLength(0);
  });

  it("a per-op timeout (504) parks that op after its retry budget without blocking the ops behind it", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
      dateOf(JSON.parse(String(init?.body))) === "A"
        ? new Response(JSON.stringify({ error: "Database request timed out — please retry" }), { status: 504 })
        : new Response(JSON.stringify({ ok: true }), { status: 201 }),
    );
    await enqueue("dpr", { projectId: "p1", date: "A", photoUrls: [] });
    await enqueue("dpr", { projectId: "p1", date: "B", photoUrls: [] });

    for (let i = 0; i < 10; i++) await syncQueue(fetchImpl as unknown as typeof fetch);
    const rows = await listQueue();

    expect(rows.find((op) => dateOf(op.payload) === "A")?.status).toBe("FAILED");
    expect(rows.find((op) => dateOf(op.payload) === "B")?.status).toBe("COMPLETED");
  });

  it("a photo the server rejects fails only that op for review, and the ops behind it still sync", async () => {
    photos.set("ph-big", { blob: new Blob(["big"], { type: "image/jpeg" }), fileName: "big.jpg" });
    const fetchImpl = vi.fn(async (url: string) =>
      url === "/api/uploads"
        ? new Response(JSON.stringify({ error: "File too large" }), { status: 413 })
        : new Response(JSON.stringify({ ok: true }), { status: 201 }),
    );
    await enqueue("dpr", { projectId: "p1", date: "PHOTO", photoUrls: [], pendingPhotoIds: ["ph-big"] });
    await enqueue("dpr", { projectId: "p1", date: "PLAIN", photoUrls: [] });

    await syncQueue(fetchImpl as unknown as typeof fetch);
    const rows = await listQueue();

    expect(rows.find((op) => dateOf(op.payload) === "PHOTO")?.status).toBe("FAILED");
    expect(rows.find((op) => dateOf(op.payload) === "PLAIN")?.status).toBe("COMPLETED");
  });

  it("a photo upload that keeps failing with a server error parks that op after its budget without blocking the ops behind it", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url === "/api/uploads"
        ? new Response(JSON.stringify({ error: "storage unavailable" }), { status: 500 })
        : new Response(JSON.stringify({ ok: true }), { status: 201 }),
    );
    await enqueue("dpr", { projectId: "p1", date: "PHOTO", photoUrls: [], pendingPhotoIds: ["ph-1"] });
    await enqueue("dpr", { projectId: "p1", date: "PLAIN", photoUrls: [] });

    for (let i = 0; i < 10; i++) await syncQueue(fetchImpl as unknown as typeof fetch);
    const rows = await listQueue();

    expect(rows.find((op) => dateOf(op.payload) === "PHOTO")?.status).toBe("FAILED");
    expect(rows.find((op) => dateOf(op.payload) === "PLAIN")?.status).toBe("COMPLETED");
  });

  it("an expired session (401) keeps the op pending without spending its retry budget", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }));
    await enqueue("dpr", { projectId: "p1", date: "A", photoUrls: [] });

    for (let i = 0; i < 10; i++) await syncQueue(fetchImpl as unknown as typeof fetch);
    const op = (await listQueue())[0];

    expect(op?.status).toBe("PENDING");
    expect(op?.attempts).toBe(0);
  });

  it("an expense claim saved but not submitted is kept for review instead of reported as synced", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: true, id: "claim-1", submitted: false, approved: false, submitError: "Claim could not be submitted right now" }),
        { status: 201 },
      ),
    );
    await enqueue("expense-claim", { claimantId: "u1", description: "Fuel", lines: [{ category: "Fuel", amount: 500 }], submit: true });

    const result = await syncQueue(fetchImpl as unknown as typeof fetch);
    const op = (await listQueue())[0];

    expect(result.completed).toBe(0);
    expect(op?.status).toBe("FAILED");
    expect(op?.error).toContain("Saved as a draft, not submitted");
    expect(op?.error).toContain("Finish it from its detail page");
    expect(op?.attempts).toBe(MAX_AUTO_RETRY);
  });

  it("a DPR saved whose final approval failed is kept for review instead of reported as synced", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, id: "dpr-1", autoApproveError: "no site store" }), { status: 201 }),
    );
    await enqueue("dpr", { projectId: "p1", date: "2026-11-02", photoUrls: [] });

    const result = await syncQueue(fetchImpl as unknown as typeof fetch);
    const op = (await listQueue())[0];

    expect(result.completed).toBe(0);
    expect(op?.status).toBe("FAILED");
    expect(op?.error).toContain("Saved, but final approval failed");
    expect(op?.error).toContain("no site store");
  });

  it("an op left SYNCING by an interrupted sync is retried, not stranded", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 }));
    const op = await enqueue("dpr", { projectId: "p1", date: "2026-11-02", photoUrls: [] });
    const rows = databases.get("nirman-field")!.get("queue")!;
    rows.set(op.id, { ...rows.get(op.id)!, status: "SYNCING" });

    const result = await syncQueue(fetchImpl as unknown as typeof fetch);

    expect(result.completed).toBe(1);
  });
});
