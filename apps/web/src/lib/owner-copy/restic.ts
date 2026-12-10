import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ResticRepo = { repo: string; passwordFile: string };

/** The passphrase is read from a file and never placed on the command line. */
export function resticArgs(repo: ResticRepo, args: string[]): string[] {
  return ["--repo", repo.repo, "--password-file", repo.passwordFile, ...args];
}

export async function restic(repo: ResticRepo, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("restic", resticArgs(repo, args), { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export const backupArgs = (dir: string, tag: string) => ["backup", dir, "--tag", tag, "--json"];
export const checkArgs = ["check", "--read-data"];
export const restoreArgs = (target: string, tag: string) => ["restore", "latest", "--tag", tag, "--target", target];
