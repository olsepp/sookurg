"""The tools Claude can use. To add a tool, write a module and add it to TOOLS."""

from app.tools import (
    cadastral_unit,
    find_properties,
    forest_stands,
    get_property,
    property_stands,
    stand_composition,
)
from app.tools.base import Tool

TOOLS: tuple[Tool, ...] = (
    cadastral_unit.tool,
    forest_stands.tool,
    stand_composition.tool,
    find_properties.tool,
    get_property.tool,
    property_stands.tool,
)


class ToolRegistry:
    def __init__(self, tools: tuple[Tool, ...] | list[Tool]) -> None:
        names = [t.name for t in tools]
        if len(names) != len(set(names)):
            raise ValueError(f"duplicate tool names: {names}")
        self._tools = {t.name: t for t in tools}

    def definitions(self) -> list[dict]:
        """Tool definitions for the Claude request, in a stable order (cache-friendly)."""
        return [t.definition() for t in self._tools.values()]

    def get(self, name: str) -> Tool | None:
        return self._tools.get(name)


default_registry = ToolRegistry(TOOLS)
