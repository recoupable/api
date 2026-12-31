import type { GlobalSkillRef } from "@/lib/skills/globalSkillRef";

/** Names that install into a folder of exactly the same name: no globs, no leading dash. */
const PLAIN_SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Groups refs so each source repo is downloaded once instead of once per skill.
 *
 * Running the groups in order leaves the same files as installing the refs one
 * by one. Skills with the same name share a folder, so the last one installed
 * wins; a ref therefore only joins an earlier group when nothing in between
 * could write to its folder. Names that are not plain always stand alone.
 *
 * @param refs - Validated, deduped refs in install order.
 * @returns Non-empty groups, each from a single source, in install order.
 */
export function groupGlobalSkillRefs(refs: GlobalSkillRef[]): GlobalSkillRef[][] {
  const groups: GlobalSkillRef[][] = [];

  for (const ref of refs) {
    const source = ref.source.toLowerCase();
    const index = groups.findLastIndex(
      group =>
        group[0].source.toLowerCase() === source ||
        group.some(
          other => other.skillName === ref.skillName || !PLAIN_SKILL_NAME.test(other.skillName),
        ),
    );
    const group = groups[index];
    const canJoin =
      group?.[0].source.toLowerCase() === source &&
      PLAIN_SKILL_NAME.test(ref.skillName) &&
      PLAIN_SKILL_NAME.test(group[0].skillName);

    if (canJoin) group.push(ref);
    else groups.push([ref]);
  }

  return groups;
}
