import supabase from "@/lib/supabase/serverClient";
import type { Tables, TablesUpdate } from "@/types/database.types";

/**
 * Updates a `sessions` row only while it still holds the expected values, so
 * two callers cannot both act on the same earlier read.
 *
 * @param id - The session id to update.
 * @param where - Expected column values; `null` matches `IS NULL`.
 * @param updates - Partial column updates.
 * @returns true when the row matched and was updated, false when it did not match.
 * @throws When the write fails, so a failure is not mistaken for a mismatch.
 */
export async function updateSessionWhere(
  id: string,
  where: Partial<Tables<"sessions">>,
  updates: TablesUpdate<"sessions">,
): Promise<boolean> {
  // `.match()` plus one `.is()` per null, as in `updateChat`: chaining `.eq()`
  // over dynamic columns makes the builder's types too deep to compile.
  const entries = Object.entries(where);
  const values: Record<string, unknown> = Object.fromEntries(
    entries.filter(([, value]) => value !== null),
  );
  const nullColumns = entries.filter(([, value]) => value === null).map(([column]) => column);

  const baseQuery = supabase.from("sessions").update(updates).eq("id", id).match(values);
  const query = nullColumns.reduce<typeof baseQuery>(
    (q, column) => q.is(column, null) as typeof baseQuery,
    baseQuery,
  );

  const { data, error } = await query.select();
  if (error) throw new Error(`[updateSessionWhere] ${error.message}`);
  return data.length > 0;
}
