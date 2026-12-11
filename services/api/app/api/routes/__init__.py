from __future__ import annotations

from mosp.api.routes.features import router as features_router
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
# gated by the routes app.security.feature_policy names, and switched on and
# off on mosp's /v1/admin/features.
router.include_router(diagrams.router, tags=["diagrams"])
# Each person's unsaved work on a diagram, private to them.
router.include_router(drafts.router, tags=["drafts"])
# Each diagram's stored drawing, small, for the list's grid.
router.include_router(thumbnails.router, tags=["diagrams"])
# The installation's starting points for new diagrams.
router.include_router(templates.router, tags=["templates"])
router.include_router(admin.router, tags=["admin"])
router.include_router(features_router, tags=["admin"])
# The AI history answers whether or not AI generation is switched on: past
# requests stay reviewable.
router.include_router(ai_history.router, tags=["ai-history"])
