// Who is signed in, the latest data, and how screens make changes.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppError, backend, type Data } from "./backend.ts";
import { setTimezone } from "@engine/time.ts";
import { startPush, stopPush } from "./phone.ts";
import type { Profile, Role } from "../supabase/functions/_shared/server/types.ts";

interface Store {
  me: Profile;
  data: Data;
  now: number;
  /** When offline, the time the shown data was saved. */
  offlineSince: number | null;
  /** Makes a change and reloads. Returns an error message, or null if it worked. */
  act(action: string, input?: object, done?: string): Promise<string | null>;
  reload(): Promise<void>;
  say(message: string): void;
  signOut(): Promise<void>;
}
const Context = createContext<Store | null>(null);
export const useStore = () => useContext(Context)!;

const CACHE = "family-allowance-data";
function readCache(user: string): Data | null {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE) ?? "null");
    return saved?.user === user ? saved.data : null;
  } catch {
    return null;
  }
}

export interface Session {
  status: "starting" | "signed-out" | "signed-in";
  message: string | null;
  signIn(username: string, password: string, role: Role): Promise<string | null>;
}

export function StoreProvider({ signedOut, starting, children }: {
  signedOut: (session: Session) => ReactNode; starting: ReactNode; children: ReactNode;
}) {
  const api = backend!;
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [data, setData] = useState<Data | null>(null);
  const [offline, setOffline] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const skew = useRef(0); // only non-zero in demo mode
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => { api.currentUser().then(setUser, () => setUser(null)); }, [api]);

  const accept = useCallback((d: Data) => {
    setTimezone(d.settings[0].timezone);
    skew.current = d.now - Date.now();
    setNow(d.now);
    setData(d);
  }, []);

  const signOut = useCallback(async () => {
    await stopPush((token) => api.act("forget_push", { token }));
    await api.signOut().catch(() => {});
    localStorage.removeItem(CACHE);
    setData(null);
    setUser(null);
  }, [api]);

  const reload = useCallback(async () => {
    if (!user) return;
    try {
      const d = await api.load();
      if (!d.profiles.some((p) => p.id === user)) {
        setMessage("This account isn't part of the family.");
        return signOut();
      }
      accept(d);
      setOffline(false);
      try { localStorage.setItem(CACHE, JSON.stringify({ user, data: d })); } catch { /* storage full: offline copy is optional */ }
    } catch {
      setOffline(true);
      const saved = readCache(user);
      if (saved) setTimezone(saved.settings[0].timezone);
      setData((shown) => shown ?? saved);
    }
  }, [api, user, accept, signOut]);

  // Keep the data fresh: on sign-in, on live changes, and when the app comes back to the front.
  useEffect(() => {
    if (!user) return;
    void reload();
    let timer: ReturnType<typeof setTimeout>;
    const soon = () => { clearTimeout(timer); timer = setTimeout(reload, 400); };
    const visible = () => { if (document.visibilityState === "visible") soon(); };
    const stop = api.subscribe(soon);
    document.addEventListener("visibilitychange", visible);
    addEventListener("online", soon);
    return () => {
      clearTimeout(timer);
      stop();
      document.removeEventListener("visibilitychange", visible);
      removeEventListener("online", soon);
    };
  }, [api, user, reload]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() + skew.current), 15_000);
    return () => clearInterval(timer);
  }, []);

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const act = useCallback<Store["act"]>(async (action, input = {}, done) => {
    try {
      await api.act(action, input);
    } catch (e) {
      void reload();
      return e instanceof AppError ? e.message : "That didn't save. Try again in a minute.";
    }
    await reload();
    if (done) say(done);
    return null;
  }, [api, reload, say]);

  const signIn = useCallback<Session["signIn"]>(async (username, password, role) => {
    setMessage(null);
    try {
      const id = await api.signIn(username, password);
      const d = await api.load();
      const profile = d.profiles.find((p) => p.id === id);
      if (!profile || profile.role !== role) {
        await api.signOut();
        return !profile ? "This account isn't part of the family."
          : role === "parent" ? "That's not a parent account." : "Use Parent mode to sign in.";
      }
      accept(d);
      setUser(id);
      return null;
    } catch (e) {
      return e instanceof AppError ? e.message : "Couldn't sign in. Check your connection and try again.";
    }
  }, [api, accept]);

  const me = data?.profiles.find((p) => p.id === user);
  const myId = me?.id;
  useEffect(() => (myId ? startPush((token) => api.act("register_push", { token })) : undefined), [api, myId]);
  const value = useMemo(
    () => (me && data ? { me, data, now, offlineSince: offline ? data.now : null, act, reload, say, signOut } : null),
    [me, data, now, offline, act, reload, say, signOut]);

  if (user === undefined || (user && !value && !offline)) return starting;
  if (!value) {
    return signedOut({
      status: "signed-out", signIn,
      message: user && offline ? "Can't reach the server. Check your connection, then open the app again." : message,
    });
  }
  return (
    <Context.Provider value={value}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
        {toast && <p className="rounded-xl bg-ink px-4 py-3 text-paper shadow-lg">{toast}</p>}
      </div>
    </Context.Provider>
  );
}
