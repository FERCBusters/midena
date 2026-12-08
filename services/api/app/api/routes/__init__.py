from __future__ import annotations

from mosp.api.routing import Router

from app.api.routes import (
    admin,
    ai_history,
    diagrams,
    drafts,
    me,
    system,
    templates,
    thumbnails,
)

router = Router()

router.include_router(system.router, tags=["system"])
router.include_router(me.router, tags=["me"])
# Optional areas (public diagrams, AI generation, Google Drive export) are
# gated route by route in diagrams.py with require_feature.
router.include_router(diagrams.router, tags=["diagrams"])
# Each person's unsaved work on a diagram, private to them.
router.include_router(drafts.router, tags=["drafts"])
# Each diagram's stored drawing, small, for the list's grid.
router.include_router(thumbnails.router, tags=["diagrams"])
# The installation's starting points for new diagrams.
router.include_router(templates.router, tags=["templates"])
router.include_router(admin.router, tags=["admin"])
# The AI history answers whether or not AI generation is switched on: past
# requests stay reviewable.
router.include_router(ai_history.router, tags=["ai-history"])
