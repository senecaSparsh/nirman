import { isAbsolute, join } from "node:path";

function resolveDir(configured: string | undefined, fallback: string): string {
  if (!configured) return join(process.cwd(), fallback);
  return isAbsolute(configured) ? configured : join(process.cwd(), configured);
}

export const uploadDir = (): string => resolveDir(process.env.UPLOAD_DIR, "storage/uploads");
export const recordingsDir = (): string => resolveDir(process.env.RECORDINGS_DIR, "data/recordings");
