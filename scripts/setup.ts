// One-time setup for a new Supabase project: creates the accounts, sets the time zone
// and start date, and starts the 15-minute background job. Safe to run again; existing accounts are left alone.
// Run: npm run setup
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { createClient } from "@supabase/supabase-js";
import { accountEmail, family } from "../src/people.ts";
import { localDate, periodFor, addDays } from "../supabase/functions/_shared/engine/time.ts";
import { connection } from "./env.ts";

const { url, secretKey } = connection();
const db = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const stop = (message: string): never => {
  console.error(`\n${message}`);
  process.exit(1);
};

const people = family(process.env.VITE_CHILD_NAME, process.env.VITE_PARENT_NAMES)
  ?? stop("Fill in VITE_CHILD_NAME and VITE_PARENT_NAMES in .env.local first. Each name must be different.");

/** Asks a question without showing what's typed. */
function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((resolve) => input.question("", (answer) => {
    input.close();
    process.stdout.write("\n");
    resolve(answer);
  }));
}

async function choosePassword(name: string) {
  for (;;) {
    const first = await askHidden(`Password for ${name} (at least 8 characters, hidden as you type): `);
    if (first.length < 8 || first.length > 72) { console.log("Use 8 to 72 characters."); continue; }
    if (first === await askHidden("Type it again: ")) return first;
    console.log("Those didn't match. Try again.");
  }
}

const { data: existing, error } = await db.from("profiles").select("username");
if (error) stop(`Couldn't read the database: ${error.message}\nDid "npx supabase@latest db push --remote" finish, and are the values in .env.local right?`);

// A new family: use this PC's time zone, and begin with the next pay period if the default start has passed.
if (!existing!.length) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const next = periodFor(localDate(Date.now(), timezone)).payday; // the next 1st or 15th
  const { data: current } = await db.from("settings").select("start_date").single();
  const late = !current || current.start_date < next;
  const saved = await db.from("settings").update({
    timezone, ...(late && { start_date: next, practice_start: next, practice_end: addDays(next, 30) }),
  }).eq("id", 1);
  if (saved.error) stop(`Couldn't save the time zone: ${saved.error.message}`);
  console.log(`Time zone: ${timezone}. Everything starts ${late ? next : current!.start_date}.`);
}

for (const person of [people.child, ...people.parents]) {
  if (existing!.some((p) => p.username === person.username)) {
    console.log(`${person.display_name}: already set up`);
    continue;
  }
  const email = accountEmail(person.username);
  const password = await choosePassword(person.display_name);
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
  let id = created.data.user?.id;
  if (created.error?.code === "email_exists") {
    // The account was made earlier but its profile wasn't. Finish the job.
    const { data } = await db.auth.admin.listUsers();
    id = data.users.find((u) => u.email === email)?.id;
    if (id) await db.auth.admin.updateUserById(id, { password });
  } else if (created.error) stop(`Couldn't create ${person.display_name}'s account: ${created.error.message}`);
  const saved = await db.from("profiles").insert({ id, ...person });
  if (saved.error) stop(`Couldn't save ${person.display_name}'s profile: ${saved.error.message}`);
  console.log(`${person.display_name}: created`);
}

const secret = randomBytes(32).toString("hex");
const functionUrl = `${url}/functions/v1/tick`;
const configured = await db.rpc("configure_tick", { function_url: functionUrl, secret });
if (configured.error) stop(`Couldn't set up the background job: ${configured.error.message}`);

const check = await fetch(functionUrl, { method: "POST", headers: { "x-tick-secret": secret } });
if (!check.ok) {
  stop(`The background job answered with status ${check.status}.\nDeploy the server functions (see README, step 4), then run this again.`);
}
console.log("Background job: working\n\nSetup is done.");
