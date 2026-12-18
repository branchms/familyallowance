import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { backend, demo } from "./backend.ts";
import { ChildApp } from "./Child.tsx";
import "./index.css";
import { timeOf } from "./lib.ts";
import { Login } from "./Login.tsx";
import { ParentApp } from "./Parent.tsx";
import { PhoneLock } from "./PhoneParts.tsx";
import { StoreProvider, useStore } from "./store.tsx";

function App() {
  const { me } = useStore();
  return (
    <>
      {demo && <DemoClock />}
      {/* The role comes from the database, never from which sign-in screen was used. */}
      {me.role === "parent" ? <ParentApp /> : <ChildApp />}
    </>
  );
}

/** Demo mode only: jump ahead to see deadlines and paydays happen. */
function DemoClock() {
  const { now, reload } = useStore();
  const [busy, setBusy] = useState(false);
  const move = async (hours: number) => {
    setBusy(true);
    await demo!.moveClock(hours);
    await reload();
    setBusy(false);
  };
  return (
    <div className="flex items-center justify-center gap-4 bg-ink px-3 text-sm text-paper">
      <span>Demo, {timeOf(now)}</span>
      {[[1, "+1 hour"], [24, "+1 day"]].map(([h, label]) => (
        <button key={h} type="button" disabled={busy} onClick={() => move(Number(h))} className="min-h-10 font-semibold underline disabled:opacity-50">{label}</button>
      ))}
    </div>
  );
}

const Starting = () => <main className="grid min-h-dvh place-items-center"><p className="text-muted">Opening…</p></main>;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {backend ? (
      <StoreProvider starting={<Starting />} signedOut={(session) => <Login session={session} />}><PhoneLock><App /></PhoneLock></StoreProvider>
    ) : (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-3xl">Not connected yet</h1>
        <p className="mt-3">Fill in the Supabase address, the publishable key and your family's names in .env.local, then build the app again. The README has the steps.</p>
      </main>
    )}
  </StrictMode>,
);
