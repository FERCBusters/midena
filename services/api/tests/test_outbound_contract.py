"""Every HTTP client MIDENA opens to an outside service is built from
``app.services.outbound.client_options``: TLS verified, no redirects, and no
proxy environment. A hand-rolled client (or a module-level ``httpx.get``,
which builds one that reads HTTP_PROXY) is refused wherever it appears."""

from __future__ import annotations

import ast
from pathlib import Path

import httpx2 as httpx
import pytest
from app.services import outbound

APP = Path(__file__).resolve().parents[1] / "app"
HOME = APP / "services" / "outbound.py"
_CLIENTS = {"Client", "AsyncClient"}
_SHORTCUTS = {"get", "post", "put", "patch", "delete", "head", "options"}
_SHORTCUTS |= {"request", "stream"}
_LIBRARIES = {"requests", "aiohttp", "urllib3", "urllib.request", "http.client"}


def _offences(source: str) -> list[str]:
    """Where ``source`` opens an outbound client other than through
    ``client_options``."""
    tree = ast.parse(source)
    httpx_names = {"httpx", "httpx2"}
    found: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name in _LIBRARIES:
                    found.append(f"line {node.lineno}: imports {alias.name}")
                if alias.name in {"httpx", "httpx2"}:
                    httpx_names.add(alias.asname or alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.module in _LIBRARIES:
                found.append(f"line {node.lineno}: imports {node.module}")
            if node.module in {"httpx", "httpx2"}:
                found.append(f"line {node.lineno}: imports names from httpx")
        elif isinstance(node, ast.Call):
            func = node.func
            if not (
                isinstance(func, ast.Attribute)
                and isinstance(func.value, ast.Name)
                and func.value.id in httpx_names
            ):
                continue
            if func.attr in _SHORTCUTS:
                found.append(f"line {node.lineno}: httpx.{func.attr}()")
            elif func.attr in _CLIENTS:
                splats = [k.value for k in node.keywords if k.arg is None]
                built = (
                    node.args == []
                    and len(node.keywords) == 1
                    and len(splats) == 1
                    and isinstance(splats[0], ast.Call)
                    and isinstance(splats[0].func, ast.Name)
                    and splats[0].func.id == "client_options"
                )
                if not built:
                    found.append(f"line {node.lineno}: hand-rolled {func.attr}")
    return found


def test_every_outbound_client_comes_from_client_options():
    offences = {
        str(path.relative_to(APP)): found
        for path in sorted(APP.rglob("*.py"))
        if path != HOME and (found := _offences(path.read_text("utf-8")))
    }
    assert offences == {}


@pytest.mark.parametrize(
    "source",
    [
        # The AI client as it was: redirects off, but the proxy environment read.
        "import httpx2 as httpx\n"
        "httpx.AsyncClient(timeout=httpx.Timeout(5), follow_redirects=False)\n",
        "import httpx2 as httpx\nhttpx.Client(**client_options(5), trust_env=True)\n",
        "import httpx2 as h\nh.post('https://x.example/')\n",
        "from httpx2 import AsyncClient\nAsyncClient()\n",
        "import requests\n",
        "from urllib.request import urlopen\n",
    ],
)
def test_the_contract_catches_a_hand_rolled_client(source):
    assert _offences(source)


def test_the_shared_options_refuse_redirects_and_the_proxy_environment(monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:3128")
    options = outbound.client_options(7)
    assert options["trust_env"] is False and options["follow_redirects"] is False
    assert options["verify"] is True
    client = httpx.Client(**options)
    try:
        assert client.trust_env is False
        assert client.timeout == httpx.Timeout(7)
    finally:
        client.close()
