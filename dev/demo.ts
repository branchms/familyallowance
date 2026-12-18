// Demo mode: the whole app on this PC with pretend data and a clock you can move.
// It runs the same server code and access rules as the real thing. Nothing is saved
// when you stop it, and it never talks to Supabase.
import type { IncomingMessage } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import type { Plugin } from "vite";
import { addDays, HOUR, localDate, localToUtc } from "../supabase/functions/_shared/engine/time.ts";
import { runAction } from "../supabase/functions/_shared/server/actions.ts";
import { begin } from "../supabase/functions/_shared/server/core.ts";
import { UserError } from "../supabase/functions/_shared/server/db.ts";
import type { Instance } from "../supabase/functions/_shared/server/types.ts";
import { createDatabase, PEOPLE, wrap } from "./pglite.ts";

const DEMO_PASSWORD = "demo";
const [KID, DAD, MOM] = PEOPLE.map((p) => p.id);

const TABLES: Record<string, string> = {
  profiles: "select * from profiles",
  settings: "select * from settings",
  chores: "select * from chores where removed_at is null order by sort, created_at",
  calendar_days: "select * from calendar_days order by start_date",
  pay_periods: "select * from pay_periods order by start_date desc",
  chore_instances: "select * from chore_instances where due_at >= $1 order by due_at",
  deductions: "select * from deductions order by created_at desc",
  period_adjustments: "select * from period_adjustments order by created_at desc",
  privilege_flags: "select * from privilege_flags order by created_at desc",
  savings_transactions: "select * from savings_transactions order by created_at desc",
  notifications: "select * from notifications order by created_at desc limit 100",
  activity_log: "select * from activity_log order by created_at desc limit 300",
};

async function start() {
  const pg = await createDatabase();
  const passwords = new Map<string, string>(PEOPLE.map((p) => [p.id, DEMO_PASSWORD]));
  const host = {
    setPassword: async (id: string, password: string) => void passwords.set(id, password),
    checkPassword: async (id: string, password: string) => passwords.get(id) === password,
  };
  let offset = 0; // demo clock minus real clock
  const now = () => Date.now() + offset;
  const act = (who: string, when: number, action: string, input: object) =>
    pg.transaction((tx) => runAction(wrap(tx as unknown as PGlite), when, who, action, input as Record<string, unknown>, host));
  const tick = (when: number) => pg.transaction((tx) => begin(wrap(tx as unknown as PGlite), when, null));

  // ---------- Six weeks of pretend history ----------
  const TODAY = "2027-02-10";
  const open = () => wrap(pg).query<Instance>("select * from chore_instances where status = 'scheduled' order by due_at");
  let n = 0;
  for (let day = "2027-01-01"; day < TODAY; day = addDays(day, 1)) {
    await tick(localToUtc(day, "00:01"));
    const period = (await wrap(pg).query<any>("select * from pay_periods where payday = $1", [day]))[0];
    if (period) {
      await act(DAD, localToUtc(day, "00:05"), "mark_paid", { id: period.id, method: "cash", expected_cents: 4000 });
    }
    for (const i of (await open()).filter((x) => localDate(x.due_at) === day)) {
      n++;
      const due = Date.parse(i.due_at);
      if (n % 13 === 5 && i.type === "daily") await act(MOM, due - HOUR / 2, "remind", { id: i.id }); // reminded, then missed
      else if (n % 17 !== 9) {
        await act(KID, due - HOUR, "submit", { id: i.id });
        await act(n % 2 ? DAD : MOM, due - HOUR / 2, "verify", { id: i.id });
      }
    }
    await tick(localToUtc(day, "23:59"));
  }
  await pg.exec("update notifications set read_at = created_at");
  await act(MOM, localToUtc("2027-02-08", "18:00"), "change_savings", { type: "manual_deposit", amount_cents: 2500, note: "Birthday money from Grandma" });
  await act(DAD, localToUtc("2027-02-09", "19:00"), "add_deduction", { reason: "attitude", note: "Argued about bringing the trash out." });
  const [argued] = await wrap(pg).query<{ id: string }>("select id from deductions where reason = 'attitude'");
  await act(KID, localToUtc("2027-02-09", "19:20"), "dispute", { id: argued.id, note: "I was asking if it could wait ten minutes, not refusing." });
  await tick(localToUtc(TODAY, "00:01"));
  const todays = await open();
  const named = (s: string) => todays.find((i) => i.name.includes(s))!;
  await act(KID, localToUtc(TODAY, "07:10"), "submit", { id: named("bed").id, note: "Floor too!" });
  await act(KID, localToUtc(TODAY, "16:00"), "request_withdrawal", { amount_cents: 1500, note: "Movie with Emma on Friday" });
  await act(DAD, localToUtc(TODAY, "16:10"), "start_on_demand", { id: (await wrap(pg).query<{ id: string }>("select id from chores where schedule_kind = 'on_demand'"))[0].id });
  await act(DAD, localToUtc(TODAY, "16:20"), "remind", { id: named("Pet").id });
  offset = localToUtc(TODAY, "16:30") - Date.now();

  // ---------- Requests ----------
  const photos = new Map<string, Buffer>();
  const route = async (path: string, req: IncomingMessage, user: string) => {
    const raw = await body(req);
    if (path === "/photo") {
      const name = `${user}/${crypto.randomUUID()}.jpg`;
      photos.set(name, raw);
      return { path: name };
    }
    const input = raw.length ? JSON.parse(raw.toString()) : {};
    if (path === "/login") {
      const person = PEOPLE.find((p) => p.username === input.username);
      if (!person || passwords.get(person.id) !== input.password) throw new UserError("That password isn't right.");
      return { id: person.id };
    }
    if (path === "/clock") {
      // Step through time so every deadline on the way gets handled, like the real 15-minute job.
      const target = now() + input.hours * HOUR;
      for (let t = now(); t < target; t += HOUR / 4) await tick(t);
      offset = target - Date.now();
      await tick(now());
      return {};
    }
    if (path === "/act") {
      await act(user, now(), input.action, input.input);
      return {};
    }
    if (path === "/load") {
      return pg.transaction(async (tx) => {
        await tx.exec("set local role authenticated");
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
        const result: Record<string, unknown> = { now: now() };
        for (const [table, sql] of Object.entries(TABLES)) {
          result[table] = await wrap(tx as unknown as PGlite).query(sql, sql.includes("$1") ? [new Date(now() - 45 * 24 * HOUR).toISOString()] : []);
        }
        return result;
      });
    }
    throw new Error(`No such demo route: ${path}`);
  };
  return { photos, route };
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export function demoServer(): Plugin {
  return {
    name: "family-allowance-demo",
    configureServer(server) {
      const ready = start();
      ready.catch((e) => console.error("Demo data failed to load:", e));
      server.middlewares.use("/demo", async (req, res) => {
        const path = (req.url ?? "").split("?")[0];
        try {
          const { photos, route } = await ready;
          if (req.method === "GET") {
            const photo = photos.get(decodeURIComponent(path.slice("/photo/".length)));
            res.statusCode = photo ? 200 : 404;
            if (photo) res.setHeader("Content-Type", "image/jpeg");
            return res.end(photo);
          }
          const result = await route(path, req, String(req.headers["x-demo-user"] ?? ""));
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(result));
        } catch (e) {
          if (!(e instanceof UserError)) console.error(e);
          res.statusCode = 400;
          res.end(JSON.stringify({ error: e instanceof UserError ? e.message : "That didn't save. Try again in a minute." }));
        }
      });
    },
  };
}
