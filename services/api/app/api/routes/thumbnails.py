"""A diagram's thumbnail: the drawing its current version stored, for the
diagram list's grid and its Recently opened strip.

The diagram read rule applies (``_get_diagram``, through
``_diagram_query_for_user``): a diagram the account may not read answers the
same 404 as one that does not exist. API tokens do not reach this route: it is
not in ``route_policy.TOKEN_READS``.

The drawing is the SVG ``sanitise_svg`` rebuilt when the version was saved,
returned as a JSON string, never as a document a browser could render. One
larger than ``MAX_THUMBNAIL_BYTES`` is left out (``svg`` is null), as is a
version with no drawing, so an answer stays small whatever was stored. The
answer carries the diagram's current name and type, so the list can show what
a remembered diagram is called now.
"""

from __future__ import annotations

from fastapi import Depends
from mosp.api.routing import Router
from mosp.security.auth import require_authenticated
from sqlalchemy.orm import Session

from app.api.routes.diagrams import _current_version, _get_diagram
from app.db.models import User
from app.db.session import get_db

router = Router()

# The largest drawing a thumbnail carries, in UTF-8 bytes.
MAX_THUMBNAIL_BYTES = 512 * 1024


@router.get("/v1/diagrams/{diagram_ref}/thumbnail")
def get_thumbnail(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    version = _current_version(db, diagram)
    svg = version.svg_xml if version is not None else None
    if svg is not None and len(svg.encode("utf-8")) > MAX_THUMBNAIL_BYTES:
        svg = None
    return {
        "uuid": str(diagram.uuid),
        "name": diagram.name,
        "diagram_type": diagram.diagram_type,
        "svg": svg or None,
    }
