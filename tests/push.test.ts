import { generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createDatabase, PEOPLE, wrap } from "../dev/pglite.ts";
import { runAction } from "../supabase/functions/_shared/server/actions.ts";
import { begin } from "../supabase/functions/_shared/server/core.ts";
import type { Db } from "../supabase/functions/_shared/server/db.ts";
import { claim, deliver } from "../supabase/functions/_shared/server/push.ts";
import { inQuietHours, localToUtc as at } from "../supabase/functions/_shared/engine/time.ts";

const [kid, dad, mom] = PEOPLE.map((p) => p.id);
const KID_PHONE = "kid-phone-token-000000000", DAD_PHONE = "dad-phone-token-000000000";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const secret = btoa(JSON.stringify({ project_id: "test", client_email: "push@test", private_key: privateKey }));
const host = { setPassword: async () => {}, checkPassword: async () => true };

let pg: PGlite;
let sent: { to: string; title: string }[];
let answer: (token: string) => Response;
const tx = <T>(work: (db: Db) => Promise<T>) => work(wrap(pg));
const act = (who: string, when: number, action: string, input: object = {}) =>
  runAction(wrap(pg), when, who, action, input as Record<string, unknown>, host);
const rows = (sql: string) => wrap(pg).query<any>(sql);
const instance = async (name: string) => (await rows(`select * from chore_instances where name ilike '%${name}%' order by due_at`))[0];

beforeAll(async () => {
  pg = await createDatabase();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "t", expires_in: 3600 });
    const { message } = JSON.parse(init.body as string);
    const res = answer(message.token);
    if (res.ok) sent.push({ to: message.token, title: message.notification.title });
    return res;
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  sent = [];
  answer = () => Response.json({});
  await pg.exec("begin; update settings set practice_end = '2027-01-01'");
  await act(kid, at("2027-02-03", "12:00"), "register_push", { token: KID_PHONE });
  await act(dad, at("2027-02-03", "12:00"), "register_push", { token: DAD_PHONE });
});
afterEach(async () => { await pg.exec("rollback"); });

describe("push", () => {
  it("knows quiet hours, including past midnight", () => {
    const quiet = (time: string) => inQuietHours(at("2027-02-03", time), "22:00:00", "06:30:00");
    expect(["21:59", "22:00", "00:30", "06:29", "06:30"].map(quiet)).toEqual([false, true, true, true, false]);
    expect(inQuietHours(at("2027-02-03", "13:00"), "12:00", "14:00")).toBe(true);
    expect(inQuietHours(at("2027-02-03", "13:00"), "12:00", "12:00")).toBe(false);
  });
  it("sends each notification once, to the right phone", async () => {
    const t = at("2027-02-03", "18:00");
    await act(mom, t, "remind", { id: (await instance("pet")).id });
    await deliver(tx, secret, t);
    await deliver(tx, secret, t + 1000);
    expect(sent).toEqual([{ to: KID_PHONE, title: "Reminder from Mom: Pet care" }]);
    await act(kid, t + 2000, "submit", { id: (await instance("pet")).id });
    await deliver(tx, secret, t + 3000);
    expect(sent.slice(1)).toEqual([{ to: DAD_PHONE, title: "Alex finished: Pet care" }]);
  });
  it("holds everything but reminders until quiet hours end", async () => {
    const night = at("2027-02-03", "22:30");
    await act(dad, night, "remind", { id: (await instance("pet")).id });
    await act(dad, night, "add_deduction", { reason: "attitude", note: "x" });
    await deliver(tx, secret, night);
    expect(sent.map((s) => s.title)).toEqual(["Reminder from Dad: Pet care"]);
    await deliver(tx, secret, at("2027-02-04", "06:30"));
    expect(sent.map((s) => s.title)).toEqual(["Reminder from Dad: Pet care", "$5.00 deducted"]);
  });
  it("skips ones already read in the app, and ones more than a day old", async () => {
    const t = at("2027-02-03", "18:00");
    await act(dad, t, "add_deduction", { reason: "attitude", note: "x" });
    await act(kid, t, "read_notifications");
    expect(await claim(wrap(pg), t)).toEqual([]);
    await act(dad, t, "add_deduction", { reason: "attitude", note: "y" });
    expect(await claim(wrap(pg), t + 25 * 3_600_000)).toEqual([]);
  });
  it("retries after a failure and forgets phones that are gone", async () => {
    const t = at("2027-02-03", "18:00");
    await act(dad, t, "add_deduction", { reason: "attitude", note: "x" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer = () => new Response("busy", { status: 503 });
    await deliver(tx, secret, t);
    expect(sent).toHaveLength(0);
    answer = () => Response.json({});
    await deliver(tx, secret, t + 1000);
    expect(sent).toHaveLength(1);
    answer = () => new Response("UNREGISTERED", { status: 404 });
    await act(dad, t, "add_deduction", { reason: "attitude", note: "y" });
    await deliver(tx, secret, t + 2000);
    expect((await rows("select token from push_tokens")).map((r) => r.token)).toEqual([DAD_PHONE]);
  });
  it("leaves notifications waiting when Firebase isn't set up", async () => {
    const t = at("2027-02-03", "18:00");
    await act(dad, t, "add_deduction", { reason: "attitude", note: "x" });
    await deliver(tx, undefined, t);
    expect(await rows("select * from notifications where pushed_at is not null")).toHaveLength(0);
  });
  it("moves a phone to whoever signs in on it, and forgets it on log out", async () => {
    const t = at("2027-02-03", "18:00");
    await act(mom, t, "register_push", { token: DAD_PHONE });
    await act(dad, t, "forget_push", { token: DAD_PHONE }); // not Dad's any more: no effect
    expect(await rows(`select profile_id from push_tokens where token = '${DAD_PHONE}'`)).toEqual([{ profile_id: mom }]);
    await act(mom, t, "forget_push", { token: DAD_PHONE });
    expect(await rows("select token from push_tokens")).toEqual([{ token: KID_PHONE }]);
  });
});

describe("due soon alerts", () => {
  const titles = async () => (await rows("select title, body from notifications where kind = 'due_soon' order by created_at")).map((n) => `${n.title}. ${n.body}`);
  it("alert once, 30 minutes before a daily chore and 3 hours before a weekly one", async () => {
    await begin(wrap(pg), at("2027-02-06", "00:00"), null);
    await begin(wrap(pg), at("2027-02-06", "09:15"), null);
    expect(await titles()).toEqual([]);
    await begin(wrap(pg), at("2027-02-06", "09:30"), null);
    await begin(wrap(pg), at("2027-02-06", "09:45"), null);
    expect(await titles()).toEqual(["Due soon: Make bed and keep bedroom floor clear. Due at 10:00 am."]);
    await begin(wrap(pg), at("2027-02-06", "15:00"), null);
    expect(await titles()).toHaveLength(3);
  });
  it("stay quiet once it's done, already reminded, or turned off", async () => {
    const pet = await instance("pet");
    await act(kid, at("2027-02-03", "15:00"), "submit", { id: pet.id });
    await act(dad, at("2027-02-03", "15:00"), "remind", { id: (await instance("trash can")).id });
    await begin(wrap(pg), at("2027-02-03", "20:45"), null);
    expect(await titles()).toEqual([]);
    await pg.exec("update settings set due_soon_minutes = 0");
    await begin(wrap(pg), at("2027-02-04", "00:00"), null);
    await begin(wrap(pg), at("2027-02-04", "07:15"), null);
    expect(await titles()).toEqual([]);
  });
  it("aren't the one reminder: the chore still costs nothing without a parent's", async () => {
    await begin(wrap(pg), at("2027-02-03", "19:45"), null);
    await begin(wrap(pg), at("2027-02-04", "00:00"), null);
    expect(await titles()).not.toEqual([]);
    expect(await rows("select * from deductions")).toHaveLength(0);
  });
});
