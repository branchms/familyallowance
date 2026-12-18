// How the app talks to its server: Supabase normally, or this PC in demo mode.
import { createClient, FunctionsHttpError } from "@supabase/supabase-js";
import { namesAreSet } from "./family.ts";
import { accountEmail } from "./people.ts";
import type {
  Adjustment, CalendarDay, Chore, Deduction, Flag, Instance, LogEntry, Notice, Period, Profile, SavingsTx, Settings,
} from "../supabase/functions/_shared/server/types.ts";

export interface Data {
  now: number;
  profiles: Profile[]; settings: Settings[]; chores: Chore[]; calendar_days: CalendarDay[];
  pay_periods: Period[]; chore_instances: Instance[]; deductions: Deduction[]; period_adjustments: Adjustment[];
  privilege_flags: Flag[]; savings_transactions: SavingsTx[]; notifications: Notice[]; activity_log: LogEntry[];
}

export interface Backend {
  currentUser(): Promise<string | null>;
  signIn(username: string, password: string): Promise<string>;
  signOut(): Promise<void>;
  load(): Promise<Data>;
  act(action: string, input: object): Promise<void>;
  uploadPhoto(photo: Blob): Promise<string>;
  photoUrl(path: string): Promise<string>;
  /** Calls back whenever something changes. Returns a function that stops it. */
  subscribe(onChange: () => void): () => void;
}

/** A message that can be shown to the person as is. */
export class AppError extends Error {}
export const DEMO = import.meta.env.MODE === "demo";
const OFFLINE = "You're offline. Try again when you have a connection.";

// ---------- Supabase ----------

function supabaseBackend(url: string, key: string): Backend {
  const db = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
  const rows = async (query: PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data as never;
  };
  return {
    async currentUser() {
      return (await db.auth.getSession()).data.session?.user.id ?? null;
    },
    async signIn(username, password) {
      const { data, error } = await db.auth.signInWithPassword({ email: accountEmail(username), password });
      if (error) {
        throw new AppError(error.code === "invalid_credentials" ? "That password isn't right."
          : error.status === 429 ? "Too many tries. Wait a few minutes." : OFFLINE);
      }
      return data.user.id;
    },
    async signOut() {
      await db.auth.signOut({ scope: "local" });
    },
    async load() {
      const now = Date.now();
      const since = new Date(now - 45 * 24 * 3_600_000).toISOString();
      const t = (name: string) => db.from(name).select("*");
      const newest = { ascending: false };
      const [profiles, settings, chores, calendar_days, pay_periods, chore_instances, deductions, period_adjustments,
        privilege_flags, savings_transactions, notifications, activity_log] = await Promise.all([
        rows(t("profiles")), rows(t("settings")),
        rows(t("chores").is("removed_at", null).order("sort").order("created_at")),
        rows(t("calendar_days").order("start_date")),
        rows(t("pay_periods").order("start_date", newest)),
        rows(t("chore_instances").gte("due_at", since).order("due_at")),
        rows(t("deductions").order("created_at", newest)),
        rows(t("period_adjustments").order("created_at", newest)),
        rows(t("privilege_flags").order("created_at", newest)),
        rows(t("savings_transactions").order("created_at", newest)),
        rows(t("notifications").order("created_at", newest).limit(100)),
        rows(t("activity_log").order("created_at", newest).limit(300)),
      ]);
      return { now, profiles, settings, chores, calendar_days, pay_periods, chore_instances, deductions,
        period_adjustments, privilege_flags, savings_transactions, notifications, activity_log };
    },
    async act(action, input) {
      const { error } = await db.functions.invoke("api", { body: { action, input } });
      if (!error) return;
      if (error instanceof FunctionsHttpError) {
        const reply = await (error.context as Response).json().catch(() => null);
        throw new AppError(reply?.error ?? "That didn't save. Try again in a minute.");
      }
      throw new AppError(OFFLINE);
    },
    async uploadPhoto(photo) {
      const user = await this.currentUser();
      const path = `${user}/${crypto.randomUUID()}.jpg`;
      const { error } = await db.storage.from("chore-photos").upload(path, photo, { contentType: "image/jpeg" });
      if (error) throw new AppError("The photo didn't upload. Try again, or send it without one.");
      return path;
    },
    async photoUrl(path) {
      const { data, error } = await db.storage.from("chore-photos").createSignedUrl(path, 3600);
      if (error) throw new Error(error.message);
      return data.signedUrl;
    },
    subscribe(onChange) {
      const channel = db.channel("family").on("postgres_changes", { event: "*", schema: "public" }, onChange).subscribe();
      return () => void db.removeChannel(channel);
    },
  };
}

// ---------- Demo mode ----------

function demoBackend(): Backend & { moveClock(hours: number): Promise<void> } {
  const KEY = "demo-user";
  const call = async (path: string, body: BodyInit = "{}") => {
    let res: Response;
    try {
      res = await fetch(`/demo${path}`, { method: "POST", body, headers: { "x-demo-user": localStorage.getItem(KEY) ?? "" } });
    } catch {
      throw new AppError(OFFLINE);
    }
    const reply = await res.json();
    if (!res.ok) throw new AppError(reply.error);
    return reply;
  };
  return {
    currentUser: async () => localStorage.getItem(KEY),
    async signIn(username, password) {
      const { id } = await call("/login", JSON.stringify({ username, password }));
      localStorage.setItem(KEY, id);
      return id;
    },
    signOut: async () => localStorage.removeItem(KEY),
    load: () => call("/load"),
    act: (action, input) => call("/act", JSON.stringify({ action, input })),
    uploadPhoto: async (photo) => (await call("/photo", photo)).path,
    photoUrl: async (path) => `/demo/photo/${encodeURIComponent(path)}`,
    subscribe(onChange) {
      const timer = setInterval(onChange, 5000);
      return () => clearInterval(timer);
    },
    moveClock: (hours) => call("/clock", JSON.stringify({ hours })),
  };
}

const url = import.meta.env.VITE_SUPABASE_URL, key = import.meta.env.VITE_SUPABASE_KEY;
export const demo = DEMO ? demoBackend() : null;
/** Null when the settings in .env.local are missing. */
export const backend: Backend | null = demo ?? (url && key && namesAreSet ? supabaseBackend(url, key) : null);
