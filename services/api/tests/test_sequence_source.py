"""Sequence diagram source: every construct the shared converter
(services/ui/public/pages/mermaid-source.js) draws is saved, what would give
Mermaid configuration, links or markup is refused, and the check is linear in
the source's length."""

from __future__ import annotations

import time

import pytest
from app.api.routes import diagrams
from fastapi import HTTPException
from mosp.security.svg import sanitise_svg

from tests.conftest import auth_client
from tests.support import SEQUENCE, SVG, assert_linear, csrf, make_diagram, ok

# The dialects the converter reads: WebSequenceDiagrams, SequenceDiagram.org
# and Mermaid's own sequence syntax.
ACCEPTED = [
    SEQUENCE,
    diagrams.DEFAULT_SEQUENCE_TEXT,
    'participant "Long Name" as L\nL->B: hi',
    'participant L as Long Name\nparticipant p "Payment service"\nL->p: pay',
    "participant:actor U\nparticipant:database DB\ndatabase Orders\nboundary B\n"
    "control C\nentity E\ncollections L\nqueue Q\nparticipant P #lightblue",
    "A->B: fix #12; then #35; and 100%",
    "A->B: cache--xyz\nA->B: f(a-)\nA->B: map a->b",
    "A<->B: a\nA<-->B: b\nA<<--B: c\nA<<-B: d\nBx-A: e\nBx--A: f\n"
    "A-#red>B: g\nA->(2)B: h\nA-)B: i\nA--)B: j\nA-xB: k\nA<<->>B: l\nA-|\\B: m",
    "Title Svc->A: x\nLoop Service->DB: q\nNote Svc->A: n\nA->End: e",
    # Names starting with the words a link statement starts with are
    # messages when an arrow comes before the first colon.
    "Links Service->A: x\nClick Counter->>A: y\nDetails Desk-xA: z\n"
    "Properties Office<-A: w\nlink A-)B: v",
    "A->*+B: «createRequest»\nB-->-A: done\ndestroy B",
    "activate A\ndeactivate A\nautonumber 10 5\nautonumber off\ntitle T",
    "note left of A: l\nnote right of A: r\nnote over A,B: o\nnote over A\nmulti\n"
    "end note\nref over A,B: r\nstate over A: S",
    "== Phase 2 ==\n...5 minutes...\nspace 3",
    "alt#yellow ok\nA->B: x\nelse no\nA->B: y\nend\nopt o\nend\nloop l\nend\n"
    "par p\nand q\nend\ncritical c\noption o\nend\nbreak b\nend\ngroup g\nend\n"
    "rect rgb(0, 0, 0)\nend",
    "participantgroup #lightgreen **Group**\nparticipant A\nend\n"
    "box Aqua Team\nparticipant B\nend",
    "# hash comment\n// slash comment\n%% percent comment\nA->B: x",
    "---\ntitle: Plan\n---\nsequenceDiagram\nA->>B: x\naccTitle: t\naccDescr: d",
    "A->B: x < y\nB->A: 2 > 1",
]


@pytest.mark.parametrize("source", ACCEPTED)
def test_every_converted_construct_is_accepted(source):
    assert diagrams._validate_sequence_text(source) == source.strip()


REFUSED = [
    # Configuration, wherever Mermaid would find it.
    ("%%{init: {'theme': 'dark'}}%%\nA->B: x", "Configuration directives"),
    ("A->B: x %%{init: {}}%%", "Configuration directives"),
    # Actor links, menus and properties, and click.
    ("A->B: x\nlink A: Docs @ https://example.com", "links"),
    ('A->B: x\nlinks A: {"Docs": "https://example.com"}', "links"),
    ("A->B: x\n  LINKS A: {}", "links"),
    ("A->B: x\nproperties A: {}", "links"),
    ("A->B: x\ndetails A: page-element-id", "links"),
    ("A->B: x\nclick A call alert()", "links"),
    ("A->B: x\nlink\tA: x", "links"),
    ("A->B: x\nlink A->B", "links"),
    # Markup, as before.
    ("A->B: <<create>>", "HTML markup"),
    ("A->B: <b>x</b>", "HTML markup"),
    ("A->B: x <img src=x>", "HTML markup"),
]


@pytest.mark.parametrize(("source", "detail"), REFUSED)
def test_configuration_links_and_markup_are_refused(source, detail):
    with pytest.raises(HTTPException) as caught:
        diagrams._validate_sequence_text(source)
    assert caught.value.status_code == 400
    assert detail in str(caught.value.detail)


def test_link_words_without_a_statement_stay_valid():
    # Not a statement Mermaid reads as a link: no space after the word, or
    # the word alone.
    for source in ("linkage->A: x", "Linker->A: x", "A->B: x\nlink", "A->B: link A: x"):
        diagrams._validate_sequence_text(source)


def _create_sequence(client, text):
    return client.post(
        "/v1/diagrams",
        json={
            "name": "Sequence",
            "diagram_type": "sequence",
            "sequence_text": text,
            "svg_xml": SVG,
        },
        headers=csrf(client),
    )


def _save(client, diagram_uuid, text):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/save",
        json={"diagram_type": "sequence", "sequence_text": text, "svg_xml": SVG},
        headers=csrf(client),
    )


def test_the_routes_save_web_sequence_source_and_refuse_links(client):
    owner, _ = auth_client(role="contributor")
    created = ok(_create_sequence(owner, ACCEPTED[2]))
    for source in ACCEPTED:
        ok(_save(owner, created["uuid"], source))
    stored = ok(owner.get(f"/v1/diagrams/{created['uuid']}"))
    assert stored["sequence_text"] == ACCEPTED[-1]
    # A link statement or a directive never reaches storage, by either route.
    for source, _detail in REFUSED[:4]:
        assert _save(owner, created["uuid"], source).status_code == 400, source
        assert _create_sequence(owner, source).status_code == 400, source
    after = ok(owner.get(f"/v1/diagrams/{created['uuid']}"))
    assert after["sequence_text"] == ACCEPTED[-1]


def test_a_bpmn_diagram_saved_as_sequence_is_checked_too(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner)
    response = _save(owner, diagram["uuid"], "A->B: x\ndetails A: secret")
    assert response.status_code == 400, response.text
    assert "links" in response.json()["detail"]


def test_ai_answers_in_either_dialect_look_like_sequence_code():
    check = diagrams._validate_ai_generated_code
    for answer in (
        "sequenceDiagram\nA->>B: x",
        "A<-B: x",
        "A-)B: async",
        "activate A",
        "autonumber\nA->B: x",
    ):
        assert check("sequence", answer) == answer
    with pytest.raises(HTTPException) as caught:
        check("sequence", "Here is a summary of the process.")
    assert caught.value.status_code == 502
    with pytest.raises(HTTPException) as caught:
        check("sequence", "sequenceDiagram\nlinks A: {}")
    assert caught.value.status_code == 400


def _timed(fn, *args) -> float:
    start = time.perf_counter()
    try:
        fn(*args)
    except HTTPException:
        pass
    return time.perf_counter() - start


def _fill(unit: str, prefix: str = "", suffix: str = ""):
    """A recipe for the costliest input of a size, as assert_linear takes."""

    def make(size: int) -> str:
        room = size - len(prefix) - len(suffix)
        return prefix + unit * (room // len(unit)) + suffix

    return make


@pytest.mark.parametrize(
    "make",
    [
        # One link-word line whose arrow is the last part looked for.
        _fill("-", "links A", "-#B: x"),
        _fill("a", "links ", "-#B: x"),
        # A link-word message on every line.
        _fill("links A->B: x\n"),
        _fill("click A-#B: x\n"),
        # Text that almost opens a directive.
        _fill("%%"),
        _fill("%%x"),
        # Many lines with a leading space and nothing else.
        _fill(" \n", "A->B: x\n"),
    ],
)
def test_sequence_checks_are_linear_at_the_largest_accepted_size(make):
    largest = diagrams.MAX_TEXT_SOURCE_CHARS
    assert diagrams._validate_sequence_text(make(largest))
    assert_linear(
        make, lambda text: _timed(diagrams._validate_sequence_text, text), largest
    )


def test_the_linear_time_check_catches_quadratic_work():
    """The check fails on the CSS pattern MOSP's SVG sanitiser once used,
    whose two adjacent whitespace runs cost the square of a run of spaces."""
    import re

    quadratic = re.compile(r"url\s*\((?!\s*['\"]?\s*#)")
    with pytest.raises(AssertionError, match="x"):
        assert_linear(lambda n: "url(" + " " * (n - 4), quadratic.search, 40_000)


def test_the_cleaned_drawing_keeps_the_tags_the_editor_maps_clicks_by():
    """Mermaid 12.3.0 tags each drawn message, note, block and participant
    (mermaid-source.js statementForRenderedElement reads the tags); the
    stored drawing keeps them."""
    drawn = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
        '<g data-et="participant" data-type="participant" data-id="P1">'
        "<rect/><text>Loop Svc</text></g>"
        '<line data-et="life-line" data-id="P1"/>'
        '<g data-et="note" data-id="i1"><text class="noteText">n</text></g>'
        '<g data-et="control-structure" data-id="i4"><line/></g>'
        '<text class="messageText">x</text>'
        '<line data-et="message" data-id="i0" data-from="P1" data-to="A"/>'
        "</svg>"
    )
    kept = sanitise_svg(drawn)
    for attribute in (
        'data-et="participant"',
        'data-id="P1"',
        'data-et="life-line"',
        'data-et="note" data-id="i1"',
        'data-et="control-structure" data-id="i4"',
        'data-et="message" data-id="i0" data-from="P1" data-to="A"',
        'class="messageText"',
    ):
        assert attribute in kept, attribute
