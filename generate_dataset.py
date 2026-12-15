"""Generate the demonstration dataset used to train the Random Forest.

The labels follow an explicit, documented rule (the same heuristic health score
used by analyzer.py) with a small amount of label noise. This is a SYNTHETIC
demonstration dataset, not an empirical benchmark.
"""
from pathlib import Path
import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parent / "dataset" / "code_health_dataset.csv"
N = 1000
SEED = 42
THRESHOLD = 70      # health score below this -> Potentially Problematic (1)
NOISE = 0.04        # fraction of labels flipped to mimic imperfect judgement


def health_score(cc, dup, unused, nest, long_fn):
    score = 100
    score -= max(0, cc - 5) * 3
    score -= dup * 4
    score -= long_fn * 5
    score -= unused * 2
    score -= max(0, nest - 2) * 5
    return max(0, min(100, round(score)))


def main():
    rng = np.random.default_rng(SEED)
    rows = []
    for i in range(N):
        # Half of the samples are "tidy" code, half are "messy" code.
        messy = i % 2 == 1
        loc = int(np.clip(rng.lognormal(4.2 if not messy else 4.8, 0.7), 5, 400))
        functions = int(np.clip(rng.poisson(max(1, loc / (14 if not messy else 18))), 0, 25))
        classes = int(np.clip(rng.poisson(1.0 if not messy else 1.5), 0, 8))
        if messy:
            cc = int(np.clip(1 + rng.poisson(5 + loc / 40), 1, 20))
            nest = int(np.clip(rng.poisson(3.2), 1, 7))
            dup = int(np.clip(rng.poisson(2.2), 0, 6))
            unused = int(np.clip(rng.poisson(2.5), 0, 6))
            avg_len = round(float(np.clip(rng.normal(26, 12), 3, 55)), 1) if functions else 0.0
            long_fn = int(np.clip(rng.poisson(1.4), 0, 4)) if functions else 0
        else:
            cc = int(np.clip(1 + rng.poisson(1.5 + loc / 80), 1, 20))
            nest = int(np.clip(rng.poisson(1.0) + 1, 1, 7))
            dup = int(np.clip(rng.poisson(0.5), 0, 6))
            unused = int(np.clip(rng.poisson(0.6), 0, 6))
            avg_len = round(float(np.clip(rng.normal(9, 4), 3, 55)), 1) if functions else 0.0
            long_fn = int(np.clip(rng.poisson(0.2), 0, 4)) if functions else 0
        label = 1 if health_score(cc, dup, unused, nest, long_fn) < THRESHOLD else 0
        if rng.random() < NOISE:
            label = 1 - label
        rows.append([cc, dup, unused, nest, avg_len, long_fn, loc, functions, classes, label])
    cols = ["cyclomatic_complexity", "code_duplication", "unused_variables", "max_nesting",
            "avg_function_length", "long_functions", "lines_of_code", "functions", "classes", "label"]
    df = pd.DataFrame(rows, columns=cols).sample(frac=1, random_state=SEED).reset_index(drop=True)
    OUT.parent.mkdir(exist_ok=True)
    df.to_csv(OUT, index=False)
    print(df["label"].value_counts().to_dict(), "rows:", len(df))


if __name__ == "__main__":
    main()
