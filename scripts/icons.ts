// Draws the app icons for the web and Android: a small punch card with one square punched out. Run: node scripts/icons.ts
import { writeFileSync } from "node:fs";
import sharp from "sharp";

const squares = (pad: number) => {
  const gap = 28, size = (512 - pad * 2 - gap * 2) / 3;
  return Array.from({ length: 9 }, (_, n) => {
    const x = pad + (n % 3) * (size + gap), y = pad + Math.floor(n / 3) * (size + gap);
    const box = `x="${x}" y="${y}" width="${size}" height="${size}" rx="18"`;
    return n === 8 ? `<rect ${box} fill="none" stroke="#aeb6de" stroke-width="10" stroke-dasharray="22 16"/>`
      : `<rect ${box} fill="${n < 3 ? "#a3adff" : "#62cf9d"}"/>`;
  }).join("");
};
const svg = (radius: number, pad: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${radius}" fill="#1b2150"/>${squares(pad)}</svg>`;

writeFileSync("public/icon.svg", svg(96, 92));
const png = (source: string, size: number, name: string) => sharp(Buffer.from(source)).resize(size).png().toFile(`public/${name}`);
// Android wants its own drawing format. The launcher crops the edges, so the squares sit in the middle.
const android = (view: number, start: number, size: number, gap: number, color: (n: number) => string) => {
  const r = size / 7, inner = size - 2 * r;
  const boxes = Array.from({ length: 9 }, (_, n) => {
    const x = start + (n % 3) * (size + gap), y = start + Math.floor(n / 3) * (size + gap);
    const shape = `M${(x + r).toFixed(2)},${y.toFixed(2)}h${inner.toFixed(2)}q${r.toFixed(2)},0 ${r.toFixed(2)},${r.toFixed(2)}v${inner.toFixed(2)}q0,${r.toFixed(2)} -${r.toFixed(2)},${r.toFixed(2)}h-${inner.toFixed(2)}q-${r.toFixed(2)},0 -${r.toFixed(2)},-${r.toFixed(2)}v-${inner.toFixed(2)}q0,-${r.toFixed(2)} ${r.toFixed(2)},-${r.toFixed(2)}z`;
    const paint = n === 8 ? `android:strokeColor="${color(n)}" android:strokeWidth="${(size / 10).toFixed(2)}"` : `android:fillColor="${color(n)}"`;
    return `    <path android:pathData="${shape}" ${paint} />`;
  });
  return `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="${view}dp" android:height="${view}dp" android:viewportWidth="${view}" android:viewportHeight="${view}">\n${boxes.join("\n")}\n</vector>\n`;
};
const drawable = (name: string, xml: string) => writeFileSync(`android/app/src/main/res/drawable/${name}.xml`, xml);
drawable("ic_launcher_foreground", android(108, 31, 13.5, 2.75, (n) => (n === 8 ? "#AEB6DE" : n < 3 ? "#A3ADFF" : "#62CF9D")));
drawable("ic_launcher_monochrome", android(108, 31, 13.5, 2.75, () => "#FFFFFF"));
drawable("ic_notification", android(24, 3, 5, 1.5, () => "#FFFFFF"));

await Promise.all([
  png(svg(96, 92), 192, "icon-192.png"),
  png(svg(96, 92), 512, "icon-512.png"),
  png(svg(0, 128), 512, "icon-maskable.png"),
  png(svg(0, 100), 180, "apple-touch-icon.png"),
]);
