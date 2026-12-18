/** The little bit of database access the server needs, so the same code runs on Supabase and in tests. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** A problem the person can fix. Its message is shown in the app as is. */
export class UserError extends Error {}
