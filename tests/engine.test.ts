import { describe, expect, it } from "vitest";
import * as r from "../supabase/functions/_shared/engine/rules.ts";
import * as t from "../supabase/functions/_shared/engine/time.ts";

const at = (d: string, time: string) => t.localToUtc(d, time);
const iso = (ms: number) => new Date(ms).toISOString();
const daily = (over: Partial<r.InstanceFacts> = {}): r.InstanceFacts => ({
  type: "daily", status: "scheduled", due_at: iso(at("2027-02-03", "20:00")),
  base_deduction_cents: 200, grace_minutes: 60, makeup_hours: 48,
  reminded_at: null, redo_deadline: null, makeup_deadline: null, ...over,
});
const weekly = (over: Partial<r.InstanceFacts> = {}) =>
  daily({ type: "weekly", base_deduction_cents: 500, due_at: iso(at("2027-02-06", "18:00")), ...over });

describe("missed chores", () => {
  it("costs nothing for a daily chore with no reminder", () => {
    expect(r.timeout(daily(), at("2027-02-03", "23:59"))).toBeNull();
    expect(r.timeout(daily(), at("2027-02-04", "00:00"))).toEqual({ reason: "missed", amount_cents: 0, makeup_deadline: null });
  });
  it("costs $2 for a daily chore after a reminder, at the due time or after grace, whichever is later", () => {
    const early = daily({ reminded_at: iso(at("2027-02-03", "17:00")) });
    expect(r.timeout(early, at("2027-02-03", "19:59"))).toBeNull();
    expect(r.timeout(early, at("2027-02-03", "20:00"))).toMatchObject({ reason: "missed", amount_cents: 200 });
    const late = daily({ reminded_at: iso(at("2027-02-03", "19:45")) });
    expect(r.timeout(late, at("2027-02-03", "20:44"))).toBeNull();
    expect(r.timeout(late, at("2027-02-03", "20:45"))).toMatchObject({ amount_cents: 200 });
  });
  it("lets a late-night reminder's grace run past midnight", () => {
    const i = daily({ reminded_at: iso(at("2027-02-03", "23:30")) });
    expect(r.timeout(i, at("2027-02-04", "00:15"))).toBeNull();
    expect(r.timeout(i, at("2027-02-04", "00:30"))).toMatchObject({ amount_cents: 200 });
  });
  it("costs $5 for a weekly chore at its deadline, no reminder needed", () => {
    expect(r.timeout(weekly(), at("2027-02-06", "17:59"))).toBeNull();
    expect(r.timeout(weekly(), at("2027-02-06", "18:00"))).toMatchObject({ reason: "missed", amount_cents: 500 });
  });
  it("never times out a submitted chore", () => {
    expect(r.timeout(weekly({ status: "submitted" }), at("2027-03-01", "12:00"))).toBeNull();
  });
  it("allows one reminder, only until the end of the day", () => {
    expect(r.canRemind(daily(), at("2027-02-03", "23:59"))).toBe(true);
    expect(r.canRemind(daily(), at("2027-02-04", "00:00"))).toBe(false);
    expect(r.canRemind(daily({ reminded_at: iso(at("2027-02-03", "18:00")) }), at("2027-02-03", "19:00"))).toBe(false);
  });
});

describe("redo", () => {
  const deadline = iso(at("2027-02-04", "21:00"));
  it("costs half if not fixed in time, with no make-up", () => {
    const i = daily({ status: "redo_requested", redo_deadline: deadline });
    expect(r.timeout(i, at("2027-02-04", "20:59"))).toBeNull();
    expect(r.timeout(i, at("2027-02-04", "21:00"))).toEqual({ reason: "not_fixed", amount_cents: 100, makeup_deadline: null });
    expect(r.timeout(weekly({ status: "redo_requested", redo_deadline: deadline }), at("2027-02-05", "00:00"))).toMatchObject({ amount_cents: 250 });
  });
  it("costs nothing if resubmitted in time", () => {
    expect(r.timeout(daily({ status: "submitted", redo_deadline: deadline }), at("2027-02-06", "00:00"))).toBeNull();
  });
});

describe("parent did it", () => {
  it("doubles once late", () => {
    expect(r.parentDidItCents(daily({ reminded_at: iso(at("2027-02-03", "18:00")) }), at("2027-02-03", "20:30"))).toBe(400);
    expect(r.parentDidItCents(weekly(), at("2027-02-06", "19:00"))).toBe(1000);
  });
  it("is free without a reminder or before the deadline", () => {
    expect(r.parentDidItCents(daily(), at("2027-02-03", "23:00"))).toBe(0);
    expect(r.parentDidItCents(daily({ reminded_at: iso(at("2027-02-03", "18:00")) }), at("2027-02-03", "19:00"))).toBe(0);
    expect(r.parentDidItCents(weekly(), at("2027-02-06", "12:00"))).toBe(0);
  });
});

describe("make-up window", () => {
  const i = daily({ status: "missed", makeup_deadline: iso(at("2027-02-05", "20:00")) });
  it("closes 48 hours after the due time", () => {
    expect(r.timeout(daily({ reminded_at: iso(at("2027-02-03", "18:00")) }), at("2027-02-03", "21:00"))!.makeup_deadline).toBe(at("2027-02-05", "20:00"));
    expect(r.canSubmit(i, at("2027-02-05", "20:00"))).toBe(true);
    expect(r.canSubmit(i, at("2027-02-05", "20:00") + 1)).toBe(false);
  });
  it("halves", () => {
    expect([r.half(200), r.half(500), r.half(100), r.half(125)]).toEqual([100, 250, 50, 63]);
  });
});

describe("cap and payout", () => {
  const period = { gross_cents: 5000, savings_cents: 1000, cap_cents: 2500 };
  const ded = (applied_cents: number, over: Partial<r.DeductionFacts> = {}): r.DeductionFacts =>
    ({ applied_cents, is_practice: false, status: "applied", ...over });
  it("charges $25 of $31 and leaves $6 uncharged", () => {
    const list: r.DeductionFacts[] = [];
    let over = 0;
    for (const amount of [1000, 1000, 500, 400, 200]) {
      const c = r.applyCap(amount, r.charged(list), r.deductionLimit(period));
      over += c.over_cap_cents;
      list.push(ded(c.applied_cents));
    }
    expect(r.charged(list)).toBe(2500);
    expect(over).toBe(600);
    expect(r.payout(period, list, []).payout).toBe(1500);
    list[2].status = "waived"; // a charged $5
    expect(r.charged(list)).toBe(2000);
  });
  it("ignores practice and waived deductions", () => {
    const list = [ded(200, { is_practice: true }), ded(500, { status: "waived" }), ded(400, { status: "replaced" })];
    expect(r.payout(period, list, []).payout).toBe(4000);
    expect(r.charged(list, true)).toBe(200);
  });
  it("adds credits from earlier periods", () => {
    expect(r.payout(period, [ded(200)], [{ amount_cents: 250 }]).payout).toBe(4050);
  });
  it("protects savings even if the cap is set above spending money", () => {
    expect(r.deductionLimit({ ...period, cap_cents: 9900 })).toBe(4000);
  });
  it("splits the month into halves with 20% saved", () => {
    expect(r.periodMoney("2027-02-01", 10000, 20)).toEqual({ gross_cents: 5000, savings_cents: 1000 });
    expect(r.periodMoney("2027-02-01", 10001, 20).gross_cents + r.periodMoney("2027-02-15", 10001, 20).gross_cents).toBe(10001);
  });
  it("keeps savings math straight", () => {
    const tx = (type: string, amount_cents: number, status = "approved") => ({ type, amount_cents, status });
    expect(r.savingsBalance([tx("auto_deposit", 1000), tx("manual_deposit", 2000), tx("withdrawal", 500), tx("withdrawal", 700, "pending"), tx("withdrawal", 900, "denied")]))
      .toEqual({ balance: 2500, pending: 700, available: 1800 });
  });
  it("formats money", () => {
    expect([r.dollars(0), r.dollars(5), r.dollars(-250), r.dollars(10000)]).toEqual(["$0.00", "$0.05", "-$2.50", "$100.00"]);
  });
});

describe("calendar", () => {
  it("puts 11:30 pm on the 14th in period A and 12:05 am on the 15th in period B", () => {
    expect(r.periodAt(at("2027-02-14", "23:30")).payday).toBe("2027-02-15");
    expect(r.periodAt(at("2027-02-15", "00:05")).payday).toBe("2027-03-01");
  });
  it("ends period B on the last day of 28, 29, 30 and 31 day months", () => {
    const b = (d: string) => t.periodFor(d);
    expect(b("2027-02-20")).toEqual({ start_date: "2027-02-15", end_date: "2027-02-28", payday: "2027-03-01" });
    expect(b("2028-02-20").end_date).toBe("2028-02-29");
    expect(b("2027-04-30").end_date).toBe("2027-04-30");
    expect(b("2027-12-31")).toEqual({ start_date: "2027-12-15", end_date: "2027-12-31", payday: "2028-01-01" });
  });
  it("handles daylight saving changes", () => {
    // Spring forward 2027-03-14, fall back 2027-11-07
    expect(iso(at("2027-03-13", "20:00"))).toBe("2027-03-14T02:00:00.000Z");
    expect(iso(at("2027-03-14", "20:00"))).toBe("2027-03-15T01:00:00.000Z");
    expect(iso(at("2027-03-14", "02:30"))).toBe("2027-03-14T08:30:00.000Z"); // skipped hour → 3:30
    expect(iso(at("2027-11-07", "00:30"))).toBe("2027-11-07T05:30:00.000Z");
    expect(iso(at("2027-11-07", "20:00"))).toBe("2027-11-08T02:00:00.000Z");
    expect(t.endOfLocalDay("2027-03-14") - at("2027-03-14", "00:00")).toBe(23 * t.HOUR);
    expect(t.endOfLocalDay("2027-11-07") - at("2027-11-07", "00:00")).toBe(25 * t.HOUR);
    expect(r.periodAt(at("2027-03-14", "23:30")).payday).toBe("2027-03-15");
  });
  it("uses the later bed time on weekends and no-school days", () => {
    const bed = { type: "daily" as const, days_of_week: [0, 1, 2, 3, 4, 5, 6], due_time: "07:30", due_time_off_day: "10:00" };
    expect(r.dueOn(bed, "2027-01-04", false)).toBe(at("2027-01-04", "07:30"));
    expect(r.dueOn(bed, "2027-01-01", true)).toBe(at("2027-01-01", "10:00"));
    expect(r.dueOn(bed, "2027-01-02", false)).toBe(at("2027-01-02", "10:00"));
    expect(r.dueOn({ ...bed, days_of_week: [2] }, "2027-01-04", false)).toBeNull();
  });
  it("runs weeks Monday to Sunday", () => {
    expect([t.mondayOf("2027-01-04"), t.mondayOf("2027-01-10")]).toEqual(["2027-01-04", "2027-01-04"]);
  });
  it("follows the due date for practice mode", () => {
    expect(r.isPractice(at("2027-01-31", "23:59"), "2027-01-01", "2027-01-31")).toBe(true);
    expect(r.isPractice(at("2027-02-01", "00:01"), "2027-01-01", "2027-01-31")).toBe(false);
  });
});
