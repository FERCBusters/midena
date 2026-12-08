from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

import anyio
import httpx2 as httpx
from mosp.security.json_shape import decode_json

from app.api.deps import DB_INT_MAX
from app.core.config import settings
from app.services.outbound import client_options

log = logging.getLogger(__name__)


class DiagramAIError(RuntimeError):
    """Raised when the configured OpenAI-compatible provider cannot generate code.

    ``answered`` is true when the provider answered and MIDENA refused what it
    said (cut short, an unexpected shape, an empty diagram); false when the
    provider could not be reached, timed out or refused the request. The
    message is MIDENA's own; ``answer`` holds the model's text when it wrote
    any, and ``tokens`` the provider's count. Neither ever holds a provider
    error body.
    """

    def __init__(
        self,
        message: str,
        *,
        answered: bool = False,
        answer: str | None = None,
        tokens: int | None = None,
    ) -> None:
        super().__init__(message)
        self.answered = answered
        self.answer = answer
        self.tokens = tokens


@dataclass(frozen=True)
class DiagramAIAnswer:
    """The diagram source a model wrote, and the tokens the provider counted
    for the request (None when it did not say)."""

    code: str
    tokens: int | None = None


# The provider's answer is one chat completion; a diagram is a few kilobytes.
_MAX_ANSWER_BYTES = 1024 * 1024
# The provider is sent at most this much of the editor's source, and at most
# this many earlier chat turns.
SENT_SOURCE_CHARS = 12_000
SENT_TURNS = 16


def ai_is_configured() -> bool:
    return bool(
        settings.ai_api_key.strip()
        and settings.ai_model.strip()
        and settings.ai_api_base_url.strip()
    )


def ai_status() -> dict[str, Any]:
    configured = ai_is_configured()
    return {
        "enabled": configured,
        "model": settings.ai_model if configured else None,
        "provider": "OpenAI-compatible",
    }


def _diagram_instructions(diagram_type: str) -> str:
    if diagram_type == "sequence":
        return """
Generate Mermaid-compatible sequence diagram source for MIDENA.
Return only diagram source code, with no Markdown fences, prose, heading, explanation, or comments outside the syntax.
Prefer this shape:
sequenceDiagram
    participant User
    participant System
    User->>System: Message
    System-->>User: Response
Use valid Mermaid sequence constructs such as participant, actor, note over, loop, alt/else/end, opt/end, and message arrows.
Do not include HTML, JavaScript, XML, SVG, external links, or unsafe markup.
""".strip()
    return """
Generate Mermaid-compatible flowchart source for MIDENA.
Return only diagram source code, with no Markdown fences, prose, heading, explanation, or comments outside the syntax.
The first non-empty line must be a Mermaid flowchart or graph directive, preferably: flowchart LR or flowchart TD.
Use quoted node labels when labels contain punctuation or spaces, for example A["Review request"].
Use clear node IDs and edges such as A --> B, B -->|Approved| C, and B -->|Rejected| D.
Do not include HTML, JavaScript, XML, SVG, external links, or unsafe markup.
""".strip()


# A diagram's source is a few thousand characters; an answer is cut to this
# before it is read, so the scanning below has a fixed budget.
_MAX_CONTENT_CHARS = 200_000
_DIRECTIVES = ("sequencediagram", "flowchart", "graph")


def _strip_markdown_fence(text: str) -> str:
    """The diagram source in a model's answer.

    Linear in the answer's length: the provider's text is shaped by prompts
    users write, so it is scanned with plain searches, never a backtracking
    pattern.
    """
    value = text[:_MAX_CONTENT_CHARS].strip()
    if not value:
        return ""
    start = value.find("```")
    if start >= 0:
        # Skip the info string (a language name) on the opening fence's line.
        body_start = value.find("\n", start + 3)
        if body_start >= 0:
            end = value.find("```", body_start)
            if end >= 0:
                return value[body_start + 1 : end].strip()
    # Some models still prefix a sentence. Keep the first line that starts a
    # Mermaid directive and everything after it rather than returning prose.
    offset = 0
    for line in value.splitlines(keepends=True):
        if line.strip().lower().startswith(_DIRECTIVES):
            return value[offset:].strip()
        offset += len(line)
    return value


def sent_source(current_source: str | None) -> str | None:
    """The part of the editor's source the provider is sent, or None."""
    source = str(current_source or "").strip()[:SENT_SOURCE_CHARS]
    return source or None


def sent_turns(messages: list[dict[str, str]]) -> list[dict[str, str]]:
    """The chat turns the provider is sent: the latest SENT_TURNS, each from
    the user or the assistant and not blank."""
    out: list[dict[str, str]] = []
    for msg in messages[-SENT_TURNS:]:
        role = str(msg.get("role") or "").strip().lower()
        content = str(msg.get("content") or "").strip()
        if role not in {"user", "assistant"} or not content:
            continue
        out.append({"role": role, "content": content})
    return out


def _normalised_messages(
    *, diagram_type: str, messages: list[dict[str, str]], current_source: str | None
) -> list[dict[str, str]]:
    out: list[dict[str, str]] = [
        {"role": "system", "content": _diagram_instructions(diagram_type)}
    ]
    source = sent_source(current_source)
    if source:
        out.append(
            {
                "role": "user",
                "content": (
                    "The current editor source is below. Use it as context when the user asks "
                    "for a refinement; otherwise replace it with a complete improved diagram.\n\n"
                    f"```\n{source}\n```"
                ),
            }
        )
    out.extend(sent_turns(messages))
    return out


def _tokens(data: Any) -> int | None:
    """The provider's count of the request's tokens, when it gives a positive
    whole number a database integer holds."""
    usage = data.get("usage") if isinstance(data, dict) else None
    total = usage.get("total_tokens") if isinstance(usage, dict) else None
    if type(total) is int and 0 < total <= DB_INT_MAX:
        return total
    return None


async def generate_diagram_code(
    *,
    diagram_type: str,
    messages: list[dict[str, str]],
    current_source: str | None = None,
) -> DiagramAIAnswer:
    """Ask the configured provider for diagram source.

    The base URL is HTTPS (config refuses anything else outside localhost),
    redirects are not followed, the answer is read up to a fixed size, and no
    part of a refusal from the provider reaches the browser or the AI history:
    provider errors can quote the request, the key's account or internal
    detail.
    """
    if not ai_is_configured():
        raise DiagramAIError("AI diagram generation is not configured.")
    request_body: dict[str, Any] = {
        "model": settings.ai_model.strip(),
        "messages": _normalised_messages(
            diagram_type=diagram_type, messages=messages, current_source=current_source
        ),
        "max_tokens": settings.ai_max_tokens,
    }
    if settings.ai_temperature is not None:
        request_body["temperature"] = settings.ai_temperature
    url = f"{settings.ai_api_base_url.rstrip('/')}/chat/completions"
    body = b""
    status = 0
    try:
        # httpx's timeout bounds each read; this bounds the whole request, so
        # an answer that trickles in still ends on time.
        with anyio.fail_after(settings.ai_timeout_seconds):
            async with httpx.AsyncClient(
                **client_options(settings.ai_timeout_seconds)
            ) as client:
                async with client.stream(
                    "POST",
                    url,
                    headers={
                        "Authorization": f"Bearer {settings.ai_api_key.strip()}",
                        "Accept": "application/json",
                    },
                    json=request_body,
                ) as response:
                    status = response.status_code
                    async for chunk in response.aiter_bytes():
                        body += chunk
                        if len(body) > _MAX_ANSWER_BYTES:
                            raise DiagramAIError(
                                "The AI provider returned an unexpectedly large answer.",
                                answered=status == 200,
                            )
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise DiagramAIError(
            "The AI provider timed out while generating the diagram."
        ) from exc
    except httpx.HTTPError as exc:
        raise DiagramAIError("The AI provider could not be reached.") from exc

    if status != 200:
        log.warning("AI provider answered HTTP %s", status)
        raise DiagramAIError(f"The AI provider refused the request (HTTP {status}).")
    try:
        data = decode_json(body)
        choice = data["choices"][0]
        content = choice["message"]["content"]
        finish_reason = choice.get("finish_reason")
    except Exception as exc:
        raise DiagramAIError(
            "The AI provider returned an unexpected response shape.", answered=True
        ) from exc
    tokens = _tokens(data)
    written = _strip_markdown_fence(content) if isinstance(content, str) else None
    if finish_reason == "length":
        # The model reached MIDENA_AI_MAX_TOKENS (its thinking counts too):
        # whatever it wrote is an unfinished diagram, never one to keep.
        log.warning("AI provider stopped at the answer length limit")
        raise DiagramAIError(
            "The AI provider stopped before the diagram was finished. Ask an "
            "administrator to raise MIDENA_AI_MAX_TOKENS.",
            answered=True,
            answer=written or None,
            tokens=tokens,
        )
    if written is None:
        raise DiagramAIError(
            "The AI provider returned an unexpected response shape.",
            answered=True,
            tokens=tokens,
        )
    if not written:
        raise DiagramAIError(
            "The AI provider returned an empty diagram.", answered=True, tokens=tokens
        )
    return DiagramAIAnswer(code=written, tokens=tokens)
