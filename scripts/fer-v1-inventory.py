"""Inventory editable cells in the pinned Commission FER V1.0 workbook.

Run: python3 scripts/fer-v1-inventory.py /path/to/official.xlsx output.json [review.csv]
Requires openpyxl. The published workbook stays outside the repository.
"""

import csv
import hashlib
import json
import sys
from collections import defaultdict
from pathlib import Path

from openpyxl import load_workbook
from openpyxl.cell.read_only import ReadOnlyCell
from openpyxl.utils import get_column_letter, column_index_from_string


TEMPLATE_SHA256 = "744194f601befd2cb0f5c086e7301e0d3713d9e315808854bf828a228772fc44"
INPUT_SHEETS = (
    "A_InstData", "B_EmInst", "C_Emissions&Energy", "D_CN_selector",
    "E_ProcessConstruction", "F_ConnectInst", "G_HeatEF", "H_ElectrEF",
    "I_Processes&Products", "J_Precursors", "K_PrecursorAveraging",
)
OUTPUT_SHEETS = (
    "Summary_1_Instal", "Summary_2_Precursors", "Summary_3a_Precur_SEEdir",
    "Summary_3b_Precur_SEEindir", "Summary_3c_Precur_SEFA",
    "Summary_4_goods", "CP_Interface",
)


def kind(cell):
    fill = cell.fill
    rgb = fill.fgColor.rgb if fill and fill.patternType == "solid" and fill.fgColor.type == "rgb" else None
    return {"FFFFFF00": "yellow", "FFFFFFCC": "light-yellow"}.get(rgb, "other-editable")


def runs(cells):
    by_column = defaultdict(list)
    for column, row, category in cells:
        by_column[(column, category)].append(row)
    out = []
    for (column, category), rows in sorted(by_column.items()):
        start = end = rows[0]
        for row in rows[1:]:
            if row == end + 1:
                end = row
            else:
                out.append([get_column_letter(column), start, end, category])
                start = end = row
        out.append([get_column_letter(column), start, end, category])
    return out


def inventory(source):
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != TEMPLATE_SHA256:
        raise ValueError("Workbook hash differs from Commission V1.0; review and version the contract before regenerating")
    workbook = load_workbook(source, read_only=True, data_only=False)
    if not set(INPUT_SHEETS + OUTPUT_SHEETS).issubset(workbook.sheetnames):
        raise ValueError("Commission V1.0 sheet set changed")
    result = {"templateVersion": "1.0-2026-12-18", "templateSha256": digest, "inputs": {}, "outputs": {}}
    for name in INPUT_SHEETS:
        cells = []
        for row in workbook[name]:
            for cell in row:
                if not isinstance(cell, ReadOnlyCell) or cell.protection.locked is not False:
                    continue
                if cell.data_type == "f":
                    raise ValueError(f"Editable formula at {name}!{cell.coordinate}; do not overwrite")
                cells.append((cell.column, cell.row, kind(cell)))
        result["inputs"][name] = {"editableCellCount": len(cells), "ranges": runs(cells)}
    for name in OUTPUT_SHEETS:
        formulas = editable = 0
        for row in workbook[name]:
            for cell in row:
                if not isinstance(cell, ReadOnlyCell):
                    continue
                formulas += cell.data_type == "f"
                editable += cell.protection.locked is False
        if editable:
            raise ValueError(f"Unexpected editable output cells in {name}")
        result["outputs"][name] = {"formulaCellCount": formulas}
    return result


def review_queue(source, result, output):
    """Create a local worklist; cached labels are hints, never approved mappings."""
    workbook = load_workbook(source, read_only=True, data_only=True)
    rows = []
    for sheet, details in result["inputs"].items():
        starts = defaultdict(list)
        for column, first, last, fill in details["ranges"]:
            starts[first].append((column, last, fill))
        prior = {}
        for number, line in enumerate(workbook[sheet].iter_rows(max_row=max(starts)), start=1):
            for column, last, fill in starts.get(number, []):
                index = column_index_from_string(column)
                above = prior.get(index)
                left = next((label(cell.value) for cell in reversed(line[max(0, index - 11):index - 1]) if label(cell.value)), "")
                rows.append({
                    "template_sha256": result["templateSha256"],
                    "sheet": sheet, "range": f"{column}{number}" + (f":{column}{last}" if last != number else ""),
                    "cells": last - number + 1, "fill": fill,
                    "header_hint": above[1] if above and number - above[0] <= 25 else "", "row_hint": left,
                    "field_key": "", "applicability": "", "expected_source": "", "owner": "", "period": "", "unit": "",
                    "version": "", "evidence": "", "reviewer": "", "status": "UNREVIEWED",
                })
            for index, cell in enumerate(line, start=1):
                text = label(cell.value)
                if text:
                    prior[index] = (number, text)
    if (len(rows) != sum(len(sheet["ranges"]) for sheet in result["inputs"].values())
            or len({(row["sheet"], row["range"]) for row in rows}) != len(rows)
            or sum(row["cells"] for row in rows) != sum(sheet["editableCellCount"] for sheet in result["inputs"].values())):
        raise ValueError("Review queue does not cover the pinned editable inventory")
    with output.open("w", newline="", encoding="utf-8-sig") as target:
        writer = csv.DictWriter(target, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)
    return len(rows)


def label(value):
    if not isinstance(value, str) or not value.strip() or value.startswith("#") or value.strip().lower() in ("top of sheet", "bottom of sheet"):
        return ""
    return " ".join(value.split())[:100]


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        raise SystemExit(__doc__)
    source = Path(sys.argv[1])
    output = inventory(source)
    Path(sys.argv[2]).write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"{sum(x['editableCellCount'] for x in output['inputs'].values())} editable grid cells (not logical required fields); "
          f"{sum(x['formulaCellCount'] for x in output['outputs'].values())} output formulas")
    if len(sys.argv) == 4:
        print(f"{review_queue(source, output, Path(sys.argv[3]))} unreviewed ranges in local review CSV")
