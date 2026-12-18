// Screens that only appear in the Android app.
import { Camera, Images, Lock, LockOpen } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { getPhoto, inPhoneApp, lockAvailable, lockIsOn, onReturn, pushBlocked, setLock, unlock } from "./phone.ts";
import { useStore } from "./store.tsx";
import { Button, Problem } from "./ui.tsx";

/** Hides everything until the phone's owner unlocks it, if they turned that on. */
export function PhoneLock({ children }: { children: ReactNode }) {
  const { signOut } = useStore();
  const [locked, setLocked] = useState(lockIsOn);
  const open = useCallback(async () => { if (await unlock()) setLocked(false); }, []);
  useEffect(() => onReturn(() => { if (lockIsOn()) setLocked(true); }), []);
  useEffect(() => { if (locked) void open(); }, [locked, open]);
  if (!locked) return children;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 px-6">
      <h1 className="mb-4 text-4xl">Locked</h1>
      <Button look="save" onClick={open} className="min-h-14 w-full text-lg"><LockOpen size={20} /> Unlock</Button>
      <Button onClick={() => { setLock(false); void signOut(); }} className="w-full">Log out instead</Button>
    </main>
  );
}

/** The lock switch, and a warning when Android is blocking notifications. */
export function PhoneSettings() {
  const [blocked, setBlocked] = useState(false);
  const [canLock, setCanLock] = useState(false);
  const [on, setOn] = useState(lockIsOn);
  useEffect(() => {
    pushBlocked().then(setBlocked, () => {});
    lockAvailable().then(setCanLock, () => {});
  }, []);
  if (!inPhoneApp) return null;
  // Unlock first either way, so nobody turns it on for a phone they can't unlock.
  const toggle = async () => { if (await unlock()) { setLock(!on); setOn(!on); } };
  return (
    <div className="mt-5 space-y-3">
      {blocked && (
        <p className="rounded-lg bg-sun px-4 py-3 text-[#1b2150]">
          <strong>Notifications are off on this phone.</strong> Turn them on in Android's Settings, under Apps, Family Allowance, Notifications.
        </p>
      )}
      {(canLock || on) && (
        <Button onClick={toggle} className="w-full">
          <Lock size={20} /> {on ? "Turn off the app lock" : "Lock with fingerprint or PIN"}
        </Button>
      )}
    </div>
  );
}

/** Take or choose a photo, with a preview. */
export function PhotoButtons({ photo, onChange }: { photo: Blob | null; onChange: (p: Blob | null) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!photo) return setPreview(null);
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  const pick = async (from: "camera" | "gallery") => {
    setProblem(null);
    try {
      const p = await getPhoto(from);
      if (p) onChange(p);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  return (
    <div role="group" aria-label="Photo (optional)">
      <p className="mb-1 font-semibold">Photo (optional)</p>
      {preview && <img src={preview} alt="Your photo" className="mb-2 max-h-64 w-full rounded-lg bg-line object-contain" />}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => pick("camera")}><Camera size={20} /> {photo ? "Retake" : "Take photo"}</Button>
        <Button onClick={() => pick("gallery")}><Images size={20} /> Choose</Button>
      </div>
      {photo && <Button look="text" onClick={() => onChange(null)} className="mt-1">Remove photo</Button>}
      <Problem>{problem}</Problem>
    </div>
  );
}
