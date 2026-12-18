// Reads the Supabase connection from .env.local.
export function connection() {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.error("There's no .env.local file yet. Copy .env.example to .env.local and fill it in.");
    process.exit(1);
  }
  const url = process.env.VITE_SUPABASE_URL?.replace(/\/+$/, ""), secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey || url.includes("YOUR-PROJECT") || secretKey.startsWith("your-")) {
    console.error("Fill in VITE_SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local first.");
    process.exit(1);
  }
  return { url, secretKey };
}
