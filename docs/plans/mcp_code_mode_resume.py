"""In-memory spec model of one API-owned effect and one recorded continuation."""

from dataclasses import dataclass, field


@dataclass
class SavedStep:
    effect: tuple[str, str, str]  # Operation, canonical argument digest and stable receipt.
    authorized: bool = True
    decision: str = "approved"
    api_state: str = "needs_completion"
    safe_checkpoint: bool = True
    completion_acknowledged: bool = True
    calls: list = field(default_factory=list)
    continuations: int = 0

    def continue_with(self, method):
        """Model a serialized step claim after the caller's receipt and scope are verified."""
        if not self.authorized:
            return "denied"
        if method == "status":
            return "observed"
        if method not in ("resume", "commit"):
            raise ValueError(f"Unknown fixture method {method}")
        if self.api_state == "unknown":
            return "unknown_outcome"
        if self.api_state == "claimed":
            return "running"
        if self.api_state == "needs_completion":
            if self.decision == "pending":
                return "approval_required"
            if self.decision in ("denied", "expired"):
                return self.decision
            if self.decision != "approved":
                raise ValueError(f"Unknown fixture decision {self.decision}")
            self.api_state = "claimed"
            self.calls.append(self.effect)
            if not self.completion_acknowledged:
                self.api_state = "unknown"
                return "unknown_outcome"
            self.api_state = "applied"
        if self.api_state != "applied":
            raise ValueError(f"Unknown fixture completion state {self.api_state}")
        if method == "commit" or not self.safe_checkpoint:
            return "step_settled"
        if not self.continuations:
            self.continuations += 1
        return "continued"
