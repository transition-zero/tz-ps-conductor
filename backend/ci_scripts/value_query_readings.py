"""The words the two formula query benchmark scripts agree on.

``measure_value_queries.py`` writes them into the run document and
``compare_value_query_timings.py`` reads them back, so a copy in each script could drift
and make every reading of one night read as a refusal.
"""

from __future__ import annotations

ANSWERED = "answered"
"""The outcome of a reading that answered. Any other word names the refusal's own type."""
