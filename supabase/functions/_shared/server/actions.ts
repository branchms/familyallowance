// Everything a person can do in the app. Each action checks the role, applies the rules and logs it.
import { canRemind, canSubmit, dollars, parentDidItCents, payout, periodMoney, savingsBalance } from "../engine/rules.ts";
import { addDays, HOUR, localDate, localToUtc } from "../engine/time.ts";
import {
  awayNote, begin, calendarHas, charge, createInstance, type Ctx, generate, halveForMakeUp, iso, liveDeduction,
  log, notify, replace, today, waive,
} from "./core.ts";
import { type Db, UserError } from "./db.ts";
import type { Adjustment, CalendarDay, Chore, Deduction, Flag, Instance, Period, Profile, Role, SavingsTx } from "./types.ts";

type Input = Record<string, unknown>;
type Handler = (ctx: Ctx, input: Input) => Promise<unknown>;
export interface Host {
  setPassword(userId: string, password: string): Promise<void>;
  /** Whether this is the signed-in person's current password. */
  checkPassword(userId: string, password: string): Promise<boolean>;
}

// ---------- Reading input ----------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(input: Input) {
  if (typeof input.id !== "string" || !UUID.test(input.id)) throw new UserError("Something's missing. Refresh and try again.");
  return input.id;
}
function text(input: Input, key: string, required?: string, max = 500) {
  const v = typeof input[key] === "string" ? input[key].trim() : "";
  if (!v && required) throw new UserError(required);
  if (v.length > max) throw new UserError(`Keep it under ${max} characters.`);
  return v;
}
function int(input: Input, key: string, label: string, min: number, max: number) {
  const v = input[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new UserError(`Check the ${label}.`);
  return v;
}
const cents = (input: Input, key: string, label = "amount", min = 1) => int(input, key, label, min, 1_000_000);
function date(input: Input, key: string, label: string) {
  const v = input[key];
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)) || addDays(v, 0) !== v) {
    throw new UserError(`Check the ${label}.`);
  }
  return v;
}
function time(input: Input, key: string, label: string) {
  const v = input[key];
  if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d/.test(v)) throw new UserError(`Check the ${label}.`);
  return v.slice(0, 5);
}
function oneOf<T extends string>(input: Input, key: string, options: readonly T[], label: string): T {
  if (!options.includes(input[key] as T)) throw new UserError(`Check the ${label}.`);
  return input[key] as T;
}

async function find<T>(ctx: Ctx, table: string, rowId: string): Promise<T> {
  const [row] = await ctx.db.query<T>(`select * from ${table} where id = $1`, [rowId]);
  if (!row) throw new UserError("That's no longer there. Refresh and try again.");
  return row;
}
const changed = () => new UserError("This chore has already changed. Refresh to see where it stands.");
const who = (ctx: Ctx) => ctx.actor!.display_name;

function photoPath(ctx: Ctx, input: Input) {
  const v = input.photo_path;
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !v.startsWith(`${ctx.actor!.id}/`) || v.length > 200) {
    throw new UserError("That photo couldn't be attached.");
  }
  return v;
}

// ---------- The child ----------

const submit: Handler = async (ctx, input) => {
  const i = await find<Instance>(ctx, "chore_instances", id(input));
  if (!canSubmit(i, ctx.now)) {
    throw new UserError(i.status === "missed" ? "The time to make this up has passed." : "This one's already been sent.");
  }
  const makeUp = i.status === "missed";
  const note = text(input, "note");
  await ctx.db.query(
    `update chore_instances set status = $2, submitted_at = $3, child_note = $4, photo_path = $5, stale_notified_at = null
     where id = $1`,
    [i.id, makeUp ? "makeup_submitted" : "submitted", iso(ctx.now), note || null, photoPath(ctx, input)]);
  await log(ctx, makeUp ? "chore_makeup_submitted" : "chore_submitted", "chore_instance", i.id, { name: i.name, note });
  await notify(ctx, "parent", "submitted", `${who(ctx)} finished: ${i.name}`,
    makeUp ? "This is a make-up. Ready to check." : "Ready to check.", i.id);
};

const dispute: Handler = async (ctx, input) => {
  const d = await find<Deduction>(ctx, "deductions", id(input));
  if (d.status !== "applied") throw new UserError("This deduction no longer counts, so there's nothing to dispute.");
  if (d.disputed_at) throw new UserError("You've already disputed this one.");
  const note = text(input, "note", "Say why you think it's wrong.");
  await ctx.db.query("update deductions set disputed_at = $2, dispute_note = $3 where id = $1", [d.id, iso(ctx.now), note]);
  await log(ctx, "deduction_disputed", "deduction", d.id, { name: d.note, note });
  await notify(ctx, "parent", "dispute", `${who(ctx)} disputed a deduction`, `${d.note} "${note}"`, d.id);
};

const balance = async (ctx: Ctx) => savingsBalance(await ctx.db.query<SavingsTx>("select * from savings_transactions"));

const requestWithdrawal: Handler = async (ctx, input) => {
  const amount = cents(input, "amount_cents");
  const note = text(input, "note", "Say what it's for.");
  const { available } = await balance(ctx);
  if (amount > available) throw new UserError(`You have ${dollars(available)} available.`);
  const [row] = await ctx.db.query<{ id: string }>(
    `insert into savings_transactions (type, amount_cents, status, note, requested_by, created_at)
     values ('withdrawal', $1, 'pending', $2, $3, $4) returning id`, [amount, note, ctx.actor!.id, iso(ctx.now)]);
  await log(ctx, "withdrawal_requested", "savings", row.id, { amount_cents: amount, note });
  await notify(ctx, "parent", "withdrawal", `${who(ctx)} asked for ${dollars(amount)} from savings`, note, row.id);
};

// ---------- Either ----------

/** "Dishes are clean": puts an as-needed chore on today's list, or tomorrow's if it's nearly due. */
const startOnDemand: Handler = async (ctx, input) => {
  const chore = await find<Chore>(ctx, "chores", id(input));
  const tz = ctx.settings.timezone;
  let day = today(ctx);
  if (day < ctx.settings.start_date) throw new UserError("The agreement hasn't started yet.");
  if (chore.schedule_kind !== "on_demand" || !chore.active || chore.removed_at) {
    throw new UserError("That chore isn't available right now.");
  }
  const open = await ctx.db.query(
    "select 1 from chore_instances where chore_id = $1 and status in ('scheduled', 'redo_requested')", [chore.id]);
  if (open.length) throw new UserError("That's already on the list.");
  let due = localToUtc(day, chore.due_time, tz);
  if (ctx.now > due - 2 * HOUR) {
    day = addDays(day, 1);
    due = localToUtc(day, chore.due_time, tz);
  }
  const calendar = await ctx.db.query<CalendarDay>("select * from calendar_days where end_date >= $1", [day]);
  if (calendarHas(calendar, "away", day)) throw new UserError("That day is marked as away.");
  const newId = await createInstance(ctx, chore, day, due, crypto.randomUUID());
  await log(ctx, "chore_assigned", "chore_instance", newId, { name: chore.name });
  if (ctx.actor!.role === "parent") {
    await notify(ctx, "child", "assigned", `New on your list: ${chore.name}`, `Added by ${who(ctx)}.`, newId);
  }
};

const readNotifications: Handler = async (ctx) => {
  await ctx.db.query("update notifications set read_at = $2 where recipient_id = $1 and read_at is null",
    [ctx.actor!.id, iso(ctx.now)]);
};

/** Remembers this phone for push notifications. A phone belongs to whoever signed in last. */
const registerPush: Handler = async (ctx, input) => {
  const token = text(input, "token", "This phone couldn't be registered.", 4096);
  await ctx.db.query(
    `insert into push_tokens (token, profile_id, updated_at) values ($1, $2, $3)
     on conflict (token) do update set profile_id = excluded.profile_id, updated_at = excluded.updated_at`,
    [token, ctx.actor!.id, iso(ctx.now)]);
};
const forgetPush: Handler = async (ctx, input) => {
  await ctx.db.query("delete from push_tokens where token = $1 and profile_id = $2",
    [text(input, "token", "Nothing to forget.", 4096), ctx.actor!.id]);
};

// ---------- Parents: chores ----------

const remind: Handler = async (ctx, input) => {
  const i = await find<Instance>(ctx, "chore_instances", id(input));
  if (i.reminded_at) throw new UserError("A reminder was already logged. There's one per chore.");
  if (!canRemind(i, ctx.now, ctx.settings.timezone)) throw changed();
  await ctx.db.query("update chore_instances set reminded_at = $2, reminded_by = $3 where id = $1",
    [i.id, iso(ctx.now), ctx.actor!.id]);
  await log(ctx, "reminder_logged", "chore_instance", i.id, { name: i.name });
  await notify(ctx, "child", "reminder", `Reminder from ${who(ctx)}: ${i.name}`, "This is your one reminder.", i.id);
};

const verify: Handler = async (ctx, input) => {
  const i = await find<Instance>(ctx, "chore_instances", id(input));
  if (!["scheduled", "submitted", "redo_requested", "makeup_submitted"].includes(i.status)) throw changed();
  const makeUp = i.status === "makeup_submitted";
  await ctx.db.query(
    `update chore_instances set status = $2, verified_at = $3, verified_by = $4, submitted_at = coalesce(submitted_at, $3)
     where id = $1`,
    [i.id, makeUp ? "made_up" : "verified", iso(ctx.now), ctx.actor!.id]);
  await log(ctx, makeUp ? "chore_made_up" : "chore_verified", "chore_instance", i.id, { name: i.name });
  let body = `Verified by ${who(ctx)}.`;
  const d = makeUp ? await liveDeduction(ctx, i.id) : undefined;
  if (d) body = `Made up. The deduction is now ${dollars(await halveForMakeUp(ctx, d))}.`;
  await notify(ctx, "child", "verified", i.name, body, i.id);
};

const redo: Handler = async (ctx, input) => {
  const i = await find<Instance>(ctx, "chore_instances", id(input));
  const note = text(input, "note", "Say what needs fixing.");
  if (i.status === "makeup_submitted") {
    // A make-up that isn't good enough goes back to missed. They can try again while the window is open.
    await ctx.db.query("update chore_instances set status = 'missed', parent_note = $2 where id = $1", [i.id, note]);
    await notify(ctx, "child", "redo", `Make-up not accepted: ${i.name}`, note, i.id);
  } else if (i.status === "submitted") {
    await ctx.db.query(
      "update chore_instances set status = 'redo_requested', parent_note = $2, redo_deadline = $3 where id = $1",
      [i.id, note, iso(ctx.now + i.redo_hours * HOUR)]);
    await notify(ctx, "child", "redo", `Needs another try: ${i.name}`, `${note} You have ${i.redo_hours} hours.`, i.id);
  } else throw changed();
  await log(ctx, "redo_requested", "chore_instance", i.id, { name: i.name, note });
};

const parentDidIt: Handler = async (ctx, input) => {
  const i = await find<Instance>(ctx, "chore_instances", id(input));
  if (!["scheduled", "submitted", "redo_requested", "missed", "makeup_submitted"].includes(i.status)) throw changed();
  const amount = parentDidItCents(i, ctx.now);
  const old = await liveDeduction(ctx, i.id);
  // If a parent already waived this chore's deduction, that decision stands.
  const waived = !old && (await ctx.db.query(
    "select 1 from deductions where chore_instance_id = $1 and status = 'waived'", [i.id])).length > 0;
  if (old) await replace(ctx, old);
  await ctx.db.query(
    `update chore_instances set status = 'parent_did_it', verified_at = $2, verified_by = $3, makeup_deadline = null
     where id = $1`, [i.id, iso(ctx.now), ctx.actor!.id]);
  await log(ctx, "parent_did_it", "chore_instance", i.id, { name: i.name });
  if (amount > 0 && !waived) {
    await charge(ctx, { instance: i, reason: "parent_did_it", amount, note: `${i.name}: ${who(ctx)} had to do it.` });
  } else await notify(ctx, "child", "parent_did_it", i.name, `${who(ctx)} did this one. No deduction.`, i.id);
};

const excuse: Handler = async (ctx, input) => {
  const i = await find<Instance>(ctx, "chore_instances", id(input));
  const note = text(input, "note", "Add a short reason.");
  if (["verified", "made_up", "excused"].includes(i.status)) throw changed();
  const d = await liveDeduction(ctx, i.id);
  if (d) await waive(ctx, d, `Excused: ${note}`);
  await ctx.db.query("update chore_instances set status = 'excused', parent_note = $2, makeup_deadline = null where id = $1",
    [i.id, note]);
  await log(ctx, "chore_excused", "chore_instance", i.id, { name: i.name, note });
  await notify(ctx, "child", "excused", `Excused: ${i.name}`, note, i.id);
};

// ---------- Parents: money ----------

const addDeduction: Handler = async (ctx, input) => {
  if (today(ctx) < ctx.settings.start_date) throw new UserError("The agreement hasn't started yet.");
  const reason = oneOf(input, "reason", ["attitude", "other"] as const, "reason");
  const amount = reason === "attitude" ? ctx.settings.attitude_cents : cents(input, "amount_cents");
  if (amount === 0) throw new UserError("The amount is set to $0.00 in Settings.");
  await charge(ctx, { reason, amount, note: text(input, "note", "A note is required.") });
};

const waiveDeduction: Handler = async (ctx, input) => {
  const d = await find<Deduction>(ctx, "deductions", id(input));
  if (d.status !== "applied") throw new UserError("This deduction no longer counts.");
  const note = text(input, "note", "Say why you're waiving it.");
  await waive(ctx, d, note);
  await notify(ctx, "child", "waived", "Deduction waived", `${d.note} ${note}`, d.id);
};

const keepDeduction: Handler = async (ctx, input) => {
  const d = await find<Deduction>(ctx, "deductions", id(input));
  if (!d.disputed_at || d.dispute_resolved_at) throw new UserError("That dispute is already settled.");
  const note = text(input, "note", "Explain your decision.");
  await ctx.db.query(
    "update deductions set dispute_resolved_at = $2, dispute_resolved_by = $3, dispute_reply = $4 where id = $1",
    [d.id, iso(ctx.now), ctx.actor!.id, note]);
  await log(ctx, "dispute_kept", "deduction", d.id, { name: d.note, note });
  await notify(ctx, "child", "dispute_kept", "Dispute answered: the deduction stays", note, d.id);
};

const resolveFlag: Handler = async (ctx, input) => {
  const f = await find<Flag>(ctx, "privilege_flags", id(input));
  if (f.resolved_at) throw new UserError("That's already settled.");
  const note = text(input, "note", "Say what you decided.");
  await ctx.db.query("update privilege_flags set resolved_at = $2, resolved_by = $3, note = $4 where id = $1",
    [f.id, iso(ctx.now), ctx.actor!.id, note]);
  await log(ctx, "flag_resolved", "privilege_flag", f.id, { note });
  await notify(ctx, "child", "flag_resolved", "Privilege decision", note, f.deduction_id);
};

const markPaid: Handler = async (ctx, input) => {
  const p = await find<Period>(ctx, "pay_periods", id(input));
  const method = oneOf(input, "method", ["cash", "transfer", "other"] as const, "payment method");
  const note = text(input, "note");
  if (p.status === "paid") throw new UserError("This period is already paid.");
  if (today(ctx) < p.payday) throw new UserError("This period isn't over yet.");
  if ((await ctx.db.query("select 1 from pay_periods where status = 'open' and start_date < $1", [p.start_date])).length) {
    throw new UserError("Pay the earlier period first.");
  }
  if ((await ctx.db.query(
    "select 1 from chore_instances where pay_period_id = $1 and status in ('submitted', 'makeup_submitted')", [p.id])).length) {
    throw new UserError("Some chores from this period are still waiting for review.");
  }
  const result = payout(p,
    await ctx.db.query<Deduction>("select * from deductions where pay_period_id = $1", [p.id]),
    await ctx.db.query<Adjustment>("select * from period_adjustments where pay_period_id = $1", [p.id]));
  // Guards against confirming a number that changed while the screen was open.
  if (input.expected_cents !== result.payout) {
    throw new UserError("The payout just changed. Check the new amount and try again.");
  }
  await ctx.db.query(
    `update pay_periods set status = 'paid', paid_at = $2, paid_by = $3, payout_method = $4, payout_note = $5,
       payout_cents = $6, deducted_cents = $7, credits_cents = $8 where id = $1`,
    [p.id, iso(ctx.now), ctx.actor!.id, method, note || null, result.payout, result.deducted, result.credits]);
  if (p.savings_cents > 0) {
    await ctx.db.query(
      `insert into savings_transactions (type, amount_cents, status, pay_period_id, decided_by, decided_at, created_at)
       values ('auto_deposit', $1, 'approved', $2, $3, $4, $4)`, [p.savings_cents, p.id, ctx.actor!.id, iso(ctx.now)]);
  }
  await log(ctx, "period_paid", "pay_period", p.id, { start: p.start_date, end: p.end_date, amount_cents: result.payout, method, note });
  await notify(ctx, "child", "payday", `Payday: ${dollars(result.payout)}`, `Plus ${dollars(p.savings_cents)} into savings.`, p.id);
};

const decideWithdrawal: Handler = async (ctx, input) => {
  const t = await find<SavingsTx>(ctx, "savings_transactions", id(input));
  if (t.status !== "pending") throw new UserError("That request is already settled.");
  const approve = input.approve === true;
  const note = text(input, "note", approve ? undefined : "Say why not.");
  if (approve && t.amount_cents > (await balance(ctx)).balance) throw new UserError("There isn't enough in savings.");
  await ctx.db.query(
    "update savings_transactions set status = $2, decided_by = $3, decided_at = $4, decision_note = $5 where id = $1",
    [t.id, approve ? "approved" : "denied", ctx.actor!.id, iso(ctx.now), note || null]);
  await log(ctx, approve ? "withdrawal_approved" : "withdrawal_denied", "savings", t.id, { amount_cents: t.amount_cents, note });
  await notify(ctx, "child", "withdrawal_decided", `Withdrawal ${approve ? "approved" : "denied"}: ${dollars(t.amount_cents)}`, note, t.id);
};

const changeSavings: Handler = async (ctx, input) => {
  const type = oneOf(input, "type", ["manual_deposit", "withdrawal"] as const, "type");
  const amount = cents(input, "amount_cents");
  const note = text(input, "note", "Say what it's for.");
  if (type === "withdrawal" && amount > (await balance(ctx)).available) throw new UserError("There isn't enough in savings.");
  const [row] = await ctx.db.query<{ id: string }>(
    `insert into savings_transactions (type, amount_cents, status, note, decided_by, decided_at, created_at)
     values ($1, $2, 'approved', $3, $4, $5, $5) returning id`, [type, amount, note, ctx.actor!.id, iso(ctx.now)]);
  const added = type === "manual_deposit";
  await log(ctx, added ? "savings_added" : "savings_removed", "savings", row.id, { amount_cents: amount, note });
  await notify(ctx, "child", "savings", `${dollars(amount)} ${added ? "added to" : "taken out of"} savings`, note, row.id);
};

// ---------- Parents: settings ----------

async function clearUpcoming(ctx: Ctx, choreId: string, note: string) {
  await ctx.db.query(
    `update chore_instances set status = 'excused', parent_note = $2
     where chore_id = $1 and status = 'scheduled' and due_at > $3`, [choreId, note, iso(ctx.now)]);
}

const saveChore: Handler = async (ctx, input) => {
  const name = text(input, "name", "Give the chore a name.", 80);
  const description = text(input, "description", undefined, 1000);
  const kind = oneOf(input, "schedule_kind", ["weekdays", "once_a_week", "on_demand"] as const, "schedule");
  const type = oneOf(input, "type", ["daily", "weekly"] as const, "type");
  if ((kind === "on_demand" && type === "weekly") || (kind === "once_a_week" && type === "daily")) {
    throw new UserError("Check the schedule.");
  }
  let days: number[] = [];
  if (kind !== "on_demand") {
    const raw: unknown[] = Array.isArray(input.days_of_week) ? input.days_of_week : [];
    days = [...new Set(raw)].filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6).sort();
    if (!days.length) throw new UserError("Pick at least one day.");
    if (type === "weekly" && days.length !== 1) throw new UserError("Pick one deadline day for a weekly chore.");
  }
  const due = time(input, "due_time", "due time");
  const offDay = input.due_time_off_day ? time(input, "due_time_off_day", "weekend due time") : null;
  const amount = cents(input, "base_deduction_cents", "deduction", 0);
  const active = input.active !== false;
  const values = [name, description, type, kind, days.join(","), due, offDay, amount, active];

  let choreId: string;
  if (input.id) {
    choreId = (await find<Chore>(ctx, "chores", id(input))).id;
    await ctx.db.query(
      `update chores set name = $1, description = $2, type = $3, schedule_kind = $4,
         days_of_week = string_to_array($5::text, ',')::int[], due_time = $6, due_time_off_day = $7,
         base_deduction_cents = $8, active = $9 where id = $10`, [...values, choreId]);
  } else {
    choreId = (await ctx.db.query<{ id: string }>(
      `insert into chores (name, description, type, schedule_kind, days_of_week, due_time, due_time_off_day,
         base_deduction_cents, active, created_by)
       values ($1,$2,$3,$4,string_to_array($5::text, ',')::int[],$6,$7,$8,$9,$10) returning id`,
      [...values, ctx.actor!.id]))[0].id;
  }
  if (!active) await clearUpcoming(ctx, choreId, "Chore paused");
  await log(ctx, input.id ? "chore_edited" : "chore_added", "chore", choreId, { name });
  await generate(ctx);
};

const removeChore: Handler = async (ctx, input) => {
  const c = await find<Chore>(ctx, "chores", id(input));
  await ctx.db.query("update chores set active = false, removed_at = $2 where id = $1", [c.id, iso(ctx.now)]);
  await clearUpcoming(ctx, c.id, "Chore removed");
  await log(ctx, "chore_removed", "chore", c.id, { name: c.name });
};

const saveSettings: Handler = async (ctx, input) => {
  const old = ctx.settings;
  const start = date(input, "start_date", "start date");
  if (start !== old.start_date) {
    if (today(ctx) >= old.start_date) throw new UserError("The start date can't change once the agreement has begun.");
    if (!/-(01|15)$/.test(start) || start < today(ctx)) throw new UserError("Start on an upcoming 1st or 15th.");
  }
  const practice = input.practice_start || input.practice_end;
  const pStart = practice ? date(input, "practice_start", "practice start date") : null;
  const pEnd = practice ? date(input, "practice_end", "practice end date") : null;
  if (pStart && pEnd && pEnd < pStart) throw new UserError("Practice has to end after it starts.");
  const next = {
    start_date: start,
    monthly_amount_cents: cents(input, "monthly_amount_cents", "monthly amount", 0),
    savings_pct: int(input, "savings_pct", "savings percentage", 0, 100),
    cap_cents_per_period: cents(input, "cap_cents_per_period", "deduction cap", 0),
    practice_start: pStart,
    practice_end: pEnd,
    daily_grace_minutes: int(input, "daily_grace_minutes", "grace time", 0, 720),
    redo_hours: int(input, "redo_hours", "redo hours", 1, 168),
    makeup_hours: int(input, "makeup_hours", "make-up hours", 0, 168),
    attitude_cents: cents(input, "attitude_cents", "attitude deduction", 0),
    quiet_start: time(input, "quiet_start", "quiet hours"),
    quiet_end: time(input, "quiet_end", "quiet hours"),
    // Optional, so an app version from before this setting can still save.
    due_soon_minutes: input.due_soon_minutes === undefined ? old.due_soon_minutes : int(input, "due_soon_minutes", "due soon alert", 0, 720),
  };
  const keys = Object.keys(next) as (keyof typeof next)[];
  await ctx.db.query(`update settings set ${keys.map((k, n) => `${k} = $${n + 1}`).join(", ")}`, keys.map((k) => next[k]));

  // Periods that haven't begun are rebuilt from the new amounts. The current one keeps its own.
  const upcoming = await ctx.db.query<Period>("select * from pay_periods where status = 'open' and start_date > $1", [today(ctx)]);
  for (const p of upcoming) {
    const m = periodMoney(p.start_date, next.monthly_amount_cents, next.savings_pct);
    await ctx.db.query("update pay_periods set gross_cents = $2, savings_cents = $3, cap_cents = $4 where id = $1",
      [p.id, m.gross_cents, m.savings_cents, next.cap_cents_per_period]);
  }
  const plain = (v: unknown) => (typeof v === "string" && /^\d\d:\d\d:\d\d$/.test(v) ? v.slice(0, 5) : v);
  const changes = Object.fromEntries(
    keys.filter((k) => plain(old[k]) !== next[k]).map((k) => [k, [plain(old[k]), next[k]]]));
  await log(ctx, "settings_changed", "settings", null, changes);
};

const addCalendar: Handler = async (ctx, input) => {
  const kind = oneOf(input, "kind", ["no_school", "away"] as const, "type");
  const start = date(input, "start_date", "first day");
  const end = date(input, "end_date", "last day");
  if (end < start) throw new UserError("The last day has to come after the first.");
  if (start < today(ctx)) throw new UserError("Pick today or later.");
  const note = text(input, "note", undefined, 100);
  const [row] = await ctx.db.query<{ id: string }>(
    "insert into calendar_days (start_date, end_date, kind, note, created_by) values ($1,$2,$3,$4,$5) returning id",
    [start, end, kind, note, ctx.actor!.id]);
  await log(ctx, kind === "away" ? "away_added" : "no_school_added", "calendar", row.id, { start, end, note });

  // Update chores that were already on the list for those days.
  const tz = ctx.settings.timezone;
  const pending = await ctx.db.query<Instance>(
    "select * from chore_instances where status = 'scheduled' and due_at > $1", [iso(ctx.now)]);
  for (const i of pending) {
    const day = localDate(i.due_at, tz);
    if (day < start || day > end) continue;
    if (kind === "away") {
      await ctx.db.query("update chore_instances set status = 'excused', parent_note = $2 where id = $1", [i.id, awayNote(note)]);
      continue;
    }
    const chore = await find<Chore>(ctx, "chores", i.chore_id);
    if (chore.due_time_off_day) {
      await ctx.db.query("update chore_instances set due_at = $2 where id = $1",
        [i.id, iso(localToUtc(day, chore.due_time_off_day, tz))]);
    }
  }
};

const removeCalendar: Handler = async (ctx, input) => {
  const c = await find<CalendarDay>(ctx, "calendar_days", id(input));
  await ctx.db.query("delete from calendar_days where id = $1", [c.id]);
  await log(ctx, "calendar_removed", "calendar", c.id, { kind: c.kind, start: c.start_date, end: c.end_date });
};

// ---------- Running an action ----------

const ACTIONS: Record<string, [Role | "any", Handler]> = {
  submit: ["child", submit],
  dispute: ["child", dispute],
  request_withdrawal: ["child", requestWithdrawal],
  start_on_demand: ["any", startOnDemand],
  read_notifications: ["any", readNotifications],
  register_push: ["any", registerPush],
  forget_push: ["any", forgetPush],
  remind: ["parent", remind],
  verify: ["parent", verify],
  redo: ["parent", redo],
  parent_did_it: ["parent", parentDidIt],
  excuse: ["parent", excuse],
  add_deduction: ["parent", addDeduction],
  waive: ["parent", waiveDeduction],
  keep_deduction: ["parent", keepDeduction],
  resolve_flag: ["parent", resolveFlag],
  mark_paid: ["parent", markPaid],
  decide_withdrawal: ["parent", decideWithdrawal],
  change_savings: ["parent", changeSavings],
  save_chore: ["parent", saveChore],
  remove_chore: ["parent", removeChore],
  save_settings: ["parent", saveSettings],
  add_calendar: ["parent", addCalendar],
  remove_calendar: ["parent", removeCalendar],
};

/** Runs one action. Must be called inside a transaction. */
export async function runAction(db: Db, now: number, userId: string, action: string, input: Input, host: Host) {
  const [actor] = await db.query<Profile>("select * from profiles where id = $1 and active", [userId]);
  if (!actor) throw new UserError("This account isn't part of the family.");
  const newPassword = (i: Input) => {
    const password = typeof i.password === "string" ? i.password : "";
    if (password.length < 8 || password.length > 72) throw new UserError("Use 8 to 72 characters.");
    return password;
  };
  const changeOwnPassword: Handler = async (ctx, i) => {
    const password = newPassword(i);
    if (typeof i.current !== "string" || !i.current || !(await host.checkPassword(actor.id, i.current))) {
      throw new UserError("Your current password isn't right.");
    }
    await log(ctx, "password_changed", "profile", actor.id);
    await host.setPassword(actor.id, password);
  };
  const setPassword: Handler = async (ctx, i) => {
    const person = await find<Profile>(ctx, "profiles", id(i));
    const password = newPassword(i);
    await log(ctx, "password_reset", "profile", person.id, { name: person.display_name });
    await host.setPassword(person.id, password);
  };
  const entry: [Role | "any", Handler] | undefined =
    action === "set_password" ? ["parent", setPassword]
    : action === "change_own_password" ? ["any", changeOwnPassword]
    : Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!entry) throw new UserError("This version of the app is out of date. Close it and open it again.");
  const [role, handler] = entry;
  if (role !== "any" && role !== actor.role) {
    throw new UserError(role === "parent" ? "Only a parent can do that." : "Only the child's account can do that.");
  }
  await handler(await begin(db, now, actor), input);
}
