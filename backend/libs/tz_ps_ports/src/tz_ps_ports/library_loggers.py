LIBRARY_LOGGER_ENTRY_POINT_GROUP = "tz_ps_conductor.library_loggers"
"""The entry-point group a plug-in package declares a third-party library's logger under.

Each entry's value is the logger's name, and so is its name, so two packages that bring
the same library declare the same entry. The conductor holds every declared logger, and its
children, to WARNING in the process log: the library's detail belongs in the run log. A
library left undeclared reaches the process log through the root logger, at whatever level
its own logger is set to.
"""
