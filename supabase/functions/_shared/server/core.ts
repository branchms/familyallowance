// Shared building blocks: settings, periods, charging, crediting, notifications, and the clock-driven job.
import {
  applyCap, charged, deductionLimit, dollars, dueOn, half, isPractice, periodMoney, timeout, type Reason,
} from "../engine/rules.ts";
import { addDays, clockTime, HOUR, localDate, setTimezone, mondayOf, periodFor } from "../engine/time.ts";
import type { Db } from "./db.ts";
import type { CalendarDay, Chore, Deduction, Instance, Period, Profile, Settings } from "./types.ts";

/** Weekly chores take longer, so their alert comes earlier than a daily chore's. */
const WEEKLY_DUE_SOON_MINUTES = 180;

export interface Ctx {
  db: Db;
  now: number;
  actor: Profile | null; // null = the background job
  settings: Settings;
}

export const iso = (ms: number) => new Date(ms).toISOString();
export const today = (ctx: Ctx) => localDate(ctx.now, ctx.settings.timezone);

export async function log(ctx: Ctx, action: string, entity: string, entityId: string | null, details: object = {}) {
  await ctx.db.query(
    "insert into activity_log (actor_id, action, entity, entity_id, details, created_at) values ($1,$2,$3,$4,$5::text::jsonb,$6)",
    [ctx.actor?.id ?? null, action, entity, entityId, JSON.stringify(details), iso(ctx.now)],
  );
}

/** Notifies everyone with this role. */
export async function notify(ctx: Ctx, role: "child" | "parent", kind: string, title: string, body = "", entityId: string | null = null) {
  await ctx.db.query(
    `insert into notifications (recipient_id, kind, title, body, entity_id, created_at)
     select id, $2::text, $3::text, $4::text, $5::uuid, $6::timestamptz from profiles where role = $1 and active`,
    [role, kind, title, body, entityId, iso(ctx.now)],
  );
}

export async function ensurePeriod(ctx: Ctx, date: string): Promise<Period> {
  const p = periodFor(date);
  const money = periodMoney(p.start_date, ctx.settings.monthly_amount_cents, ctx.settings.savings_pct);
  await ctx.db.query(
    `insert into pay_periods (start_date, end_date, payday, gross_cents, savings_cents, cap_cents)
     values ($1,$2,$3,$4,$5,$6) on conflict (start_date) do nothing`,
    [p.start_date, p.end_date, p.payday, money.gross_cents, money.savings_cents, ctx.settings.cap_cents_per_period],
  );
  return (await ctx.db.query<Period>("select * from pay_periods where start_date = $1", [p.start_date]))[0];
}

// ---------- Charging and crediting ----------

export async function charge(ctx: Ctx, c: { instance?: Instance; reason: Reason; amount: number; note: string }) {
  const { db, settings: s } = ctx;
  // A charge lands in its chore's own period, or in the current one if that was already paid.
  let period: Period | undefined;
  if (c.instance) period = (await db.query<Period>("select * from pay_periods where id = $1", [c.instance.pay_period_id]))[0];
  if (!period || period.status === "paid") period = await ensurePeriod(ctx, today(ctx));

  const practice = isPractice(c.instance?.due_at ?? ctx.now, s.practice_start, s.practice_end, s.timezone);
  const existing = await db.query<Deduction>("select * from deductions where pay_period_id = $1", [period.id]);
  const split = applyCap(c.amount, charged(existing, practice), deductionLimit(period));

  const [row] = await db.query<{ id: string }>(
    `insert into deductions (pay_period_id, chore_instance_id, reason, amount_cents, applied_cents, is_practice, note, created_by, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [period.id, c.instance?.id ?? null, c.reason, c.amount, split.applied_cents, practice, c.note, ctx.actor?.id ?? null, iso(ctx.now)],
  );
  await log(ctx, "deduction_added", "deduction", row.id, {
    name: c.instance?.name ?? c.note, reason: c.reason, amount_cents: c.amount, applied_cents: split.applied_cents, practice,
  });
  await notify(ctx, "child", "deduction",
    practice ? `Practice: would have cost ${dollars(split.applied_cents)}` : `${dollars(split.applied_cents)} deducted`,
    c.note, row.id);

  if (split.over_cap_cents > 0 && !practice) {
    await db.query(
      "insert into privilege_flags (pay_period_id, deduction_id, over_cap_cents, created_at) values ($1,$2,$3,$4)",
      [period.id, row.id, split.over_cap_cents, iso(ctx.now)],
    );
    await notify(ctx, "parent", "privilege_flag", "Past the deduction cap",
      `${dollars(split.over_cap_cents)} was not charged. Decide on a privilege loss instead. ${c.note}`, row.id);
    await notify(ctx, "child", "privilege_flag", "You're past the deduction cap",
      "The rest costs no money, but your parents may take away a privilege instead.", row.id);
  }
}

export async function liveDeduction(ctx: Ctx, instanceId: string): Promise<Deduction | undefined> {
  return (await ctx.db.query<Deduction>(
    "select * from deductions where chore_instance_id = $1 and status = 'applied'", [instanceId]))[0];
}

/**
 * Gives money back after a deduction was reduced. While its period is open the
 * lower amount simply counts (returns false); once it's paid, the difference is
 * credited to the current period (returns true).
 */
async function creditIfPaid(ctx: Ctx, d: Deduction, newCharge: number, reason: string): Promise<boolean> {
  const [p] = await ctx.db.query<Period>("select * from pay_periods where id = $1", [d.pay_period_id]);
  if (p.status !== "paid") return false;
  if (d.is_practice) return true;
  const [{ credited }] = await ctx.db.query<{ credited: number }>(
    "select coalesce(sum(amount_cents), 0)::int as credited from period_adjustments where deduction_id = $1", [d.id]);
  const credit = d.applied_cents - credited - newCharge;
  if (credit > 0) {
    const current = await ensurePeriod(ctx, today(ctx));
    await ctx.db.query(
      "insert into period_adjustments (pay_period_id, deduction_id, amount_cents, reason, created_at) values ($1,$2,$3,$4,$5)",
      [current.id, d.id, credit, reason, iso(ctx.now)]);
  }
  return true;
}

export async function halveForMakeUp(ctx: Ctx, d: Deduction) {
  const newCharge = half(d.applied_cents);
  const paid = await creditIfPaid(ctx, d, newCharge, "Chore made up");
  // A paid period's own numbers stay as they were; the credit carries the difference.
  await ctx.db.query("update deductions set made_up_at = $2, applied_cents = $3 where id = $1",
    [d.id, iso(ctx.now), paid ? d.applied_cents : newCharge]);
  return newCharge;
}

async function resolveFlags(ctx: Ctx, deductionId: string, note: string) {
  await ctx.db.query(
    "update privilege_flags set resolved_at = $2, resolved_by = $3, note = $4 where deduction_id = $1 and resolved_at is null",
    [deductionId, iso(ctx.now), ctx.actor?.id ?? null, note]);
}

export async function waive(ctx: Ctx, d: Deduction, note: string) {
  await creditIfPaid(ctx, d, 0, "Deduction waived");
  await ctx.db.query(
    "update deductions set status = 'waived', waived_by = $2, waived_at = $3, waive_note = $4 where id = $1",
    [d.id, ctx.actor?.id ?? null, iso(ctx.now), note]);
  if (d.disputed_at && !d.dispute_resolved_at) {
    await ctx.db.query(
      "update deductions set dispute_resolved_at = $2, dispute_resolved_by = $3, dispute_reply = $4 where id = $1",
      [d.id, iso(ctx.now), ctx.actor?.id ?? null, note]);
  }
  await resolveFlags(ctx, d.id, "Deduction waived");
  await log(ctx, "deduction_waived", "deduction", d.id, { name: d.note, amount_cents: d.applied_cents, note });
}

/** Retires a deduction because another one takes its place. */
export async function replace(ctx: Ctx, d: Deduction) {
  await creditIfPaid(ctx, d, 0, "Replaced by another deduction");
  await ctx.db.query("update deductions set status = 'replaced' where id = $1", [d.id]);
  await resolveFlags(ctx, d.id, "Replaced by another deduction");
}

// ---------- Creating chores ----------

export const calendarHas = (days: CalendarDay[], kind: CalendarDay["kind"], date: string) =>
  days.find((d) => d.kind === kind && d.start_date <= date && date <= d.end_date);

export const awayNote = (note: string) => (note ? `Away: ${note}` : "Away");

export async function createInstance(ctx: Ctx, chore: Chore, date: string, dueAt: number, occurrence: string, away?: CalendarDay) {
  const s = ctx.settings;
  const period = await ensurePeriod(ctx, date);
  const [row] = await ctx.db.query<{ id: string }>(
    `insert into chore_instances (chore_id, pay_period_id, occurrence, name, description, type, base_deduction_cents,
       grace_minutes, redo_hours, makeup_hours, due_at, status, parent_note, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (chore_id, occurrence) do nothing returning id`,
    [chore.id, period.id, occurrence, chore.name, chore.description, chore.type, chore.base_deduction_cents,
      s.daily_grace_minutes, s.redo_hours, s.makeup_hours, iso(dueAt), away ? "excused" : "scheduled",
      away ? awayNote(away.note) : null, iso(ctx.now)]);
  return row?.id ?? null;
}

/** Adds today's daily chores and this week's weekly ones. Safe to run any number of times. */
export async function generate(ctx: Ctx) {
  const { db, settings: s } = ctx;
  const day = today(ctx);
  if (day < s.start_date) return;
  await ensurePeriod(ctx, day);
  const monday = mondayOf(day), sunday = addDays(monday, 6);
  const chores = await db.query<Chore>(
    "select * from chores where active and removed_at is null and schedule_kind <> 'on_demand' order by sort");
  const calendar = await db.query<CalendarDay>("select * from calendar_days where end_date >= $1", [day]);
  for (const chore of chores) {
    const last = chore.type === "weekly" ? sunday : day;
    for (let date = day; date <= last; date = addDays(date, 1)) {
      const due = dueOn(chore, date, !!calendarHas(calendar, "no_school", date), s.timezone);
      // Never create a chore that's already overdue (for example after an outage).
      if (due === null || due <= ctx.now) continue;
      await createInstance(ctx, chore, date, due, chore.type === "weekly" ? monday : date, calendarHas(calendar, "away", date));
    }
  }
}

// ---------- The clock ----------

/** Runs every 15 minutes, and before every action so nobody acts on stale state. */
async function tick(ctx: Ctx) {
  const { db } = ctx;
  if (today(ctx) < ctx.settings.start_date) return;
  await generate(ctx);

  const open = await db.query<Instance>(
    "select * from chore_instances where status in ('scheduled', 'redo_requested') order by due_at");
  for (const i of open) {
    const t = timeout(i, ctx.now, ctx.settings.timezone);
    if (!t) continue;
    await db.query("update chore_instances set status = 'missed', makeup_deadline = $2 where id = $1",
      [i.id, t.makeup_deadline === null ? null : iso(t.makeup_deadline)]);
    await log(ctx, "chore_missed", "chore_instance", i.id, { name: i.name, reason: t.reason });
    if (t.amount_cents > 0) {
      await charge(ctx, {
        instance: i, reason: t.reason, amount: t.amount_cents,
        note: t.reason === "missed" ? `${i.name}: missed.` : `${i.name}: not fixed in time.`,
      });
    }
  }

  // A friendly heads-up. This is not the parent's reminder and never leads to a deduction.
  const lead = ctx.settings.due_soon_minutes;
  if (lead > 0) {
    const soon = await db.query<Instance>(
      `select * from chore_instances where status = 'scheduled' and reminded_at is null and due_soon_at is null
         and due_at > $1 and due_at <= case type when 'weekly' then $2::timestamptz else $3::timestamptz end order by due_at`,
      [iso(ctx.now), iso(ctx.now + WEEKLY_DUE_SOON_MINUTES * 60_000), iso(ctx.now + lead * 60_000)]);
    for (const i of soon) {
      await db.query("update chore_instances set due_soon_at = $2 where id = $1", [i.id, iso(ctx.now)]);
      await notify(ctx, "child", "due_soon", `Due soon: ${i.name}`, `Due at ${clockTime(i.due_at, ctx.settings.timezone)}.`, i.id);
    }
  }

  const stale = await db.query<Instance>(
    `select * from chore_instances where status in ('submitted', 'makeup_submitted')
       and submitted_at <= $1 and stale_notified_at is null`, [iso(ctx.now - 24 * HOUR)]);
  for (const i of stale) {
    await db.query("update chore_instances set stale_notified_at = $2 where id = $1", [i.id, iso(ctx.now)]);
    await notify(ctx, "parent", "stale", "Still waiting for review", `${i.name} has been waiting more than a day.`, i.id);
  }
}

/** Starts a transaction's work: one change at a time, with the clock rules already applied. */
export async function begin(db: Db, now: number, actor: Profile | null): Promise<Ctx> {
  await db.query("select pg_advisory_xact_lock(4150)");
  const [settings] = await db.query<Settings>("select * from settings");
  setTimezone(settings.timezone);
  await tick({ db, now, actor: null, settings });
  return { db, now, actor, settings };
}
