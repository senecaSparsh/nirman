import { describe, expect, it } from "vitest";
import { backupArgs, resticArgs } from "./restic";

describe("restic invocation", () => {
  it("reads the passphrase from a file and never puts it on the command line", () => {
    const args = resticArgs({ repo: "/repo", passwordFile: "/secret" }, backupArgs("/data", "company:c1"));
    expect(args.slice(0, 4)).toEqual(["--repo", "/repo", "--password-file", "/secret"]);
    expect(args).not.toContain("--password");
  });

  it("tags every snapshot with its company", () => {
    expect(backupArgs("/data", "company:c1")).toContain("company:c1");
  });
});
