import { NextRequest, NextResponse } from "next/server";
import { resolveTarget } from "@/lib/surface-map";

/**
 * Auth + surface-selection middleware.
 *
 * SURFACE SELECTION (mobile vs desktop):
 * Two layers work together to ensure the user always sees the correct
 * surface for their screen size:
 *
 * 1. SERVER-SIDE (this middleware, UA-based): A one-time *landing*
 *    redirect sends mobile-UA users from "/" to "/m" so they never see
 *    a flash of desktop content on initial load. This is the initial
 *    guess — it prevents the flash but is not the final word.
 *
 * 2. CLIENT-SIDE (<SurfaceAdapter>, screen-size-based): Mounted in the
 *    root layout, watches `window.matchMedia("(max-width: 1023px)")` and
 *    instantly redirects between surfaces when the viewport crosses the
 *    breakpoint. This handles resize, orientation change, and corrects
 *    any UA-based misclassification. No mobile user sees desktop, no
 *    desktop user sees mobile — regardless of how they resize.
 *
 * The client-side adapter is the source of truth for screen-size-based
 * routing. The server-side UA redirect is just a flash-prevention
 * optimization for the initial page load.
 *
 * Rules:
 *   · "/" + mobile UA            →  302 to "/m"  (one-time landing)
 *   · deep routes + mobile UA    →  302 to their /m/* equivalents
 *   · "/m" + mobile UA           →  stays (already mobile)
 *   · "/m*" + non-mobile UA      →  stays — /m/* is a first-class surface;
 *     shared links and owner previews render the mobile UI in a
 *     phone-width column on wide screens (no reverse redirect).
 *   · No desktop escape hatch — a phone never sees the desktop surface,
 *     and the CSS surface gate means it can't paint even for one frame.
 *
 * Auth (all environments): checks for the better-auth session cookie. If
 * missing, redirects to /sign-in. Set AUTH_BYPASS=true to skip the cookie
 * check entirely (getSession() then returns a synthetic dev user) — useful
 * for headless local dev where you don't want to sign in.
 *
 * Public routes (always accessible, no cookie check):
 *   - /sign-in
 *   - /api/auth/*  (better-auth's own endpoints, incl. /api/auth/demo-login)
 *   - Static assets (_next/*, favicon, images)
 */

// ── Mobile UA detection ─────────────────────────────────────
// Matches phones (iPhone, Android phones, small Windows phones). Tablets
// in landscape are intentionally NOT matched — they get the desktop surface
// since they have enough width. This is a heuristic — the client-side
// <SurfaceAdapter> corrects any misclassification against the real viewport.
const MOBILE_UA = /Android(?:(?=.*Mobile)|(?=.*\bSilk\b))|iPhone|iPod|Windows Phone|BlackBerry|Opera Mini|Mobile\b/i;

/** Test if a User-Agent string is a mobile device. */
export function isMobileUA(ua: string): boolean {
  return MOBILE_UA.test(ua);
}

function isMobileRequest(req: NextRequest): boolean {
  const ua = req.headers.get("user-agent") ?? "";
  return isMobileUA(ua);
}

/** Check if a pathname is a public route (always accessible, no cookie check). */
export function isPublicRoute(pathname: string): boolean {
  return (
    pathname === "/sign-in" ||
    pathname.startsWith("/sign-in/") ||
    pathname === "/sign-up" ||
    pathname.startsWith("/sign-up/") ||
    pathname === "/forgot-password" ||
    pathname.startsWith("/forgot-password/") ||
    pathname === "/reset-password" ||
    pathname.startsWith("/reset-password/") ||
    pathname === "/change-password" ||
    pathname.startsWith("/change-password/") ||
    pathname === "/consent" ||
    pathname.startsWith("/consent/") ||
    pathname === "/privacy" ||
    pathname.startsWith("/privacy/") ||
    pathname === "/terms" ||
    pathname.startsWith("/terms/") ||
    pathname.startsWith("/accept/") ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/api/telephony/webhook") ||
    // Customer portal only — "/portal-listings" (a staff page) must NOT
    // match: it needs the auth cookie check + surface redirects like any
    // other app route.
    pathname === "/portal" ||
    pathname.startsWith("/portal/") ||
    pathname.startsWith("/api/portal/") ||
    // Supplier portal — own OTP auth via /api/supplier-portal/auth/*.
    pathname === "/supplier-portal" ||
    pathname.startsWith("/supplier-portal/") ||
    pathname.startsWith("/api/supplier-portal/") ||
    // Public property discovery + enquiry — buyer-facing, no login.
    pathname === "/properties" ||
    pathname.startsWith("/properties/") ||
    pathname === "/api/enquiries" ||
    pathname.startsWith("/api/enquiries/") ||
    // Public ATS buyer-acceptance POST — the link token IS the auth.
    pathname === "/api/accept" ||
    pathname.startsWith("/api/accept/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/favicon") ||
    /\.(svg|png|jpg|jpeg|gif|webp|ico|css|js|map|webmanifest|txt)$/.test(pathname)
  );
}

/** Check if a pathname is an auth rate-limited endpoint.
 * Covers all sensitive auth endpoints: sign-in, sign-up, password reset/change,
 * phone-otp, phone-password, and demo-login. bootstrap is deliberately NOT
 * limited: it is a read-only fresh-deploy probe the sign-in page itself fires
 * several times per load — counting it meant the page consumed most of the
 * 10/min budget before the user even clicked, and two refreshes inside a
 * minute could lock a legitimate user out of their own login. It reveals
 * nothing /sign-up doesn't already show.
 */
export function isAuthRateLimitedPath(pathname: string): boolean {
  if (!pathname.startsWith("/api/auth/")) return false;
  return /sign-in|sign-up|password|phone-otp|phone-password|demo-login/.test(pathname);
}

// ── Edge-compatible auth rate limiter ──────────────────────────
// Simple in-memory token bucket for auth endpoints. Edge runtime can't
// use node:os/node:fs (the main rate-limit.ts), so this is a lightweight
// standalone limiter. State persists within a single instance (single-
// instance deploy). 10 attempts per IP per minute.
const authBuckets = new Map<string, { count: number; resetAt: number }>();
const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_ATTEMPTS = 10;

function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const bucket = authBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    authBuckets.set(ip, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    return true;
  }
  bucket.count++;
  return bucket.count <= AUTH_MAX_ATTEMPTS;
}

// Periodically evict expired buckets (runs on each call, cheap).
function evictAuthBuckets() {
  const now = Date.now();
  for (const [key, bucket] of authBuckets) {
    if (now > bucket.resetAt) authBuckets.delete(key);
  }
}

function getClientIp(req: NextRequest): string {
  // Prefer x-real-ip (set by Traefik/Nginx — single value, not spoofable)
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  // Fall back to x-forwarded-for — use the LAST value (set by the trusted proxy),
  // not the first (which can be spoofed by the client)
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim());
    return parts[parts.length - 1] ?? "";
  }
  return "local";
}

export function middleware(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;

  // ── Server-side mobile redirect (eliminates flash + handles deep routes) ──
  // Mobile UA users are redirected from desktop routes to their mobile
  // equivalents. This covers BOTH the landing page ("/") AND deep routes
  // (e.g., "/hr/employees" → "/m/hr/employees"). The client-side
  // <SurfaceAdapter> handles viewport-size-based redirects (e.g., resize,
  // orientation change), but this server-side redirect is the reliable
  // fallback that doesn't depend on JavaScript hydration.
  //
  // The target is resolved through lib/surface-map's manifest-aware
  // mapping — the SAME logic the client adapter uses. A blind "/m" prefix
  // is NOT safe: several desktop homes live at different mobile paths
  // ("/dprs" → "/m/dprs", "/finance" → "/m/accounts"), and prefixing
  // produced a "/m/dprs" 404 as the very first screen a site engineer
  // saw after sign-in. When no mobile equivalent exists we land on
  // "/m/home" instead of a nonexistent path — same as the client adapter.
  //
  // Skip: /m routes (already mobile), /print (print pages), /portal
  // (customer portal), /api, and public routes. There is intentionally NO
  // desktop escape hatch — a phone must never see the desktop surface.
  if (
    isMobileRequest(req) &&
    !pathname.startsWith("/m/") &&
    pathname !== "/m" &&
    !pathname.startsWith("/print") &&
    // Print-style routes outside /print/* (e.g. /sales/[id]/print) have no
    // /m equivalent — render the document in place on mobile too.
    !pathname.endsWith("/print") &&
    // "/portal" = customer portal (surface-agnostic). "/portal-listings"
    // is a STAFF page — it must get the mobile redirect like any app route.
    !(pathname === "/portal" || pathname.startsWith("/portal/")) &&
    !(pathname === "/supplier-portal" || pathname.startsWith("/supplier-portal/")) &&
    !pathname.startsWith("/api") &&
    !isPublicRoute(pathname) &&
    !searchParams.has("__surface") &&
    pathname !== "/"
  ) {
    const search = searchParams.size ? `?${searchParams.toString()}` : "";
    const target = resolveTarget(pathname, search, true) ?? "/m/home" + search;
    return NextResponse.redirect(new URL(target, req.url));
  }

  // Landing page redirect (kept separate for the /m → /m/home redirect)
  // The `__surface` marker is honored here too — without it the adapter's
  // widen-redirect ("mobile UA + wide viewport" → "/?__surface=1") gets
  // bounced straight back to "/m", which the adapter re-redirects to "/",
  // looping forever on a blank page (observed live: foldables, landscape
  // tablets, devtools device emulation). The adapter is viewport-aware and
  // is the source of truth for size-based routing.
  if (pathname === "/" && isMobileRequest(req) && !searchParams.has("__surface")) {
    return NextResponse.redirect(new URL("/m", req.url));
  }

  // ── /m/* is a first-class surface — never redirect it to desktop ──
  // A mobile URL opened on a wide screen (owner previewing the field app,
  // a shared link, a desktop bookmark) must render the mobile UI, not
  // bounce to the desktop route. There is intentionally NO reverse
  // redirect: only desktop→mobile fires (a phone must never see desktop);
  // mobile→desktop does not. globals.css renders [data-surface="mobile"]
  // as a centered phone-width column on ≥1024px so it reads as a phone
  // frame, not a stretched layout.

  // AUTH_BYPASS=true: skip the auth gate entirely (headless dev mode).
  // Hard-gated to non-production so it can never leak into a real deploy
  // even if the env var is accidentally set.
  if (process.env.AUTH_BYPASS === "true" && process.env.NODE_ENV !== "production") {
    return NextResponse.next();
  }

  // Rate-limit sensitive auth endpoints BEFORE the public-route early return.
  // This must run first — otherwise the public route check for /api/auth/*
  // returns next() and the rate limiter below is never reached.
  if (isAuthRateLimitedPath(pathname)) {
    evictAuthBuckets();
    const ip = getClientIp(req);
    if (!checkAuthRateLimit(ip)) {
      return NextResponse.json(
        { error: "Too many attempts. Please wait a minute and try again." },
        { status: 429, headers: { "Retry-After": "60" } },
      );
    }
  }

  // Public routes — always accessible (after rate limiting check above)
  if (
    pathname === "/sign-in" ||
    pathname.startsWith("/sign-in/") ||
    pathname === "/sign-up" ||
    pathname.startsWith("/sign-up/") ||
    pathname === "/forgot-password" ||
    pathname.startsWith("/forgot-password/") ||
    pathname === "/reset-password" ||
    pathname.startsWith("/reset-password/") ||
    pathname === "/change-password" ||
    pathname.startsWith("/change-password/") ||
    pathname === "/consent" ||
    pathname.startsWith("/consent/") ||
    pathname === "/privacy" ||
    pathname.startsWith("/privacy/") ||
    pathname === "/terms" ||
    pathname.startsWith("/terms/") ||
    pathname.startsWith("/accept/") ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/api/telephony/webhook") ||
    // Same boundary as isPublicRoute — /portal-listings is staff surface.
    pathname === "/portal" ||
    pathname.startsWith("/portal/") ||
    pathname.startsWith("/api/portal/") ||
    // Supplier portal — own OTP auth via /api/supplier-portal/auth/*.
    pathname === "/supplier-portal" ||
    pathname.startsWith("/supplier-portal/") ||
    pathname.startsWith("/api/supplier-portal/") ||
    // Public property discovery + enquiry — buyer-facing, no login.
    pathname === "/properties" ||
    pathname.startsWith("/properties/") ||
    pathname === "/api/enquiries" ||
    pathname.startsWith("/api/enquiries/") ||
    // Public ATS buyer-acceptance POST — the link token IS the auth.
    pathname === "/api/accept" ||
    pathname.startsWith("/api/accept/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/favicon") ||
    pathname.match(/\.(svg|png|jpg|jpeg|gif|webp|ico|css|js|map|webmanifest|txt)$/)
  ) {
    return NextResponse.next();
  }

  // API routes: let them through without a cookie redirect. Each route
  // handler calls apiHandler()/getSession() which returns a proper 401
  // JSON response when there's no session. The client-side 401 fetch
  // interceptor (in AppShell/MobileShell) then redirects to /sign-in.
  // Redirecting API routes here would serve HTML to fetch() callers,
  // causing JSON parse errors ("Fetch failed loading").
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // Check for the better-auth session cookie.
  // better-auth uses "better-auth.session_token" in dev and
  // "__Secure-better-auth.session_token" in production (secure cookie prefix).
  // Also check the ".sig" variant used for signed cookies.
  const sessionCookie =
    req.cookies.get("better-auth.session_token")?.value ||
    req.cookies.get("__Secure-better-auth.session_token")?.value ||
    req.cookies.get("better-auth.session_token.sig")?.value ||
    req.cookies.get("__Secure-better-auth.session_token.sig")?.value;

  if (!sessionCookie) {
    // Print pages are also reachable by customer-portal users (allotment
    // letter, demand notice) — let the request through when a portal cookie
    // exists; each print page verifies the signed cookie and scopes the
    // document to that customer before rendering anything.
    if (
      pathname.startsWith("/print") &&
      req.cookies.get("nirman-portal-customer")?.value
    ) {
      return NextResponse.next();
    }
    const signInUrl = new URL("/sign-in", req.url);
    // Preserve the intended destination so we can redirect after sign-in.
    // For mobile users hitting "/", redirect to "/m" after sign-in (not "/")
    // so they land on the mobile surface, not the desktop home.
    const redirectTarget =
      pathname === "/" && isMobileRequest(req)
        ? "/m"
        : pathname;
    signInUrl.searchParams.set("redirect", redirectTarget);
    return NextResponse.redirect(signInUrl);
  }

  return NextResponse.next();
}

export const config = {
  // Run on all routes except static assets, non-auth API routes, and files
  // with extensions. Auth API routes (/api/auth/*) ARE included so the
  // rate limiter can protect sign-in/sign-up/password endpoints. Other API
  // routes are excluded to avoid running UA regex + cookie logic on every
  // API call — a meaningful saving under load.
  matcher: [
    // "monitoring" = the Sentry tunnel route — must bypass auth/UA logic.
    "/((?!_next/static|_next/image|favicon.ico|monitoring|api/auth/telephony|api/portal|api/telephony|api/health|api/cron|.*\\..*).*)",
    "/api/auth/(.*)",
  ],
};
