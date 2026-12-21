"""Extract the Commission's corrected Annex I values without changing the source file.

Usage: python3 scripts/fer/build_default_values.py /path/to/official.xlsx
Requires openpyxl for this one-time build; runtime lookup uses the checked-in JSON.
"""

import hashlib
import json
import re
import sys
from pathlib import Path

from openpyxl import load_workbook


SOURCE_SHA256 = "900583811c7e1194799eb9bdbad2d6d7e1100f5a7d80a664c1584a8fce6f9f35"
SOURCE_URL = "https://taxation-customs.ec.europa.eu/document/download/1c05d211-80cb-4aaa-8ef0-e08005a95d7e_en?filename=DV+correcting+act_final+update_06.08.xlsx"
ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / "packages/platform/data/fer-default-values-2026.json"
COUNTRIES = json.loads((Path(__file__).parent / "country-sheets.json").read_text())
CODE = re.compile(r"\d{4}(?:\d{2})?(?:\d{2})?(?:\d{2})?")
NUMBER = re.compile(r"\d+(?:,\d+)?")
SECTORS = {"Cement", "Fertilisers", "Aluminium", "Hydrogen", "Iron and steel"}


def value(raw):
    text = str(raw or "").strip()
    if text in ("-", "N/A", "see below"):
        return text
    if not NUMBER.fullmatch(text):
        raise ValueError(f"Unexpected default value: {text!r}")
    return text.replace(",", ".")


def extract(sheet):
    result = []
    seen = set()
    sector = None
    for row_number, row in enumerate(sheet.iter_rows(min_row=3, values_only=True), 3):
        if row[0] in SECTORS:
            sector = row[0]
            continue
        code = re.sub(r"\s+", "", str(row[0] or ""))
        if not CODE.fullmatch(code):
            continue
        if sector is None:
            raise ValueError(f"No sector for {sheet.title}!A{row_number}")
        direct, indirect, total = (value(raw) for raw in row[2:5])
        if direct == indirect == total == "see below":
            continue
        if code in seen:
            raise ValueError(f"Duplicate code in {sheet.title}: {code}")
        seen.add(code)
        result.append([code, direct, indirect, total, str(row[5] or ""), row_number, sector])
    return result


def extract_annex_iv(sheet):
    result = []
    sector = None
    seen = set()
    for row_number, row in enumerate(sheet.iter_rows(min_row=3, max_col=4, values_only=True), 3):
        if row[0] in SECTORS:
            sector = row[0]
            continue
        code = re.sub(r"\s+", "", str(row[0] or ""))
        if not CODE.fullmatch(code):
            continue
        highest = value(row[2])
        if highest == "see below":
            continue
        if code in seen or sector is None:
            raise ValueError(f"Invalid Annex IV code at A{row_number}: {code}")
        seen.add(code)
        result.append([code, highest, str(row[3] or ""), row_number, sector])
    return result


def main(path):
    source = Path(path)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != SOURCE_SHA256:
        raise ValueError(f"Workbook SHA-256 changed: {digest}")
    workbook = load_workbook(source, read_only=True, data_only=True)
    expected = set(COUNTRIES.values()) | {"Overview", "Version History", "_Other Countries and Territorie", "Annex IV"}
    if set(workbook.sheetnames) != expected:
        raise ValueError("Country sheets differ from the reviewed Commission file")
    output = {
        "sourceSha256": digest,
        "sourceUrl": SOURCE_URL,
        "legalBasis": "Commission Implementing Regulation (EU) 2025/2621 Annex I as corrected by (EU) 2026/1740",
        "reviewedForYear": 2026,
        "columns": ["cnOrTaric", "baseSeeDir", "baseSeeIndir", "baseTotal", "benchmarkRoute", "row", "sector"],
        "countries": {code: {"sheet": name, "rows": extract(workbook[name])} for code, name in sorted(COUNTRIES.items())},
        "other": {"sheet": "_Other Countries and Territorie", "rows": extract(workbook["_Other Countries and Territorie"])},
        "annexIV": {"sheet": "Annex IV", "rows": extract_annex_iv(workbook["Annex IV"])},
    }
    OUTPUT.write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"Wrote {OUTPUT}: {sum(len(v['rows']) for v in output['countries'].values())} country rows")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: build_default_values.py official.xlsx")
    main(sys.argv[1])
