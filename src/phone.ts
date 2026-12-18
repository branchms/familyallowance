// What only the Android app can do: notifications, the camera, the lock and the back button.
// In a browser everything here is switched off.
import { App } from "@capacitor/app";
import { Camera, MediaTypeSelection } from "@capacitor/camera";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";

export const inPhoneApp = Capacitor.isNativePlatform();
/** Off when the APK was built without the Firebase file; registering would crash the app. */
const PUSH = inPhoneApp && import.meta.env.VITE_PUSH === "on";

// ---------- Notifications ----------

let token: string | null = null;

/** Asks permission once, then hands over this phone's address for notifications. Returns a function that stops it. */
export function startPush(save: (token: string) => Promise<void>): () => void {
  if (!PUSH) return () => {};
  let stopped = false, retry: ReturnType<typeof setTimeout>;
  const trySaving = (value: string) => {
    save(value).catch(() => { if (!stopped) retry = setTimeout(() => trySaving(value), 60_000); });
  };
  const listening = [
    PushNotifications.addListener("registration", ({ value }) => {
      if (stopped) return;
      token = value;
      clearTimeout(retry);
      trySaving(value);
    }),
    PushNotifications.addListener("registrationError", ({ error }) => console.error("Notifications:", error)),
  ];
  void (async () => {
    await Promise.all(listening);
    await PushNotifications.createChannel({
      id: "family", name: "Chores and allowance", description: "Reminders, approvals, deductions and paydays", importance: 4,
    });
    const { receive } = await PushNotifications.requestPermissions();
    if (receive === "granted" && !stopped) await PushNotifications.register();
  })().catch(console.error);
  return () => {
    stopped = true;
    clearTimeout(retry);
    for (const l of listening) void l.then((h) => h.remove());
  };
}

/** On log out, so the next person on this phone doesn't get someone else's notifications. */
export async function stopPush(forget: (token: string) => Promise<void>) {
  if (!PUSH || !token) return;
  const old = token;
  token = null;
  await forget(old).catch(() => {});
  await PushNotifications.unregister().catch(() => {});
}

export async function pushBlocked(): Promise<boolean> {
  return PUSH && (await PushNotifications.checkPermissions()).receive === "denied";
}
export function clearTray() {
  if (PUSH) void PushNotifications.removeAllDeliveredNotifications().catch(() => {});
}

// ---------- Camera ----------

let busyOutside = false; // in the camera or gallery, which shouldn't lock the app

/** Returns null if the person backs out. */
export async function getPhoto(from: "camera" | "gallery"): Promise<Blob | null> {
  const size = { quality: 85, targetWidth: 1600, targetHeight: 1600, correctOrientation: true };
  busyOutside = true;
  try {
    const photo = from === "camera"
      ? await Camera.takePhoto(size)
      : (await Camera.chooseFromGallery({ ...size, mediaType: MediaTypeSelection.Photo, limit: 1 })).results[0];
    return photo?.webPath ? await (await fetch(photo.webPath)).blob() : null;
  } catch (e) {
    if (/cancel/i.test(String(e))) return null;
    console.error(e);
    throw new Error("That photo didn't work. Try again, or send it without one.");
  } finally {
    busyOutside = false;
  }
}

// ---------- Lock ----------

const DeviceLock = registerPlugin<{
  available(): Promise<{ available: boolean }>;
  unlock(): Promise<{ unlocked: boolean }>;
}>("DeviceLock");
const LOCK = "app-lock", AWAY_MS = 2 * 60_000;

export const lockIsOn = () => inPhoneApp && localStorage.getItem(LOCK) === "on";
export const setLock = (on: boolean) => (on ? localStorage.setItem(LOCK, "on") : localStorage.removeItem(LOCK));
export const lockAvailable = async () => inPhoneApp && (await DeviceLock.available()).available;
/** Shows Android's own fingerprint, face or PIN screen. */
export const unlock = async () => (await DeviceLock.unlock().catch(() => ({ unlocked: false }))).unlocked;

/** Calls back when someone returns after a couple of minutes away. */
export function onReturn(lock: () => void): () => void {
  if (!inPhoneApp) return () => {};
  let left: number | null = null;
  const listening = App.addListener("appStateChange", ({ isActive }) => {
    if (!isActive) left = busyOutside ? null : Date.now();
    else if (left !== null && Date.now() - left > AWAY_MS) lock();
  });
  return () => void listening.then((h) => h.remove());
}

// ---------- Back button ----------

/** Back closes the open sheet. With none open, it leaves the app running in the background. */
if (inPhoneApp) {
  void App.addListener("backButton", () => {
    const open = [...document.querySelectorAll("dialog[open]")].at(-1);
    if (open) open.dispatchEvent(new Event("cancel", { cancelable: true }));
    else void App.minimizeApp();
  });
}
