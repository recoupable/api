import supabase from "@/lib/supabase/serverClient";

/**
 * Finds whether any chat in a session is streaming, returning at most one id.
 * The filter runs in the database, so the result does not depend on how many
 * chats the session has or on the API's maximum rows per response.
 *
 * @param sessionId - The session to check.
 * @returns One matching id, [] when no chat is streaming, or null when that
 *   could not be established.
 */
export async function selectChatIdsWithActiveStream(
  sessionId: string,
): Promise<{ id: string }[] | null> {
  const { data, error } = await supabase
    .from("chats")
    .select("id")
    .eq("session_id", sessionId)
    .not("active_stream_id", "is", null)
    .limit(1);

  if (error || !Array.isArray(data)) {
    console.error("[selectChatIdsWithActiveStream] error:", error ?? "unexpected response");
    return null;
  }
  return data;
}
