import { describe, expect, it } from "vitest";
import { projectSchema } from "./schemas";

describe("projectSchema", () => {
  it("treats a blank optional state as absent, as browser forms submit it", () => {
    const parsed = projectSchema.safeParse({ name: "Audit Heights", state: "" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.state).toBeNull();
  });

  it("accepts a valid two-digit GST state code", () => {
    const parsed = projectSchema.safeParse({ name: "Audit Heights", state: "27" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.state).toBe("27");
  });

  it("rejects non-GST state codes", () => {
    expect(projectSchema.safeParse({ name: "Audit Heights", state: "MH" }).success).toBe(false);
  });
});
