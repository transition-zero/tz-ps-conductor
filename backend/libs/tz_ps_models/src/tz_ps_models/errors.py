from __future__ import annotations


class ModelsError(ValueError): ...


class SeriesLengthError(ModelsError):
    """A parameter holds a different number of values than the network has timesteps.

    A series is one value per timestep, so a mismatch means the two no longer
    line up and there is no way to say which timestep a value belongs to. The
    component cannot catch this itself - it does not know the timesteps - so it
    is caught when the network is validated.
    """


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
