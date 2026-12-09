import { createHash } from "node:crypto";

export const hashSmsKey = (key: string): string => createHash("sha256").update(key).digest("hex");
