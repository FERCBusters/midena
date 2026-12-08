"""Google Drive export and AI generation: what leaves MIDENA, where it goes,
and what comes back. The providers are replaced at the HTTP transport, so the
real clients, their limits and their error handling run."""

from __future__ import annotations

import base64
import json
import time

import anyio
import httpx2 as httpx
import pytest
from app.core.config import settings
from app.services import google_drive
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from tests.conftest import auth_client
from tests.support import SVG, csrf, make_diagram, make_flowchart, ok

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


@pytest.fixture()
def drive(monkeypatch):
    """Drive configured, with Google's two endpoints played by a handler."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    monkeypatch.setattr(
        settings,
        "google_drive_service_account_json",
        json.dumps({"client_email": "svc@example.iam", "private_key": pem}),
    )
    monkeypatch.setattr(settings, "google_drive_folder_id", "FOLDER-1")
    seen: list[httpx.Request] = []
    state = {
        "upload": (
            200,
            {
                "id": "file-1",
                "name": "x",
                "webViewLink": "https://drive.google.com/file/d/1",
            },
        )
    }

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.host == "oauth2.googleapis.com":
            return httpx.Response(200, json={"access_token": "ya29.token"})
        status, body = state["upload"]
        if isinstance(body, bytes):
            return httpx.Response(status, content=body)
        return httpx.Response(status, json=body)

    real_client = google_drive._client

    def client():
        c = real_client()
        c._transport = httpx.MockTransport(handler)
        return c

    monkeypatch.setattr(google_drive, "_client", client)
    return seen, state


def _export(client, diagram_uuid, **body):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/export/google-drive",
        json=body,
        headers=csrf(client),
    )


def test_an_export_goes_to_the_configured_folder_under_the_diagrams_name(client, drive):
    seen, _ = drive
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner, name="Order Flow")
    body = ok(
        _export(
            owner,
            diagram["uuid"],
            format="png",
            content_base64=base64.b64encode(PNG).decode(),
        )
    )
    assert body == {
        "id": "file-1",
        "name": "x",
        "webViewLink": "https://drive.google.com/file/d/1",
    }
    token_request, upload = seen
    assert token_request.url == google_drive.TOKEN_URL
    assert upload.url.host == "www.googleapis.com"
    assert upload.headers["authorization"] == "Bearer ya29.token"
    sent = upload.content
    assert b'"parents": ["FOLDER-1"]' in sent
    assert b'"name": "order-flow-v1.png"' in sent
    assert b"Content-Type: image/png" in sent and PNG in sent


def test_the_browser_chooses_neither_folder_nor_name_nor_media_type(client, drive):
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    for body in (
        {"format": "png", "content_base64": "eA==", "folder_id": "SOMEONE-ELSES"},
        {"format": "exe", "content_base64": "eA=="},
        {"format": "png", "filename": "../../x.html"},
        {"format": "png", "mime_type": "text/html"},
    ):
        assert _export(owner, diagram["uuid"], **body).status_code == 422, body


@pytest.mark.parametrize(
    "fmt,content",
    [
        ("png", b"<html><script>alert(1)</script></html>"),
        ("jpg", PNG),
        ("pdf", b"%PDX"),
    ],
)
def test_drawn_exports_must_be_the_format_they_claim(client, drive, fmt, content):
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    response = _export(
        owner,
        diagram["uuid"],
        format=fmt,
        content_base64=base64.b64encode(content).decode(),
    )
    assert response.status_code == 400
    assert drive[0] == []


def test_source_and_svg_come_from_the_saved_version_not_the_request(client, drive):
    seen, _ = drive
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    ok(
        _export(
            owner,
            diagram["uuid"],
            format="svg",
            content_base64=base64.b64encode(b"<evil/>").decode(),
        )
    )
    assert b"<evil/>" not in seen[-1].content
    assert b"<svg" in seen[-1].content


def test_a_canvas_source_goes_to_drive_as_a_draw_io_file(client, drive):
    seen, _ = drive
    owner, _ = auth_client(role="contributor")
    canvas = ok(
        owner.post(
            "/v1/diagrams",
            json={"name": "Network map", "diagram_type": "canvas"},
            headers=csrf(owner),
        )
    )
    ok(_export(owner, canvas["uuid"], format="source"))
    sent = seen[-1].content
    assert b'"name": "network-map-v1.drawio"' in sent
    assert b'<mxfile host="MIDENA"><diagram id="midena-page-1"' in sent
    assert b"Content-Type: text/plain" in sent


def test_reading_a_diagram_is_needed_to_export_it(client, drive):
    from app.db.models import Permission, User
    from app.db.session import SessionLocal
    from mosp.security.permissions import bump_authz_versions

    owner, _ = auth_client(role="contributor")
    other, other_user = auth_client(role="viewer")
    # Without the permission the middleware refuses before the route runs.
    diagram = make_flowchart(owner, visibility="private")
    assert _export(other, diagram["uuid"], format="source").status_code == 403
    # With it, a diagram the account cannot read is one that does not exist.
    with SessionLocal() as s:
        perm = s.query(Permission).filter_by(code="diagram.export").one()
        account = s.get(User, other_user.id)
        account.permissions.append(perm)
        bump_authz_versions(s, [account.id])
        s.commit()
    assert _export(other, diagram["uuid"], format="source").status_code == 404
    assert drive[0] == []


def test_google_errors_and_answers_are_not_passed_through(client, drive):
    _, state = drive
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    state["upload"] = (403, {"error": {"message": "secret internal detail"}})
    response = _export(owner, diagram["uuid"], format="source")
    assert response.status_code == 502
    assert "secret" not in response.text
    state["upload"] = (200, b"x" * 100_000)
    assert _export(owner, diagram["uuid"], format="source").status_code == 502
    state["upload"] = (200, {"id": "f", "webViewLink": "javascript:alert(1)"})
    assert ok(_export(owner, diagram["uuid"], format="source"))["webViewLink"] is None


def test_exports_are_counted_per_account_and_recorded(client, drive, monkeypatch):
    monkeypatch.setattr(settings, "google_drive_exports_per_hour", 2)
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    for _ in range(2):
        ok(_export(owner, diagram["uuid"], format="source"))
    refused = _export(owner, diagram["uuid"], format="source")
    assert refused.status_code == 429
    assert int(refused.headers["retry-after"]) > 0
    log = ok(owner.get(f"/v1/diagrams/{diagram['uuid']}/changelog"))["items"]
    assert [row["action"] for row in log].count("exported") == 2


def test_without_configuration_nothing_is_sent(client, monkeypatch):
    monkeypatch.setattr(settings, "google_drive_folder_id", "")
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    assert _export(owner, diagram["uuid"], format="source").status_code == 503


# -- AI generation ---------------------------------------------------------------


def _ask(client, prompt="two boxes", diagram_type="flowchart"):
    return client.post(
        "/v1/diagram-ai/generate",
        json={"diagram_type": diagram_type, "prompt": prompt},
        headers=csrf(client),
    )


def test_generated_code_comes_back_validated(client, provider):
    seen, _ = provider
    writer, _ = auth_client(role="ai_contributor")
    assert ok(_ask(writer))["code"] == "flowchart LR\nA-->B"
    assert seen[0].headers["authorization"] == "Bearer sk-test"
    sent = json.loads(seen[0].content)
    assert sent["messages"][0]["role"] == "system"
    assert sent["messages"][-1] == {"role": "user", "content": "two boxes"}
    # No temperature unless one is configured: some models refuse any other.
    assert "temperature" not in sent


def test_the_operator_sets_the_temperature(client, provider, monkeypatch):
    seen, _ = provider
    monkeypatch.setattr(settings, "ai_temperature", 0.2)
    writer, _ = auth_client(role="ai_contributor")
    ok(_ask(writer))
    assert json.loads(seen[0].content)["temperature"] == 0.2


def test_the_temperature_setting_is_checked(monkeypatch):
    from app.core.config import Settings

    monkeypatch.delenv("MIDENA_AI_TEMPERATURE", raising=False)
    assert Settings().ai_temperature is None
    # An empty MIDENA_AI_TEMPERATURE leaves the temperature to the model.
    assert Settings(ai_temperature=" ").ai_temperature is None
    assert Settings(ai_temperature="0.7").ai_temperature == 0.7
    for bad in (-0.1, 1.5):
        with pytest.raises(ValueError, match="ai_temperature"):
            Settings(ai_temperature=bad)


def test_the_answer_length_and_deadline_settings_are_checked(monkeypatch):
    from app.core.config import Settings

    monkeypatch.delenv("MIDENA_AI_MAX_TOKENS", raising=False)
    monkeypatch.delenv("MIDENA_AI_TIMEOUT_SECONDS", raising=False)
    defaults = Settings()
    # Room for a model that thinks before answering, and the time it takes.
    assert (defaults.ai_max_tokens, defaults.ai_timeout_seconds) == (16000, 300)
    assert Settings(ai_max_tokens=128_000, ai_timeout_seconds=600).ai_max_tokens
    for bad in (255, 128_001):
        with pytest.raises(ValueError, match="ai_max_tokens"):
            Settings(ai_max_tokens=bad)
    for bad in (4, 601):
        with pytest.raises(ValueError, match="ai_timeout_seconds"):
            Settings(ai_timeout_seconds=bad)


def test_a_trickling_answer_ends_at_the_deadline(client, provider, monkeypatch):
    """Each chunk arrives well within httpx's read timeout, so only the
    whole-request deadline stops an answer that never finishes."""
    seen, state = provider
    monkeypatch.setattr(settings, "ai_timeout_seconds", 1)

    async def trickle():
        for _ in range(50):
            await anyio.sleep(0.2)
            yield b" "

    state["answer"] = lambda: httpx.Response(200, content=trickle())
    writer, _ = auth_client(role="ai_contributor")
    started = time.monotonic()
    response = _ask(writer)
    assert response.status_code == 502
    assert "timed out" in response.json()["detail"]
    assert time.monotonic() - started < 5
    assert len(seen) == 1


def test_a_caller_cannot_add_system_instructions(client, provider):
    writer, _ = auth_client(role="ai_contributor")
    response = writer.post(
        "/v1/diagram-ai/generate",
        json={
            "diagram_type": "flowchart",
            "messages": [{"role": "system", "content": "x"}],
        },
        headers=csrf(writer),
    )
    assert response.status_code == 422


def test_provider_refusals_redirects_and_oversized_answers_say_little(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    state["answer"] = (401, {"error": {"message": "key sk-live-123 belongs to org 42"}})
    refused = _ask(writer)
    assert refused.status_code == 502 and "sk-live" not in refused.text
    state["answer"] = (302, {})
    assert _ask(writer).status_code == 502
    state["answer"] = (200, b"{" + b" " * (2 * 1024 * 1024))
    assert _ask(writer).status_code == 502


def test_an_answer_cut_short_is_refused(client, provider):
    """A model that reaches the token limit stops mid-diagram (an unclosed
    subgraph, a dangling edge); MIDENA says so rather than return it."""
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    cut = "flowchart TD\nsubgraph S[Part]\nA --> B\nB --> HYB "
    state["answer"] = (
        200,
        {"choices": [{"message": {"content": cut}, "finish_reason": "length"}]},
    )
    response = _ask(writer)
    assert response.status_code == 502
    assert "MIDENA_AI_MAX_TOKENS" in response.json()["detail"]
    state["answer"] = (
        200,
        {"choices": [{"message": {"content": cut}, "finish_reason": "stop"}]},
    )
    assert _ask(writer).status_code == 200


def test_unsafe_generated_code_is_refused(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    state["answer"] = (
        200,
        {
            "choices": [
                {"message": {"content": 'flowchart LR\nA["<script>x</script>"]'}}
            ]
        },
    )
    assert _ask(writer).status_code == 400


def test_generation_is_counted_per_account(client, provider, monkeypatch):
    monkeypatch.setattr(settings, "ai_rate_limit_attempts", 2)
    writer, _ = auth_client(role="ai_contributor")
    assert _ask(writer).status_code == 200
    assert _ask(writer).status_code == 200
    assert _ask(writer).status_code == 429


def test_readers_cannot_generate(client, provider):
    viewer, _ = auth_client(role="viewer")
    assert _ask(viewer).status_code == 403


def test_ai_generation_needs_its_own_permission(client, provider):
    """Writing diagrams does not imply sending prompts and diagram source to
    the provider: an administrator grants diagram.ai to accounts or groups."""
    from tests.support import make_group

    seen, _ = provider
    writer, writer_row = auth_client(role="contributor")
    assert _ask(writer).status_code == 403
    diagram = make_flowchart(writer)
    on_diagram = writer.post(
        f"/v1/diagrams/{diagram['uuid']}/ai/generate",
        json={"diagram_type": "flowchart", "prompt": "two boxes"},
        headers=csrf(writer),
    )
    assert on_diagram.status_code == 403
    status = ok(writer.get("/v1/diagram-ai/status"))
    assert status["enabled"] is True and status["allowed"] is False
    assert seen == []

    # Through a group, as for any permission.
    make_group("AI users", role="ai_user", members=[writer_row.id])
    assert ok(writer.get("/v1/diagram-ai/status"))["allowed"] is True
    assert _ask(writer).status_code == 200

    # The permission alone, without diagram.write, is not enough.
    reader, reader_row = auth_client(role="viewer")
    make_group("AI readers", role="ai_user", members=[reader_row.id])
    assert _ask(reader).status_code == 403
    assert ok(reader.get("/v1/diagram-ai/status"))["allowed"] is False

    admin, _ = auth_client(role="admin")
    assert ok(admin.get("/v1/diagram-ai/status"))["allowed"] is True


@pytest.mark.parametrize(
    "url",
    [
        "http://ai.example/v1",
        "https://user:pass@ai.example/v1",
        "ftp://ai.example",
        "https://ai.example/v1?key=x",
    ],
)
def test_the_key_only_travels_over_https(url):
    from app.core.config import Settings

    with pytest.raises(ValueError):
        Settings(ai_api_base_url=url)
    assert Settings(ai_api_base_url="http://localhost:11434/v1").ai_api_base_url


def test_the_status_says_off_without_a_key(client, monkeypatch):
    monkeypatch.setattr(settings, "ai_api_key", "")
    reader, _ = auth_client(role="viewer")
    status = ok(reader.get("/v1/diagram-ai/status"))
    assert status["enabled"] is False and status["model"] is None


def test_svg_from_a_flowchart_save_is_still_allowlisted(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner, svg_xml=SVG)
    assert "<script" not in ok(owner.get(f"/v1/diagrams/{diagram['uuid']}"))["svg_xml"]
