"""Compile a model into a prediction table, and score models and tables alike."""

from __future__ import annotations

import numpy as np
import pandas as pd

from .samples import EXIT, context_keys

# pp-core's LOG_LOSS_FLOOR, so these scores match `mapper eval`.
LOG_LOSS_FLOOR = 1e-4
MAX_AFTER = 2
# Probabilities below this are left out of a cell; the compiler's threshold is far above it.
MIN_WRITTEN = 1e-4


def compile_cells(s: pd.DataFrame, proba: np.ndarray, classes: list[str], min_support: int) -> list[dict]:
    """One cell per context, as the graph builds them: every `after` suffix up to MAX_AFTER routes, per condition.

    A cell's distribution is the model's prediction averaged over the
    training samples in that context. Cells with history need `min_support`
    samples, like the graph's; cells without are always kept.
    """
    cells: list[dict] = []
    for length in range(MAX_AFTER + 1):
        keys = context_keys(s, length)
        mask = keys.notna().to_numpy()
        codes, uniques = pd.factorize(keys[mask])
        n = np.bincount(codes)
        sums = np.column_stack([np.bincount(codes, weights=proba[mask, c], minlength=len(uniques)) for c in range(len(classes))])
        for i, key in enumerate(uniques):
            if length > 0 and n[i] < min_support:
                continue
            route, after, cond = key.split("|", 2)
            mean = sums[i] / n[i]
            cells.append(
                {
                    "route": route,
                    "after": after.split(">") if after else [],
                    "when": cond,
                    "n": int(n[i]),
                    "next": {c: round(float(p), 4) for c, p in zip(classes, mean) if p >= MIN_WRITTEN},
                }
            )
    return cells


def table_proba(cells: list[dict], s: pd.DataFrame, classes: list[str]) -> np.ndarray:
    """Each sample's distribution from the table: the cell with the longest matching history, as the executor picks it; zeros when none matches."""
    index = {c: i for i, c in enumerate(classes)}
    matrix = np.zeros((len(cells) + 1, len(classes)))
    rows: dict[str, int] = {}
    for r, cell in enumerate(cells):
        rows[f"{cell['route']}|{'>'.join(cell['after'])}|{cell['when']}"] = r
        for route, p in cell["next"].items():
            if route in index:
                matrix[r, index[route]] = p
    chosen = np.full(len(s), len(cells))
    for length in range(MAX_AFTER, -1, -1):
        found = context_keys(s, length).map(rows).to_numpy(dtype=float)
        free = (chosen == len(cells)) & ~np.isnan(found)
        chosen[free] = found[free].astype(int)
    return matrix[chosen]


def scores(proba: np.ndarray, labels: pd.Series, classes: list[str]) -> dict:
    """pp-core's `predictorMetrics`: log loss with exits, log loss of where users went given they stayed, and top-3 among non-exit routes."""
    index = {c: i for i, c in enumerate(classes)}
    y = labels.map(index).fillna(-1).to_numpy(dtype=int)
    known = y >= 0
    p = np.where(known, proba[np.arange(len(y)), np.maximum(y, 0)], 0.0)
    loss = -np.log(np.maximum(p, LOG_LOSS_FLOOR))
    exit_col = index.get(EXIT)
    navigated = (labels != EXIT).to_numpy()
    stay = 1 - proba[:, exit_col] if exit_col is not None else np.ones(len(y))
    nav_p = np.divide(p, stay, out=np.zeros_like(p), where=stay > 0)
    nav_loss = -np.log(np.maximum(nav_p[navigated], LOG_LOSS_FLOOR))
    ranked = proba.copy()
    if exit_col is not None:
        ranked[:, exit_col] = -1
    # Classes are sorted, so a stable sort breaks ties by route name as pp-core does.
    top3 = np.argsort(-ranked, axis=1, kind="stable")[:, :3]
    # pp-core ranks only the routes a cell names, so a route with no probability is never a hit.
    hits = ((top3 == y[:, None]).any(axis=1) & (p > 0))[navigated]
    return {
        "samples": int(len(y)),
        "navigations": int(navigated.sum()),
        "log_loss": round(float(loss.mean()), 4) if len(y) else 0.0,
        "log_loss_navigations": round(float(nav_loss.mean()), 4) if navigated.any() else 0.0,
        "top3": round(float(hits.mean()), 4) if navigated.any() else 0.0,
    }
