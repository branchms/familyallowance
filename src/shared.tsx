// Pieces both the child's and the parents' views use.
import { dollars, savingsBalance } from "@engine/rules.ts";
import { addDays, localDate } from "@engine/time.ts";
import { Bell, KeyRound, LogOut } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Deduction, Instance, Period, SavingsTx } from "../supabase/functions/_shared/server/types.ts";
import { KID } from "./family.ts";
import { choreLine, dayLabel, dayLong, nameOf, netCharge, range, summarize, when } from "./lib.ts";
import { clearTray } from "./phone.ts";
import { PhoneSettings } from "./PhoneParts.tsx";
import { useStore } from "./store.tsx";
import { ActSheet, Button, Empty, Field, Line, List, PunchCard, Sheet, Tag } from "./ui.tsx";

// ---------- Frame ----------

export interface Tab { id: string; label: string; icon: ReactNode; badge?: number; view: ReactNode }

export function Frame({ tabs }: { tabs: Tab[] }) {
  const { me, data, offlineSince, now, act, signOut } = useStore();
  const [tab, setTab] = useState(tabs[0].id);
  const [bell, setBell] = useState(false);
  const [password, setPassword] = useState(false);
  const unread = data.notifications.filter((n) => !n.read_at).length;
  return (
    <div className="mx-auto max-w-xl pb-[calc(7rem+var(--bottom))]">
      <header className="flex items-center justify-between px-4 pt-[max(0.75rem,var(--top))]">
        <p className="font-display text-lg font-bold">{me.display_name}</p>
        <button type="button" onClick={() => { setBell(true); clearTray(); }} aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}
          className="relative -mr-2 grid size-12 place-items-center rounded-lg">
          <Bell />
          {unread > 0 && <span className="num absolute top-1 right-0 min-w-5 rounded-full bg-brick px-1 text-center text-xs leading-5 font-bold text-on">{unread}</span>}
        </button>
      </header>
      {offlineSince && (
        <p role="status" className="mx-4 mt-2 rounded-lg bg-sun px-4 py-2 font-semibold text-[#1b2150]">
          Offline. Showing what was saved {when(offlineSince, now)}.
        </p>
      )}
      <main className="px-4 pt-2">{tabs.find((t) => t.id === tab)!.view}</main>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 border-t-2 border-line bg-card pb-[var(--bottom)]">
        <ul className="mx-auto flex max-w-xl">
          {tabs.map((t) => (
            <li key={t.id} className="flex-1">
              <button type="button" aria-current={t.id === tab ? "page" : undefined}
                onClick={() => { setTab(t.id); scrollTo(0, 0); }}
                className={`relative flex min-h-16 w-full flex-col items-center justify-center gap-0.5 text-sm font-semibold ${t.id === tab ? "text-iris" : "text-muted"}`}>
                {t.icon}{t.label}
                {!!t.badge && (
                  <span className="num absolute top-1.5 left-1/2 ml-2 min-w-5 rounded-full bg-brick px-1 text-center text-xs leading-5 font-bold text-on">
                    {t.badge}<span className="sr-only"> waiting</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {bell && (
        <Sheet title="Notifications" onClose={() => { setBell(false); if (unread) void act("read_notifications"); }}>
          {data.notifications.length === 0 ? <Empty>Nothing yet. Reminders, approvals and deductions show up here.</Empty> : (
            <List>
              {data.notifications.map((n) => (
                <li key={n.id} className="py-3">
                  <p className="font-semibold">{!n.read_at && <Tag tone="sun">New</Tag>} {n.title}</p>
                  {n.body && <p>{n.body}</p>}
                  <p className="text-muted first-letter:uppercase">{when(n.created_at, now)}</p>
                </li>
              ))}
            </List>
          )}
          <PhoneSettings />
          {/* Parents change passwords under More. */}
          {me.role === "child" && (
            <Button onClick={() => { setBell(false); setPassword(true); }} className="mt-5 w-full"><KeyRound size={20} /> Change my password</Button>
          )}
          <Button onClick={signOut} className="mt-3 w-full"><LogOut size={20} /> Log out</Button>
        </Sheet>
      )}
      {password && <ChangePassword close={() => setPassword(false)} />}
    </div>
  );
}

function ChangePassword({ close }: { close: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const field = (label: string, value: string, set: (v: string) => void, kind: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <input className="field" type="password" autoComplete={kind} required maxLength={72} value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  return (
    <ActSheet title="Change my password" action="change_own_password" submit="Change password" done="Password changed." onClose={close}
      input={() => (next.length < 8 ? "Use at least 8 characters." : next !== again ? "The new passwords don't match." : { current, password: next })}>
      {field("Current password", current, setCurrent, "current-password", "Forgot it? A parent can set a new one for you.")}
      {field("New password", next, setNext, "new-password", "At least 8 characters.")}
      {field("New password again", again, setAgain, "new-password")}
    </ActSheet>
  );
}

export function NotStarted() {
  const { data } = useStore();
  return <Empty>Everything starts {dayLong(data.settings[0].start_date)}. Chores and allowance show up here that morning.</Empty>;
}

// ---------- Chores ----------

const TONES = { plain: "text-muted", warn: "mt-1 rounded-lg bg-sun px-3 py-2 font-semibold text-[#1b2150]", bad: "font-semibold text-brick", good: "text-leaf" };

export function ChoreRow({ i, details, children }: { i: Instance; details?: boolean; children?: ReactNode }) {
  const { data, now, me } = useStore();
  const line = choreLine(data, i, now, me.role === "child");
  return (
    <li className="py-3.5">
      <h3 className="font-sans text-lg leading-snug font-semibold">{i.name}</h3>
      <p className={TONES[line.tone]}>
        {line.text}
      </p>
      {details && i.description && (
        <details className="mt-1">
          <summary className="inline-block min-h-8 text-iris">Done means…</summary>
          <p>{i.description}</p>
        </details>
      )}
      {children}
    </li>
  );
}

// ---------- Pay periods ----------

/** "In 5 days" until payday */
export function paydayText(period: Period, now: number) {
  const today = localDate(now);
  if (period.payday <= today) return "Payday is today or overdue";
  if (period.payday === addDays(today, 1)) return "Payday is tomorrow";
  const days = Math.round((Date.parse(period.payday) - Date.parse(today)) / 86_400_000);
  return `Payday is ${dayLabel(period.payday)}, in ${days} days`;
}

export function Breakdown({ period, title }: { period: Period; title: string }) {
  const { data } = useStore();
  const s = summarize(data, period);
  return (
    <div>
      <h2 className="text-4xl">{title} <span className="num">{dollars(s.payout)}</span></h2>
      <div className="mt-4"><PunchCard gross={period.gross_cents} savings={period.savings_cents} deducted={s.deducted} practice={s.practice} /></div>
      <dl className="mt-4">
        <Line label={`Allowance for ${range(period.start_date, period.end_date)}`} value={dollars(period.gross_cents)} />
        <Line label={<Key color="bg-iris">Into savings, never docked</Key>} value={dollars(-period.savings_cents)} tone="text-iris" />
        <Line label={s.practice > 0 && !s.deducted ? "Deductions" : <Key color="border-2 border-dashed border-muted">Deductions</Key>}
          value={s.deducted ? dollars(-s.deducted) : "$0.00"} tone={s.deducted ? "text-brick" : ""} />
        {s.credits > 0 && <Line label="Credit from an earlier period" value={`+${dollars(s.credits)}`} tone="text-leaf" />}
        <Line strong label={<Key color="bg-leaf">{period.status === "paid" ? "Paid out" : "Payout"}</Key>} value={dollars(s.payout)} />
      </dl>
      {s.practice > 0 && (
        <p className="mt-2 rounded-lg bg-sun px-4 py-3 text-[#1b2150]">
          <strong>Practice: would have cost {dollars(s.practice)}.</strong> Nothing is taken out during practice.
        </p>
      )}
    </div>
  );
}
const Key = ({ color, children }: { color: string; children: ReactNode }) => (
  <span className="inline-flex items-center gap-2"><span aria-hidden className={`size-3.5 shrink-0 rounded-[3px] ${color}`} />{children}</span>
);

export function CapMeter({ period }: { period: Period }) {
  const { data } = useStore();
  const s = summarize(data, period);
  const flags = data.privilege_flags.filter((f) => f.pay_period_id === period.id);
  return (
    <div>
      <p><strong className="num">{dollars(s.deducted)}</strong> of the {dollars(s.limit)} most you can lose this period</p>
      <div role="img" aria-label={`${dollars(s.deducted)} of ${dollars(s.limit)} used`} className="mt-2 h-3 overflow-hidden rounded-full bg-line">
        <div className="h-full bg-brick" style={{ width: `${s.limit ? Math.min(100, (s.deducted / s.limit) * 100) : 0}%` }} />
      </div>
      {flags.length > 0 && (
        <ul className="mt-3 space-y-2">
          {flags.map((f) => (
            <li key={f.id} className="rounded-lg bg-card px-4 py-3">
              <strong>Past the cap by {dollars(f.over_cap_cents)}.</strong> That money wasn't taken.{" "}
              {f.resolved_at ? `Decision: ${f.note}` : "Your parents will decide about a privilege instead."}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- Deductions ----------

export function DeductionRow({ d, children }: { d: Deduction; children?: ReactNode }) {
  const { data, now } = useStore();
  const net = netCharge(data, d);
  const over = d.status === "applied" && !d.made_up_at ? d.amount_cents - d.applied_cents : 0;
  const off = d.status !== "applied";
  return (
    <li className="py-3.5">
      <div className="flex items-start justify-between gap-4">
        <p className="font-semibold">{d.note}</p>
        <p className={`num shrink-0 font-semibold ${off ? "text-muted line-through" : d.is_practice ? "" : "text-brick"}`}>
          {dollars(off ? d.applied_cents : net)}
        </p>
      </div>
      <p className="text-muted first-letter:uppercase">{when(d.created_at, now)}, {d.created_by ? `logged by ${nameOf(data, d.created_by)}` : "added automatically"}</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {d.is_practice && <Tag tone="sun">Practice, not charged</Tag>}
        {d.made_up_at && <Tag tone="leaf">Made up, cut in half</Tag>}
        {d.status === "waived" && <Tag tone="leaf">Waived by {nameOf(data, d.waived_by)}</Tag>}
        {d.status === "replaced" && <Tag>Replaced by a later deduction</Tag>}
        {d.disputed_at && !d.dispute_resolved_at && <Tag tone="brick">Disputed</Tag>}
        {over > 0 && !d.is_practice && <Tag>{dollars(over)} past the cap, not charged</Tag>}
      </div>
      {d.dispute_note && <p className="mt-2"><strong>{KID}:</strong> {d.dispute_note}</p>}
      {d.dispute_reply && d.dispute_reply !== d.waive_note && <p className="mt-1"><strong>{nameOf(data, d.dispute_resolved_by)}:</strong> {d.dispute_reply}</p>}
      {d.waive_note && <p className="mt-1"><strong>Waived:</strong> {d.waive_note}</p>}
      {children}
    </li>
  );
}

// ---------- Savings and paydays ----------

const SAVINGS_NAMES: Record<SavingsTx["type"], string> = { auto_deposit: "From allowance", manual_deposit: "Added", withdrawal: "Taken out" };

export function SavingsView({ actions }: { actions: (available: number) => ReactNode }) {
  const { data, now } = useStore();
  const { balance, pending, available } = savingsBalance(data.savings_transactions);
  return (
    <>
      <h1 className="mt-3 text-4xl">Savings <span className="num text-iris">{dollars(balance)}</span></h1>
      {pending > 0 && <p className="mt-1 text-muted">{dollars(pending)} has been requested, leaving {dollars(available)}.</p>}
      <div className="mt-4">{actions(available)}</div>
      <h2 className="mt-7 mb-2 text-xl">History</h2>
      {data.savings_transactions.length === 0 ? <Empty>The first deposit arrives on payday.</Empty> : (
        <List>
          {data.savings_transactions.map((t) => {
            const out = t.type === "withdrawal";
            const counts = t.status === "approved";
            return (
              <li key={t.id} className="py-3">
                <div className="flex justify-between gap-4">
                  <p className="font-semibold">{t.note || SAVINGS_NAMES[t.type]}</p>
                  <p className={`num shrink-0 font-semibold ${!counts ? "text-muted" : out ? "" : "text-iris"}`}>{out ? dollars(-t.amount_cents) : `+${dollars(t.amount_cents)}`}</p>
                </div>
                <p className="text-muted first-letter:uppercase">
                  {when(t.created_at, now)}{t.note && counts ? `, ${SAVINGS_NAMES[t.type].toLowerCase()}` : ""}
                  {t.status === "pending" && ", waiting for a parent"}
                  {t.status === "denied" && `, denied by ${nameOf(data, t.decided_by)}`}
                </p>
                {t.decision_note && <p>{t.decision_note}</p>}
              </li>
            );
          })}
        </List>
      )}
    </>
  );
}

export function PaydayHistory() {
  const { data } = useStore();
  const paid = data.pay_periods.filter((p) => p.status === "paid");
  if (!paid.length) return <Empty>Past paydays show up here.</Empty>;
  return (
    <List>
      {paid.map((p) => (
        <li key={p.id} className="py-3">
          <div className="flex justify-between gap-4">
            <p className="font-semibold">{range(p.start_date, p.end_date)}</p>
            <p className="num shrink-0 font-semibold text-leaf">{dollars(p.payout_cents ?? 0)}</p>
          </div>
          <p className="text-muted first-letter:uppercase">
            Paid {dayLabel(localDate(p.paid_at!))} by {nameOf(data, p.paid_by)}, {p.payout_method}. {dollars(p.savings_cents)} to savings
            {p.deducted_cents ? `, ${dollars(p.deducted_cents)} in deductions` : ""}.
          </p>
          {p.payout_note && <p>{p.payout_note}</p>}
        </li>
      ))}
    </List>
  );
}
