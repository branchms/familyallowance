import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.familyallowance",
  appName: "Family Allowance",
  webDir: "dist-android",
  plugins: {
    // Show notifications even while the app is open.
    PushNotifications: { presentationOptions: ["alert", "sound"] },
  },
};
export default config;
