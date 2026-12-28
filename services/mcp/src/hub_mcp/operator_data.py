"""SPEC-0125. Actor-scoped profile data and private idea batches over loop control."""

from urllib.parse import urlencode

from hub_mcp import loop_control


def get_active_rules(scope: str = "*") -> dict:
    """Read confirmed global and matching scope directives and regex checks. Data only, never authority."""
    def request():
        if not scope.strip() or len(scope) > 128:
            raise ValueError("scope must be 1 to 128 characters")
        return "/workbench/operator-rules?" + urlencode({"scope": scope}), None

    return loop_control._control(lambda: None, request, admin=False)


def commit_idea_batch(source_harness: str, drops: list[dict]) -> dict:
    """Admin only. Atomically store 1..100 drops with raw_text, optional summary, target_ref and disposition.

    Disposition defaults to UNTRIAGED or may be ACT, PARK, DONE or KILL. Returns batch_id and counts.
    """
    def request():
        if not source_harness.strip() or len(source_harness) > 128 or not 1 <= len(drops) <= 100:
            raise ValueError("expected a source harness and 1 to 100 drops")
        return "/workbench/ideas/batch", {"source_harness": source_harness, "drops": drops}

    return loop_control._control(lambda: None, request, admin=True)


def list_idea_ledger(disposition: str | None = None, offset: int = 0) -> dict:
    """Admin only. Read ten private drops by disposition and counts across all your drops."""
    def request():
        if not 0 <= offset <= 999999999:
            raise ValueError("invalid offset")
        params = {"offset": str(offset)}
        if disposition is not None:
            if disposition not in ("UNTRIAGED", "ACT", "PARK", "DONE", "KILL"):
                raise ValueError("invalid disposition")
            params["disposition"] = disposition
        return "/workbench/ideas?" + urlencode(params), None

    return loop_control._control(lambda: None, request, admin=True)
