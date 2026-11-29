"""Examples for an in-memory model of exact completion. No calls reach a provider."""

from mcp_code_mode_resume import SavedStep


def resume_cases():
    saved = ("op-1", "args-digest", "receipt-1")
    for label, facts, expected in [
        ("waiting for approval", {"decision": "pending"}, ("approval_required", [], 0)),
        ("API denied", {"decision": "denied"}, ("denied", [], 0)),
        ("approval expired", {"decision": "expired"}, ("expired", [], 0)),
        ("account access revoked", {"authorized": False}, ("denied", [], 0)),
        ("approved and the API still needs completion", {}, ("continued", [saved], 1)),
        ("API already applied the change", {"api_state": "applied"}, ("continued", [], 1)),
        ("provider outcome ambiguous", {"api_state": "unknown"}, ("unknown_outcome", [], 0)),
        ("another caller holds the claim", {"api_state": "claimed"}, ("running", [], 0)),
        ("API applied without a safe JS continuation",
         {"api_state": "applied", "safe_checkpoint": False}, ("step_settled", [], 0)),
        ("exact completion without a safe JS continuation",
         {"safe_checkpoint": False}, ("step_settled", [saved], 0)),
        ("completion response lost without evidence",
         {"completion_acknowledged": False}, ("unknown_outcome", [saved], 0)),
    ]:
        step = SavedStep(saved, **facts)
        state = step.continue_with("resume")
        yield label, (state, step.calls, step.continuations), expected

    for label, methods, states, calls, continuations in [
        ("lookup by key and run ID only observes", ["status", "status"], ["observed"] * 2, [], 0),
        ("one exact step claimed by a retried resume",
         ["resume", "resume"], ["continued", "continued"], [saved], 1),
        ("compatibility completion first and resume after",
         ["commit", "resume"], ["step_settled", "continued"], [saved], 1),
        ("resume wins the shared claim and commit follows",
         ["resume", "commit"], ["continued", "step_settled"], [saved], 1),
    ]:
        step = SavedStep(saved)
        outcomes = [step.continue_with(method) for method in methods]
        yield label, (outcomes, step.calls, step.continuations), (states, calls, continuations)

    step = SavedStep(saved, completion_acknowledged=False)
    outcomes = [step.continue_with(method) for method in ("resume", "commit", "resume")]
    yield "uncertain dispatch remains single", (outcomes, step.calls), (["unknown_outcome"] * 3, [saved])
