// Sends waiting notifications to phones through Firebase Cloud Messaging.
import { inQuietHours } from "../engine/time.ts";
import { iso } from "./core.ts";
import type { Db } from "./db.ts";
import type { Settings } from "./types.ts";

export type Transaction = <T>(work: (db: Db) => Promise<T>) => Promise<T>;
interface Waiting { id: string; kind: string; title: string; body: string; tokens: string[] }

/**
 * Takes the notifications that should go out now and marks them as sent, so two
 * runs never send the same one. During quiet hours only a parent's reminder goes
 * out: it was sent on purpose, and it starts a clock that can cost money.
 */
export async function claim(db: Db, now: number): Promise<Waiting[]> {
  const [s] = await db.query<Settings>("select * from settings");
  const quiet = inQuietHours(now, s.quiet_start, s.quiet_end, s.timezone);
  const rows = await db.query<Waiting & { recipient_id: string; read_at: string | null }>(
    `update notifications set pushed_at = $1 where id in (
       select id from notifications
       where pushed_at is null and created_at > $2 and (not $3::boolean or kind = 'reminder' or read_at is not null)
       order by created_at limit 50 for update skip locked)
     returning id, kind, title, body, recipient_id, read_at, created_at`,
    [iso(now), iso(now - 24 * 3_600_000), quiet]);
  if (!rows.length) return [];
  const tokens = await db.query<{ token: string; profile_id: string }>("select token, profile_id from push_tokens");
  return rows
    .filter((r) => !r.read_at) // already seen in the app
    .map(({ id, kind, title, body, recipient_id }) => ({
      id, kind, title, body, tokens: tokens.filter((t) => t.profile_id === recipient_id).map((t) => t.token),
    }))
    .filter((r) => r.tokens.length);
}

// ---------- Firebase ----------

interface ServiceAccount { project_id: string; client_email: string; private_key: string }

/** Accepts the key file's JSON, or the same thing base64-encoded. */
export function readServiceAccount(value: string | undefined): ServiceAccount | null {
  if (!value) return null;
  const account = JSON.parse(value.trim().startsWith("{") ? value : atob(value.trim()));
  return account.project_id && account.client_email && account.private_key ? account : null;
}

const base64url = (data: string | ArrayBuffer) =>
  btoa(typeof data === "string" ? data : String.fromCharCode(...new Uint8Array(data)))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

let cached: { token: string; until: number; email: string } | null = null;

async function accessToken(a: ServiceAccount): Promise<string> {
  const now = Date.now();
  if (cached && cached.email === a.client_email && cached.until > now) return cached.token;
  const seconds = Math.floor(now / 1000);
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({
    iss: a.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: seconds, exp: seconds + 3600,
  }));
  const der = Uint8Array.from(atob(a.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${head}.${claims}.${base64url(signature)}`,
    }),
  });
  if (!res.ok) throw new Error(`Firebase sign-in failed with status ${res.status}`);
  const { access_token, expires_in } = await res.json();
  cached = { token: access_token, until: now + (expires_in - 300) * 1000, email: a.client_email };
  return access_token;
}

/** "gone" means the app was uninstalled or the token replaced. */
async function send(a: ServiceAccount, bearer: string, token: string, n: Waiting): Promise<"sent" | "gone" | "failed"> {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        token,
        notification: { title: n.title, body: n.body },
        data: { kind: n.kind },
        android: { priority: "HIGH", notification: { channel_id: "family" } },
      },
    }),
  });
  if (res.ok) return "sent";
  const problem = await res.text();
  if (res.status === 404 || problem.includes("UNREGISTERED")) return "gone";
  console.error("Push not sent", res.status, problem.slice(0, 300));
  return "failed";
}

/** Sends everything that's waiting. Problems are logged, never thrown: a push must not break an action. */
export async function deliver(transaction: Transaction, secret: string | undefined, now = Date.now()): Promise<void> {
  try {
    const account = readServiceAccount(secret);
    if (!account) return; // push isn't set up yet; notifications still show in the app
    const waiting = await transaction((db) => claim(db, now));
    if (!waiting.length) return;

    const retry: string[] = [], gone: string[] = [];
    try {
      const bearer = await accessToken(account);
      await Promise.all(waiting.map(async (n) => {
        const results = await Promise.all(n.tokens.map(async (token) => {
          const result = await send(account, bearer, token, n).catch(() => "failed" as const);
          if (result === "gone") gone.push(token);
          return result;
        }));
        if (results.includes("failed") && !results.includes("sent")) retry.push(n.id);
      }));
    } catch (e) {
      console.error(e);
      retry.push(...waiting.map((n) => n.id));
    }
    if (retry.length || gone.length) {
      await transaction(async (db) => {
        // Try again on the next run, for up to a day.
        for (const id of new Set(retry)) await db.query("update notifications set pushed_at = null where id = $1", [id]);
        for (const token of new Set(gone)) await db.query("delete from push_tokens where token = $1", [token]);
      });
    }
  } catch (e) {
    console.error("Push delivery failed", e);
  }
}
