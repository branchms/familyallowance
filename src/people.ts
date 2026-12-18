// Who uses the app. The names come from .env.local; see .env.example.
export interface Person { username: string; display_name: string; role: "child" | "parent" }

const person = (name: string, role: Person["role"]): Person => ({
  username: name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), display_name: name, role,
});

/** One child and one or more parents. Null if the names are missing or too alike to tell apart. */
export function family(childName = "", parentNames = ""): { child: Person; parents: Person[] } | null {
  const names = [childName, ...parentNames.split(",")].map((n) => n.trim()).filter(Boolean);
  const people = names.map((n, i) => person(n, i ? "parent" : "child"));
  const usernames = new Set(people.map((p) => p.username));
  if (!childName.trim() || people.length < 2 || usernames.size < people.length || usernames.has("")) return null;
  return { child: people[0], parents: people.slice(1) };
}
export const DEMO_FAMILY = family("Alex", "Dad,Mom")!;

/** Supabase accounts need an email-style ID. These are made up; no mail is ever sent. */
export const accountEmail = (username: string) => `${username}@family-allowance.example.com`;
