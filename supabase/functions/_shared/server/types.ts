// One interface per database table. Shared by the server and the screens.
import type { ChoreType, InstanceStatus, Reason } from "../engine/rules.ts";

export type Role = "child" | "parent";
export interface Profile { id: string; username: string; display_name: string; role: Role; active: boolean }

export interface Settings {
  start_date: string; monthly_amount_cents: number; savings_pct: number; cap_cents_per_period: number;
  practice_start: string | null; practice_end: string | null; daily_grace_minutes: number;
  redo_hours: number; makeup_hours: number; attitude_cents: number;
  quiet_start: string; quiet_end: string; timezone: string; due_soon_minutes: number;
}
export interface Chore {
  id: string; name: string; description: string; type: ChoreType;
  schedule_kind: "weekdays" | "once_a_week" | "on_demand"; days_of_week: number[];
  due_time: string; due_time_off_day: string | null; base_deduction_cents: number;
  active: boolean; removed_at: string | null; sort: number;
}
export interface CalendarDay { id: string; start_date: string; end_date: string; kind: "no_school" | "away"; note: string }
export interface Instance {
  id: string; chore_id: string; pay_period_id: string; occurrence: string; name: string; description: string;
  type: ChoreType; base_deduction_cents: number; grace_minutes: number; redo_hours: number; makeup_hours: number;
  due_at: string; status: InstanceStatus; submitted_at: string | null; photo_path: string | null;
  child_note: string | null; reminded_at: string | null; reminded_by: string | null;
  verified_at: string | null; verified_by: string | null; parent_note: string | null;
  redo_deadline: string | null; makeup_deadline: string | null; stale_notified_at: string | null;
}
export interface Period {
  id: string; start_date: string; end_date: string; payday: string;
  gross_cents: number; savings_cents: number; cap_cents: number; status: "open" | "paid";
  paid_at: string | null; paid_by: string | null; payout_method: string | null; payout_note: string | null;
  payout_cents: number | null; deducted_cents: number | null; credits_cents: number | null;
}
export interface Deduction {
  id: string; pay_period_id: string; chore_instance_id: string | null; reason: Reason;
  amount_cents: number; applied_cents: number; is_practice: boolean; status: "applied" | "waived" | "replaced";
  note: string; created_by: string | null; created_at: string; made_up_at: string | null;
  waived_by: string | null; waived_at: string | null; waive_note: string | null;
  disputed_at: string | null; dispute_note: string | null; dispute_resolved_at: string | null;
  dispute_resolved_by: string | null; dispute_reply: string | null;
}
export interface Adjustment {
  id: string; pay_period_id: string; deduction_id: string; amount_cents: number; reason: string; created_at: string;
}
export interface Flag {
  id: string; pay_period_id: string; deduction_id: string; over_cap_cents: number; created_at: string;
  note: string | null; resolved_at: string | null; resolved_by: string | null;
}
export interface SavingsTx {
  id: string; type: "auto_deposit" | "manual_deposit" | "withdrawal"; amount_cents: number;
  status: "pending" | "approved" | "denied"; pay_period_id: string | null; note: string; decision_note: string | null;
  requested_by: string | null; decided_by: string | null; decided_at: string | null; created_at: string;
}
export interface Notice {
  id: string; recipient_id: string; kind: string; title: string; body: string;
  entity_id: string | null; read_at: string | null; created_at: string;
}
export interface LogEntry {
  id: string; actor_id: string | null; action: string; entity: string; entity_id: string | null;
  details: Record<string, unknown>; created_at: string;
}
