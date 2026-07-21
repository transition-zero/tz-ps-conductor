"""TZ Power System Composer backend."""

from tz_ps_dw_models import ComponentKey, ComponentModel, ComponentType, Framework

from tz_ps_composer.network import Network

__version__ = "0.1.0"

__all__ = [
    "Framework",
    "ComponentModel",
    "ComponentType",
    "ComponentKey",
    "Network",
]


def greeting() -> str:
    """Placeholder function so there is something to test and cover."""
    return "hello"
