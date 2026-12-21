"""Pin Commission (EU) 2025/2620 benchmark Column B for FER default SEFA.

Usage: python3 scripts/fer/build_benchmarks.py /path/to/CBAM Benchmarks_20260206.xlsx
"""

import hashlib
import json
import sys
from decimal import Decimal
from pathlib import Path

from openpyxl import load_workbook


SOURCE_SHA256 = "b79108b025e697822f0f59de477fa68066c1c05c228fae2270cd230af84e8a7b"
SOURCE_URL = "https://taxation-customs.ec.europa.eu/document/download/9877523c-2a02-4926-a211-aefae7cf6d0d_en?filename=CBAM+Benchmarks_20260206.xlsx"
OUTPUT = Path(__file__).resolve().parents[2] / "packages/platform/data/fer-benchmarks-2026.json"
SECTORS = {"Cement", "Hydrogen", "Fertilisers", "Iron & Steel", "Aluminium"}


def main(path):
    source = Path(path)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != SOURCE_SHA256:
        raise ValueError(f"Benchmark workbook SHA-256 changed: {digest}")
    sheet = load_workbook(source, read_only=True, data_only=True)["Benchmarks"]
    benchmarks = {}
    sector = None
    code = None
    for row_number, row in enumerate(sheet.iter_rows(min_row=2, max_col=6, values_only=True), 2):
        first = row[0]
        if first in SECTORS:
            sector, code = first, None
            continue
        if isinstance(first, int) and len(str(first)) == 8:
            code = str(first)
            if code in benchmarks:
                raise ValueError(f"Duplicate benchmark CN: {code}")
            benchmarks[code] = {"sector": sector, "b": []}
        elif first is not None:
            code = None
        if code is None or row[4] is None:
            continue
        if not isinstance(row[4], (int, float)) or sector is None:
            raise ValueError(f"Unexpected benchmark at E{row_number}: {row[4]!r}")
        benchmarks[code]["b"].append([str(Decimal(str(row[4]))), str(row[5] or ""), row_number])
    if len(benchmarks) != 570 or any(not entry["b"] for entry in benchmarks.values()):
        raise ValueError("Incomplete benchmark extraction")
    data = {"sourceSha256": digest, "sourceUrl": SOURCE_URL,
            "legalBasis": "Commission Implementing Regulation (EU) 2025/2620 Annex point 5 Column B",
            "sheet": "Benchmarks", "benchmarks": benchmarks}
    OUTPUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main(sys.argv[1])
