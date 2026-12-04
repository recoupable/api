"""Check discovery and file results against independent, synthetic authorized catalog data."""

import base64
import json


def wire_bytes(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def valid_discovery(page, allowed_ops, allowed_skills, *, exact=False, next_cursor=None):
    if "items" not in page or page.get("nextCursor") != next_cursor:
        return False
    if wire_bytes(page) > (12 if exact else 4) * 1024:
        return False
    for item in page["items"]:
        if "skill" in item:
            if allowed_skills.get(item["skill"]) != item["summary"]:
                return False
        else:
            op = allowed_ops.get(item["id"])
            if op is None or (item["summary"], item["effect"]) != (op["summary"], op["effect"]):
                return False
            if "detail" in item and (not exact or item["detail"] != op.get("detail")):
                return False
    return True


def valid_file(request, envelope, manifest, byte_limit):
    """A successful file read returns exact metadata and one authorized MCP content block."""
    structured = envelope.get("structuredContent")
    name, file = request["skill"], request.get("file", "SKILL.md")
    if not isinstance(structured, dict) or structured.get("guide") != {"skill": name, "file": file}:
        return False
    entry = manifest.get((name, file))
    if entry is None:
        return False
    uri, raw = entry
    if len(raw) > byte_limit or wire_bytes(envelope) > byte_limit or envelope.get("isError", False):
        return False
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = None
    if text is not None and "\x00" not in text:
        expected = {"type": "text", "text": text}
    else:
        blob = base64.b64encode(raw).decode("ascii")
        expected = {"type": "resource", "resource": {"uri": uri, "blob": blob}}
    return envelope.get("content") == [expected]
