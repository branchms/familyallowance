// The only way the apps can change anything. Checks who is asking, then runs the action.
import { transaction } from "../_shared/connect.ts";
import { runAction } from "../_shared/server/actions.ts";
import { UserError } from "../_shared/server/db.ts";
import { deliver } from "../_shared/server/push.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

interface User { id: string; email: string }

/** Asks Supabase Auth who this session token belongs to. */
async function signedInUser(req: Request): Promise<User | null> {
  const authorization = req.headers.get("authorization"), apikey = req.headers.get("apikey");
  if (!authorization || !apikey) return null;
  const res = await fetch(`${url}/auth/v1/user`, { headers: { authorization, apikey } });
  if (!res.ok) return null;
  const { id, email } = await res.json();
  return id ? { id, email } : null;
}

/** Tries a password by signing in with it, then ends that extra session. */
async function passwordWorks(email: string, password: string, apikey: string): Promise<boolean> {
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (res.status === 429) throw new UserError("Too many tries. Wait a few minutes.");
  if (res.status === 400) return false;
  if (!res.ok) throw new Error(`Password check failed with status ${res.status}`);
  const { access_token } = await res.json();
  await fetch(`${url}/auth/v1/logout?scope=local`, {
    method: "POST",
    headers: { apikey, authorization: `Bearer ${access_token}` },
  }).catch(() => {});
  return true;
}

function secretKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  return (keys && JSON.parse(keys).default) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

async function setPassword(userId: string, password: string) {
  const key = secretKey();
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_")) headers.authorization = `Bearer ${key}`;
  const res = await fetch(`${url}/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ password }),
  });
  if (res.ok) return;
  if (res.status === 422) throw new UserError("That password is too easy to guess. Try a longer one.");
  throw new Error(`Password reset failed with status ${res.status}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const user = await signedInUser(req);
    if (!user) return reply(401, { error: "Please sign in again." });
    const { action, input } = await req.json();
    const host = {
      setPassword,
      checkPassword: (_id: string, password: string) => passwordWorks(user.email, password, req.headers.get("apikey")!),
    };
    await transaction((db) => runAction(db, Date.now(), user.id, String(action), input ?? {}, host));
    // Send any new notifications after answering, so the app doesn't wait for them.
    const sending = deliver(transaction, Deno.env.get("FCM_SERVICE_ACCOUNT"));
    (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(sending);
    return reply(200, { ok: true });
  } catch (e) {
    if (e instanceof UserError) return reply(400, { error: e.message });
    console.error(e);
    return reply(500, { error: "That didn't save. Try again in a minute." });
  }
});
