import { type FormEvent, useState } from "react";
import { DEMO } from "./backend.ts";
import { CHILD, PARENTS } from "./family.ts";
import type { Session } from "./store.tsx";
import { Button, Choices, Field, Problem } from "./ui.tsx";

export function Login({ session }: { session: Session }) {
  const [parentMode, setParentMode] = useState(false);
  const [parent, setParent] = useState<string>(PARENTS[0].username);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const username = parentMode ? parent : CHILD.username;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    const issue = await session.signIn(username, password, parentMode ? "parent" : "child");
    setBusy(false);
    if (issue) { setProblem(issue); setPassword(""); }
  };
  const swap = () => { setParentMode(!parentMode); setPassword(""); setProblem(null); };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-6 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="flex flex-1 flex-col justify-center">
        {!parentMode && (
          <div aria-hidden className="mb-8 grid w-40 grid-cols-5 gap-1.5">
            {Array.from({ length: 10 }, (_, n) => (
              <span key={n} className={`aspect-square rounded-[4px] ${n < 2 ? "bg-iris" : "bg-leaf"}`} />
            ))}
          </div>
        )}
        <h1 className={parentMode ? "text-3xl" : "text-5xl"}>{parentMode ? "Parent sign-in" : `Hi, ${CHILD.display_name}`}</h1>
        {!parentMode && <p className="mt-2 text-lg text-muted">Sign in to see your chores and your money.</p>}
        <form onSubmit={send} className="mt-7 space-y-4">
          {parentMode && (
            <Choices label="Who's signing in?" value={parent} onChange={setParent} options={PARENTS.map((p) => [p.username, p.display_name])} />
          )}
          <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
          <Field label="Password" hint={DEMO ? "In demo mode, every password is: demo" : undefined}>
            <input className="field" type="password" name="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Problem>{problem ?? session.message}</Problem>
          <Button type="submit" look={parentMode ? "save" : "main"} disabled={busy} className="min-h-14 w-full text-lg">
            {busy ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </div>
      <button type="button" onClick={swap} className="min-h-12 self-center px-4 text-muted underline underline-offset-4">
        {parentMode ? "Back" : "Parent mode"}
      </button>
    </main>
  );
}
