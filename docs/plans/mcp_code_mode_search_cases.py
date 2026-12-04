"""Examples for distinct operation and skill previews returned by one search."""

from itertools import combinations


def search_cases():
    search = {"query": "catalogs", "id": "catalogs.listOwned", "cursor": "next"}
    for key, value in search.items():
        yield "search", "input", True, key, {key: value}
    for left, right in combinations(search, 2):
        yield "search", "input", False, f"{left} and {right}", {left: search[left], right: search[right]}
    yield "search", "input", False, "exact preview mixed with file read", {"id": "guide", "file": "SKILL.md"}
    yield "search", "input", False, "caller selects audience", {"query": "guide", "audience": "all"}
    yield "search", "input", False, "caller requests a kind filter", {"query": "guide", "kind": "skills"}
    yield "search", "input", True, "list allowed guides", {}
    op = {"id": "catalogs.listOwned", "summary": "List owned catalogs", "effect": "read"}
    skill = {"skill": "catalogs", "summary": "How to review label catalogs"}
    for label, items in [
        ("operation only", [op]), ("skill only", [skill]), ("no matches", []),
        ("one of each", [op, skill]), ("same name, distinct kinds", [{**op, "id": "catalogs"}, skill]),
        ("exact operation contract", [{**op, "detail": {"input": {"type": "object"}}}]),
    ]:
        yield "search", "output", True, label, {"revision": "v1", "items": items}
    for key in op:
        incomplete = {k: v for k, v in op.items() if k != key}
        yield "search", "output", False, f"operation missing {key}", {"revision": "v1", "items": [incomplete]}
    for label, item in [
        ("skill missing summary", {"skill": "guide"}), ("no result discriminator", {"summary": "guide"}),
        ("skill also includes operation id", {**skill, "id": "catalogs"}),
        ("skill also includes effect", {**skill, "effect": "read"}),
        ("skill with contract detail", {**skill, "detail": {}}),
        ("skill with guide body", {**skill, "content": "# Instructions"}),
        ("skill with file", {**skill, "file": "SKILL.md"}),
        ("name rejected by guide reader", {**skill, "skill": "catalog/../../file"}),
        ("oversized name", {**skill, "skill": "a" * 65}),
        ("oversized summary", {**skill, "summary": "s" * 513}),
        ("invalid operation effect", {**op, "effect": "instruction"}),
    ]:
        yield "search", "output", False, label, {"revision": "v1", "items": [item]}
    yield "search", "output", False, "combined page cap", {"revision": "v1", "items": [op] * 5 + [skill] * 4}
