"""Current outputs against the characterization goldens (threshold per engine)."""

from __future__ import annotations

import golden_cases
import pytest


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_matches_golden(loaded, node_type):
    problems = golden_cases.check_node(loaded, node_type)
    assert not problems, "\n".join(problems)
