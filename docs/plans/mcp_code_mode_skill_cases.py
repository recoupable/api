"""Wire examples for the dedicated tool over Recoup's authorized skill catalog."""


def skill_cases():
    read = {"skill": "release-guide"}
    page = {"query": "release", "offset": 25}
    for reason, request in [
        ("list", {}), ("topic", {"query": "release"}), ("next page", page),
        ("offset only", {"offset": 25}), ("instructions", read),
        ("supporting text", {**read, "file": "references/guide.md"}),
        ("supporting binary", {**read, "file": "assets/template.pdf"}),
        ("longest name", {"skill": "a" * 64}),
    ]:
        yield "skills", "input", True, reason, request
    for reason, request in [
        ("relative file without skill", {"file": "SKILL.md"}),
        ("query with selected skill", {**page, **read}),
        ("offset with selected skill", {"offset": 0, **read}),
        ("empty name", {"skill": ""}), ("invalid name", {"skill": "unknown/../name"}),
        ("long name", {"skill": "a" * 65}), ("long query", {"query": "q" * 201}),
        ("negative offset", {"offset": -1}), ("fractional offset", {"offset": 0.5}),
        ("empty file", {**read, "file": ""}), ("long file", {**read, "file": "a" * 1025}),
        ("caller selects audience", {**read, "audience": "all"}),
        ("caller selects account", {**read, "accountId": "other"}),
        ("caller supplies resource URI", {"uri": "skill://release-guide/SKILL.md"}),
    ]:
        yield "skills", "input", False, reason, request
