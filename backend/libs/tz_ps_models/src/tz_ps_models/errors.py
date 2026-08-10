from __future__ import annotations


class ModelsError(ValueError): ...


class CoordinateCollisionError(ModelsError):
    """Two of one parameter's coordinate names match once lower-cased.

    Coordinate names are stored lower-cased, so that a caller writing
    ``{"REGION": ...}`` and one writing ``{"region": ...}`` get the same
    parameter. The cost is that two names differing only in case collapse into
    one entry, and the second would overwrite the first - the parameter would
    end up holding fewer coordinates than it was given, with nothing to say so.

    Raising instead means ``{"REGION": "Atlantis_00A", "region": "Atlantis_00B"}``
    is reported, rather than silently becoming just ``Atlantis_00B``.
    """
