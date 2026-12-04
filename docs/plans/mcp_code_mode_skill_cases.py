"""Guide reads through the same search tool that returns workflow previews."""


def skill_cases():
    read = {"skill": "release-guide"}
    guide = {"skill": "release-guide", "file": "SKILL.md"}
    for reason, request in [
        ("list", {}), ("topic", {"query": "release"}), ("next page", {"cursor": "next"}),
        ("instructions", read),
        ("supporting text", {**read, "file": "references/guide.md"}),
        ("supporting binary", {**read, "file": "assets/template.pdf"}),
        ("longest name", {"skill": "a" * 64}),
    ]:
        yield "search", "input", True, reason, request
    for reason, request in [
        ("relative file without skill", {"file": "SKILL.md"}),
        ("query with selected skill", {"query": "release", **read}),
        ("exact id with selected skill", {"id": "release-guide", **read}),
        ("cursor with selected skill", {"cursor": "next", **read}),
        ("offset with selected skill", {"offset": 0, **read}),
        ("empty name", {"skill": ""}), ("invalid name", {"skill": "unknown/../name"}),
        ("long name", {"skill": "a" * 65}), ("long query", {"query": "q" * 201}),
        ("negative offset", {"offset": -1}), ("fractional offset", {"offset": 0.5}),
        ("empty file", {**read, "file": ""}), ("long file", {**read, "file": "a" * 1025}),
        ("caller selects audience", {**read, "audience": "all"}),
        ("caller selects account", {**read, "accountId": "other"}),
        ("caller supplies resource URI", {"uri": "skill://release-guide/SKILL.md"}),
    ]:
        yield "search", "input", False, reason, request
    response = {"revision": "v1", "guide": guide}
    yield "search", "output", True, "structured guide result", response
    for label, invalid in [
        ("guide result lacks revision", {"guide": guide}),
        ("guide metadata lacks file", {**response, "guide": read}),
        ("guide metadata contains body", {**response, "guide": {**guide, "text": "contents"}}),
        ("guide result has discovery items", {**response, "items": []}),
        ("guide result has next cursor", {**response, "nextCursor": "secret"}),
        ("guide result has no discriminator", {"revision": "v1"}),
    ]:
        yield "search", "output", False, label, invalid
