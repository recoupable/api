"""Synthetic host receipts for a cold connection with two native Skills pages."""

from hashlib import sha256

from mcp_code_mode_startup import valid_startup


def skill(name, description, supporting=False):
    prefix = f"skill://recoup/{name}/"
    guide = f"---\nname: {name}\ndescription: {description}\n---\nFollow the guide for {name}."
    files = {prefix + "SKILL.md": guide.encode()}
    if supporting:
        files[prefix + "references/example.txt"] = b"An example requested later."
    resources = [
        {"uri": uri, "size": len(raw), "digest": "sha256:" + sha256(raw).hexdigest()}
        for uri, raw in files.items()
    ]
    return {"uri": prefix + "SKILL.md", "frontmatter": {"name": name, "description": description},
            "resources": resources}, files


def list_page(cursor, skills, next_cursor=None):
    page = {"resultType": "complete", "ttlMs": 0, "cacheScope": "private", "skills": skills}
    if next_cursor:
        page["nextCursor"] = next_cursor
    return ("skills/list", cursor, page)


CATALOG, CATALOG_FILES = skill("catalog", "Review a recording", supporting=True)
RELEASE, _ = skill("release", "Prepare a release")
STAFF, _ = skill("staff-review", "Internal workflow")
PUBLIC = [CATALOG, RELEASE]
SUMMARIES = [entry["frontmatter"] for entry in PUBLIC]
PAGES = [list_page(None, [CATALOG], "page-two"), list_page("page-two", [RELEASE])]


def startup_cases():
    ready = ("host.ready", SUMMARIES)
    task = ("first_task",)
    model = ("first_model_input", SUMMARIES)
    first = [*PAGES, ready, task, model]
    guide, example = CATALOG_FILES

    def demand(uri):
        return [("need_file", uri), ("resources/read", uri, CATALOG_FILES[uri])]

    for label, trace, valid in [
        ("all authorized names before first task", first, True),
        ("model order independent", [*PAGES, ready, task, ("first_model_input", SUMMARIES[::-1])], True),
        ("guide alone selected", first + demand(guide), True),
        ("support chosen after guide", first + demand(guide) + demand(example), True),
        ("wire receipt alone", PAGES, False),
        ("host registry but no first-model proof", [*PAGES, ready, task], False),
        ("page two silently dropped", [PAGES[0], ready, task, model], False),
        ("server ended early despite known audience", [list_page(None, [CATALOG]), ready, task, model], False),
        ("wrong continuation", [PAGES[0], list_page("wrong", [RELEASE]), ready, task, model], False),
        ("duplicate entries", [list_page(None, [CATALOG, CATALOG, RELEASE]), ready, task, model], False),
        ("staff in wire catalog", [list_page(None, [*PUBLIC, STAFF]), ready, task, model], False),
        ("staff in model prompt", [*PAGES, ready, task, ("first_model_input", [*SUMMARIES, STAFF["frontmatter"]])], False),
        ("last-page model summary missing", [*PAGES, ready, task, ("first_model_input", SUMMARIES[:1])], False),
        ("manifests in model prompt", [*PAGES, ready, task, ("first_model_input", PUBLIC)], False),
        ("task precedes host readiness", [*PAGES, task, ready, model], False),
        ("model must search first", [*PAGES, ready, task, ("tools/call", "search"), model], False),
        ("body read on connect", [*PAGES, demand(guide)[1], ready, task, model], False),
        ("supporting file prefetched on activation", first + demand(guide) + [demand(example)[1]], False),
        ("file substituted after demand", first + [("need_file", guide), demand(example)[1]], False),
        ("wrong file bytes", first + [("need_file", guide), ("resources/read", guide, b"wrong")], False),
    ]:
        yield label, valid_startup(trace, PUBLIC), valid
    empty = [list_page(None, []), ("host.ready", []), task, ("first_model_input", [])]
    yield "empty eligible inventory", valid_startup(empty, []), True
