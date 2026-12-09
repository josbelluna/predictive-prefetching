import numpy as np
import pandas as pd

from pp_ml.samples import EXIT, samples
from pp_ml.table import LOG_LOSS_FLOOR, compile_cells, scores, table_proba

CLASSES = sorted(["/a", "/b", EXIT])


def pageviews(rows):
    return pd.DataFrame(
        [
            {"split": "train", "route": r, "after": a, "conditions": c, "depth": len(a) + 1, "device": "desktop", "entry": "click", "next": n}
            for r, a, c, n in rows
        ]
    )


def test_samples_one_per_condition_with_values():
    s = samples(pageviews([("/a", ["/b"], ["land", "scroll:50", "dwell:2000", "hover:/b"], None)]))
    assert list(s["cond"]) == ["land", "scroll:50", "dwell:2000", "hover:/b"]
    assert list(s["scroll"]) == [0, 50, 0, 0]
    assert list(s["dwell_s"]) == [0, 0, 2, 0]
    assert list(s["n_intent"]) == [0, 0, 0, 1]
    assert set(s["label"]) == {EXIT} and set(s["h1"]) == {"/b"} and set(s["h2"]) == {"<none>"}


def test_cells_average_the_model_per_context_and_keep_backoff_cells():
    s = samples(pageviews([("/a", ["/b"], ["land"], "/b")] * 3 + [("/a", [], ["land"], None)]))
    proba = np.array([[0.2, 0.8, 0.0]] * 3 + [[0.0, 0.0, 1.0]])  # columns: /a, /b, <exit>
    cells = compile_cells(s, proba, CLASSES, min_support=3)
    by_after = {tuple(c["after"]): c for c in cells}
    assert by_after[()]["n"] == 4
    assert by_after[()]["next"] == {"/a": 0.15, "/b": 0.6, EXIT: 0.25}
    assert by_after[("/b",)]["next"] == {"/a": 0.2, "/b": 0.8}
    assert len(compile_cells(s, proba, CLASSES, min_support=4)) == 1


def test_table_uses_the_longest_matching_history():
    cells = [
        {"route": "/a", "after": [], "when": "land", "n": 9, "next": {"/b": 1.0}},
        {"route": "/a", "after": ["/b"], "when": "land", "n": 9, "next": {"/a": 1.0}},
    ]
    s = samples(pageviews([("/a", ["/c", "/b"], ["land"], "/a"), ("/a", ["/c"], ["land"], "/a"), ("/z", [], ["land"], "/a")]))
    p = table_proba(cells, s, CLASSES)
    assert p.tolist() == [[1, 0, 0], [0, 1, 0], [0, 0, 0]]
    m = scores(p, s["label"], CLASSES)
    assert m["top3"] == round(1 / 3, 4)
    assert m["log_loss"] == round(float(-2 * np.log(LOG_LOSS_FLOOR) / 3), 4)
