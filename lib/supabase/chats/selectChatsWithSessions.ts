import supabase from "@/lib/supabase/serverClient";

export interface SelectChatsWithSessionsParams {
  /** Filter by `sessions.account_id`. `undefined` = all accounts; `[]` = empty result. */
  accountIds?: string[];
  /** Filter by `sessions.artist_id`. Composes with `accountIds`. */
  artistAccountId?: string;
}

const SELECT = `
  *,
  session:sessions!inner ( id, account_id, artist_id, status ),
  messages:chat_messages!inner ( id )
` as const;

const SELECT_FROM_SESSIONS = `
  id, account_id, artist_id, status,
  all_chats:chats!inner ( *, messages:chat_messages ( id ) ),
  last_chat:chats ( id )
` as const;

/** Supabase's default API row cap, so also the most chats the `chats` query returns. */
const MAX_ROWS = 1000;

/**
 * Lists chats joined to their owning session, newest first. Excludes archived
 * sessions and chats with no messages. Returns `null` on error so callers can
 * distinguish failure from an empty result.
 *
 * With `accountIds` it reads from `sessions` first: starting at `chats` makes
 * Postgres look up the session of every chat on the platform before it can
 * filter by account. The row cap can silently cut that read, so it is used
 * only when it proves complete: every counted session came back, and each
 * session's chats end with its last chat. Otherwise, or if it fails, `chats` is read,
 * where the database picks the newest chats before any cut. Rows read from
 * `sessions` carry one message id, not every id.
 */
export async function selectChatsWithSessions(params: SelectChatsWithSessionsParams = {}) {
  const { accountIds, artistAccountId } = params;

  if (accountIds !== undefined && accountIds.length === 0) {
    return [];
  }

  if (accountIds !== undefined) {
    let sessionsQuery = supabase
      .from("sessions")
      .select(SELECT_FROM_SESSIONS, { count: "estimated" })
      .in("account_id", accountIds)
      .neq("status", "archived");
    if (artistAccountId) {
      sessionsQuery = sessionsQuery.eq("artist_id", artistAccountId);
    }
    const { data, count, error } = await sessionsQuery
      .limit(MAX_ROWS)
      .order("id", { referencedTable: "all_chats" })
      .limit(1, { referencedTable: "all_chats.messages" })
      .order("id", { referencedTable: "last_chat", ascending: false })
      .limit(1, { referencedTable: "last_chat" });

    if (error) {
      console.error("[selectChatsWithSessions] sessions read failed, using chats:", error);
    }

    const sessions = data ?? [];
    // "estimated" is exact up to the server's row cap and always larger than it
    // beyond, so it never matches a read the cap cut, and it stops counting there
    // for huge accounts. With no cap it is a guess, so a full page is never trusted.
    const isComplete =
      !error &&
      sessions.length === count &&
      sessions.length < MAX_ROWS &&
      sessions.every(({ all_chats, last_chat }) => all_chats.at(-1)?.id === last_chat[0]?.id);
    const rows = sessions.flatMap(({ all_chats, last_chat: _lastChat, ...session }) =>
      all_chats.filter(chat => chat.messages.length > 0).map(chat => ({ ...chat, session })),
    );
    if (isComplete && rows.length < MAX_ROWS) {
      // Compared as text: Date would drop the microseconds Postgres orders by.
      return rows.sort((a, b) =>
        a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0,
      );
    }
  }

  let query = supabase.from("chats").select(SELECT).neq("session.status", "archived");
  if (accountIds !== undefined) {
    query = query.in("session.account_id", accountIds);
  }
  if (artistAccountId) {
    query = query.eq("session.artist_id", artistAccountId);
  }
  const { data, error } = await query.order("updated_at", { ascending: false });

  if (error) {
    console.error("[selectChatsWithSessions] error:", error);
    return null;
  }

  return data ?? [];
}
