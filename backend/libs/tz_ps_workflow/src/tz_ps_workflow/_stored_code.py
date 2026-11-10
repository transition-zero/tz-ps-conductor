from __future__ import annotations

import hashlib
from typing import Final

from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_workflow.errors import StoredModuleChangedError, StoredModuleNotFoundError

_CODE_PREFIX: Final = "workflow-code"


def hash_module_text(text: str) -> str:
    """The SHA-256 of the text in hex, which names its object, so it holds no colon."""
    return _hash_content(text.encode("utf-8"))


def write_module_text(object_store: ObjectStore, text: str) -> str:
    """Answers the hash that the text is stored under. A second write of equal text writes
    equal bytes."""
    code_hash = hash_module_text(text)
    with object_store.open_for_write(_build_code_key(code_hash)) as stream:
        stream.write(text.encode("utf-8"))
    return code_hash


def read_module_text(object_store: ObjectStore, code_hash: str) -> str:
    try:
        stream = object_store.open_for_read_seekable(_build_code_key(code_hash))
    except ObjectNotFoundError:
        raise StoredModuleNotFoundError(
            f"the object store holds no module under the run's code hash {code_hash!r}"
        ) from None
    with stream:
        content = stream.read()
    # The hash goes first, so bytes that are not UTF-8 are a changed module.
    if _hash_content(content) != code_hash:
        raise StoredModuleChangedError(
            f"the module stored under the run's code hash {code_hash!r} has another hash"
        )
    return content.decode("utf-8")


def _hash_content(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _build_code_key(code_hash: str) -> ObjectKey:
    return ObjectKey(f"{_CODE_PREFIX}/{code_hash}.py")
