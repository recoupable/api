"""Positive and negative examples for the proposed direct tool contracts."""

from mcp_code_mode_execution_cases import execute_cases, status_cases
from mcp_code_mode_search_cases import search_cases
from mcp_code_mode_skill_cases import skill_cases


def act_cases():
    """The API resolves authority from the account connection outside the guest."""
    call = {"id": "projects.createTask", "args": {"title": "Demo"}, "options": {"requestKey": "step-1"}}
    yield True, "qualified shape", call
    yield False, "missing options", {"id": call["id"], "args": call["args"]}
    yield False, "missing step key", {**call, "options": {}}
    yield False, "empty step key", {**call, "options": {"requestKey": ""}}
    yield False, "oversized step key", {**call, "options": {"requestKey": "k" * 97}}
    yield False, "guest approval override", {**call, "options": {"requestKey": "step-1", "approved": True}}
    yield False, "guest authority override", {**call, "grant": "other"}
    for field in ("accountId", "workerCredential", "approvalId"):
        yield False, f"guest supplies {field}", {**call, "options": {"requestKey": "step-1", field: "other"}}


def contract_cases(action_capable):
    yield from search_cases()
    yield from skill_cases()
    yield from execute_cases(action_capable)
    yield from status_cases(action_capable)


def refusal_cases():
    block = {"type": "text", "text": '{"code":"not_admitted","retry":"reconnect","traceId":"trace-0"}'}
    refusal = {"isError": True, "content": [block]}
    yield True, "legacy pre-admission tool error", refusal
    yield True, "modern pre-admission tool error", {**refusal, "resultType": "complete"}
    yield False, "fabricated structured run", {**refusal, "structuredContent": {"state": "failed"}}
    yield False, "not a tool error", {**refusal, "isError": False}
    yield False, "unbounded payload", {**refusal, "content": [{**block, "text": "x" * 1025}]}
    yield False, "malformed JSON", {**refusal, "content": [{**block, "text": "invalid"}]}
    yield False, "raw personal data", {
        **refusal, "content": [{**block, "text": '{"code":"denied","retry":"never","traceId":"t","private":"demo"}'}]
    }
