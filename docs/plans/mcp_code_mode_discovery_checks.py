"""Offline catalog-audience and result-envelope checks, using synthetic grants and files."""

from mcp_code_mode_discovery import valid_discovery, valid_file


def discovery_checks(output_schema):
    op = {"id": "catalog", "summary": "List catalog entries", "effect": "read"}
    guide = {"skill": "catalog", "summary": "Review a recording"}
    staff = {"skill": "staff-review", "summary": "Internal workflow"}
    ops = {op["id"]: {**op, "detail": {"input": {}}}}
    public = {guide["skill"]: guide["summary"]}
    both = {**public, staff["skill"]: staff["summary"]}
    detail = {**op, "detail": {"input": {}}}
    for valid, label, skills, allowed_ops, items, exact, cursor in [
        (True, "mixed public catalog", public, ops, [op, guide], False, None),
        (True, "exact identity collision", public, ops, [detail, guide], True, None),
        (True, "staff guidance via entitled catalog", both, ops, [staff], True, None),
        (True, "ordinary read-only account", {}, ops, [op], False, None),
        (True, "hidden or missing exact hit", public, {}, [], True, None),
        (False, "public sees staff hit", public, ops, [staff], False, None),
        (False, "selected context sees guide", {}, ops, [guide], True, None),
        (False, "inaccessible operation with same name as guide", public, {}, [op], True, None),
        (False, "topic inlines contract", public, ops, [detail], False, None),
        (False, "body disguised as guide summary", public, ops, [{**guide, "summary": "# Full guide"}], False, None),
        (False, "hidden item changes cursor", public, ops, [op, guide], False, "unwarranted"),
    ]:
        page = {"revision": "v1", "items": items}
        if cursor:
            page["nextCursor"] = cursor
        yield label, output_schema.is_valid(page) and valid_discovery(
            page, allowed_ops, skills, exact=exact
        ), valid

    name = guide["skill"]
    raw, text_file, binary_file = b"Read the recording.", "SKILL.md", "assets/sample.bin"
    uri = f"skill://{name}/{binary_file}"
    manifest = {(name, text_file): (f"skill://{name}/{text_file}", raw), (name, binary_file): (uri, b"\xff")}
    text_block = {"type": "text", "text": raw.decode()}
    binary_block = {"type": "resource", "resource": {"uri": uri, "blob": "/w=="}}
    for valid, label, file, files, blocks, budget, metadata_file in [
        (True, "default guide with structured metadata", None, manifest, [text_block], 256, text_file),
        (True, "exact supporting binary", binary_file, manifest, [binary_block], 256, binary_file),
        (False, "guide permission revoked since discovery", None, {}, [text_block], 256, text_file),
        (False, "missing packaged file", "../SKILL.md", manifest, [text_block], 256, "../SKILL.md"),
        (False, "success lacks content", None, manifest, [], 256, text_file),
        (False, "wrong metadata file", None, manifest, [text_block], 256, binary_file),
        (False, "multiple full bodies", None, manifest, [text_block, text_block], 256, text_file),
        (False, "foreign embedded URI", binary_file, manifest, [
            {"type": "resource", "resource": {"uri": "skill://staff/private", "blob": "/w=="}}
        ], 256, binary_file),
        (False, "file exceeds runtime budget", None, manifest, [text_block], 1, text_file),
    ]:
        request = {"skill": name}
        if file is not None:
            request["file"] = file
        structured = {"revision": "v1", "guide": {"skill": name, "file": metadata_file}}
        envelope = {"structuredContent": structured, "content": blocks}
        yield label, output_schema.is_valid(structured) and valid_file(request, envelope, files, budget), valid
