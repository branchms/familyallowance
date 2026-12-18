// Connects the server code to the real Supabase database. Only used by the deployed functions.
import postgres from "npm:postgres@3.4.7";
import type { Db } from "./server/db.ts";

const asText = (oid: number) => ({ to: oid, from: [oid], serialize: (v: string) => v, parse: (v: string) => v });
let sql: ReturnType<typeof postgres> | undefined;

/** Runs the work in one transaction: either all of it is saved or none of it. */
export function transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
  sql ??= postgres(Deno.env.get("SUPABASE_DB_URL")!, {
    max: 1,
    prepare: false,
    idle_timeout: 20,
    // Dates and times stay as text, so nothing shifts them between time zones.
    types: {
      day: asText(1082),
      time: asText(1083),
      date: {
        to: 1184,
        from: [1184],
        serialize: (v: string) => v,
        parse: (v: string) => new Date(v).toISOString(),
      },
    },
  });
  return sql.begin((tx) =>
    work({ query: async (text, params = []) => [...await tx.unsafe(text, params as never[])] as never })
  ) as Promise<T>;
}
