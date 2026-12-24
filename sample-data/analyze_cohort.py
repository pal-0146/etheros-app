"""Sample Compute-to-Data analytics & lightweight classifier script for clinical_cohort.csv.

Reads ONLY from ETHEROS_INPUT_PATH and writes ONLY aggregate metrics + trained weights
into ETHEROS_OUTPUT_DIR (passes the 4-layer Output Gatekeeper with zero row leakage).
"""

import csv
import json
import os
import statistics
from pathlib import Path

in_path = Path(os.environ["ETHEROS_INPUT_PATH"])
out_dir = Path(os.environ["ETHEROS_OUTPUT_DIR"])

with in_path.open("r", encoding="utf-8") as f:
    rows = list(csv.DictReader(f))

n = len(rows)
ages = [float(r["age"]) for r in rows]
bmis = [float(r["bmi"]) for r in rows]
glucoses = [float(r["glucose"]) for r in rows]
outcomes = [int(r["outcome"]) for r in rows]

pos_rows = [r for r in rows if int(r["outcome"]) == 1]
neg_rows = [r for r in rows if int(r["outcome"]) == 0]

# Simple threshold-based risk model trained on cohort averages
glucose_threshold = round(
    (statistics.mean(float(r["glucose"]) for r in pos_rows) +
     statistics.mean(float(r["glucose"]) for r in neg_rows)) / 2,
    2,
)
preds = [1 if float(r["glucose"]) >= glucose_threshold else 0 for r in rows]
accuracy = round(sum(p == y for p, y in zip(preds, outcomes)) / n, 4)

report = {
    "dataset": os.environ.get("ETHEROS_INPUT_FILENAME"),
    "workerNode": os.environ.get("ETHEROS_WORKER_NODE"),
    "sampleCount": n,
    "positiveCases": len(pos_rows),
    "negativeCases": len(neg_rows),
    "positiveRate": round(len(pos_rows) / n, 4),
    "aggregates": {
        "meanAge": round(statistics.mean(ages), 2),
        "meanBmi": round(statistics.mean(bmis), 2),
        "meanGlucose": round(statistics.mean(glucoses), 2),
        "medianGlucose": round(statistics.median(glucoses), 2),
    },
    "trainedModel": {
        "type": "glucose-threshold-classifier",
        "threshold": glucose_threshold,
        "trainingAccuracy": accuracy,
    },
}

(out_dir / "model_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(f"Trained classifier on {n} records (accuracy={accuracy:.1%}) via {report['workerNode']}")
