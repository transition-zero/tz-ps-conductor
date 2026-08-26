"""Component diffing shared by both NetworkWarehouse adapters: identical once
each has its own stored NetworkModel to diff against, so the comparison and
its NetworkDiff shape live here rather than once per adapter.
"""

from __future__ import annotations

import logging

from tz_ps_models import NetworkDiff, NetworkModel


def diff_networks(
    stored: NetworkModel, network: NetworkModel, *, log: logging.Logger
) -> NetworkDiff:
    old_components = {c.component_key: c for c in stored.components}
    new_components = {c.component_key: c for c in network.components}
    added = tuple(c for key, c in new_components.items() if key not in old_components)
    removed = tuple(c for key, c in old_components.items() if key not in new_components)
    changed = tuple(
        (old_components[key], new_components[key])
        for key in old_components
        if key in new_components and old_components[key] != new_components[key]
    )
    log.debug(
        "diffed network %r (project %r): %d added, %d removed, %d changed",
        network.network_key.name,
        network.network_key.project,
        len(added),
        len(removed),
        len(changed),
    )
    return NetworkDiff(
        framework_name_changed=stored.framework_name != network.framework_name,
        timesteps_changed=stored.timesteps != network.timesteps,
        added_components=added,
        removed_components=removed,
        changed_components=changed,
    )
