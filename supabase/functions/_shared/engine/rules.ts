// The money engine: every rule about what a chore costs and what gets paid.
// Pure functions only (no database, no UI). All amounts are integer cents.
import { endOfLocalDay, HOUR, localDate, localToUtc, periodFor, weekday } from "./time.ts";

export type ChoreType = "daily" | "weekly";
export type InstanceStatus =
  | "scheduled" | "submitted" | "verified" | "redo_requested" | "missed"
  | "makeup_submitted" | "made_up" | "parent_did_it" | "excused";
export type Reason = "missed" | "not_fixed" | "parent_did_it" | "attitude" | "other";

export interface InstanceFacts {
  type: ChoreType;
  status: InstanceStatus;
  due_at: string;
  base_deduction_cents: number;
  grace_minutes: number;
  makeup_hours: number;
  reminded_at: string | null;
  redo_deadline: string | null;
  makeup_deadline: string | null;
}

export interface DeductionFacts {
  applied_cents: number;
  is_practice: boolean;
  status: "applied" | "waived" | "replaced";
}

export const half = (cents: number) => Math.round(cents / 2);

// ---------- Pay periods ----------

/** Splits the monthly amount into the two halves; an odd cent goes to the second half. */
export function periodMoney(startDate: string, monthlyCents: number, savingsPct: number) {
  const firstHalf = Math.floor(monthlyCents / 2);
  const gross = startDate.endsWith("-01") ? firstHalf : monthlyCents - firstHalf;
  return { gross_cents: gross, savings_cents: Math.round((gross * savingsPct) / 100) };
}

/** The pay period a moment belongs to, by local calendar day. */
export const periodAt = (at: number | string, tz?: string) => periodFor(localDate(at, tz));

export function isPractice(at: number | string, start: string | null, end: string | null, tz?: string) {
  if (!start || !end) return false;
  const day = localDate(at, tz);
  return day >= start && day <= end;
}

// ---------- Due times ----------

export interface ScheduleFacts {
  type: ChoreType;
  days_of_week: number[];
  due_time: string;
  due_time_off_day: string | null;
}

/** When a chore is due on this date, or null if it isn't scheduled then. */
export function dueOn(chore: ScheduleFacts, date: string, noSchool: boolean, tz?: string): number | null {
  const day = weekday(date);
  if (!chore.days_of_week.includes(day)) return null;
  const offDay = noSchool || day === 0 || day === 6;
  return localToUtc(date, (offDay && chore.due_time_off_day) || chore.due_time, tz);
}

// ---------- Deadlines ----------

/**
 * The moment a chore starts costing money if it still isn't done.
 * Null means it can't cost anything: a daily chore nobody gave a reminder for.
 * Asking for a redo tells the child about it directly, so after that the redo deadline is what counts.
 */
export function chargeableFrom(i: InstanceFacts): number | null {
  if (i.redo_deadline) return Date.parse(i.redo_deadline);
  const due = Date.parse(i.due_at);
  if (i.type === "weekly") return due;
  if (!i.reminded_at) return null;
  return Math.max(due, Date.parse(i.reminded_at) + i.grace_minutes * 60_000);
}

/** Reminders can be logged until the end of the day a chore is due. */
export function canRemind(i: InstanceFacts, now: number, tz?: string) {
  return i.type === "daily" && i.status === "scheduled" && !i.reminded_at &&
    now < endOfLocalDay(localDate(i.due_at, tz), tz);
}

export function canSubmit(i: InstanceFacts, now: number) {
  if (i.status === "scheduled" || i.status === "redo_requested") return true;
  return i.status === "missed" && !!i.makeup_deadline && now <= Date.parse(i.makeup_deadline);
}

export interface TimeoutResult {
  reason: "missed" | "not_fixed";
  amount_cents: number; // 0 = recorded as missed, no money
  makeup_deadline: number | null;
}

/** What the clock alone does to a chore. Submitted chores wait for a parent and never time out. */
export function timeout(i: InstanceFacts, now: number, tz?: string): TimeoutResult | null {
  if (i.status === "redo_requested") {
    return i.redo_deadline && now >= Date.parse(i.redo_deadline)
      ? { reason: "not_fixed", amount_cents: half(i.base_deduction_cents), makeup_deadline: null }
      : null;
  }
  if (i.status !== "scheduled") return null;
  const from = chargeableFrom(i);
  if (from !== null) {
    return now >= from
      ? {
        reason: "missed",
        amount_cents: i.base_deduction_cents,
        makeup_deadline: Date.parse(i.due_at) + i.makeup_hours * HOUR,
      }
      : null;
  }
  return now >= endOfLocalDay(localDate(i.due_at, tz), tz)
    ? { reason: "missed", amount_cents: 0, makeup_deadline: null }
    : null;
}

/** Double if the chore was already late, nothing if the parent stepped in early. */
export function parentDidItCents(i: InstanceFacts, now: number) {
  const from = chargeableFrom(i);
  return from !== null && now >= from ? i.base_deduction_cents * 2 : 0;
}

// ---------- The cap ----------

/** The most one period can lose. Never reaches into savings, whatever the cap is set to. */
export const deductionLimit = (p: { gross_cents: number; savings_cents: number; cap_cents: number }) =>
  Math.max(0, Math.min(p.cap_cents, p.gross_cents - p.savings_cents));

/** Total charged so far. Practice and real deductions are counted separately. */
export const charged = (list: DeductionFacts[], practice = false) =>
  list.reduce((sum, d) => sum + (d.status === "applied" && d.is_practice === practice ? d.applied_cents : 0), 0);

/** Splits a new deduction into what is charged and what falls past the cap. */
export function applyCap(amountCents: number, alreadyCharged: number, limitCents: number) {
  const applied = Math.max(0, Math.min(amountCents, limitCents - alreadyCharged));
  return { applied_cents: applied, over_cap_cents: amountCents - applied };
}

// ---------- Payout ----------

export function payout(
  period: { gross_cents: number; savings_cents: number },
  deductions: DeductionFacts[],
  adjustments: { amount_cents: number }[],
) {
  const spending = period.gross_cents - period.savings_cents;
  const deducted = charged(deductions);
  const credits = adjustments.reduce((s, a) => s + a.amount_cents, 0);
  return { spending, deducted, credits, payout: Math.max(0, spending - deducted + credits) };
}

export function savingsBalance(list: { type: string; amount_cents: number; status: string }[]) {
  let balance = 0, pending = 0;
  for (const t of list) {
    if (t.type === "withdrawal") {
      if (t.status === "approved") balance -= t.amount_cents;
      if (t.status === "pending") pending += t.amount_cents;
    } else if (t.status === "approved") balance += t.amount_cents;
  }
  return { balance, pending, available: balance - pending };
}

export function dollars(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
