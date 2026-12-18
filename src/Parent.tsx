// The parents' view.
import { canRemind, dollars, parentDidItCents } from "@engine/rules.ts";
import { localDate } from "@engine/time.ts";
import { BellRing, CalendarCheck, Inbox, ListChecks, Minus, PiggyBank, Plus, Settings } from "lucide-react";
import { useState } from "react";
import type { Deduction, Flag, Instance, Period, SavingsTx } from "../supabase/functions/_shared/server/types.ts";
import { KID } from "./family.ts";
import { asNeededLabel, choreLine, currentPeriod, dayLabel, dayLong, duePeriods, range, summarize, when } from "./lib.ts";
import { More } from "./ParentMore.tsx";
import { Breakdown, ChoreRow, DeductionRow, Frame, NotStarted, PaydayHistory, paydayText, SavingsView } from "./shared.tsx";
import { useStore } from "./store.tsx";
import { ActButton, ActSheet, Button, Choices, Empty, Field, List, MoneyField, NoteSheet, Photo, Section, Tag } from "./ui.tsx";

export function ParentApp() {
  const { data, now } = useStore();
  const q = queue(data);
  const waiting = q.chores.length + q.disputes.length + q.withdrawals.length + q.flags.length;
  return (
    <Frame tabs={[
      { id: "review", label: "Review", icon: <Inbox />, badge: waiting, view: <Review /> },
      { id: "today", label: "Today", icon: <ListChecks />, view: <TodayBoard /> },
      { id: "payday", label: "Payday", icon: <CalendarCheck />, badge: duePeriods(data, now).length, view: <Payday /> },
      { id: "savings", label: "Savings", icon: <PiggyBank />, view: <Savings /> },
      { id: "more", label: "More", icon: <Settings />, view: <More /> },
    ]} />
  );
}

const queue = (data: ReturnType<typeof useStore>["data"]) => ({
  chores: data.chore_instances.filter((i) => i.status === "submitted" || i.status === "makeup_submitted")
    .sort((a, b) => a.submitted_at!.localeCompare(b.submitted_at!)),
  disputes: data.deductions.filter((d) => d.disputed_at && !d.dispute_resolved_at),
  withdrawals: data.savings_transactions.filter((t) => t.status === "pending"),
  flags: data.privilege_flags.filter((f) => !f.resolved_at),
});

type Open =
  | { kind: "redo" | "did" | "excuse"; i: Instance }
  | { kind: "waive" | "keep"; d: Deduction }
  | { kind: "deny"; t: SavingsTx }
  | { kind: "flag"; f: Flag }
  | { kind: "deduct" };

/** Every sheet a parent can open from a list. */
function Sheets({ open, close }: { open: Open | null; close: () => void }) {
  const { now } = useStore();
  switch (open?.kind) {
    case "redo":
      return open.i.status === "makeup_submitted" ? (
        <NoteSheet title={open.i.name} action="redo" input={{ id: open.i.id }} submit="Don't accept the make-up" done={`Sent back to ${KID}.`}
          label="What still needs fixing?" hint="The full deduction stays. They can try again until the make-up time runs out." onClose={close} />
      ) : (
        <NoteSheet title={open.i.name} action="redo" input={{ id: open.i.id }} submit="Ask for a redo" done={`Sent back to ${KID}.`}
          label="What needs fixing?" hint={`They get ${open.i.redo_hours} hours. If it isn't fixed, it costs half the normal deduction.`} onClose={close} />
      );
    case "excuse":
      return <NoteSheet title={`Excuse: ${open.i.name}`} action="excuse" input={{ id: open.i.id }} submit="Excuse this chore" done="Excused."
        label="Why?" hint="For example: sick, away, school event. Any deduction for it is waived." onClose={close} />;
    case "did": {
      const cost = parentDidItCents(open.i, now);
      return (
        <ActSheet title={`You did it: ${open.i.name}`} action="parent_did_it" input={() => ({ id: open.i.id })} done="Logged."
          submit={cost ? `Log it and deduct ${dollars(cost)}` : "Log it, no deduction"} look={cost ? "danger" : "main"} onClose={close}>
          <p>{cost
            ? `This chore is late, so it costs double: ${dollars(cost)}. That replaces any deduction it already had.`
            : open.i.type === "daily" && !open.i.reminded_at
              ? `No reminder was logged, so this doesn't cost ${KID} anything.`
              : `It isn't late yet, so this doesn't cost ${KID} anything.`}</p>
        </ActSheet>
      );
    }
    case "waive":
      return <NoteSheet title="Waive this deduction" action="waive" input={{ id: open.d.id }} submit="Waive it" done="Waived."
        label="Why?" hint="It stays in the history, marked as waived." onClose={close}><p className="rounded-lg bg-card px-4 py-3">{open.d.note}</p></NoteSheet>;
    case "keep":
      return <NoteSheet title="Keep this deduction" action="keep_deduction" input={{ id: open.d.id }} submit="Keep it" done="Answer sent."
        label="What's your answer?" hint={`${KID} sees this.`} onClose={close}><p className="rounded-lg bg-card px-4 py-3">{open.d.note}</p></NoteSheet>;
    case "deny":
      return <NoteSheet title={`Deny ${dollars(open.t.amount_cents)}`} action="decide_withdrawal" input={{ id: open.t.id, approve: false }} submit="Deny request" done="Denied."
        label="Why not?" hint={`${KID} sees this.`} onClose={close} />;
    case "flag":
      return <NoteSheet title="Privilege decision" action="resolve_flag" input={{ id: open.f.id }} submit="Save decision" done="Saved."
        label="What did you decide?" hint={`For example: no car this weekend. ${KID} sees this.`} onClose={close} />;
    case "deduct": return <DeductSheet close={close} />;
    default: return null;
  }
}

function DeductSheet({ close }: { close: () => void }) {
  const { data } = useStore();
  const attitude = data.settings[0].attitude_cents;
  const [reason, setReason] = useState<"attitude" | "other">("attitude");
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState("");
  return (
    <ActSheet title="Add a deduction" action="add_deduction" look="danger" onClose={close} done="Deduction added."
      submit={reason === "attitude" ? `Deduct ${dollars(attitude)}` : amount ? `Deduct ${dollars(amount)}` : "Deduct"}
      input={() => (reason === "other" && !amount ? "Enter an amount, like 2.00." : { reason, amount_cents: amount, note })}>
      <p className="text-muted">Missed chores are deducted automatically. Use this for everything else.</p>
      <Choices label="Reason" value={reason} onChange={setReason} options={[["attitude", "Attitude, arguing or refusing"], ["other", "Something else"]]} />
      {reason === "other" && <MoneyField label="Amount" cents={amount} onChange={setAmount} />}
      <Field label="What happened?" hint={`${KID} sees this right away.`}>
        <textarea className="field" rows={3} required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </ActSheet>
  );
}

// ---------- Review ----------

function Review() {
  const { data, now } = useStore();
  const [open, setOpen] = useState<Open | null>(null);
  const q = queue(data);
  const nothing = !q.chores.length && !q.disputes.length && !q.withdrawals.length && !q.flags.length;
  return (
    <>
      <h1 className="mt-3 text-4xl">Review</h1>
      {nothing && <div className="mt-5">{currentPeriod(data, now) ? <Empty>Nothing to review. Finished chores show up here as soon as {KID} sends them.</Empty> : <NotStarted />}</div>}
      {q.chores.length > 0 && (
        <Section title="Chores to check">
          <List>
            {q.chores.map((i) => (
              <ChoreRow key={i.id} i={i} details>
                {now - Date.parse(i.submitted_at!) > 86_400_000 && <Tag tone="brick">Waiting more than a day</Tag>}
                {i.child_note && <p className="mt-1"><strong>{KID}:</strong> {i.child_note}</p>}
                {i.photo_path && <div className="mt-2"><Photo path={i.photo_path} alt={`${KID}'s photo of: ${i.name}`} /></div>}
                <div className="mt-3 grid grid-cols-[1.4fr_1fr_1fr] gap-2">
                  <ActButton look="main" action="verify" input={{ id: i.id }} done="Approved.">Approve</ActButton>
                  <Button onClick={() => setOpen({ kind: "redo", i })}>Redo</Button>
                  <Button onClick={() => setOpen({ kind: "did", i })}>I did it</Button>
                </div>
              </ChoreRow>
            ))}
          </List>
        </Section>
      )}
      {q.disputes.length > 0 && (
        <Section title="Disputes">
          <List>
            {q.disputes.map((d) => <DeductionRow key={d.id} d={d}><DisputeButtons d={d} setOpen={setOpen} /></DeductionRow>)}
          </List>
        </Section>
      )}
      {q.withdrawals.length > 0 && (
        <Section title="Savings requests">
          <List>
            {q.withdrawals.map((t) => (
              <li key={t.id} className="py-3.5">
                <p className="text-lg font-semibold">{dollars(t.amount_cents)}: {t.note}</p>
                <p className="text-muted">Asked {when(t.created_at, now)}</p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <ActButton look="save" action="decide_withdrawal" input={{ id: t.id, approve: true }} done="Approved. Remember to hand over the money.">Approve</ActButton>
                  <Button onClick={() => setOpen({ kind: "deny", t })}>Deny</Button>
                </div>
              </li>
            ))}
          </List>
        </Section>
      )}
      {q.flags.length > 0 && (
        <Section title="Past the cap">
          <List>
            {q.flags.map((f) => (
              <li key={f.id} className="py-3.5">
                <p className="font-semibold">{data.deductions.find((d) => d.id === f.deduction_id)?.note}</p>
                <p>{dollars(f.over_cap_cents)} wasn't charged because of the cap. Take away a privilege instead, or let it go.</p>
                <Button className="mt-3 w-full" onClick={() => setOpen({ kind: "flag", f })}>Record your decision</Button>
              </li>
            ))}
          </List>
        </Section>
      )}
      <Sheets open={open} close={() => setOpen(null)} />
    </>
  );
}

const DisputeButtons = ({ d, setOpen }: { d: Deduction; setOpen: (o: Open) => void }) => (
  <div className="mt-3 grid grid-cols-2 gap-2">
    <Button onClick={() => setOpen({ kind: "waive", d })}>Waive it</Button>
    <Button onClick={() => setOpen({ kind: "keep", d })}>Keep it</Button>
  </div>
);

// ---------- Today ----------

function TodayBoard() {
  const { data, now } = useStore();
  const [open, setOpen] = useState<Open | null>(null);
  const today = localDate(now);
  const started = !!currentPeriod(data, now);
  const unfinished = (i: Instance) => ["scheduled", "redo_requested", "submitted", "makeup_submitted"].includes(i.status) ||
    (i.status === "missed" && !!i.makeup_deadline && now <= Date.parse(i.makeup_deadline));
  const all = data.chore_instances;
  const todays = all.filter((i) => localDate(i.due_at) === today);
  const carried = all.filter((i) => localDate(i.due_at) < today && unfinished(i));
  const later = all.filter((i) => localDate(i.due_at) > today);
  const asNeeded = data.chores.filter((c) => c.schedule_kind === "on_demand" && c.active);

  const row = (i: Instance) => (
    <ChoreRow key={i.id} i={i}>
      {unfinished(i) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canRemind(i, now) && (
            <ActButton action="remind" input={{ id: i.id }} done={`Reminder logged. ${KID} has been told.`}><BellRing size={20} /> Reminded</ActButton>
          )}
          {i.status !== "missed" && <ActButton action="verify" input={{ id: i.id }} done="Approved.">{i.status === "scheduled" || i.status === "redo_requested" ? "They did it" : "Approve"}</ActButton>}
          <Button onClick={() => setOpen({ kind: "did", i })}>I did it</Button>
          <Button onClick={() => setOpen({ kind: "excuse", i })}>Excuse</Button>
        </div>
      )}
    </ChoreRow>
  );

  return (
    <>
      <h1 className="mt-3 text-4xl">{dayLong(today)}</h1>
      {!started ? <div className="mt-5"><NotStarted /></div> : (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            {asNeeded.map((c) => {
              const listed = all.some((i) => i.chore_id === c.id && (i.status === "scheduled" || i.status === "redo_requested"));
              const label = asNeededLabel(c);
              return (
                <ActButton key={c.id} look="save" className="flex-1" disabled={listed} action="start_on_demand" input={{ id: c.id }} done={`Added to ${KID}'s list.`}>
                  {listed ? `${label} (already listed)` : label}
                </ActButton>
              );
            })}
            <Button className="flex-1" onClick={() => setOpen({ kind: "deduct" })}>Add deduction</Button>
          </div>
          <Section title="Due today">{todays.length ? <List>{todays.map(row)}</List> : <Empty>Nothing is due today.</Empty>}</Section>
          {carried.length > 0 && <Section title="Still open from earlier"><List>{carried.map(row)}</List></Section>}
          {later.length > 0 && <Section title="Later this week"><List>{later.map(row)}</List></Section>}
        </>
      )}
      <Sheets open={open} close={() => setOpen(null)} />
    </>
  );
}

// ---------- Payday ----------

function Payday() {
  const { data, now } = useStore();
  const [open, setOpen] = useState<Open | null>(null);
  const [paying, setPaying] = useState(false);
  const due = duePeriods(data, now);
  const period = due[0] ?? currentPeriod(data, now);
  if (!period) return <><h1 className="mt-3 mb-5 text-4xl">Payday</h1><NotStarted /></>;
  const ready = due.length > 0;
  const s = summarize(data, period);
  const chores = data.chore_instances.filter((i) => i.pay_period_id === period.id);
  const count = (...st: Instance["status"][]) => chores.filter((i) => st.includes(i.status)).length;
  const unreviewed = count("submitted", "makeup_submitted");
  const missed = chores.filter((i) => i.status === "missed" || i.status === "parent_did_it");
  return (
    <>
      <p className="mt-3 text-muted">{ready ? `${range(period.start_date, period.end_date)}. Payday ${period.payday === localDate(now) ? "is today" : `was ${dayLabel(period.payday)}`}.` : `${paydayText(period, now)}.`}</p>
      <div className="mt-1"><Breakdown period={period} title={ready ? `Pay ${KID}` : "So far:"} /></div>
      {ready && (
        <div className="mt-4">
          {unreviewed > 0 && <p className="mb-2 font-semibold text-brick">{unreviewed === 1 ? "1 chore is" : `${unreviewed} chores are`} waiting in Review. Check {unreviewed === 1 ? "it" : "them"} first.</p>}
          <Button look="main" className="min-h-14 w-full text-lg" disabled={unreviewed > 0} onClick={() => setPaying(true)}>Mark as paid</Button>
        </div>
      )}
      <Section title="Chores">
        <p>{count("verified", "made_up")} done, {missed.length} not done, {count("excused")} excused{unreviewed ? `, ${unreviewed} to review` : ""}.</p>
        {missed.length > 0 && (
          <details className="mt-1">
            <summary className="inline-flex min-h-10 items-center text-iris">See what wasn't done</summary>
            <List>
              {missed.map((i) => (
                <li key={i.id} className="py-2.5"><strong>{i.name}</strong>, {dayLabel(localDate(i.due_at))}<br /><span className="text-muted">{choreLine(data, i, now, false).text}</span></li>
              ))}
            </List>
          </details>
        )}
      </Section>
      <Section title="Deductions">
        {s.deductions.length === 0 ? <Empty>No deductions this period.</Empty> : (
          <List>
            {s.deductions.map((d) => (
              <DeductionRow key={d.id} d={d}>
                {d.status === "applied" && (d.disputed_at && !d.dispute_resolved_at
                  ? <DisputeButtons d={d} setOpen={setOpen} />
                  : <Button look="text" className="px-0!" onClick={() => setOpen({ kind: "waive", d })}>Waive</Button>)}
              </DeductionRow>
            ))}
          </List>
        )}
      </Section>
      <Section title="Past paydays"><PaydayHistory /></Section>
      {paying && <PaySheet period={period} cents={s.payout} close={() => setPaying(false)} />}
      <Sheets open={open} close={() => setOpen(null)} />
    </>
  );
}

function PaySheet({ period, cents, close }: { period: Period; cents: number; close: () => void }) {
  const [method, setMethod] = useState<"cash" | "transfer" | "other">("cash");
  const [note, setNote] = useState("");
  return (
    <ActSheet title={`Pay ${dollars(cents)}`} action="mark_paid" submit={`Mark ${dollars(cents)} as paid`} done="Paid. This period is locked." onClose={close}
      input={() => ({ id: period.id, method, note, expected_cents: cents })}>
      <p>The app doesn't move money. Hand over {dollars(cents)} and set aside {dollars(period.savings_cents)} for savings, then mark it here. This locks {range(period.start_date, period.end_date)}.</p>
      <Choices label="How did you pay?" value={method} onChange={setMethod} options={[["cash", "Cash"], ["transfer", "Transfer"], ["other", "Other"]]} />
      <Field label="Note (optional)"><input className="field" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </ActSheet>
  );
}

// ---------- Savings ----------

function Savings() {
  const [changing, setChanging] = useState<"manual_deposit" | "withdrawal" | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const start = (type: typeof changing) => { setAmount(null); setNote(""); setChanging(type); };
  const adding = changing === "manual_deposit";
  return (
    <SavingsView actions={() => (
      <div className="grid grid-cols-2 gap-2">
        <Button look="save" onClick={() => start("manual_deposit")}><Plus size={20} /> Add money</Button>
        <Button onClick={() => start("withdrawal")}><Minus size={20} /> Take out</Button>
        {changing && (
          <ActSheet title={adding ? "Add to savings" : "Take out of savings"} action="change_savings" look="save" onClose={() => setChanging(null)}
            submit={adding ? "Add money" : "Take out"} done={adding ? "Added." : "Taken out."}
            input={() => (amount ? { type: changing, amount_cents: amount, note } : "Enter an amount, like 20.00.")}>
            <MoneyField label="Amount" cents={amount} onChange={setAmount} />
            <Field label="What's it for?"><input className="field" required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={adding ? "Birthday money" : ""} /></Field>
          </ActSheet>
        )}
      </div>
    )} />
  );
}
