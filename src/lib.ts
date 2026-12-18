// Formatting, and small calculations the screens share. Money rules live in the engine, not here.
import { chargeableFrom, charged, deductionLimit, dollars, payout } from "@engine/rules.ts";
import { addDays, clockTime, localDate, weekday } from "@engine/time.ts";
import type { Data } from "./backend.ts";
import type { Chore, Deduction, Instance, Period } from "../supabase/functions/_shared/server/types.ts";

// ---------- Dates ----------

const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
const dateOnly = fmt({ month: "short", day: "numeric" });
const dateFull = fmt({ weekday: "long", month: "long", day: "numeric" });

type When = string | number;
const ms = (w: When) => (typeof w === "string" ? Date.parse(w) : w);
export const timeOf = (w: When) => clockTime(w);
/** "Feb 14" from a calendar day */
export const dayLabel = (date: string) => dateOnly.format(Date.parse(date));
export const dayLong = (date: string) => dateFull.format(Date.parse(date));
export const range = (a: string, b: string) => (a === b ? dayLabel(a) : `${dayLabel(a)} to ${dayLabel(b)}`);

/** "8:00 pm", "tomorrow 8:00 pm", "Saturday 6:00 pm", "Feb 3, 8:00 pm" */
export function when(w: When, now: number) {
  const date = localDate(ms(w)), today = localDate(now);
  if (date === today) return timeOf(w);
  if (date === addDays(today, 1)) return `tomorrow ${timeOf(w)}`;
  if (date === addDays(today, -1)) return `yesterday ${timeOf(w)}`;
  if (date > today && date < addDays(today, 7)) return `${DAYS[weekday(date)]} ${timeOf(w)}`;
  return `${dayLabel(date)}, ${timeOf(w)}`;
}

/** "07:30:00" → "7:30 am" */
export function wallTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Every day, 8:00 pm" */
export function schedule(c: Chore) {
  if (c.schedule_kind === "on_demand") return `As needed, due ${wallTime(c.due_time)}`;
  if (c.schedule_kind === "once_a_week") return `Once a week, any day until ${DAYS[c.days_of_week[0]]} ${wallTime(c.due_time)}`;
  if (c.type === "weekly") return `Weekly, by ${DAYS[c.days_of_week[0]]} ${wallTime(c.due_time)}`;
  const days = c.days_of_week.length === 7 ? "Every day" : c.days_of_week.map((d) => DAYS[d]).join(", ");
  return `${days}, ${wallTime(c.due_time)}${c.due_time_off_day ? ` (${wallTime(c.due_time_off_day)} weekends and no-school days)` : ""}`;
}

// ---------- Money input ----------

/** "12.5" → 1250. Null if it isn't an amount. Works on the text itself, never on floats. */
export function parseMoney(text: string): number | null {
  const m = text.trim().replace(/^\$/, "").match(/^(\d{0,5})(?:\.(\d{0,2}))?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] || 0) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
}
export const moneyText = (cents: number) => dollars(cents).slice(1);

// ---------- People ----------

export const nameOf = (data: Data, id: string | null) => data.profiles.find((p) => p.id === id)?.display_name ?? "the app";

// ---------- Pay periods ----------

export function currentPeriod(data: Data, now: number) {
  const today = localDate(now);
  return data.pay_periods.find((p) => p.start_date <= today && today <= p.end_date);
}

/** Finished periods that haven't been paid, oldest first. */
export function duePeriods(data: Data, now: number) {
  const today = localDate(now);
  return data.pay_periods.filter((p) => p.status === "open" && p.payday <= today).reverse();
}

export function summarize(data: Data, period: Period) {
  const deductions = data.deductions.filter((d) => d.pay_period_id === period.id);
  const adjustments = data.period_adjustments.filter((a) => a.pay_period_id === period.id);
  const live = payout(period, deductions, adjustments);
  const totals = period.status === "paid"
    ? { spending: live.spending, deducted: period.deducted_cents ?? 0, credits: period.credits_cents ?? 0, payout: period.payout_cents ?? 0 }
    : live;
  return { ...totals, limit: deductionLimit(period), practice: charged(deductions, true), deductions, adjustments };
}

/** What a deduction costs today, after any credit given once its period was paid. */
export const netCharge = (data: Data, d: Deduction) =>
  d.applied_cents - data.period_adjustments.filter((a) => a.deduction_id === d.id).reduce((s, a) => s + a.amount_cents, 0);

// ---------- Chore wording ----------

/** The button that puts an as-needed chore on the list. */
export const asNeededLabel = (c: { name: string }) => (/dishes/i.test(c.name) ? "Dishes are clean" : `Add: ${c.name}`);

export function choreLine(data: Data, i: Instance, now: number, child: boolean): { text: string; tone: "plain" | "warn" | "bad" | "good" } {
  const by = nameOf(data, i.verified_by);
  switch (i.status) {
    case "scheduled": {
      const overdue = now >= Date.parse(i.due_at);
      const from = chargeableFrom(i);
      if (i.reminded_at) {
        return {
          tone: "warn",
          text: `Reminder from ${nameOf(data, i.reminded_by)} at ${timeOf(i.reminded_at)}. Costs ${dollars(i.base_deduction_cents)} after ${when(from!, now)}.`,
        };
      }
      return overdue ? { tone: "bad", text: `Overdue. Was due ${when(i.due_at, now)}.` } : { tone: "plain", text: `Due ${when(i.due_at, now)}` };
    }
    case "submitted":
      return { tone: "plain", text: `${child ? "Sent" : "Marked done"} ${when(i.submitted_at!, now)}` };
    case "makeup_submitted":
      return { tone: "plain", text: `Make-up ${child ? "sent" : "marked done"} ${when(i.submitted_at!, now)}. If approved, the deduction is cut in half.` };
    case "redo_requested":
      return { tone: "bad", text: `Needs another try by ${when(i.redo_deadline!, now)}: ${i.parent_note}` };
    case "missed":
      if (i.makeup_deadline && now <= Date.parse(i.makeup_deadline)) {
        const why = i.parent_note ? ` ${i.parent_note}` : "";
        return { tone: "bad", text: `Missed.${why} Make it up by ${when(i.makeup_deadline, now)} to get half back.` };
      }
      return { tone: "bad", text: i.redo_deadline ? "Not fixed in time" : "Missed" };
    case "verified": return { tone: "good", text: `Verified by ${by}, ${when(i.verified_at!, now)}` };
    case "made_up": return { tone: "good", text: `Made up. Verified by ${by}, ${when(i.verified_at!, now)}` };
    case "parent_did_it": return { tone: "bad", text: `${by} did this one` };
    case "excused": return { tone: "plain", text: `Excused: ${i.parent_note ?? ""}` };
  }
}
