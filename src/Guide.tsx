// The child's chore list and how everything works, written from the real chores and settings,
// so it stays right when a parent changes something.
import { deductionLimit, dollars, half, periodMoney } from "@engine/rules.ts";
import { periodFor } from "@engine/time.ts";
import type { ReactNode } from "react";
import type { Chore } from "../supabase/functions/_shared/server/types.ts";
import { asNeededLabel, dayLabel, dayLong, schedule } from "./lib.ts";
import { useStore } from "./store.tsx";
import { Line, List, PunchCard, Section } from "./ui.tsx";

/** "$2" for whole dollars, "$2.50" otherwise. */
const short = (cents: number) => dollars(cents).replace(/\.00$/, "");
const hours = (n: number) => (n % 24 === 0 ? (n === 24 ? "24 hours" : `${n / 24} days`) : `${n} hour${n === 1 ? "" : "s"}`);
const minutes = (n: number) => (n % 60 === 0 && n > 0 ? hours(n / 60) : `${n} minutes`);
const either = (names: string[]) => (names.length < 2 ? names[0] ?? "a parent" : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`);

const GROUPS: [string, (c: Chore) => boolean][] = [
  ["Every day", (c) => c.type === "daily" && c.schedule_kind === "weekdays" && c.days_of_week.length === 7],
  ["On certain days", (c) => c.type === "daily" && c.schedule_kind === "weekdays" && c.days_of_week.length < 7],
  ["When it's needed", (c) => c.schedule_kind === "on_demand"],
  ["Once a week", (c) => c.type === "weekly"],
];

/** One full half-month with nothing missed. */
export function FullPayday() {
  const { data } = useStore();
  const s = data.settings[0];
  const { gross_cents, savings_cents } = periodMoney(s.start_date, s.monthly_amount_cents, s.savings_pct);
  return (
    <div>
      <PunchCard gross={gross_cents} savings={savings_cents} deducted={0} practice={0} />
      <dl className="mt-3">
        <Line label="Allowance for half a month" value={dollars(gross_cents)} />
        {savings_cents > 0 && <Line label="Goes into your savings" value={dollars(savings_cents)} tone="text-iris" />}
        <Line strong label="Paid to you" value={dollars(gross_cents - savings_cents)} tone="text-leaf" />
      </dl>
    </div>
  );
}

const Rules = ({ children }: { children: ReactNode }) => <div className="space-y-3">{children}</div>;

export function Guide() {
  const { data } = useStore();
  const s = data.settings[0];
  const chores = data.chores.filter((c) => c.active);
  const daily = chores.find((c) => c.type === "daily" && c.base_deduction_cents > 0);
  const weekly = chores.some((c) => c.type === "weekly");
  const asNeeded = chores.find((c) => c.schedule_kind === "on_demand");
  const parents = either(data.profiles.filter((p) => p.role === "parent" && p.active).map((p) => p.display_name));
  const limit = deductionLimit({ ...periodMoney(s.start_date, s.monthly_amount_cents, s.savings_pct), cap_cents: s.cap_cents_per_period });
  return (
    <>
      <Section title="Your chores">
        <p className="mb-4">The amount is what it costs if it doesn't get done. Tap "Done means…" to see what counts as finished.</p>
        <div className="space-y-5">
          {GROUPS.map(([title, belongs]) => {
            const list = chores.filter(belongs);
            return list.length > 0 && (
              <div key={title}>
                <h3 className="mb-2 text-lg">{title}</h3>
                <List>
                  {list.map((c) => (
                    <li key={c.id} className="py-3.5">
                      <div className="flex items-start justify-between gap-4">
                        <h4 className="text-lg leading-snug font-semibold">{c.name}</h4>
                        <p className="num shrink-0 text-lg font-semibold">{short(c.base_deduction_cents)}</p>
                      </div>
                      <p className="text-muted">{schedule(c)}</p>
                      {c.description && (
                        <details className="mt-1">
                          <summary className="inline-block min-h-8 text-iris">Done means…</summary>
                          <p>{c.description}</p>
                        </details>
                      )}
                    </li>
                  ))}
                </List>
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="Your money">
        <p className="mb-4">
          You get {short(s.monthly_amount_cents)} a month, in two halves. Payday is the 15th and the 1st.
          {s.savings_pct > 0 && ` ${s.savings_pct}% goes into your savings, and nothing can be taken out of that part.`}
        </p>
        <FullPayday />
        <p className="mt-3 text-muted">Each square is a piece of your allowance. If a deduction happens, squares disappear from the end.</p>
      </Section>

      <Section title="Doing a chore">
        <ol className="list-decimal space-y-2 pl-6 marker:font-bold">
          <li>Do it, then tap <strong>Done</strong> on the Today screen. You can add a photo or a note with the camera button.</li>
          <li>{parents} checks it. The time you tapped Done is what counts, even if they check later.</li>
          <li>If something still needs fixing, you get {hours(s.redo_hours)} to fix it and tap <strong>Fixed it</strong>. Fixed in time, it costs nothing. If not, it costs half, and you can't make it up later.</li>
        </ol>
        {asNeeded && <p className="mt-3">For "{asNeeded.name}", anyone can tap <strong>{asNeededLabel(asNeeded)}</strong> to put it on your list.</p>}
      </Section>

      <Section title="If a chore doesn't get done">
        <Rules>
          <p>
            <strong>Daily chores only cost money after a reminder.</strong> You get one reminder. After it you have {minutes(s.daily_grace_minutes)}, or
            until the due time if that's later. If nobody reminded you, it costs nothing. Reminders show up on the Today screen and under the bell.
          </p>
          {weekly && <p><strong>Weekly chores cost money at their deadline.</strong> Nobody has to remind you, so keep an eye on "Coming up."</p>}
          {s.makeup_hours > 0 && (
            <p>
              <strong>You can get half back.</strong> Do the chore within {hours(s.makeup_hours)} of when it was due and tap <strong>Made it up</strong>.
              {daily && ` Once it's approved, a ${short(daily.base_deduction_cents)} deduction becomes ${short(half(daily.base_deduction_cents))}.`}
            </p>
          )}
          <p><strong>If a parent has to do it for you, it can cost double.</strong> That's only once it's late enough to cost money. If they step in before then, it's free.</p>
          <p><strong>Attitude, arguing or refusing costs {short(s.attitude_cents)}.</strong></p>
        </Rules>
      </Section>

      <Section title="What protects you">
        <Rules>
          <p><strong>There's a limit.</strong> You can't lose more than {short(limit)} in one half-month. Past that, your parents decide about a privilege instead of taking money.</p>
          <p><strong>You can disagree.</strong> Every deduction shows its reason under History. Tap <strong>Dispute this</strong> and say why. A parent will answer, and can take it off.</p>
          <p><strong>Trips and sick days don't count against you.</strong> A parent can excuse chores when you're away or ill.</p>
        </Rules>
      </Section>

      <Section title="Your savings">
        <p>Your savings grow every payday. To use some, open Savings, tap <strong>Request a withdrawal</strong> and say what it's for. A parent says yes or no.</p>
      </Section>

      {s.practice_start && s.practice_end && (
        <Section title="Practice first">
          <p className="rounded-lg bg-sun px-4 py-3 text-[#1b2150]">
            <strong>{dayLabel(s.practice_start)} to {dayLabel(s.practice_end)} is practice.</strong> Do your chores as normal. If you miss one, the app shows what
            it would have cost, but no money is taken out.
          </p>
        </Section>
      )}
    </>
  );
}

/** What the child sees until the first day. */
export function ComingSoon({ today }: { today: string }) {
  const { data, me } = useStore();
  const start = data.settings[0].start_date;
  const days = Math.round((Date.parse(start) - Date.parse(today)) / 86_400_000);
  return (
    <>
      <h1 className="mt-3 text-4xl">{days === 1 ? "It starts tomorrow" : `It starts in ${days} days`}</h1>
      <p className="mt-3 text-lg">
        Hi {me.display_name}. From {dayLong(start)}, your chores show up here each day, and you can see what you're earning.
        Your first payday is {dayLabel(periodFor(start).payday)}. Here's how it works.
      </p>
      <Guide />
    </>
  );
}
