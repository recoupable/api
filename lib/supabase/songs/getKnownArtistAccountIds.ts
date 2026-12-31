import supabase from "../serverClient";

/** Names per query. Imports with fewer artists use one lookup per name. */
const BATCH_SIZE = 25;

/** Rows to sample to learn how many the server will return. Well above a normal batch result. */
const SAMPLE_SIZE = 100;

/** Most names, and most encoded characters, in one existence check. Keeps its URL short. */
const CHECK_SIZE = 100;
const CHECK_LENGTH = 4000;

/**
 * Most rows one check reads. Every usable batch has fewer than SAMPLE_SIZE rows, and a check's
 * names span at most one batch more than fits evenly, so no usable import reaches this.
 */
const CHECK_ROWS = (CHECK_SIZE / BATCH_SIZE + 1) * SAMPLE_SIZE;

/** Characters `ilike` treats as a pattern, so the name can match unrelated accounts. */
const PATTERN = /[%_*\\]/;

/** Characters that are unsafe in a quoted filter. */
const UNSAFE_TO_QUOTE = /["\p{C}]/u;

/**
 * Finds, in batches, the account of each artist, but only if every artist in the
 * import already exists. If any may be missing it returns nothing, and the caller
 * looks up each name immediately before creating it. Skipping only some of those
 * lookups would bring overlapping imports to the same new artist closer together,
 * and both could then create it.
 *
 * A cheap exact-name check comes first, because the batches are expensive and are
 * wasted if a name turns out to be missing. It only decides whether to run them.
 *
 * Existing names whose answer could depend on order or on another name are left
 * out for the caller to look up alone: duplicated accounts, several artist links,
 * and names repeated apart from case or accents.
 *
 * Also returns nothing after a failed or possibly incomplete read, or if any name
 * contains a pattern character, because which account that matches can depend on
 * the order rows were stored in.
 *
 * @param names - Trimmed, distinct artist names
 * @returns Artist account id by name, for the unambiguous names only
 */
export async function getKnownArtistAccountIds(names: string[]): Promise<Map<string, string>> {
  const none = new Map<string, string>();
  if (names.length < BATCH_SIZE) return none;
  if (names.some(name => PATTERN.test(name) || UNSAFE_TO_QUOTE.test(name))) return none;

  const known = new Map<string, string>();
  const namesByKey = groupByLooseKey(names, name => name);

  try {
    if (!(await allExistExactly(names))) return none;

    // The server may cut off rows at a limit we don't know, which would hide duplicates.
    // It returned this many accounts here, so any shorter response is complete.
    const sample = await supabase.from("accounts").select("id").limit(SAMPLE_SIZE);
    const provenRows = sample.data?.length ?? 0;
    // The same limit cuts each account's links. At two or more, an account showing one link
    // really has one. Below that, no batch could be used.
    if (provenRows < 2) return none;

    for (let i = 0; i < names.length; i += BATCH_SIZE) {
      const batch = names.slice(i, i + BATCH_SIZE);
      const { data, error } = await supabase
        .from("accounts")
        .select(
          "id, name, account_artist_ids:account_artist_ids!account_artist_ids_account_id_fkey (artist_id)",
        )
        .or(batch.map(name => `name.ilike."${name}"`).join(","));

      if (error || !data || data.length >= provenRows) return none;

      const accountsByKey = groupByLooseKey(data, account => account.name ?? "");

      for (const name of batch) {
        const key = toLooseKey(name);
        const accounts = accountsByKey.get(key) ?? [];
        const account = accounts.find(({ name: n }) => n?.toLowerCase() === name.toLowerCase());
        if (!account) return none;

        const isAmbiguous =
          accounts.length > 1 ||
          account.account_artist_ids.length > 1 ||
          (namesByKey.get(key)?.length ?? 0) > 1;
        if (!isAmbiguous) known.set(name, account.account_artist_ids[0]?.artist_id ?? account.id);
      }
    }
  } catch (error) {
    console.error("[ERROR] Failed to look up known artists:", error);
    return none;
  }

  return known;
}

/**
 * Whether every name is stored exactly as given. Only names the server returned count,
 * so a cut-off response can hide a name but never make a missing one look present.
 */
async function allExistExactly(names: string[]): Promise<boolean> {
  const chunks = chunkForUrl(names);
  if (!chunks) return false;

  for (const chunk of chunks) {
    const { data, error } = await supabase
      .from("accounts")
      .select("name")
      .in("name", chunk)
      .limit(CHECK_ROWS);
    if (error || !data) return false;

    const found = new Set(data.map(account => account.name));
    if (!chunk.every(name => found.has(name))) return false;
  }

  return true;
}

/** Splits names by count and encoded length, or returns null if one name is too long. */
function chunkForUrl(names: string[]): string[][] | null {
  const chunks: string[][] = [];
  let used = 0;

  for (const name of names) {
    const length = new URLSearchParams({ "": `"${name}",` }).toString().length;
    if (length > CHECK_LENGTH) return null;

    const current = chunks.at(-1);
    if (current && current.length < CHECK_SIZE && used + length <= CHECK_LENGTH) {
      current.push(name);
      used += length;
    } else {
      chunks.push([name]);
      used = length;
    }
  }

  return chunks;
}

/** Ignores case and accents. Looser than Postgres case folding, so no match is missed. */
function toLooseKey(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().toLowerCase();
}

/** Groups items whose names could match each other. */
function groupByLooseKey<T>(items: T[], getName: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = toLooseKey(getName(item));
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}
