/** Characters PostgREST and Postgres treat specially in an `ilike` value. */
const ILIKE_PATTERN = /[%_*\\]/;

/**
 * Splits artist names into ordered groups whose members cannot match each other
 * through `ilike`, so each group can be resolved concurrently without two names
 * creating the same account.
 *
 * A name that repeats an earlier one apart from case starts a new group, and a
 * name containing a pattern character gets a group of its own. The comparison
 * also ignores accents: it only has to be at least as loose as Postgres case
 * folding, and a false match costs one extra group.
 *
 * @param names - Trimmed artist names
 * @returns The names in their original order, split into groups to run in turn
 */
export function groupIndependentArtistNames(names: string[]): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  let keys = new Set<string>();

  const closeGroup = () => {
    if (group.length > 0) groups.push(group);
    group = [];
    keys = new Set();
  };

  for (const name of names) {
    if (ILIKE_PATTERN.test(name)) {
      closeGroup();
      groups.push([name]);
      continue;
    }

    const key = name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toUpperCase()
      .toLowerCase();
    if (keys.has(key)) closeGroup();
    group.push(name);
    keys.add(key);
  }
  closeGroup();

  return groups;
}
