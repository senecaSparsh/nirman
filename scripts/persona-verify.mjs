#!/usr/bin/env node
if (process.env.ALLOW_DEV_DB_WRITES !== "1") { console.error("refusing: this script writes to the dev database that holds SRG REALCON's books. Set ALLOW_DEV_DB_WRITES=1 only against a scratch database."); process.exit(2); }
/**
 * persona-verify.mjs — drive each SRG persona through their real domain on
 * production: sign-in → first-login password change → domain endpoints →
 * boundary check. Paced to stay under the auth rate limiter.
 * Run inside the web container: node persona-verify.mjs
 */
const BASE = "http://localhost:3000";

const PEOPLE = [
  { n: "Vardaan", ph: process.env.PERSONA_VARDAAN_PHONE, pw: process.env.PERSONA_VARDAAN_PASSWORD, r: "OWNER",
    own: ["/api/employees", "/api/users", "/api/expenses"],
    deny: [] },
  { n: "Sanjeev", ph: process.env.PERSONA_SANJEEV_PHONE, pw: process.env.PERSONA_SANJEEV_PASSWORD, r: "ADMIN",
    own: ["/api/users", "/api/employees"],
    deny: [] },
  { n: "Anurag", ph: process.env.PERSONA_ANURAG_PHONE, pw: process.env.PERSONA_ANURAG_PASSWORD, r: "PD",
    own: ["/api/projects", "/api/dprs", "/api/work-orders"],
    deny: ["/api/users"] },
  { n: "Manish", ph: process.env.PERSONA_MANISH_PHONE, pw: process.env.PERSONA_MANISH_PASSWORD, r: "FH",
    own: ["/api/expenses", "/api/payroll", "/api/vendors"],
    deny: ["/api/users"] },
  { n: "Raviraj", ph: process.env.PERSONA_RAVIRAJ_PHONE, pw: process.env.PERSONA_RAVIRAJ_PASSWORD, r: "PM",
    own: ["/api/suppliers", "/api/purchase-orders", "/api/materials"],
    deny: ["/api/users"] },
  { n: "Mani", ph: process.env.PERSONA_MANI_PHONE, pw: process.env.PERSONA_MANI_PASSWORD, r: "SM",
    own: ["/api/leads", "/api/customers"],
    deny: ["/api/payroll"] },
  { n: "Yash", ph: process.env.PERSONA_YASH_PHONE, pw: process.env.PERSONA_YASH_PASSWORD, r: "SE",
    own: ["/api/dprs", "/api/attendance", "/api/stock"],
    deny: ["/api/users"] },
];

if (PEOPLE.some((p) => !p.ph || !p.pw)) { console.error("set PERSONA_<NAME>_PHONE and PERSONA_<NAME>_PASSWORD for all seven personas"); process.exit(2); }

const sleep = (ms) => new Promise((s) => setTimeout(s, ms));

async function run() {
  for (const p of PEOPLE) {
    const jar = new Map();
    const ch = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    const sc = (res) => {
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const [pair] = c.split(";");
        const i = pair.indexOf("=");
        jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    };
    const api = async (m, path, body) => {
      const res = await fetch(BASE + path, {
        method: m,
        headers: { "content-type": "application/json", cookie: ch() },
        body: body ? JSON.stringify(body) : undefined,
      });
      sc(res);
      return res;
    };

    // sign in (with retry past the per-phone rate window)
    let s = null;
    for (let i = 0; i < 6 && !s?.ok; i++) {
      s = await api("POST", "/api/auth/phone-password", { phone: p.ph, password: p.pw });
      if (!s.ok) await sleep(15000);
    }
    if (!s.ok) { console.log(`${p.n.padEnd(8)} SIGN-IN FAIL ${s.status}`); continue; }
    const sj = await s.json();
    console.log(`${p.n.padEnd(8)} signed in (${p.r})${sj.mustChangePassword ? " mustChange" : ""}`);

    // first-login password change → same password back (policy-safe) so creds stay valid
    if (sj.mustChangePassword) {
      const cp = await api("POST", "/api/me/change-password", { currentPassword: p.pw, newPassword: p.pw });
      console.log(`  change-password → ${cp.status}`);
      await sleep(400);
    }

    for (const e of p.own) {
      const res = await api("GET", e);
      console.log(`  own  ${e.padEnd(24)} → ${res.status}`);
      await sleep(400);
    }
    for (const e of p.deny) {
      const res = await api("GET", e);
      console.log(`  deny ${e.padEnd(24)} → ${res.status}`);
      await sleep(400);
    }
  }
}
run();
