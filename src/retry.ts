export function retryDelay(attempt: number, header?: string | null, now = Date.now()) {
  const ms = header && /^\d+$/.test(header.trim()) ? Number(header)*1000 :
    header ? Date.parse(header)-now : 0;
  return Math.max(Number.isFinite(ms) ? ms : 0,
    Math.min(30000, Math.round(1000 * 2 ** Math.min(attempt,5) * (1 + Math.random() * .2))));
}

export function expired(error: unknown) {
  const e = error as {code?: unknown; status?: unknown};
  return Number(e?.status ?? e?.code) === 401 ||
    /\b(?:HTTP 401|unauthorized|token[ _-]expired|expired[ _-]token|run[ _-]closed|run[ _-]ended)\b/i.test(String(error));
}

export function transient(error: unknown) {
  const e = error as {code?: unknown; status?: unknown};
  return !expired(error) && ([-32001,429,502,503,504].includes(Number(e?.status ?? e?.code)) ||
    /\b(429|502|503|504|fetch failed|timeout|timed out|ECONNRESET|ETIMEDOUT)\b/i.test(String(error)));
}
