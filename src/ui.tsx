// Reusable pieces: buttons, sheets, inputs, photos and the punch card.
import { X } from "lucide-react";
import { type ButtonHTMLAttributes, type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { backend } from "./backend.ts";
import { moneyText, parseMoney } from "./lib.ts";
import { useStore } from "./store.tsx";

// ---------- Buttons ----------

const LOOKS = {
  main: "bg-leaf text-on",
  save: "bg-iris text-on",
  danger: "bg-brick text-on",
  quiet: "border-2 border-line bg-card text-ink",
  text: "text-iris underline underline-offset-4",
};
export function Button({ look = "quiet", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOKS }) {
  return (
    <button type="button" {...rest}
      className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-lg px-4 font-semibold active:scale-[0.98] disabled:opacity-50 ${LOOKS[look]} ${className}`} />
  );
}

/** A button that makes a change right away and shows any problem as a message. */
export function ActButton({ action, input, done, children, ...rest }: {
  action: string; input: object; done?: string;
} & Parameters<typeof Button>[0]) {
  const { act, say } = useStore();
  const [busy, setBusy] = useState(false);
  return (
    <Button {...rest} disabled={busy || rest.disabled} onClick={async () => {
      setBusy(true);
      const problem = await act(action, input, done);
      setBusy(false);
      if (problem) say(problem);
    }}>{children}</Button>
  );
}

// ---------- Layout ----------

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-7">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-xl">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
export const List = ({ children }: { children: ReactNode }) => (
  <ul className="divide-y divide-line rounded-xl bg-card px-4">{children}</ul>
);
export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="rounded-xl border-2 border-dashed border-line px-4 py-5 text-muted">{children}</p>
);
const TAGS = {
  sun: "bg-sun text-[#1b2150]",
  line: "bg-line text-ink",
  brick: "bg-brick text-on",
  leaf: "bg-leaf text-on",
};
export const Tag = ({ tone = "line", children }: { tone?: keyof typeof TAGS; children: ReactNode }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-sm font-semibold ${TAGS[tone]}`}>{children}</span>
);
export const Problem = ({ children }: { children: ReactNode }) =>
  children ? <p role="alert" className="font-semibold text-brick">{children}</p> : null;

/** One line of a money breakdown. */
export const Line = ({ label, value, strong, tone = "" }: { label: ReactNode; value: string; strong?: boolean; tone?: string }) => (
  <div className={`flex items-baseline justify-between gap-4 py-2 ${strong ? "border-t-2 border-ink text-lg font-bold" : ""}`}>
    <dt>{label}</dt><dd className={`num shrink-0 ${tone}`}>{value}</dd>
  </div>
);

// ---------- Sheets ----------

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={heading}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="m-0 mx-auto mt-auto max-h-[calc(96dvh-var(--top))] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-paper p-0 sm:mb-auto sm:rounded-2xl">
      <div className="px-5 pt-4 pb-[max(1.5rem,var(--bottom))]">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id={heading} className="pt-2 text-2xl">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 grid size-12 shrink-0 place-items-center rounded-lg"><X /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** A form in a sheet that runs one action and closes when it works. */
export function ActSheet({ title, action, input, done, submit, look = "main", onClose, children }: {
  title: string; action: string; input: () => object | string | Promise<object | string>; done?: string;
  submit: string; look?: keyof typeof LOOKS; onClose: () => void; children: ReactNode;
}) {
  const { act } = useStore();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    let issue: string | null;
    try {
      const value = await input(); // a string means something's wrong with the form
      issue = typeof value === "string" ? value : await act(action, value, done);
    } catch (err) {
      issue = err instanceof Error ? err.message : "That didn't work. Try again.";
    }
    setBusy(false);
    if (issue) setProblem(issue); else onClose();
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={send} className="space-y-4">
        {children}
        <Problem>{problem}</Problem>
        <Button type="submit" look={look} disabled={busy} className="w-full">{busy ? "Saving…" : submit}</Button>
      </form>
    </Sheet>
  );
}

/** The common case: one action that needs a note. */
export function NoteSheet({ label, hint, optional, input = {}, children, ...rest }: {
  label: string; hint?: string; optional?: boolean; input?: object; children?: ReactNode;
} & Omit<Parameters<typeof ActSheet>[0], "input" | "children">) {
  const [note, setNote] = useState("");
  return (
    <ActSheet {...rest} input={() => ({ ...input, note })}>
      {children}
      <Field label={label} hint={hint}>
        <textarea className="field" rows={3} maxLength={500} required={!optional} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </ActSheet>
  );
}

// ---------- Form fields ----------

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className="block">
    <span className="mb-1 block font-semibold">{label}</span>
    {children}
    {hint && <span className="mt-1 block text-muted">{hint}</span>}
  </label>
);

/** Keeps the typed text and hands back cents, or null while it isn't a valid amount. */
export function MoneyField({ label, hint, cents, onChange }: { label: string; hint?: string; cents: number | null; onChange: (c: number | null) => void }) {
  const [text, setText] = useState(cents === null ? "" : moneyText(cents));
  return (
    <Field label={label} hint={hint}>
      <span className="relative block">
        <span aria-hidden className="absolute top-1/2 left-3 -translate-y-1/2 text-muted">$</span>
        <input className="field num pl-7" inputMode="decimal" required value={text} placeholder="0.00"
          onChange={(e) => { setText(e.target.value); onChange(parseMoney(e.target.value)); }} />
      </span>
    </Field>
  );
}

export function Choices<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1 font-semibold">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(([v, text]) => (
          <label key={v} className="flex min-h-12 cursor-pointer items-center rounded-lg border-2 border-line bg-card px-4 font-semibold has-checked:border-iris has-checked:bg-iris has-checked:text-on has-focus-visible:outline-3">
            <input type="radio" name={name} className="sr-only" checked={v === value} onChange={() => onChange(v)} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ---------- Photos ----------

/** Shrinks a phone photo before upload. Also drops its location data. */
export async function shrinkPhoto(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("That photo couldn't be read."))), "image/jpeg", 0.8));
}

export function Photo({ path, alt }: { path: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    backend!.photoUrl(path).then((u) => live && setUrl(u), () => live && setFailed(true));
    return () => { live = false; };
  }, [path]);
  if (failed) return <p className="text-muted">The photo can't be loaded right now.</p>;
  return url
    ? <img src={url} alt={alt} onError={() => setFailed(true)} className="max-h-96 w-full rounded-lg bg-line object-contain" />
    : <div className="h-40 rounded-lg bg-line" />;
}

// ---------- The punch card ----------

/**
 * One square per dollar of this half's allowance. The first squares are savings and
 * can't be touched; each deduction punches squares out from the end.
 */
export function PunchCard({ gross, savings, deducted, practice }: { gross: number; savings: number; deducted: number; practice: number }) {
  const unit = Math.max(100, Math.ceil(gross / 60 / 100) * 100); // bigger allowances: more than $1 per square
  const count = Math.ceil(gross / unit);
  const lost = deducted || practice;
  const left = gross - lost;
  return (
    <div aria-hidden className="grid grid-cols-10 gap-1.5">
      {Array.from({ length: count }, (_, n) => {
        const from = n * unit;
        if (from < savings) return <span key={n} className="aspect-square rounded-[4px] bg-iris" />;
        const gone = Math.min(1, Math.max(0, (from + unit - left) / unit)); // how much of this square is lost
        if (gone === 0) return <span key={n} className="punch aspect-square rounded-[4px] bg-leaf" />;
        if (!deducted) return <span key={n} className="would aspect-square rounded-[4px]" />;
        return (
          <span key={n} className="relative aspect-square overflow-hidden rounded-[4px] bg-leaf">
            <span className="punch absolute inset-y-0 right-0 bg-paper" style={{ width: `${gone * 100}%` }} />
            <span className="absolute inset-0 rounded-[4px] border-2 border-dashed border-muted/60" />
          </span>
        );
      })}
    </div>
  );
}
