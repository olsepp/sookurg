"""GET /api/map/stands/{cadastral_id}: stand polygons for the map's "Eraldised" checkbox.

No model call and no SSE: the map panel fetches the stands itself when the bot hasn't.
"""

import logging
import time
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from app.api.deps import get_tool_deps
from app.tools import forest_stands
from app.tools.base import ToolDeps
from app.tools.validation import normalize_id

log = logging.getLogger("app.api.map")
router = APIRouter()

MSG_INVALID_ID = "Vigane katastritunnus."
MSG_SERVICE_DOWN = "Metsaregistri teenus ei vastanud. Proovi hiljem uuesti."


@router.get("/api/map/stands/{cadastral_id}")
async def stands(cadastral_id: str, deps: Annotated[ToolDeps, Depends(get_tool_deps)]) -> dict:
    """The parcel's stand polygons as a FeatureCollection (EPSG:4326), empty if it has none.

    Runs the list_forest_stands tool (same WFS client, cache and code lists as the chat), so
    asking the bot about the stands before or after doesn't hit the forest register twice.
    Only the tool's map update is returned, not its result for the model.
    """
    started = time.perf_counter()
    record: dict = {"cadastral_id": None, "feature_count": 0, "status": 200}
    try:
        valid_id = normalize_id(cadastral_id)
        if valid_id is None:  # the raw value is not logged
            record["status"] = 422
            raise HTTPException(status_code=422, detail=MSG_INVALID_ID)
        record["cadastral_id"] = valid_id

        output = await forest_stands.run({"cadastral_id": valid_id}, deps)
        if output.is_error:
            record["status"] = 503
            raise HTTPException(status_code=503, detail=MSG_SERVICE_DOWN)

        geojson = (
            output.map.geojson if output.map else {"type": "FeatureCollection", "features": []}
        )
        record["feature_count"] = len(geojson["features"])
        return {"cadastral_id": valid_id, "geojson": geojson}
    finally:
        record["duration_ms"] = round((time.perf_counter() - started) * 1000)
        level = logging.INFO if record["status"] == 200 else logging.WARNING
        log.log(level, "map_stands", extra={"fields": record})
