// Small HTTP helpers (no framework, E10).

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

export const error = (status: number, message: string) => json({ error: message }, status);

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_BODY = 512 * 1024;

/** Reads a body with a hard size limit (header and actual length). */
export async function readBody(req: Request, max = MAX_BODY): Promise<string> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > max) throw new HttpError(413, "body too large");
  const buf = await req.arrayBuffer();
  if (buf.byteLength > max) throw new HttpError(413, "body too large");
  return new TextDecoder().decode(buf);
}

export async function readJson(req: Request, max = MAX_BODY): Promise<unknown> {
  const text = await readBody(req, max);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid json");
  }
}

/** Fixed-window rate limiter, in memory (one relay process). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private limit: number, private windowMs: number) {}
  allow(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || h.reset <= now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      if (this.hits.size > 10_000) this.sweep(now);
      return true;
    }
    h.n++;
    return h.n <= this.limit;
  }
  private sweep(now: number) {
    for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
  }
}

export const securityHeaders: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};
