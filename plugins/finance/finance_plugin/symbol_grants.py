"""The finance-market-data scope: the symbols an invocation may read."""

from collections.abc import Iterable

from plugin_runtime.formatting import normalize_symbol

_RESOURCE = "finance-market-data"


def granted_symbols(invocation: dict) -> list[str]:
    """Return the scope's symbols trimmed, upper-cased and deduplicated, in scope order."""
    allowed = invocation.get("resourceBindings", {}).get(_RESOURCE, {}).get("allowedSymbols")
    if _RESOURCE not in invocation.get("resourceGrants", []) or not isinstance(allowed, list):
        raise ValueError("finance_resource_not_granted")
    return [symbol for symbol in dict.fromkeys(map(normalize_symbol, allowed)) if symbol]


def require_granted(invocation: dict, symbols: Iterable[str]) -> None:
    """Requested symbols compare in the same trimmed, upper-cased form as the scope."""
    granted = granted_symbols(invocation)
    if any(normalize_symbol(symbol) not in granted for symbol in symbols):
        raise ValueError("finance_symbol_not_granted")
