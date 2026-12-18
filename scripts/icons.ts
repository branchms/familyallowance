// Draws the app icons: a small punch card with one square punched out. Run: node scripts/icons.ts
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
await Promise.all([
  png(svg(96, 92), 192, "icon-192.png"),
  png(svg(96, 92), 512, "icon-512.png"),
  png(svg(0, 128), 512, "icon-maskable.png"),
  png(svg(0, 100), 180, "apple-touch-icon.png"),
]);
