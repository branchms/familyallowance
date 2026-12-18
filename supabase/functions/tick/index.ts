// Called by the database every 15 minutes. Creates chores, runs the deadlines and sends notifications.
import { transaction } from "../_shared/connect.ts";
import { begin } from "../_shared/server/core.ts";
import { deliver } from "../_shared/server/push.ts";

Deno.serve(async (req) => {
  try {
    const allowed = await transaction(async (db) => {
      const [row] = await db.query<{ ok: boolean }>(
        "select decrypted_secret = $1::text as ok from vault.decrypted_secrets where name = 'tick_secret'",
        [req.headers.get("x-tick-secret") ?? ""],
      );
      if (!row?.ok) return false;
      await begin(db, Date.now(), null);
      return true;
    });
    if (allowed) await deliver(transaction, Deno.env.get("FCM_SERVICE_ACCOUNT"));
    return new Response(allowed ? "ok" : "not allowed", { status: allowed ? 200 : 401 });
  } catch (e) {
    console.error(e);
    return new Response("failed", { status: 500 });
  }
});
