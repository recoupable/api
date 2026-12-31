import supabase from "@/lib/supabase/serverClient";

const SELECT = `
  id, account_id, artist_id, status,
  all_chats:chats!inner ( *, messages:chat_messages ( id ) ),
  last_chat:chats ( id )
` as const;

/** Supabase's default API row cap, so also the most chats the `chats` query returns. */
const MAX_ROWS = 1000;

/** Newest first. Compared as text: Date would drop the microseconds Postgres orders by. */
const byNewest = (a: { updated_at: string }, b: { updated_at: string }) => {
  if (a.updated_at === b.updated_at) return 0;
  return a.updated_at < b.updated_at ? 1 : -1;
};

/**
 * Reads accounts' chats starting from their sessions, which avoids looking up
 * the session of every chat on the platform. Rows carry one message id, not
 * every id.
 *
 * A row cap can silently cut this read, so it returns `null` unless the
 * response proves it is complete: every counted session came back, and each
 * session's chats end with its last chat. It also returns `null` on error.
 */
export async function selectChatsFromSessions(accountIds: string[], artistAccountId?: string) {
  let query = supabase
    .from("sessions")
    .select(SELECT, { count: "estimated" })
    .in("account_id", accountIds)
    .neq("status", "archived");
  if (artistAccountId) {
    query = query.eq("artist_id", artistAccountId);
  }
  const { data, count, error } = await query
    .limit(MAX_ROWS)
    .order("id", { referencedTable: "all_chats" })
    .limit(1, { referencedTable: "all_chats.messages" })
    .order("id", { referencedTable: "last_chat", ascending: false })
    .limit(1, { referencedTable: "last_chat" });

  if (error) {
    console.error("[selectChatsFromSessions] error:", error);
    return null;
  }

  // "estimated" is exact up to the server's row cap and always larger than it
  // beyond, so it never matches a read the cap cut, and it stops counting there
  // for huge accounts. With no cap it is a guess, so a full page is never trusted.
  const sessions = data ?? [];
  const isComplete =
    sessions.length === count &&
    sessions.length < MAX_ROWS &&
    sessions.every(({ all_chats, last_chat }) => all_chats.at(-1)?.id === last_chat[0]?.id);
  if (!isComplete) return null;

  const rows = sessions.flatMap(({ id, account_id, artist_id, status, all_chats }) =>
    all_chats
      .filter(chat => chat.messages.length > 0)
      .map(chat => ({ ...chat, session: { id, account_id, artist_id, status } })),
  );
  return rows.length < MAX_ROWS ? rows.sort(byNewest) : null;
}
