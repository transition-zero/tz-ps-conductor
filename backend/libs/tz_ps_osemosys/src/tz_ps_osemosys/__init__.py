"""The OSeMOSYS framework: its registry, importer and exporter.

A sibling of ``tz_ps_pypsa`` and reached the same way - by the ``Framework``
Protocol and registration, never by name. It differs in one respect: OSeMOSYS
components stay generic ``ComponentModel``s keyed by attribute and coordinates
rather than generated per-entity classes, because its parameters are mostly
multi-dimensional and a generated class would be a thin wrapper over the
coordinates mechanism that has to exist anyway.
"""

from __future__ import annotations

FRAMEWORK_NAME = "OSeMOSYS"
