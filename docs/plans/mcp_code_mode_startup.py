"""Validate a normalized native Skills startup trace against a known static test catalog."""

import hashlib
import json


def valid_startup(trace, authorized_entries):
    """The trace omits unrelated host events and retains all skill-derived input and reads."""
    by_uri = {entry["uri"]: entry for entry in authorized_entries}
    expected = sorted(
        (entry["frontmatter"]["name"], entry["frontmatter"]["description"])
        for entry in authorized_entries
    )
    resources = {item["uri"]: item for entry in authorized_entries for item in entry["resources"]}
    seen, cursors = set(), set()
    events = iter(trace)
    cursor = None
    while True:
        event = next(events, ())
        if len(event) != 3 or event[:2] != ("skills/list", cursor):
            return False
        page = event[2]
        if page["cacheScope"] != "private" or page["resultType"] != "complete":
            return False
        for entry in page["skills"]:
            uri = entry["uri"]
            if uri in seen or by_uri.get(uri) != entry:
                return False
            seen.add(uri)
        cursor = page.get("nextCursor")
        if cursor is None:
            break
        if cursor in cursors:
            return False
        cursors.add(cursor)
    if seen != by_uri.keys():
        return False

    for phase in ("host.ready", "first_task", "first_model_input"):
        event = next(events, ())
        if phase == "first_task":
            if event != (phase,):
                return False
            continue
        if len(event) != 2 or event[0] != phase:
            return False
        pairs = []
        for row in event[1]:
            if set(row) != {"name", "description"}:
                return False
            pairs.append((row["name"], row["description"]))
        if sorted(pairs) != expected:
            return False

    for event in events:
        if len(event) != 2 or event[0] != "need_file" or event[1] not in resources:
            return False
        uri = event[1]
        read = next(events, ())
        if len(read) != 3 or read[:2] != ("resources/read", uri):
            return False
        raw = read[2]
        resource = resources[uri]
        if len(raw) != resource["size"] or "sha256:" + hashlib.sha256(raw).hexdigest() != resource["digest"]:
            return False
    return True


def report_startup_size(pages, summaries, encoding):
    """Report a reproducible projection separately from tool descriptors or hosted prompt usage."""
    def compact(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    result_bytes = sum(len(compact(event[2]).encode("utf-8")) for event in pages)
    projection = compact(summaries)
    print(f"Synthetic native Skills startup: {len(pages)} list pages, {result_bytes:,} result bytes; "
          f"{len(summaries)} model-facing names/descriptions, {len(projection.encode('utf-8')):,} bytes, "
          f"{len(encoding.encode_ordinary(projection)):,} reference tokens (outside descriptor gate)")
