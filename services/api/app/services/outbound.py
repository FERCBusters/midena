"""The one way MIDENA's integrations open an HTTP client to an outside service.

Every destination is fixed (Google) or set by the operator (the AI provider),
so a client verifies TLS certificates and hostnames, follows no redirects
(a redirect could carry the credentials elsewhere) and ignores the proxy
environment (HTTP_PROXY, HTTPS_PROXY, NETRC and the like), whatever the
container inherits. ``tests/test_outbound_contract.py`` refuses any other
client construction under ``app/``.
"""

from __future__ import annotations

from typing import Any

import httpx2 as httpx


def client_options(timeout_seconds: float) -> dict[str, Any]:
    """Keyword arguments for ``httpx.Client`` or ``httpx.AsyncClient``."""
    return {
        "timeout": httpx.Timeout(timeout_seconds),
        "follow_redirects": False,
        "verify": True,
        "trust_env": False,
    }
