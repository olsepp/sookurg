"""Forest register code lists: code -> name (docs/data-notes.md §4).

Four lists come from the register's classifier layers and are loaded at startup. If the
service is down then, the app starts with empty lists and retries on the first tool call
that needs them, at most once per ``retry_seconds``. Development classes have no layer;
their names are hard-coded below.
"""

import asyncio
import logging
import time
from collections.abc import Callable

from app.wfs.client import WfsClient, WfsError

log = logging.getLogger("app.codes")

# List name -> classifier layer.
LAYERS = {
    "species": "metsaregister:kl_puuliik",
    "site_types": "metsaregister:kl_kasvukoht",
    "ownership": "metsaregister:kl_omandivorm",
    "storeys": "metsaregister:kl_rinne",
}

# arengukl_kood. Names from the forest management guide (Metsa korraldamise juhend, annex on
# development classes). K is middle-aged and Y is mature: don't guess from the letter.
# `-` means no development class recorded.
DEVELOPMENT_CLASSES: dict[str, str | None] = {
    "A": "lage ala",
    "S": "selguseta ala",
    "N": "noorendik",
    "L": "latimets",
    "K": "keskealine mets",
    "V": "valmiv mets",
    "Y": "küps mets",
    "-": None,
}


def parse_layer(data: dict) -> dict[str, str]:
    """A classifier FeatureCollection -> ``{kood: kirjeldus}``. Rows without a code are skipped."""
    table: dict[str, str] = {}
    for feature in data.get("features") or []:
        props = feature.get("properties") or {}
        code, name = props.get("kood"), props.get("kirjeldus")
        if isinstance(code, str) and isinstance(name, str):
            table[code] = name
    return table


class CodeLists:
    """The code lists for the process lifetime. Lookups never fail."""

    def __init__(
        self,
        tables: dict[str, dict[str, str]] | None = None,
        retry_seconds: float = 60,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._tables: dict[str, dict[str, str]] = dict(tables or {})
        self._retry_seconds = retry_seconds
        self._clock = clock
        self._last_attempt: float | None = None
        self._lock = asyncio.Lock()

    @property
    def loaded(self) -> bool:
        return all(self._tables.get(name) for name in LAYERS)

    def name(self, list_name: str, code: object) -> object:
        """The name for ``code``, or the code itself if it is unknown. None stays None."""
        if code is None:
            return None
        if not isinstance(code, str):
            return code
        return self._tables.get(list_name, {}).get(code, code)

    @staticmethod
    def development_class(code: object) -> object:
        if not isinstance(code, str):
            return code
        return DEVELOPMENT_CLASSES.get(code, code)

    async def load(self, wfs: WfsClient, url: str) -> bool:
        """Fetch the lists that are missing. Returns whether all are loaded now. Never raises."""
        self._last_attempt = self._clock()
        missing = [name for name in LAYERS if not self._tables.get(name)]
        results = await asyncio.gather(
            *(wfs.get_features(url, LAYERS[name]) for name in missing), return_exceptions=True
        )
        failed = []
        for name, result in zip(missing, results, strict=True):
            if isinstance(result, Exception):  # WfsError, or anything unexpected: startup goes on
                failed.append(name)
                if not isinstance(result, WfsError):
                    log.error("code list failed", exc_info=result)
            elif isinstance(result, BaseException):  # cancellation
                raise result
            else:
                self._tables[name] = parse_layer(result.data)
        if failed:
            log.warning("code_lists_not_loaded", extra={"fields": {"missing": failed}})
        else:
            sizes = {name: len(table) for name, table in self._tables.items()}
            log.info("code_lists_loaded", extra={"fields": sizes})
        return self.loaded

    async def ensure_loaded(self, wfs: WfsClient, url: str) -> None:
        """Retry loading if lists are missing and the last attempt is old enough."""
        if self.loaded:
            return
        async with self._lock:
            if self.loaded:
                return
            last = self._last_attempt
            if last is not None and self._clock() - last < self._retry_seconds:
                return
            await self.load(wfs, url)
