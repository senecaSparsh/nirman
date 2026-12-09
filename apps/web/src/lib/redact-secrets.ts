// Keys whose values are credentials. Matches exact names used for bearer keys (`key`, `token`)
// and any name ending in token, secret, password or apiKey. Business fields such as
// tokenAmount are not matched.
const SECRET_KEY = /^(key|token|secret|password|apikey|.*token|.*secret|.*password|.*apikey)$/i;

export function isSecretKey(name: string): boolean {
  return SECRET_KEY.test(name);
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, isSecretKey(k) ? "[redacted]" : redactSecrets(v)]),
    );
  }
  return value;
}
