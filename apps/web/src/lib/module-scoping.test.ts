import { describe, expect, it } from "vitest";
import {
  ALL_PERMISSIONS,
  MODULE_PRESETS,
  OPTIONAL_MODULE_KEYS,
  PERM,
  PERMISSION_MODULES,
  withoutDisabledModules,
} from "@/lib/roles";

describe("withoutDisabledModules", () => {
  it("returns permissions unchanged when nothing is disabled", () => {
    const perms = [PERM.SALES_VIEW, PERM.FINANCE_VIEW];
    expect(withoutDisabledModules(perms, [])).toEqual(perms);
    expect(withoutDisabledModules(perms, null)).toEqual(perms);
    expect(withoutDisabledModules(perms, undefined)).toEqual(perms);
  });

  it("removes every permission of a disabled module", () => {
    const perms = [PERM.SALES_VIEW, PERM.SALES_MANAGE, PERM.SALE_CREATE, PERM.FINANCE_VIEW];
    expect(withoutDisabledModules(perms, ["sales"])).toEqual([PERM.FINANCE_VIEW]);
  });

  it("never strips core modules even if listed", () => {
    // finance/inventory/procurement/projects/admin/tasks are core — a typo or
    // crafted API payload naming them must not lock the company out of books.
    const perms = [PERM.FINANCE_VIEW, PERM.INVENTORY_VIEW, PERM.USERS_MANAGE];
    expect(withoutDisabledModules(perms, ["finance", "inventory", "admin"])).toEqual(perms);
  });

  it("ignores unknown module keys", () => {
    const perms = [PERM.SALES_VIEW];
    expect(withoutDisabledModules(perms, ["not-a-module"])).toEqual(perms);
  });

  it("every optional module key exists in PERMISSION_MODULES", () => {
    const keys = new Set(PERMISSION_MODULES.map((m) => m.key));
    for (const k of OPTIONAL_MODULE_KEYS) expect(keys.has(k), k).toBe(true);
  });

  it("presets only reference optional modules", () => {
    for (const [preset, mods] of Object.entries(MODULE_PRESETS)) {
      for (const m of mods) {
        expect((OPTIONAL_MODULE_KEYS as readonly string[]).includes(m), `${preset}:${m}`).toBe(true);
      }
    }
  });

  it("OWNER-level permissions survive any module switch", () => {
    // users.manage/company.manage live in the admin (core) module — the owner
    // must always be able to re-open settings to turn modules back on.
    expect(withoutDisabledModules(ALL_PERMISSIONS, [...OPTIONAL_MODULE_KEYS])).toContain(PERM.USERS_MANAGE);
    expect(withoutDisabledModules(ALL_PERMISSIONS, [...OPTIONAL_MODULE_KEYS])).toContain(PERM.COMPANY_MANAGE);
  });
});
