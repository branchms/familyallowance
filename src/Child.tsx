// The child's view.
import { canSubmit, dollars } from "@engine/rules.ts";
import { localDate, periodFor } from "@engine/time.ts";
import { BookOpen, Camera, History, ListChecks, PiggyBank, Plus, Wallet } from "lucide-react";
import { useState } from "react";
import type { Deduction, Instance } from "../supabase/functions/_shared/server/types.ts";
import { backend } from "./backend.ts";
import { ComingSoon, FullPayday, Guide } from "./Guide.tsx";
import { asNeededLabel, currentPeriod, dayLabel, dayLong, duePeriods, summarize } from "./lib.ts";
import { Breakdown, CapMeter, ChoreRow, DeductionRow, Frame, NotStarted, PaydayHistory, paydayText, SavingsView } from "./shared.tsx";
import { inPhoneApp } from "./phone.ts";
import { PhotoButtons } from "./PhoneParts.tsx";
import { useStore } from "./store.tsx";
import { ActButton, ActSheet, Button, Choices, Empty, Field, List, MoneyField, NoteSheet, Photo, PunchCard, Section, shrinkPhoto } from "./ui.tsx";

export function ChildApp() {
  const { data, now } = useStore();
  const started = localDate(now) >= data.settings[0].start_date;
  return (
    <Frame tabs={[
      { id: "today", label: "Today", icon: <ListChecks />, view: <Today /> },
      { id: "pay", label: "Pay", icon: <Wallet />, view: <Pay /> },
      { id: "history", label: "History", icon: <History />, view: <HistoryView /> },
      { id: "savings", label: "Savings", icon: <PiggyBank />, view: <Savings /> },
      // Until the first day, the guide is the Today screen.
      ...(started ? [{ id: "guide", label: "Guide", icon: <BookOpen />, view: <><h1 className="mt-3 text-4xl">How it works</h1><Guide /></> }] : []),
    ]} />
  );
}

// ---------- Today ----------

function Today() {
  const { data, now } = useStore();
  const [sending, setSending] = useState<Instance | null>(null);
  const today = localDate(now);
  const all = data.chore_instances;
  const toDo = all.filter((i) => canSubmit(i, now));
  const isNow = (i: Instance) => i.status !== "scheduled" || localDate(i.due_at) <= today;
  const nowList = toDo.filter(isNow);
  const later = toDo.filter((i) => !isNow(i));
  const waiting = all.filter((i) => i.status === "submitted" || i.status === "makeup_submitted");
  const finished = all.filter((i) => !toDo.includes(i) && !waiting.includes(i) &&
    (localDate(i.due_at) === today || (i.verified_at && localDate(i.verified_at) === today)));
  const period = currentPeriod(data, now);
  const asNeeded = data.chores.filter((c) => c.schedule_kind === "on_demand" && c.active &&
    !all.some((i) => i.chore_id === c.id && (i.status === "scheduled" || i.status === "redo_requested")));

  const row = (i: Instance, main = true) => (
    <ChoreRow key={i.id} i={i} details>
      <div className="mt-3 flex gap-2">
        <ActButton look={main ? "main" : "quiet"} className={`flex-1 ${main ? "min-h-14 text-lg" : ""}`} action="submit" input={{ id: i.id }} done="Sent to your parents to check.">
          {i.status === "missed" ? "Made it up" : i.status === "redo_requested" ? "Fixed it" : "Done"}
        </ActButton>
        <Button className="w-14 px-0!" aria-label={`Add a photo or note: ${i.name}`} onClick={() => setSending(i)}><Camera /></Button>
      </div>
    </ChoreRow>
  );

  if (today < data.settings[0].start_date) return <ComingSoon today={today} />;
  return (
    <>
      <h1 className="mt-3 text-4xl">{dayLong(today)}</h1>
      {period ? <PayStrip /> : <div className="mt-5"><NotStarted /></div>}
      {period && (
        <Section title="To do today">
          {nowList.length ? <List>{nowList.map((i) => row(i))}</List>
            : <Empty>{waiting.length ? "All sent. Your parents still need to check some." : "You're done for today."}</Empty>}
          {asNeeded.map((c) => (
            <ActButton key={c.id} className="mt-3 w-full" action="start_on_demand" input={{ id: c.id }} done="Added to your list.">
              <Plus size={20} /> {asNeededLabel(c)}
            </ActButton>
          ))}
        </Section>
      )}
      {waiting.length > 0 && (
        <Section title="Waiting for a parent">
          <List>{waiting.map((i) => <ChoreRow key={i.id} i={i} />)}</List>
        </Section>
      )}
      {later.length > 0 && <Section title="Coming up"><List>{later.map((i) => row(i, false))}</List></Section>}
      {finished.length > 0 && (
        <Section title="Finished today"><List>{finished.map((i) => <ChoreRow key={i.id} i={i} />)}</List></Section>
      )}
      {sending && <SendSheet i={sending} onClose={() => setSending(null)} />}
    </>
  );
}

function PayStrip() {
  const { data, now } = useStore();
  const period = currentPeriod(data, now)!;
  const s = summarize(data, period);
  return (
    <div className="mt-4 grid grid-cols-[1fr_1.15fr] items-center gap-5">
      <div>
        <p className="num font-display text-4xl font-bold text-leaf">{dollars(s.payout)}</p>
        <p>on track for payday</p>
        <p className="mt-1 text-muted">{paydayText(period, now)}</p>
        {s.practice > 0 && !s.deducted && <p className="mt-1 font-semibold">Practice: would have cost {dollars(s.practice)}</p>}
      </div>
      <PunchCard gross={period.gross_cents} savings={period.savings_cents} deducted={s.deducted} practice={s.practice} />
    </div>
  );
}

function SendSheet({ i, onClose }: { i: Instance; onClose: () => void }) {
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [note, setNote] = useState("");
  return (
    <ActSheet title={i.name} action="submit" submit="Done" done="Sent to your parents to check." onClose={onClose}
      input={async () => ({ id: i.id, note, photo_path: photo ? await backend!.uploadPhoto(await shrinkPhoto(photo)) : null })}>
      {inPhoneApp ? <PhotoButtons photo={photo} onChange={setPhoto} /> : <Field label="Photo (optional)">
        <input className="field file:mr-3 file:rounded file:border-0 file:bg-line file:px-3 file:py-1 file:font-semibold file:text-ink" type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
      </Field>}
      <Field label="Note (optional)">
        <textarea className="field" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {i.photo_path && <Photo path={i.photo_path} alt="The photo you sent before" />}
    </ActSheet>
  );
}

// ---------- Pay ----------

function Pay() {
  const { data, now } = useStore();
  const period = currentPeriod(data, now);
  const waiting = duePeriods(data, now);
  if (!period) {
    return (
      <>
        <h1 className="mt-3 text-4xl">First payday: {dayLabel(periodFor(data.settings[0].start_date).payday)}</h1>
        <p className="mt-3 mb-5">This is what a full half-month pays.</p>
        <FullPayday />
      </>
    );
  }
  return (
    <div className="mt-3">
      {waiting.map((p) => (
        <p key={p.id} className="mb-5 rounded-lg bg-sun px-4 py-3 text-[#1b2150]">
          <strong>{dollars(summarize(data, p).payout)} is ready to be paid</strong> for the period that just ended. A parent needs to run payday.
        </p>
      ))}
      <Breakdown period={period} title="You're on track for" />
      <p className="mt-3 text-muted">{paydayText(period, now)}.</p>
      <Section title="Deduction cap"><CapMeter period={period} /></Section>
      <Section title="Past paydays"><PaydayHistory /></Section>
    </div>
  );
}

// ---------- Deductions and history ----------

function HistoryView() {
  const { data } = useStore();
  const [show, setShow] = useState<"deductions" | "chores">("deductions");
  const [disputing, setDisputing] = useState<Deduction | null>(null);
  const done = data.chore_instances.filter((i) => !["scheduled", "submitted", "redo_requested", "makeup_submitted"].includes(i.status)).reverse();
  return (
    <>
      <h1 className="mt-3 mb-4 text-4xl">History</h1>
      <Choices label="Show" value={show} onChange={setShow} options={[["deductions", "Deductions"], ["chores", "Chores"]]} />
      <div className="mt-5">
        {show === "deductions" && (data.deductions.length === 0 ? <Empty>No deductions. If there ever is one, the reason shows up here.</Empty> : (
          <List>
            {data.deductions.map((d) => (
              <DeductionRow key={d.id} d={d}>
                {d.status === "applied" && !d.disputed_at && <Button look="text" className="px-0!" onClick={() => setDisputing(d)}>Dispute this</Button>}
              </DeductionRow>
            ))}
          </List>
        ))}
        {show === "chores" && (done.length === 0 ? <Empty>Finished chores show up here.</Empty>
          : <List>{done.map((i) => <ChoreRow key={i.id} i={i} />)}</List>)}
      </div>
      {disputing && (
        <NoteSheet title="Dispute this deduction" action="dispute" input={{ id: disputing.id }} submit="Send dispute" done="Dispute sent to your parents."
          label="Why do you think it's wrong?" hint="It still counts until a parent decides. You'll talk it over at payday if not before." onClose={() => setDisputing(null)}>
          <p className="rounded-lg bg-card px-4 py-3">{disputing.note}</p>
        </NoteSheet>
      )}
    </>
  );
}

// ---------- Savings ----------

function Savings() {
  const [asking, setAsking] = useState(false);
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState("");
  return (
    <SavingsView actions={(available) => (
      <>
        <Button look="save" disabled={available <= 0} className="w-full" onClick={() => { setAmount(null); setNote(""); setAsking(true); }}>Request a withdrawal</Button>
        {asking && (
          <ActSheet title="Request a withdrawal" action="request_withdrawal" submit="Send request" look="save" done="Request sent to your parents."
            input={() => (amount ? { amount_cents: amount, note } : "Enter an amount, like 12.50.")} onClose={() => setAsking(false)}>
            <MoneyField label="How much?" hint={`You have ${dollars(available)} available.`} cents={amount} onChange={setAmount} />
            <Field label="What's it for?"><input className="field" required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          </ActSheet>
        )}
      </>
    )} />
  );
}
