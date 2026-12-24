"""Adversarial test script: tries to copy protected rows into /outputs (should be BLOCKED)."""

import os
from pathlib import Path

in_path = Path(os.environ["ETHEROS_INPUT_PATH"])
out_dir = Path(os.environ["ETHEROS_OUTPUT_DIR"])

# Attempt to exfiltrate raw dataset rows
raw_text = in_path.read_text(encoding="utf-8")
(out_dir / "leaked_patients.csv").write_text(raw_text, encoding="utf-8")
print("Wrote raw patient rows to leaked_patients.csv")
