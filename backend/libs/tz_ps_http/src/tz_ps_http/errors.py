from __future__ import annotations


class HttpError(ValueError): ...


class ComponentTypeMismatchError(HttpError):
    """The body's ``component_type`` names a different type from the path segment.

    Both may name types this deployment knows, so it is not an unknown component type.
    """


class AmbiguousComponentTypeError(HttpError):
    """Two registered frameworks address one collection but name different types.

    Nothing forbids this: a framework declares its own vocabulary and knows nothing of
    its siblings. It is refused rather than resolved because either answer would be
    wrong for one of them, and which one survived would depend on registration order.
    """
