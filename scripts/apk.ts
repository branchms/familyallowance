// Builds the signed Android app into apk/. Run: npm run apk
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { family } from "../src/people.ts";
import { connection } from "./env.ts";

const stop = (message: string): never => { console.error(`\n${message}`); process.exit(1); };
const run = (command: string, cwd = ".", env: NodeJS.ProcessEnv = {}) => {
  try {
    execSync(command, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  } catch {
    stop("The build stopped at the step above.");
  }
};

connection(); // stops with a clear message if .env.local isn't filled in
if (!family(process.env.VITE_CHILD_NAME, process.env.VITE_PARENT_NAMES)) stop("Fill in VITE_CHILD_NAME and VITE_PARENT_NAMES in .env.local first.");
const java = process.env.JAVA_HOME ?? "C:/Program Files/Android/Android Studio/jbr";
const sdk = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? "", "Android/Sdk");
if (!existsSync(join(java, "bin")) || !existsSync(sdk)) stop("Install Android Studio and open it once, then run this again.");

// ---------- The signing key ----------

// Android only installs an update that's signed with the same key as the installed app.
const APK = "apk/Family-Allowance.apk", KEY = "signing/family-allowance.p12", PASSWORDS = "signing/keystore.properties";
if (!existsSync(KEY) || !existsSync(PASSWORDS)) {
  if (existsSync(KEY) || existsSync(PASSWORDS) || existsSync(APK)) {
    stop("The signing folder is missing or incomplete. Restore it from your backup. A new key can't update the installed app.");
  }
  mkdirSync("signing", { recursive: true });
  const password = randomBytes(24).toString("hex");
  run(`"${join(java, "bin/keytool")}" -genkeypair -alias family -keystore ${KEY} -storetype PKCS12 -keyalg RSA -keysize 3072 -validity 36500 -dname "CN=Family Allowance" -storepass:env KEY_PASSWORD -keypass:env KEY_PASSWORD`,
    ".", { KEY_PASSWORD: password });
  writeFileSync(PASSWORDS, `storeFile=${KEY}\nkeyAlias=family\npassword=${password}\n`);
  console.log("Made the signing key. Back up the signing folder: without it, the installed app can't be updated.");
}

// ---------- Build ----------

const push = existsSync("android/app/google-services.json");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const versionCode = Math.floor(Date.now() / 60_000); // always higher than the last build's

run("npx tsc -p tsconfig.json");
run("npx vite build --mode android --logLevel warn", ".", { VITE_PUSH: push ? "on" : "off" });
run("npx cap sync android");
writeFileSync("android/local.properties", `sdk.dir=${sdk.replaceAll("\\", "/")}\n`);
run(`${process.platform === "win32" ? ".\\gradlew.bat" : "./gradlew"} assembleRelease --console=plain -q -PappVersion=${version} -PappVersionCode=${versionCode}`,
  "android", { JAVA_HOME: java });

mkdirSync("apk", { recursive: true });
copyFileSync("android/app/build/outputs/apk/release/app-release.apk", APK);
console.log(`\nBuilt ${APK}, version ${version} (${versionCode}).`);
console.log(push ? "Push notifications: on." : "Push notifications: OFF. Add android/app/google-services.json, then build again.");
