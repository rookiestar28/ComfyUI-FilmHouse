"""Seeded random settings payloads: missing keys, wrong types, out-of-range values and legacy aliases.

The generator only reads the node types and their defaults from the module under test, so the same seed
gives the same payloads for as long as those do not change.
"""

from __future__ import annotations

import hashlib
import json
import random

SEED = 261214
COUNT = 20_000

ODD = [
    None, True, False, "", " ", "abc", "1", "0.5", " 2 ", "1e3", "0x10", "1_000", "nan", "inf", "-inf", "Yes", "yes",
    "No", "true", "false", "on", "off", 0, 1, -1, 2.5, 1e9, -1e9, [], [1], {}, {"a": 1}, "#abc", "abcdef", "#GGGGGG",
    "ec8a3c", "Linear", "Smooth", "poisson", "Poisson", "RGB", "Luma", "Static", "Fast", "Balanced",
]  # fmt: skip


def payloads(core, count: int = COUNT, seed: int = SEED) -> list[tuple[str, dict]]:
    rng = random.Random(seed)
    types = list(core.NODE_TYPE_SPECS)
    keys = sorted(
        {k for t in types for k in core.normalize_settings({}, t)} | {"luma_only", "grain_chroma", "unknown_key"}
    )

    def value(key, defaults):
        d = defaults.get(key)
        if rng.random() < 0.45:
            return rng.choice(ODD)
        if isinstance(d, (int, float)) and not isinstance(d, bool):
            return rng.choice([d, d * 2 + 1, -d - 1, rng.uniform(-300, 300), str(rng.uniform(-5, 5))])
        return d

    cases = []
    for _ in range(count):
        node_type = rng.choice(types)
        defaults = core.normalize_settings({}, node_type)
        pool = list(defaults) * 6 + keys
        chosen = rng.sample(pool, k=min(len(pool), rng.randint(0, 8)))
        cases.append((node_type, {k: value(k, defaults) for k in chosen}))
    return cases


def digests(core, cases: list) -> dict[str, str]:
    """One digest per node type over the normalized outputs, key order included."""
    hashes: dict = {}
    for node_type, raw in cases:
        text = json.dumps(core.normalize_settings(raw, node_type))
        hashes.setdefault(node_type, hashlib.sha256()).update(text.encode() + b"\n")
    return {node_type: hashes[node_type].hexdigest()[:24] for node_type in sorted(hashes)}
