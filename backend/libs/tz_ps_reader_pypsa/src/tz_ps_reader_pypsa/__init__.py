"""Reads a PyPSA network file off local disk.

Separate from the solver because the two answer to different constraints. Solving is
compute, and the Executor contract exists so it can be moved to another machine. Reading
happens where the file is, which is wherever the composer runs, so a package whose
purpose is to be swappable for a remote worker is the wrong home for it.
"""

from __future__ import annotations

from tz_ps_reader_pypsa.loader import load_pypsa_network

__all__ = ["load_pypsa_network"]
