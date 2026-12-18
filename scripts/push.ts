// Turns on phone notifications. Put the two files from Firebase anywhere in this folder first. Run: npm run push
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readServiceAccount } from "../supabase/functions/_shared/server/push.ts";
import { connection } from "./env.ts";

const stop = (message: string): never => { console.error(`\n${message}`); process.exit(1); };
const { url } = connection();
const ref = new URL(url).hostname.split(".")[0];

const APP_FILE = "android/app/google-services.json", KEY_FOLDER = "signing";
mkdirSync(KEY_FOLDER, { recursive: true });
const json = (path: string) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };
const here = readdirSync(".").filter((f) => f.endsWith(".json")).map((f) => ({ path: f, data: json(f) }));

// 1. The app's file. It tells the APK which Firebase project to use.
const downloaded = here.find((f) => f.data?.project_info && f.data?.client);
if (downloaded) renameSync(downloaded.path, APP_FILE);
const app = json(APP_FILE) ?? stop("Save google-services.json from Firebase in this folder, then run this again.");
const appId = /applicationId "([^"]+)"/.exec(readFileSync("android/app/build.gradle", "utf8"))![1];
if (!app.client.some((c: any) => c.client_info?.android_client_info?.package_name === appId)) {
  stop(`That google-services.json is for a different app. In Firebase, the Android package name must be ${appId}.`);
}

// 2. The server's key. It's kept in the signing folder, which is never uploaded.
const KEY = join(KEY_FOLDER, "firebase-key.json");
const key = here.find((f) => f.data?.type === "service_account");
if (key) renameSync(key.path, KEY);
const account = readServiceAccount(JSON.stringify(json(KEY) ?? {}))
  ?? stop("Save the service account key from Firebase in this folder, then run this again.");
if (account.project_id !== app.project_info.project_id) stop("Those two files are from different Firebase projects.");

// 3. Give the key to the server functions, without showing it.
const folder = mkdtempSync(join(tmpdir(), "push-")), file = join(folder, "secret.env");
try {
  writeFileSync(file, `FCM_SERVICE_ACCOUNT=${Buffer.from(JSON.stringify(json(KEY))).toString("base64")}\n`);
  execSync(`npx --yes supabase@latest secrets set --env-file "${file}" --remote=${ref}`, { stdio: "inherit" });
} catch {
  stop("Supabase didn't accept the key. Check the message above.");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
console.log(`\nNotifications are connected for ${appId}. Now build the app again: npm run apk`);
