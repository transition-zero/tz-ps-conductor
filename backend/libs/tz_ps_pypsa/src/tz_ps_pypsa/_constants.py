FRAMEWORK_NAME = "PyPSA"
"""Registered name of the PyPSA framework, shared by __init__.py and statics.py
without forcing an eager import of statics.py (and therefore pandas)."""

SNAPSHOT_WEIGHTING_NAMES = ("objective", "generators", "stores")
ENERGY_WEIGHTING_NAME = "generators"
MONEY_WEIGHTING_NAME = "objective"
