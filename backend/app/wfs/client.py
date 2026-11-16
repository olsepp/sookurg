"""Async client for the public GeoServer WFS services (cadastre, forest register).

Callers pass an already-validated CQL filter; this module only encodes it as a query
parameter (via httpx ``params=``), it never builds query strings by hand.
"""

import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx

from app.wfs.cache import TtlCache

log = logging.getLogger("app.wfs")


class WfsError(Exception):
    """The service failed: timeout, connection error, HTTP error or a non-JSON body."""


@dataclass(frozen=True)
class WfsResult:
    """A GeoJSON FeatureCollection and when it was fetched from the service.

    ``fetched_at`` is the time of the real request, so a cached result keeps its
    original time rather than pretending to be fresh.
    """

    data: dict
    fetched_at: datetime

    @property
    def features(self) -> list[dict]:
        return self.data.get("features") or []


class WfsClient:
    def __init__(self, http: httpx.AsyncClient, cache: TtlCache[WfsResult]) -> None:
        self._http = http
        self._cache = cache

    async def get_features(
        self,
        url: str,
        type_name: str,
        cql_filter: str | None = None,
        property_names: list[str] | tuple[str, ...] | None = None,
        count: int | None = None,
    ) -> WfsResult:
        """GetFeature as GeoJSON in EPSG:4326 (``[lon, lat]``). Raises WfsError.

        Without a filter, the whole layer is fetched (used for the small code lists).
        ``property_names`` limits the attributes returned; leaving out the geometry
        field makes the features come back without geometry. ``count`` caps the number of
        features returned (``numberMatched`` still reports all matches).
        """
        params = {
            "service": "WFS",
            "version": "2.0.0",
            "request": "GetFeature",
            "typeNames": type_name,
            "outputFormat": "application/json",
            "srsName": "EPSG:4326",
        }
        if cql_filter is not None:
            params["CQL_FILTER"] = cql_filter
        if property_names:
            params["propertyName"] = ",".join(property_names)
        if count is not None:
            params["count"] = str(count)
        request = self._http.build_request("GET", url, params=params)
        key = str(request.url)

        started = time.perf_counter()
        record: dict = {"layer": type_name, "cache_hit": False}
        try:
            cached = self._cache.get(key)
            if cached is not None:
                record["cache_hit"] = True
                result = cached
            else:
                result = await self._fetch(request, record)
                self._cache.set(key, result)
            record["feature_count"] = len(result.features)
            return result
        except WfsError as exc:
            record["error"] = str(exc)
            raise
        finally:
            record["duration_ms"] = round((time.perf_counter() - started) * 1000)
            level = logging.WARNING if "error" in record else logging.INFO
            log.log(level, "wfs_request", extra={"fields": record})

    async def _fetch(self, request: httpx.Request, record: dict) -> WfsResult:
        """Send the request; retry once on a timeout, connection error or 5xx."""
        last_error = ""
        for attempt in (1, 2):
            record["attempts"] = attempt
            try:
                response = await self._http.send(request)
            except httpx.TransportError as exc:  # includes timeouts and connection errors
                last_error = f"{type(exc).__name__}: {exc}"
                continue
            if response.status_code >= 500:
                last_error = f"HTTP {response.status_code}"
                continue
            if response.status_code != 200:
                raise WfsError(f"HTTP {response.status_code}")
            try:
                data = response.json()
            except ValueError as exc:
                raise WfsError(f"invalid JSON: {exc}") from exc
            if not isinstance(data, dict) or not isinstance(data.get("features"), list):
                raise WfsError("response is not a GeoJSON FeatureCollection")
            return WfsResult(data=data, fetched_at=datetime.now(UTC))
        raise WfsError(last_error)
