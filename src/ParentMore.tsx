// Chores, settings, calendar, passwords and the activity log.
import { dollars } from "@engine/rules.ts";
import { localDate } from "@engine/time.ts";
import { BookOpen, ChevronRight, LogOut, Plus } from "lucide-react";
import { useState } from "react";
import type { CalendarDay, Chore, LogEntry, Profile } from "../supabase/functions/_shared/server/types.ts";
import type { Data } from "./backend.ts";
import { KID } from "./family.ts";
import { Guide } from "./Guide.tsx";
import { DAYS, nameOf, range, schedule, when } from "./lib.ts";
import { useStore } from "./store.tsx";
import { ActButton, ActSheet, Button, Choices, Empty, Field, List, MoneyField, Section, Sheet, Tag } from "./ui.tsx";

type Open =
  | { kind: "chore"; chore: Chore | null }
  | { kind: "money" } | { kind: "practice" } | { kind: "timing" } | { kind: "calendar" }
  | { kind: "password"; person: Profile } | { kind: "guide" };

export function More() {
  const { data, now, signOut } = useStore();
  const [open, setOpen] = useState<Open | null>(null);
  const s = data.settings[0];
  const close = () => setOpen(null);
  const today = localDate(now);
  const days = data.calendar_days.filter((d) => d.end_date >= today);
  return (
    <>
      <h1 className="mt-3 text-4xl">More</h1>

      <Section title="Chores">
        <List>
          {data.chores.map((c) => (
            <Row key={c.id} title={c.name} detail={`${schedule(c)}. ${dollars(c.base_deduction_cents)} if missed.`}
              tag={!c.active && <Tag>Paused</Tag>} onClick={() => setOpen({ kind: "chore", chore: c })} />
          ))}
        </List>
        <Button className="mt-3 w-full" onClick={() => setOpen({ kind: "chore", chore: null })}><Plus size={20} /> Add a chore</Button>
        <Button className="mt-3 w-full" onClick={() => setOpen({ kind: "guide" })}><BookOpen size={20} /> See what {KID} is told</Button>
      </Section>

      <Section title="Days off">
        {days.length === 0 ? <Empty>No days off coming up. Add holidays, summer break or trips.</Empty> : (
          <List>
            {days.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                <p><strong>{d.note || KINDS[d.kind]}</strong><br /><span className="text-muted">{KINDS[d.kind]}, {range(d.start_date, d.end_date)}</span></p>
                <ActButton look="text" className="px-0!" action="remove_calendar" input={{ id: d.id }} done="Removed. Chores already excused stay excused.">Remove</ActButton>
              </li>
            ))}
          </List>
        )}
        <Button className="mt-3 w-full" onClick={() => setOpen({ kind: "calendar" })}><Plus size={20} /> Add days off</Button>
      </Section>

      <Section title="Settings">
        <List>
          <Row title="Allowance and cap" onClick={() => setOpen({ kind: "money" })}
            detail={`${dollars(s.monthly_amount_cents)} a month, ${s.savings_pct}% to savings, ${dollars(s.cap_cents_per_period)} cap each half`} />
          <Row title="Practice mode" onClick={() => setOpen({ kind: "practice" })}
            detail={s.practice_start && s.practice_end ? range(s.practice_start, s.practice_end) : "Off"} />
          <Row title="Timing" onClick={() => setOpen({ kind: "timing" })}
            detail={`${s.daily_grace_minutes} min after a reminder, ${s.redo_hours} h to redo, ${s.makeup_hours} h to make up`} />
        </List>
      </Section>

      <Section title="Passwords">
        <List>
          {data.profiles.map((p) => (
            <Row key={p.id} title={p.display_name} detail="Set a new password" onClick={() => setOpen({ kind: "password", person: p })} />
          ))}
        </List>
      </Section>

      <Section title="Activity">
        {data.activity_log.length === 0 ? <Empty>Everything that happens is recorded here.</Empty> : <Activity />}
      </Section>

      <Button onClick={signOut} className="mt-8 w-full"><LogOut size={20} /> Log out</Button>

      {open?.kind === "chore" && <ChoreSheet chore={open.chore} close={close} />}
      {open?.kind === "calendar" && <CalendarSheet close={close} />}
      {open?.kind === "guide" && <Sheet title="How it works" onClose={close}><Guide /></Sheet>}
      {open?.kind === "password" && <PasswordSheet person={open.person} close={close} />}
      {(open?.kind === "money" || open?.kind === "practice" || open?.kind === "timing") && <SettingsSheet part={open.kind} close={close} />}
    </>
  );
}

const KINDS: Record<CalendarDay["kind"], string> = { no_school: "No school", away: "Away" };

const Row = ({ title, detail, tag, onClick }: { title: string; detail: string; tag?: React.ReactNode; onClick: () => void }) => (
  <li>
    <button type="button" onClick={onClick} className="flex min-h-14 w-full items-center justify-between gap-3 py-2.5 text-left">
      <span><span className="font-semibold">{title}</span> {tag}<br /><span className="text-muted">{detail}</span></span>
      <ChevronRight aria-hidden className="shrink-0 text-muted" />
    </button>
  </li>
);

// ---------- Chores ----------

type Plan = "daily" | "weekly" | "any_day" | "as_needed";
const PLANS: [Plan, string][] = [["daily", "On set days"], ["weekly", "Weekly, by a set day"], ["any_day", "Once a week, any day"], ["as_needed", "As needed"]];
const planOf = (c: Chore): Plan => c.schedule_kind === "on_demand" ? "as_needed" : c.schedule_kind === "once_a_week" ? "any_day" : c.type;

function ChoreSheet({ chore, close }: { chore: Chore | null; close: () => void }) {
  const [plan, setPlan] = useState<Plan>(chore ? planOf(chore) : "daily");
  const [name, setName] = useState(chore?.name ?? "");
  const [description, setDescription] = useState(chore?.description ?? "");
  const [days, setDays] = useState<number[]>(chore && planOf(chore) === "daily" ? chore.days_of_week : [0, 1, 2, 3, 4, 5, 6]);
  const [deadline, setDeadline] = useState(chore && chore.type === "weekly" ? chore.days_of_week[0] : 0);
  const [due, setDue] = useState(chore?.due_time.slice(0, 5) ?? "20:00");
  const [offDay, setOffDay] = useState(chore?.due_time_off_day?.slice(0, 5) ?? "");
  const [amount, setAmount] = useState<number | null>(chore?.base_deduction_cents ?? 200);
  const [active, setActive] = useState<"yes" | "no">(chore && !chore.active ? "no" : "yes");
  const weekly = plan === "weekly" || plan === "any_day";
  return (
    <ActSheet title={chore ? "Edit chore" : "Add a chore"} action="save_chore" submit="Save chore" look="save" done="Saved. Changes apply from the next time it comes up." onClose={close}
      input={() => (amount === null ? "Enter the deduction, like 2.00." : {
        id: chore?.id, name, description, type: weekly ? "weekly" : "daily",
        schedule_kind: plan === "as_needed" ? "on_demand" : plan === "any_day" ? "once_a_week" : "weekdays",
        days_of_week: plan === "as_needed" ? [] : weekly ? [deadline] : days,
        due_time: due, due_time_off_day: plan === "daily" && offDay ? offDay : null,
        base_deduction_cents: amount, active: active === "yes",
      })}>
      <Field label="Name"><input className="field" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Done means…" hint="Done the way a parent would do it, without being asked twice.">
        <textarea className="field" rows={3} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Choices label="How often?" value={plan} onChange={setPlan} options={PLANS} />
      {plan === "daily" && (
        <fieldset>
          <legend className="mb-1 font-semibold">Days</legend>
          <div className="grid grid-cols-7 gap-1.5">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <label key={d} className="grid min-h-12 cursor-pointer place-items-center rounded-lg border-2 border-line bg-card font-semibold has-checked:border-iris has-checked:bg-iris has-checked:text-on has-focus-visible:outline-3">
                <input type="checkbox" className="sr-only" aria-label={DAYS[d]} checked={days.includes(d)}
                  onChange={(e) => setDays(e.target.checked ? [...days, d] : days.filter((x) => x !== d))} />
                {DAYS[d].slice(0, 2)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {weekly && (
        <Field label="Deadline day">
          <select className="field" value={deadline} onChange={(e) => setDeadline(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{DAYS[d]}</option>)}
          </select>
        </Field>
      )}
      <Field label="Due time"><input className="field" type="time" required value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      {plan === "daily" && (
        <Field label="Weekend and no-school time (optional)" hint="Leave empty to use the same time every day.">
          <input className="field" type="time" value={offDay} onChange={(e) => setOffDay(e.target.value)} />
        </Field>
      )}
      <MoneyField label="Deduction if missed" hint={weekly ? "Charged at the deadline, no reminder needed." : "Only charged after a reminder."} cents={amount} onChange={setAmount} />
      {chore && (
        <>
          <Choices label="Status" value={active} onChange={setActive} options={[["yes", "Active"], ["no", "Paused"]]} />
          <RemoveChore chore={chore} close={close} />
        </>
      )}
    </ActSheet>
  );
}

function RemoveChore({ chore, close }: { chore: Chore; close: () => void }) {
  const { act, say } = useStore();
  const [sure, setSure] = useState(false);
  if (!sure) return <Button look="text" className="px-0! text-brick!" onClick={() => setSure(true)}>Remove this chore</Button>;
  return (
    <div className="rounded-lg bg-card p-4">
      <p>It stops showing up, and can't be brought back. Its history stays.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button look="danger" onClick={async () => {
          const problem = await act("remove_chore", { id: chore.id }, "Chore removed.");
          if (problem) say(problem); else close();
        }}>Remove chore</Button>
        <Button onClick={() => setSure(false)}>Keep it</Button>
      </div>
    </div>
  );
}

// ---------- Settings ----------

function SettingsSheet({ part, close }: { part: "money" | "practice" | "timing"; close: () => void }) {
  const { data, now } = useStore();
  const [s, setS] = useState(data.settings[0]);
  const set = (change: Partial<typeof s>) => setS({ ...s, ...change });
  const started = localDate(now) >= data.settings[0].start_date;
  const [valid, setValid] = useState<Record<string, boolean>>({});
  const money = (key: "monthly_amount_cents" | "cap_cents_per_period" | "attitude_cents", label: string, hint?: string) => (
    <MoneyField label={label} hint={hint} cents={s[key]} onChange={(c) => { setValid({ ...valid, [key]: c !== null }); if (c !== null) set({ [key]: c }); }} />
  );
  const number = (key: "savings_pct" | "daily_grace_minutes" | "redo_hours" | "makeup_hours" | "due_soon_minutes", label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <input className="field num" type="number" inputMode="numeric" step={1} min={0} required value={Number.isNaN(s[key]) ? "" : s[key]}
        onChange={(e) => set({ [key]: e.target.valueAsNumber })} />
    </Field>
  );
  return (
    <ActSheet title={{ money: "Allowance and cap", practice: "Practice mode", timing: "Timing" }[part]} action="save_settings" submit="Save settings" look="save" done="Saved." onClose={close}
      input={() => (Object.values(valid).includes(false) ? "Enter amounts like 25.00." : s)}>
      {part === "money" && (
        <>
          <p className="text-muted">The current pay period keeps its amounts. Changes start with the next one.</p>
          {money("monthly_amount_cents", "Monthly allowance", "Paid in two halves.")}
          {number("savings_pct", "Percent into savings")}
          {money("cap_cents_per_period", "Most that can be deducted each half")}
          {money("attitude_cents", "Attitude, arguing or refusing")}
          {!started && (
            <Field label="Start date" hint="An upcoming 1st or 15th. Can't be changed once it arrives.">
              <input className="field" type="date" required value={s.start_date} onChange={(e) => set({ start_date: e.target.value })} />
            </Field>
          )}
        </>
      )}
      {part === "practice" && (
        <>
          <p>During practice, deductions show as "would have cost" and nothing is taken out. Deductions already logged don't change.</p>
          <Field label="First day"><input className="field" type="date" required={!!s.practice_end} value={s.practice_start ?? ""} onChange={(e) => set({ practice_start: e.target.value || null })} /></Field>
          <Field label="Last day"><input className="field" type="date" required={!!s.practice_start} value={s.practice_end ?? ""} onChange={(e) => set({ practice_end: e.target.value || null })} /></Field>
          <Button onClick={() => set({ practice_start: null, practice_end: null })}>Turn practice off</Button>
        </>
      )}
      {part === "timing" && (
        <>
          {number("daily_grace_minutes", "Minutes after a reminder", "A reminded chore costs money after this, or at its due time, whichever is later.")}
          {number("redo_hours", "Hours to fix a redo")}
          {number("makeup_hours", "Hours to make up a missed chore", "Counted from when it was due.")}
          {/* Missing until the database has the Phase 2 update. */}
          {s.due_soon_minutes !== undefined && number("due_soon_minutes", "Minutes of warning before a daily chore is due", "A phone notification for the child, and it isn't the reminder that can cost money. Use 0 for none. Weekly chores get 3 hours.")}
          <Field label="Quiet hours start" hint="Phone notifications wait until quiet hours end, except a reminder you send yourself."><input className="field" type="time" required value={s.quiet_start.slice(0, 5)} onChange={(e) => set({ quiet_start: e.target.value })} /></Field>
          <Field label="Quiet hours end"><input className="field" type="time" required value={s.quiet_end.slice(0, 5)} onChange={(e) => set({ quiet_end: e.target.value })} /></Field>
        </>
      )}
    </ActSheet>
  );
}

function CalendarSheet({ close }: { close: () => void }) {
  const { now } = useStore();
  const today = localDate(now);
  const [kind, setKind] = useState<CalendarDay["kind"]>("no_school");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [note, setNote] = useState("");
  return (
    <ActSheet title="Add days off" action="add_calendar" submit="Add days off" look="save" done="Added." onClose={close}
      input={() => ({ kind, start_date: start, end_date: end, note })}>
      <Choices label="What kind?" value={kind} onChange={setKind} options={[["no_school", "No school"], ["away", "Away"]]} />
      <p className="text-muted">{kind === "away" ? "Every chore due on these days is excused." : "Chores still count, but use their weekend due time."}</p>
      <Field label="First day"><input className="field" type="date" required min={today} value={start} onChange={(e) => { setStart(e.target.value); if (e.target.value > end) setEnd(e.target.value); }} /></Field>
      <Field label="Last day"><input className="field" type="date" required min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      <Field label="Name (optional)"><input className="field" maxLength={100} value={note} placeholder="Spring break" onChange={(e) => setNote(e.target.value)} /></Field>
    </ActSheet>
  );
}

function PasswordSheet({ person, close }: { person: Profile; close: () => void }) {
  const [password, setPassword] = useState("");
  return (
    <ActSheet title={`New password for ${person.display_name}`} action="set_password" submit="Set password" look="save" done="Password changed." onClose={close}
      input={() => ({ id: person.id, password })}>
      <Field label="New password" hint="At least 8 characters. It's shown here so you can write it down.">
        <input className="field" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} required minLength={8} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
    </ActSheet>
  );
}

// ---------- Activity ----------

const ACTIONS: Record<string, string> = {
  chore_assigned: "assigned", chore_submitted: "marked done", chore_makeup_submitted: "sent a make-up for", chore_missed: "Missed",
  chore_verified: "approved", chore_made_up: "approved the make-up for", redo_requested: "asked for a redo of", parent_did_it: "did",
  chore_excused: "excused", reminder_logged: "gave a reminder for", deduction_added: "deducted", deduction_waived: "waived",
  deduction_disputed: "disputed", dispute_kept: "kept after a dispute", flag_resolved: "made a privilege decision",
  period_paid: "paid", withdrawal_requested: "asked to take out", withdrawal_approved: "approved taking out", withdrawal_denied: "denied taking out",
  savings_added: "added to savings", savings_removed: "took out of savings", chore_added: "added the chore", chore_edited: "edited the chore",
  chore_removed: "removed the chore", settings_changed: "changed settings", away_added: "added away days", no_school_added: "added no-school days",
  calendar_removed: "removed days off", password_reset: "set a new password for", password_changed: "changed their own password",
};

function describe(data: Data, e: LogEntry) {
  const d = e.details as { name?: string; amount_cents?: number; applied_cents?: number; practice?: boolean; start?: string; end?: string };
  const who = e.actor_id ? nameOf(data, e.actor_id) : "";
  const parts = [who, ACTIONS[e.action] ?? e.action];
  const cents = d.applied_cents ?? d.amount_cents;
  if (cents !== undefined) parts.push(dollars(cents));
  if (d.name) parts.push(cents !== undefined ? `for ${d.name}` : d.name);
  if (d.start && d.end) parts.push(`(${range(d.start, d.end)})`);
  const text = parts.filter(Boolean).join(" ").replace(/\.$/, "") + (d.practice ? " (practice)" : "");
  return text[0].toUpperCase() + text.slice(1);
}

function Activity() {
  const { data, now } = useStore();
  const [count, setCount] = useState(15);
  return (
    <>
      <List>
        {data.activity_log.slice(0, count).map((e) => (
          <li key={e.id} className="py-2.5">
            <p>{describe(data, e)}</p>
            {typeof e.details.note === "string" && e.details.note && <p>"{e.details.note}"</p>}
            <p className="text-muted first-letter:uppercase">{when(e.created_at, now)}</p>
          </li>
        ))}
      </List>
      {count < data.activity_log.length && <Button className="mt-3 w-full" onClick={() => setCount(count + 50)}>Show more</Button>}
    </>
  );
}
