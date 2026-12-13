"""Current outputs against the characterization goldens (threshold per engine)."""

from __future__ import annotations

import golden_cases
import pytest


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_matches_golden(loaded, node_type):
    problems = golden_cases.check_node(loaded, node_type)
    assert not problems, "\n".join(problems)


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_unmasked_goldens_hold_a_white_mask(node_type):
    stored = golden_cases.read_golden(golden_cases.golden_path(node_type))[1]
    for key, value in stored.items():
        _, variant, output = key.split("|")
        if output == "mask":
            assert (value == 1).all() == (variant == "nomask"), key
