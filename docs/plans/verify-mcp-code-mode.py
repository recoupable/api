"""Verify the proposed direct MCP descriptors and their reference token budget.

Requires jsonschema and tiktoken (reference versions 4.26.0 and 0.14.0).
Preload tiktoken's official o200k_base vocabulary. For a custom cache, set
TIKTOKEN_CACHE_DIR to its directory before running this script. No credentials
or live Recoup server are needed.
"""

import hashlib
import json
import os
import sys
import tempfile
from importlib.metadata import version
from pathlib import Path

import tiktoken
from jsonschema import Draft202012Validator
from referencing import Registry

from mcp_code_mode_cases import act_cases, refusal_cases
from mcp_code_mode_discovery_checks import discovery_checks
from mcp_code_mode_recovery import recovery_cases, valid_recovery
from mcp_code_mode_resume_cases import resume_cases
from mcp_code_mode_startup import report_startup_size
from mcp_code_mode_startup_cases import PAGES, SUMMARIES, startup_cases
from mcp_code_mode_validation import valid_preadmission_refusal, verify_profile

MANIFEST = Path(__file__).with_name("mcp-code-mode-tools.json")
TOKEN_LIMIT = 1_500
VOCABULARY_URL = "https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken"
VOCABULARY_SHA256 = "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d"


def cached_encoding():
    default_dir = Path(tempfile.gettempdir()) / "data-gym-cache"
    cache_dir = os.environ.get("TIKTOKEN_CACHE_DIR", os.environ.get("DATA_GYM_CACHE_DIR", default_dir))
    cache_key = hashlib.sha1(VOCABULARY_URL.encode()).hexdigest()
    cache_file = Path(cache_dir) / cache_key
    if not cache_dir or not cache_file.is_file():
        raise ValueError(f"Preload the official o200k_base vocabulary in {cache_file}.")
    if hashlib.sha256(cache_file.read_bytes()).hexdigest() != VOCABULARY_SHA256:
        raise ValueError(f"Vocabulary digest mismatch in {cache_file}.")
    return tiktoken.get_encoding("o200k_base")


def main():
    fixture = json.loads(MANIFEST.read_text(encoding="utf-8"))
    search, execute = fixture["tools"]
    read_execute = {**execute, **fixture["readOnlyExecute"]}
    profiles = [
        ("Read only", [search, read_execute], False),
        ("Account action", [search, execute], True),
    ]
    encoding = cached_encoding()
    print(f"tiktoken {version('tiktoken')}, {encoding.name}")
    failures = []
    for profile, tools, action_capable in profiles:
        schemas, cases, mismatches = verify_profile(tools, action_capable)
        failures.extend(f"{profile}: {message}" for message in mismatches)
        wire = json.dumps({"tools": tools}, ensure_ascii=False, separators=(",", ":"))
        tokens = len(encoding.encode_ordinary(wire))
        print(f"{profile}: {len(tools)} descriptors, {schemas} schemas, {cases} cases, "
              f"{len(wire.encode('utf-8')):,} bytes, {tokens:,} tokens")
        if tokens > TOKEN_LIMIT:
            failures.append(f"{profile} exceeds the {TOKEN_LIMIT:,}-token gate.")
    report_startup_size(PAGES, SUMMARIES, encoding)
    schema = fixture["actRequest"]
    Draft202012Validator.check_schema(schema)
    act_validator = Draft202012Validator(schema, registry=Registry())
    cases = list(act_cases())
    for valid, label, request in cases:
        if act_validator.is_valid(request) != valid:
            failures.append(f"Guest act request ({label}): expected {'valid' if valid else 'invalid'}")
    print(f"Guest act RPC: 1 schema, {len(cases)} cases (excluded from MCP descriptor counts)")
    action_output = Draft202012Validator(execute["outputSchema"], registry=Registry())
    recoveries = list(recovery_cases())
    for valid, label, run_id, ledger_steps, payload in recoveries:
        accepted = action_output.is_valid(payload) and valid_recovery(payload, run_id, ledger_steps)
        if accepted != valid:
            failures.append(f"Broker recovery ({label}): expected {'valid' if valid else 'invalid'}")
    print(f"Broker recovery: {len(recoveries)} cases (conditional status projection)")
    search_output = Draft202012Validator(search["outputSchema"], registry=Registry())
    for family, examples in [("API approval continuation", resume_cases()),
                             ("Native Skills before first task", startup_cases()),
                             ("Scoped search and guide reads", discovery_checks(search_output))]:
        simulated = list(examples)
        for label, actual, expected in simulated:
            if actual != expected:
                failures.append(f"{family} ({label}): {actual!r} differs from {expected!r}")
        print(f"{family}: {len(simulated)} simulated cases")
    refusals = list(refusal_cases())
    for valid, label, envelope in refusals:
        if valid_preadmission_refusal(envelope) != valid:
            failures.append(f"Pre-admission refusal ({label}): expected {'valid' if valid else 'invalid'}")
    print(f"Pre-admission MCP tool errors: {len(refusals)} cases")
    for failure in failures:
        print(failure, file=sys.stderr)
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
