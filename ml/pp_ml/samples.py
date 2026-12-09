"""Samples for the ML predictor.

The input is `mapper ml-export`: one row per page view, with the conditions
that held computed by pp-core's `conditionsMet`, so the model sees exactly the
contexts the counter and the graph see. Each (page view, condition that held)
becomes one sample, with only what the client knows when that rule fires.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

EXIT = "<exit>"
NO_ROUTE = "<none>"
INTENT_KINDS = ("area", "hover", "form")
CATEGORICAL = ["route", "h1", "h2", "cond", "kind", "device", "entry"]
NUMERIC = ["depth", "scroll", "dwell_s", "n_intent"]
FEATURES = CATEGORICAL + NUMERIC


def load_pageviews(path: Path) -> pd.DataFrame:
    if not path.exists():
        raise SystemExit(f"{path} does not exist; run `pnpm --filter pp-server mapper ml-export --events data/events/ga4 --site ga4`")
    return pd.read_json(path, lines=True, dtype=False)


def samples(pageviews: pd.DataFrame) -> pd.DataFrame:
    """One row per (page view, condition that held).

    `n_intent` counts the page view's area, hover, and form conditions on those
    samples only: page views don't record when each one held, and a land,
    scroll, or dwell rule can fire before any of them.
    """
    pv = pageviews.reset_index(drop=True)
    after = pv["after"]
    base = pd.DataFrame(
        {
            "pv": np.arange(len(pv)),
            "split": pv["split"],
            "route": pv["route"],
            "h1": after.map(lambda a: a[-1] if len(a) > 0 else NO_ROUTE),
            "h2": after.map(lambda a: a[-2] if len(a) > 1 else NO_ROUTE),
            "device": pv["device"].fillna("unknown"),
            "entry": pv["entry"],
            "depth": pv["depth"].astype(float),
            "n_intent": pv["conditions"].map(lambda cs: sum(c.split(":", 1)[0] in INTENT_KINDS for c in cs)).astype(float),
            "label": pv["next"].map(lambda r: r if isinstance(r, str) else EXIT),
            "cond": pv["conditions"],
        }
    )
    s = base.explode("cond", ignore_index=True)
    parts = s["cond"].str.split(":", n=1)
    s["kind"] = parts.str[0]
    value = pd.to_numeric(parts.str[1], errors="coerce").fillna(0.0)
    s["scroll"] = np.where(s["kind"] == "scroll", value, 0.0)
    s["dwell_s"] = np.where(s["kind"] == "dwell", value / 1000, 0.0)
    s["n_intent"] = np.where(s["kind"].isin(INTENT_KINDS), s["n_intent"], 0.0)
    return s


def context_keys(s: pd.DataFrame, length: int) -> pd.Series:
    """The context `(route, after, condition)` of each sample with an `after` of `length` routes; NaN when the history is shorter."""
    if length == 0:
        return s["route"] + "||" + s["cond"]
    if length == 1:
        key = s["route"] + "|" + s["h1"] + "|" + s["cond"]
        return key.where(s["h1"] != NO_ROUTE)
    key = s["route"] + "|" + s["h2"] + ">" + s["h1"] + "|" + s["cond"]
    return key.where(s["h2"] != NO_ROUTE)
