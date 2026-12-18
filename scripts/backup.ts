// Saves every table to backups/<date>.json. Photos and phone registrations aren't included.
// Run: npm run backup
import { mkdirSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { connection } from "./env.ts";

const TABLES = ["profiles", "settings", "chores", "calendar_days", "pay_periods", "chore_instances", "deductions",
  "period_adjustments", "privilege_flags", "savings_transactions", "notifications", "activity_log"];
const PAGE = 1000;

const { url, secretKey } = connection();
const db = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const backup: Record<string, unknown[]> = {};
for (const table of TABLES) {
  backup[table] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from(table).select("*").order("id").range(from, from + PAGE - 1);
    if (error) {
      console.error(`Backup stopped: couldn't read ${table}: ${error.message}`);
      process.exit(1);
    }
    backup[table].push(...data);
    if (data.length < PAGE) break;
  }
}
mkdirSync("backups", { recursive: true });
const file = `backups/${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.json`;
writeFileSync(file, JSON.stringify(backup, null, 2));
console.log(`Saved ${Object.values(backup).reduce((n, rows) => n + rows.length, 0)} rows to ${file}`);
