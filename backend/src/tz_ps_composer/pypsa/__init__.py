"""The PyPSA framework layer.

Everything PyPSA-specific lives under this package: the generated
per-component-type Pydantic models (``models/``) and the shared value
types they build on (``types``). No other part of the backend imports
PyPSA vocabulary except through here.
"""
