from __future__ import annotations

import math
import time

from tests.support.waits import wait_until


def wait_for_next_second() -> None:
    """The git warehouse dates a version to the whole second, so a write that must be
    dated after another waits until the second has turned."""
    turned = math.floor(time.time()) + 1
    wait_until(lambda: time.time() >= turned, "the next whole second")
