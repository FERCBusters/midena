"""MIDENA's installation features, which mosp keeps
(``mosp.services.features``), and the routes that need each.

Administrators switch features on and off on the Administration page. The
deployment's ``MIDENA_FEATURE_*`` settings are a ceiling: a feature the
deployment turns off stays off whatever the stored setting says, and its
switch cannot be turned on from the page. A disabled feature answers 404 on
its routes and skips its work, so the installation behaves as though it does
not exist, and the UI hides its controls. Permissions remain independently
authoritative, and existing records are kept while a feature is off.
"""

from __future__ import annotations

from mosp.services.features import Feature, FeatureCatalogue

# Each route that needs a feature, by its path template.
ROUTES = {
    "/v1/diagram-ai/generate": "ai_generation",
    "/v1/diagrams/{diagram_ref}/ai/generate": "ai_generation",
    "/v1/diagrams/{diagram_ref}/export/google-drive": "google_drive_export",
    "/v1/public/diagrams/{diagram_uuid}/{public_token}": "public_diagrams",
    "/v1/public/diagrams/{diagram_uuid}/{public_token}/source": "public_diagrams",
    "/v1/public/diagrams/{diagram_uuid}/{public_token}/svg": "public_diagrams",
}


def requirements(route, params=None, query=None) -> frozenset[str]:
    """The features a matched route needs."""
    feature = ROUTES.get(route.path)
    return frozenset({feature} if feature else ())


FEATURES = FeatureCatalogue(
    (
        Feature("public_diagrams", "Public diagram views and embeds"),
        Feature("ai_generation", "AI-assisted diagram generation"),
        Feature("google_drive_export", "Google Drive export"),
    ),
    routes=requirements,
    deployment_settings=True,
)
