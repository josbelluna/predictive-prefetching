"""Train the ML predictor and write its prediction table.

    pnpm --filter pp-server mapper ml-export --events data/events/ga4 --site ga4
    uv run --extra lightgbm python -m pp_ml.train --site ga4 --model lightgbm
    uv run python -m pp_ml.train --site ga4 --model logreg

It trains on the train split (LightGBM stops early on the validation split),
compiles the model into a table of the same contexts the graph uses, and
reports the compile loss: test log loss and top-3 of the model itself against
the table built from it. `mapper build --method ml` and `mapper eval` read the
table; the bench compiles it into the ml arm's mapper.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd

from .samples import CATEGORICAL, FEATURES, NUMERIC, load_pageviews, samples
from .table import compile_cells, scores, table_proba

ROOT = Path(__file__).resolve().parents[2]
MIN_SUPPORT = 20
# Validation samples LightGBM scores each round to decide when to stop.
MAX_VALIDATION = 300_000


class LightGbm:
    def __init__(self, seed: int):
        try:
            from lightgbm import LGBMClassifier
        except ImportError as err:
            raise SystemExit("LightGBM is not installed; run `uv sync --extra lightgbm`") from err
        except OSError as err:
            raise SystemExit(f"LightGBM could not load its native library (on macOS, `brew install libomp`): {err}") from err
        self.model = LGBMClassifier(
            n_estimators=1000,
            learning_rate=0.05,
            num_leaves=63,
            min_child_samples=50,
            subsample=0.5,
            subsample_freq=1,
            colsample_bytree=0.8,
            random_state=seed,
            verbose=-1,
        )
        self.categories: dict[str, pd.Index] = {}

    def _frame(self, s: pd.DataFrame) -> pd.DataFrame:
        x = s[FEATURES].copy()
        for c in CATEGORICAL:
            x[c] = pd.Categorical(x[c], categories=self.categories[c])
        return x

    def fit(self, train: pd.DataFrame, validation: pd.DataFrame) -> dict:
        from lightgbm import early_stopping

        self.categories = {c: pd.Index(sorted(train[c].unique())) for c in CATEGORICAL}
        self.model.fit(
            self._frame(train),
            train["label"],
            eval_set=[(self._frame(validation), validation["label"])],
            callbacks=[early_stopping(30, verbose=False)],
        )
        gain = self.model.booster_.feature_importance(importance_type="gain")
        share = {f: round(float(g / gain.sum()), 4) for f, g in sorted(zip(FEATURES, gain), key=lambda x: -x[1])}
        return {"best_iteration": int(self.model.best_iteration_ or self.model.n_estimators), "gain_share": share}

    @property
    def classes(self) -> list[str]:
        return [str(c) for c in self.model.classes_]

    def proba(self, s: pd.DataFrame) -> np.ndarray:
        return self.model.predict_proba(self._frame(s))


class LogReg:
    """The simpler check: multinomial logistic regression on one-hot features and two crosses."""

    CROSSES = {"route_cond": ("route", "cond"), "route_h1": ("route", "h1")}

    def __init__(self, seed: int):
        from sklearn.compose import ColumnTransformer
        from sklearn.linear_model import LogisticRegression
        from sklearn.pipeline import Pipeline
        from sklearn.preprocessing import OneHotEncoder, StandardScaler

        categorical = CATEGORICAL + list(self.CROSSES)
        pre = ColumnTransformer(
            [
                ("cat", OneHotEncoder(handle_unknown="infrequent_if_exist", min_frequency=MIN_SUPPORT), categorical),
                ("num", StandardScaler(), NUMERIC),
            ]
        )
        self.model = Pipeline([("pre", pre), ("clf", LogisticRegression(max_iter=500, random_state=seed))])

    def _frame(self, s: pd.DataFrame) -> pd.DataFrame:
        x = s[FEATURES].copy()
        for name, (a, b) in self.CROSSES.items():
            x[name] = s[a] + "|" + s[b]
        return x

    def fit(self, train: pd.DataFrame, validation: pd.DataFrame) -> dict:
        self.model.fit(self._frame(train), train["label"])
        return {"iterations": int(np.max(self.model.named_steps["clf"].n_iter_))}

    @property
    def classes(self) -> list[str]:
        return [str(c) for c in self.model.classes_]

    def proba(self, s: pd.DataFrame) -> np.ndarray:
        return self.model.predict_proba(self._frame(s))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--site", default="ga4")
    parser.add_argument("--pageviews", type=Path, help="mapper ml-export output (default data/ml/<site>.pageviews.ndjson)")
    parser.add_argument("--model", choices=["lightgbm", "logreg"], default="lightgbm")
    parser.add_argument("--out", type=Path, help="table (default data/ml/<site>.predictions.json for lightgbm, .predictions.logreg.json for logreg)")
    parser.add_argument("--min-support", type=int, default=MIN_SUPPORT)
    parser.add_argument("--max-train", type=int, help="train on a random sample of this many samples (the table still averages over all of them)")
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args()
    data = ROOT / "data/ml"
    source = args.pageviews or data / f"{args.site}.pageviews.ndjson"
    out = args.out or data / (f"{args.site}.predictions.json" if args.model == "lightgbm" else f"{args.site}.predictions.{args.model}.json")

    started = time.time()
    pageviews = load_pageviews(source)
    s = samples(pageviews)
    train, validation, test = (s[s["split"] == split] for split in ("train", "validation", "test"))
    if train.empty or test.empty:
        raise SystemExit(f"{source} has no train or test page views")
    print(f"{len(pageviews)} page views, {len(s)} samples (train {len(train)}, validation {len(validation)}, test {len(test)}) in {time.time() - started:.0f} s")

    rng = np.random.default_rng(args.seed)
    fit_on = train if args.max_train is None or args.max_train >= len(train) else train.iloc[rng.choice(len(train), args.max_train, replace=False)]
    stop_on = validation if len(validation) <= MAX_VALIDATION else validation.iloc[rng.choice(len(validation), MAX_VALIDATION, replace=False)]
    model = LightGbm(args.seed) if args.model == "lightgbm" else LogReg(args.seed)
    started = time.time()
    fit = model.fit(fit_on, stop_on)
    fit_s = time.time() - started
    classes = model.classes
    print(f"Fitted {args.model} on {len(fit_on)} samples in {fit_s:.0f} s {fit}")

    cells = compile_cells(train, model.proba(train), classes, args.min_support)
    test_model = model.proba(test)
    test_table = table_proba(cells, test, classes)
    land = (test["cond"] == "land").to_numpy()
    report = {
        "site": args.site,
        "model": args.model,
        "fit": {**fit, "samples": len(fit_on), "seconds": round(fit_s)},
        "contexts": len(cells),
        # Land samples are one per test page view, as `mapper eval` scores tables.
        "test": {
            "land": {"model": scores(test_model[land], test["label"][land], classes), "table": scores(test_table[land], test["label"][land], classes)},
            "all_conditions": {"model": scores(test_model, test["label"], classes), "table": scores(test_table, test["label"], classes)},
        },
    }
    table = {
        "method": "ml",
        "model": args.model,
        "trained_on": {"split": "train", "pageviews": int((pageviews["split"] == "train").sum()), "k": 2},
        "cells": cells,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(table) + "\n")
    report_path = out.with_name(out.name.replace(".predictions", ".report"))
    report_path.write_text(json.dumps(report, indent=2) + "\n")

    print(f"Wrote {out}: {len(cells)} contexts; report {report_path}\n")
    print("Test                  log loss  nav loss   top-3")
    for scope, pair in report["test"].items():
        for what, m in pair.items():
            print(f"{scope:<14} {what:<6} {m['log_loss']:8.3f}  {m['log_loss_navigations']:8.3f}  {100 * m['top3']:5.1f}%")


if __name__ == "__main__":
    main()
