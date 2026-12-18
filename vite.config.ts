import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { demoServer } from "./dev/demo.ts";

export default defineConfig(({ mode }) => ({
  build: { outDir: mode === "android" ? "dist-android" : "dist" },
  resolve: {
    alias: { "@engine": fileURLToPath(new URL("./supabase/functions/_shared/engine", import.meta.url)) },
  },
  plugins: [
    react(),
    tailwindcss(),
    mode === "demo" && demoServer(),
    VitePWA({
      disable: mode === "android", // the APK already has every file on the phone
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      workbox: { globPatterns: ["**/*.{js,css,html,svg,png,woff2}"] },
      manifest: {
        name: "Family Allowance",
        short_name: "Allowance",
        description: "Chores, allowance and savings for our family",
        display: "standalone",
        orientation: "portrait",
        background_color: "#eef1f8",
        theme_color: "#1b2150",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
}));
