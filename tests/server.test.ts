// Runs the real server code against a real (in-memory) Postgres with the real migration.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createDatabase, PEOPLE, wrap } from "../dev/pglite.ts";
import { runAction } from "../supabase/functions/_shared/server/actions.ts";
import { begin } from "../supabase/functions/_shared/server/core.ts";
import { charged, payout, savingsBalance } from "../supabase/functions/_shared/engine/rules.ts";
import { localDate, localToUtc as at, setTimezone } from "../supabase/functions/_shared/engine/time.ts";

const [kid, dad, mom] = PEOPLE.map((p) => p.id);
const iso = (ms: number) => new Date(ms).toISOString();
const passwords: string[] = [];
const host = {
  setPassword: async (id: string, p: string) => void passwords.push(`${id}:${p}`),
  checkPassword: async (_id: string, p: string) => p === "right-password",
};
let pg: PGlite;

// Each test runs inside one big transaction that is rolled back; each action gets its own savepoint.
async function step<T>(work: () => Promise<T>): Promise<T> {
  await pg.exec("savepoint step");
  try {
    const result = await work();
    await pg.exec("release step");
    return result;
  } catch (e) {
    await pg.exec("rollback to step");
    throw e;
  }
}
const act = (who: string, when: number, action: string, input: object = {}) =>
  step(() => runAction(wrap(pg), when, who, action, input as Record<string, unknown>, host));
const tick = (when: number) => step(() => begin(wrap(pg), when, null));
const rows = (sql: string, params: unknown[] = []) => wrap(pg).query<any>(sql, params);

const chore = async (name: string, day: string) =>
  (await rows("select * from chore_instances where name ilike $1", [`%${name}%`])).find((i) => localDate(i.due_at) === day);
const excuse = async (names: string[], day: string, when: number) => {
  for (const n of names) await act(dad, when, "excuse", { id: (await chore(n, day)).id, note: "x" });
};
const deductions = () => rows("select * from deductions order by created_at, id");
const period = async (start: string) => (await rows("select * from pay_periods where start_date = $1", [start]))[0];
const owed = async (start: string) => {
  const p = await period(start);
  return payout(p, await rows("select * from deductions where pay_period_id = $1", [p.id]),
    await rows("select * from period_adjustments where pay_period_id = $1", [p.id])).payout;
};

beforeAll(async () => { pg = await createDatabase(); });
// Practice mode is over unless a test says otherwise.
beforeEach(async () => { await pg.exec("begin; update settings set practice_end = '2027-01-01'"); });
afterEach(async () => { await pg.exec("rollback"); });

describe("creating chores", () => {
  it("does nothing before the start date", async () => {
    await tick(at("2026-12-31", "23:59"));
    expect(await rows("select * from chore_instances")).toHaveLength(0);
  });
  it("creates January 1st correctly, once", async () => {
    await tick(at("2027-01-01", "00:00"));
    await tick(at("2027-01-01", "00:15"));
    expect((await rows("select name from chore_instances order by name")).map((i) => i.name)).toEqual([
      "Clean own bathroom", "Help with a family meal", "Make bed and keep bedroom floor clear",
      "Own laundry", "Pet care", "Sweep common porch areas"]);
    expect((await chore("bed", "2027-01-01")).due_at).toBe(iso(at("2027-01-01", "10:00")));
  });
  it("puts trash out Tuesday and back Wednesday", async () => {
    await tick(at("2027-02-02", "00:00"));
    expect(await chore("to the road", "2027-02-02")).toBeTruthy();
    expect(await chore("back to the house", "2027-02-02")).toBeUndefined();
    await tick(at("2027-02-03", "00:00"));
    expect(await chore("back to the house", "2027-02-03")).toBeTruthy();
  });
  it("assigns dishes when clean, tonight or tomorrow, one at a time, without using the reminder", async () => {
    const [d] = await rows("select id from chores where schedule_kind = 'on_demand'");
    await act(dad, at("2027-02-02", "12:00"), "start_on_demand", { id: d.id });
    const tonight = await chore("dishes", "2027-02-02");
    expect(tonight.reminded_at).toBeNull();
    await expect(act(kid, at("2027-02-02", "13:00"), "start_on_demand", { id: d.id })).rejects.toThrow("already on the list");
    await act(dad, at("2027-02-02", "13:00"), "verify", { id: tonight.id });
    await act(kid, at("2027-02-02", "18:30"), "start_on_demand", { id: d.id });
    expect(await chore("dishes", "2027-02-03")).toBeTruthy();
  });
  it("excuses away days, including chores already listed", async () => {
    await tick(at("2027-02-02", "00:00"));
    await act(dad, at("2027-02-02", "09:00"), "add_calendar", { kind: "away", start_date: "2027-02-02", end_date: "2027-02-07", note: "Trip" });
    await tick(at("2027-02-04", "00:00"));
    const after = await rows("select distinct status from chore_instances where due_at > $1", [iso(at("2027-02-02", "09:00"))]);
    expect(after.map((r) => r.status)).toEqual(["excused"]);
  });
  it("moves today's bed time when a no-school day is added", async () => {
    await tick(at("2027-02-02", "00:00"));
    await act(dad, at("2027-02-02", "06:00"), "add_calendar", { kind: "no_school", start_date: "2027-02-02", end_date: "2027-02-02" });
    expect((await chore("bed", "2027-02-02")).due_at).toBe(iso(at("2027-02-02", "10:00")));
  });
  it("applies chore edits to the next one only, without duplicates", async () => {
    await tick(at("2027-02-01", "00:00"));
    const [c] = await rows("select * from chores where name = 'Clean own bathroom'");
    await act(dad, at("2027-02-01", "09:00"), "save_chore", { ...c, days_of_week: [5], base_deduction_cents: 700 });
    const all = await rows("select * from chore_instances where chore_id = $1", [c.id]);
    expect(all.map((i) => i.base_deduction_cents)).toEqual([500]);
    await tick(at("2027-02-08", "00:00"));
    expect((await chore("bathroom", "2027-02-12")).base_deduction_cents).toBe(700);
  });
});

describe("the deduction rules, end to end", () => {
  it("no reminder: missed at $0", async () => {
    await tick(at("2027-02-03", "00:00"));
    await tick(at("2027-02-04", "00:00"));
    expect((await chore("pet", "2027-02-03")).status).toBe("missed");
    expect(await deductions()).toHaveLength(0);
  });
  it("reminder, miss, make-up: $2 then $1, even if verified after the window", async () => {
    await tick(at("2027-02-03", "00:00"));
    const i = await chore("pet", "2027-02-03");
    await act(mom, at("2027-02-03", "18:00"), "remind", { id: i.id });
    await expect(act(dad, at("2027-02-03", "18:05"), "remind", { id: i.id })).rejects.toThrow("already logged");
    await tick(at("2027-02-03", "20:00"));
    expect(await owed("2027-02-01")).toBe(3800);
    await act(kid, at("2027-02-05", "19:59"), "submit", { id: i.id });
    await act(dad, at("2027-02-06", "12:00"), "verify", { id: i.id });
    expect((await chore("pet", "2027-02-03")).status).toBe("made_up");
    expect(await owed("2027-02-01")).toBe(3900);
  });
  it("refuses a make-up after 48 hours", async () => {
    await tick(at("2027-02-03", "00:00"));
    const i = await chore("pet", "2027-02-03");
    await act(mom, at("2027-02-03", "18:00"), "remind", { id: i.id });
    await expect(act(kid, at("2027-02-05", "20:01"), "submit", { id: i.id })).rejects.toThrow("has passed");
  });
  it("counts a late 'Done' as a make-up", async () => {
    await tick(at("2027-02-06", "00:00"));
    await act(kid, at("2027-02-06", "18:01"), "submit", { id: (await chore("bathroom", "2027-02-06")).id });
    expect((await chore("bathroom", "2027-02-06")).status).toBe("makeup_submitted");
  });
  it("never charges an unverified submission, and nudges parents once after 24h", async () => {
    await tick(at("2027-02-06", "00:00"));
    await act(kid, at("2027-02-06", "12:00"), "submit", { id: (await chore("bathroom", "2027-02-06")).id });
    await tick(at("2027-02-07", "12:00"));
    await tick(at("2027-02-07", "12:15"));
    expect((await chore("bathroom", "2027-02-06")).status).toBe("submitted");
    expect(await rows("select * from notifications where kind = 'stale'")).toHaveLength(2); // one per parent
  });
  it("redo not fixed: half, no make-up; if a parent then does it, double replaces it", async () => {
    await tick(at("2027-02-03", "00:00"));
    const i = await chore("pet", "2027-02-03");
    await act(kid, at("2027-02-03", "19:00"), "submit", { id: i.id });
    await act(dad, at("2027-02-03", "19:30"), "redo", { id: i.id, note: "No water" });
    await tick(at("2027-02-04", "19:30"));
    expect((await deductions()).map((d) => [d.reason, d.applied_cents])).toEqual([["not_fixed", 100]]);
    await expect(act(kid, at("2027-02-04", "19:31"), "submit", { id: i.id })).rejects.toThrow();
    await act(dad, at("2027-02-04", "19:40"), "parent_did_it", { id: i.id });
    expect((await deductions()).map((d) => [d.reason, d.status, d.applied_cents]))
      .toEqual([["not_fixed", "replaced", 100], ["parent_did_it", "applied", 400]]);
    expect(await owed("2027-02-01")).toBe(3600);
  });
  it("parent did it early or without a reminder: free", async () => {
    await tick(at("2027-02-03", "00:00"));
    await act(dad, at("2027-02-03", "22:00"), "parent_did_it", { id: (await chore("pet", "2027-02-03")).id });
    await act(dad, at("2027-02-03", "22:00"), "parent_did_it", { id: (await chore("bathroom", "2027-02-06")).id });
    expect(await deductions()).toHaveLength(0);
  });
  it("caps at $25, flags the rest, and a waiver doesn't bring the excess back", async () => {
    const t = at("2027-02-02", "12:00");
    for (let n = 0; n < 6; n++) await act(dad, t + n * 1000, "add_deduction", { reason: "attitude", note: `No ${n}` });
    await act(dad, t + 9000, "add_deduction", { reason: "other", amount_cents: 100, note: "One more" });
    expect(await owed("2027-02-01")).toBe(1500);
    expect((await rows("select over_cap_cents from privilege_flags order by created_at")).map((f) => f.over_cap_cents)).toEqual([500, 100]);
    await act(mom, t + 10000, "waive", { id: (await deductions())[0].id, note: "Fair point" });
    expect(await owed("2027-02-01")).toBe(2000);
    expect(await deductions()).toHaveLength(7);
  });
  it("practice month charges nothing and raises no flags", async () => {
    await pg.exec("update settings set practice_end = '2027-01-31'");
    for (let n = 0; n < 7; n++) await act(dad, at("2027-01-20", "12:00") + n, "add_deduction", { reason: "attitude", note: "x" });
    expect(charged(await deductions(), true)).toBe(2500);
    expect(await owed("2027-01-15")).toBe(4000);
    expect(await rows("select * from privilege_flags")).toHaveLength(0);
  });
  it("excusing a missed chore waives its deduction", async () => {
    await tick(at("2027-02-06", "00:00"));
    await excuse(["bathroom"], "2027-02-06", at("2027-02-06", "18:30"));
    expect((await deductions()).find((d) => d.note.includes("bathroom")).status).toBe("waived");
  });
  it("disputes: one per deduction, kept or waived by a parent", async () => {
    const t = at("2027-02-02", "12:00");
    await act(dad, t, "add_deduction", { reason: "attitude", note: "x" });
    const [d] = await deductions();
    await act(kid, t, "dispute", { id: d.id, note: "Not fair" });
    await expect(act(kid, t, "dispute", { id: d.id, note: "Again" })).rejects.toThrow("already disputed");
    expect(await owed("2027-02-01")).toBe(3500);
    await act(mom, t, "keep_deduction", { id: d.id, note: "It stands" });
    expect((await deductions())[0]).toMatchObject({ status: "applied", dispute_reply: "It stands" });
  });
});

describe("payday", () => {
  const pay = async (start: string, when: number, expected: number) =>
    act(dad, when, "mark_paid", { id: (await period(start)).id, method: "cash", expected_cents: expected });

  it("pays, saves $10, locks, and credits a later make-up to the next period", async () => {
    await tick(at("2027-02-13", "00:00"));
    const bath = await chore("bathroom", "2027-02-13");
    await excuse(["porch"], "2027-02-13", at("2027-02-13", "17:00"));
    await tick(at("2027-02-13", "18:00")); // bathroom missed: $5
    await excuse(["laundry", "meal"], "2027-02-14", at("2027-02-14", "09:00"));
    await expect(pay("2027-02-01", at("2027-02-14", "12:00"), 3500)).rejects.toThrow("isn't over");
    await expect(pay("2027-02-01", at("2027-02-15", "09:00"), 4000)).rejects.toThrow("just changed");
    await pay("2027-02-01", at("2027-02-15", "09:00"), 3500);
    await expect(pay("2027-02-01", at("2027-02-15", "09:01"), 3500)).rejects.toThrow("already paid");
    expect(savingsBalance(await rows("select * from savings_transactions")).balance).toBe(1000);

    await act(kid, at("2027-02-15", "17:00"), "submit", { id: bath.id });
    await act(mom, at("2027-02-15", "19:00"), "verify", { id: bath.id });
    expect(await owed("2027-02-15")).toBe(4250);
    expect((await period("2027-02-01")).payout_cents).toBe(3500);
    // Waiving it later only returns the half that's left.
    await act(mom, at("2027-02-16", "19:00"), "waive", { id: (await deductions())[0].id, note: "ok" });
    expect(await owed("2027-02-15")).toBe(4500);
  });
  it("waits for reviews, and charges a late redo to the next period", async () => {
    await tick(at("2027-02-14", "00:00"));
    const i = await chore("pet", "2027-02-14");
    await excuse(["laundry", "meal"], "2027-02-14", at("2027-02-14", "09:00"));
    await act(kid, at("2027-02-14", "19:00"), "submit", { id: i.id });
    await expect(pay("2027-02-01", at("2027-02-15", "08:00"), 4000)).rejects.toThrow("waiting for review");
    await act(dad, at("2027-02-15", "08:30"), "redo", { id: i.id, note: "Litter" });
    await pay("2027-02-01", at("2027-02-15", "09:00"), 4000);
    await tick(at("2027-02-16", "08:30"));
    expect(await owed("2027-02-15")).toBe(3900);
  });
  it("leaves the current period alone when settings change", async () => {
    await tick(at("2027-02-15", "00:00"));
    const [s] = await rows("select * from settings");
    await act(dad, at("2027-02-22", "09:00"), "save_settings", { ...s, monthly_amount_cents: 12000 });
    await tick(at("2027-03-01", "00:00"));
    expect((await period("2027-02-15")).gross_cents).toBe(5000);
    expect((await period("2027-03-01")).gross_cents).toBe(6000);
  });
});

describe("savings", () => {
  it("needs parent approval and can't be overdrawn", async () => {
    const t = at("2027-02-02", "12:00");
    await act(dad, t, "change_savings", { type: "manual_deposit", amount_cents: 3000, note: "Birthday" });
    await act(kid, t, "request_withdrawal", { amount_cents: 2000, note: "Shoes" });
    await expect(act(kid, t, "request_withdrawal", { amount_cents: 2000, note: "More" })).rejects.toThrow("$10.00 available");
    const [w] = await rows("select * from savings_transactions where type = 'withdrawal'");
    await expect(act(kid, t, "decide_withdrawal", { id: w.id, approve: true })).rejects.toThrow("Only a parent");
    await act(mom, t, "decide_withdrawal", { id: w.id, approve: true });
    expect(savingsBalance(await rows("select * from savings_transactions")).balance).toBe(1000);
  });
});

describe("who can do what", () => {
  /** Runs SQL the way Supabase does for a signed-in phone. */
  const as = async (user: string, sql: string): Promise<any[]> => {
    await pg.exec("savepoint who");
    try {
      await pg.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true)`);
      return (await pg.query(sql)).rows;
    } finally {
      await pg.exec("rollback to who");
    }
  };
  it("blocks Alex from every parent action", async () => {
    for (const a of ["remind", "verify", "redo", "parent_did_it", "excuse", "add_deduction", "waive", "keep_deduction",
      "resolve_flag", "mark_paid", "decide_withdrawal", "change_savings", "save_chore", "remove_chore", "save_settings",
      "add_calendar", "remove_calendar", "set_password"]) {
      await expect(act(kid, at("2027-02-02", "12:00"), a)).rejects.toThrow("Only a parent");
    }
  });
  it("rejects strangers and unknown actions", async () => {
    await expect(act("00000000-0000-4000-8000-00000000dead", 0, "verify")).rejects.toThrow("isn't part of the family");
    await expect(act(dad, 0, "toString")).rejects.toThrow("out of date");
  });
  it("lets nobody write to any table directly, parents included", async () => {
    const tables = (await rows("select tablename from pg_tables where schemaname = 'public'")).map((t) => t.tablename);
    expect(tables).toHaveLength(13);
    for (const user of [kid, dad]) {
      for (const t of tables) {
        await expect(as(user, `delete from ${t}`)).rejects.toThrow("permission denied");
        await expect(as(user, `insert into ${t} default values`)).rejects.toThrow("permission denied");
        await expect(as(user, `update ${t} set ${t === "push_tokens" ? "token = token" : "id = id"}`)).rejects.toThrow("permission denied");
      }
    }
  });
  it("limits reading", async () => {
    await act(dad, at("2027-02-02", "12:00"), "add_deduction", { reason: "attitude", note: "x" });
    expect(await as(kid, "select * from deductions")).toHaveLength(1);
    expect(await as(kid, "select * from activity_log")).toHaveLength(0);
    for (const user of [kid, dad]) await expect(as(user, "select * from push_tokens")).rejects.toThrow("permission denied");
    expect((await as(dad, "select * from activity_log")).length).toBeGreaterThan(0);
    expect(new Set((await as(kid, "select * from notifications")).map((n) => n.recipient_id))).toEqual(new Set([kid]));
    expect(await as("00000000-0000-4000-8000-00000000dead", "select * from profiles")).toHaveLength(0);
    await pg.exec(`update profiles set active = false where id = '${dad}'`);
    expect(await as(dad, "select * from profiles")).toHaveLength(0);
  });
  it("lets parents reset passwords without logging them", async () => {
    await act(mom, at("2027-02-02", "12:00"), "set_password", { id: kid, password: "new-password" });
    expect(passwords.at(-1)).toBe(`${kid}:new-password`);
    expect(JSON.stringify(await rows("select * from activity_log"))).not.toContain("new-password");
  });
  it("lets Alex change only their own password, and only with the current one", async () => {
    const t = at("2027-02-02", "12:00"), before = passwords.length;
    for (const current of ["wrong", "", undefined]) {
      await expect(act(kid, t, "change_own_password", { current, password: "brand-new-one" })).rejects.toThrow("current password");
    }
    await expect(act(kid, t, "change_own_password", { current: "right-password", password: "short" })).rejects.toThrow("8 to 72");
    expect(passwords).toHaveLength(before);
    // An id in the request is ignored: it always changes the signed-in person's own.
    await act(kid, t, "change_own_password", { id: dad, current: "right-password", password: "brand-new-one" });
    expect(passwords.slice(before)).toEqual([`${kid}:brand-new-one`]);
    expect(JSON.stringify(await rows("select * from activity_log"))).not.toMatch(/brand-new-one|right-password/);
  });
  it("runs on the family's own time zone, not Central", async () => {
    await pg.exec("update settings set timezone = 'America/Los_Angeles'");
    await begin(wrap(pg), Date.parse("2027-02-03T09:00:00Z"), null); // 1 am in Los Angeles
    const pet = await chore("pet", "2027-02-03");
    expect(new Date(pet.due_at).toISOString()).toBe("2027-02-04T04:00:00.000Z"); // 8 pm there
    await act(mom, Date.parse("2027-02-04T07:30:00Z"), "remind", { id: pet.id }); // 11:30 pm: still the same day there
    setTimezone("America/Chicago");
  });
  it("only accepts photos from the child's own folder", async () => {
    await tick(at("2027-02-03", "00:00"));
    const i = await chore("pet", "2027-02-03");
    await expect(act(kid, at("2027-02-03", "12:00"), "submit", { id: i.id, photo_path: `${dad}/x.jpg` })).rejects.toThrow("photo");
  });
});
