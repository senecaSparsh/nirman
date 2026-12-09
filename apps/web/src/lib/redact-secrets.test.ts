import { describe, expect, it } from "vitest";
import { isSecretKey, redactSecrets } from "./redact-secrets";

describe("redactSecrets", () => {
  it("hides credential values at any depth and keeps business fields", () => {
    const out = redactSecrets({
      label: "Site phone",
      token: "abc123",
      nested: { apiKey: "k", tokenAmount: 5000, passwordChangedAt: "2026-01-01" },
      list: [{ key: "device-key", name: "x" }],
    });
    expect(out).toEqual({
      label: "Site phone",
      token: "[redacted]",
      nested: { apiKey: "[redacted]", tokenAmount: 5000, passwordChangedAt: "2026-01-01" },
      list: [{ key: "[redacted]", name: "x" }],
    });
  });

  it("recognises credential names and ignores business names", () => {
    expect(["token", "accessToken", "apiSecret", "newPassword", "contractToken", "key"].every(isSecretKey)).toBe(true);
    expect(["tokenAmount", "keyword", "monkey", "label", "passwordChangedAt"].some(isSecretKey)).toBe(false);
  });
});
