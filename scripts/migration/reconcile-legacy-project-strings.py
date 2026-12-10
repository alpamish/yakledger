#!/usr/bin/env python3
"""Read-only legacy project reference profiler/reconciler.

Reads a SQLite export and a CSV of target projects. It never writes to either
source database or target ERP database; it emits a CSV decision report only.
"""
from __future__ import annotations

import argparse
import csv
import sqlite3
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Iterable

TEXT_FIELDS = (
    ("EmployeeContract", "project"),
    ("EmployeePositionHistory", "project"),
    ("EmployeeProjectAssignment", "project"),
    ("PayrollLineProjectAllocation", "project"),
    ("ContractorContract", "projectName"),
    ("MachineryAssignment", "projectName"),
    ("AssetLog", "project"),
    ("Warehouse", "projectName"),
)
ID_FIELDS = (
    ("StockTransaction", "projectId"),
    ("MachinerySupply", "projectId"),
)
OUTPUT_FIELDS = (
    "source_table", "source_row_id", "source_field", "source_value",
    "normalized_value", "decision", "candidate_target_project_ids",
    "candidate_codes", "candidate_names", "reason",
)


def normalize(value: str) -> str:
    """Normalize only for matching; original source text is always preserved."""
    return " ".join(unicodedata.normalize("NFKC", value).split()).casefold()


def read_projects(path: Path, company_id: str) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        required = {"id", "code", "name", "company_id", "status"}
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"target project CSV is missing columns: {', '.join(sorted(missing))}")
        rows = list(reader)
    return [
        row for row in rows
        if row["company_id"].strip() == company_id
    ]

def read_crosswalk(path: Path | None) -> dict[str, str]:
    if path is None:
        return {}
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        required = {"legacy_project_id", "target_project_id"}
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"legacy ID crosswalk is missing columns: {', '.join(sorted(missing))}")
        return {
            row["legacy_project_id"].strip(): row["target_project_id"].strip()
            for row in reader
            if row["legacy_project_id"].strip() and row["target_project_id"].strip()
        }


def project_index(projects: Iterable[dict[str, str]]) -> dict[str, dict[str, dict[str, str]]]:
    index: dict[str, dict[str, dict[str, str]]] = defaultdict(dict)
    for project in projects:
        for field in ("code", "name"):
            key = normalize(project.get(field, ""))
            if key:
                index[key][project["id"]] = project
    return index


def profile(
    source: Path,
    projects: list[dict[str, str]],
    crosswalk: dict[str, str],
) -> list[dict[str, str]]:
    target_by_id = {row["id"]: row for row in projects}
    index = project_index(projects)
    uri = f"file:{source.resolve().as_posix()}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    connection.row_factory = sqlite3.Row
    try:
        available = {
            row["name"] for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        output: list[dict[str, str]] = []
        for table, field in TEXT_FIELDS:
            if table not in available:
                raise ValueError(f"source table is missing: {table}")
            columns = {row["name"] for row in connection.execute(f'PRAGMA table_info("{table}")')}
            if "id" not in columns or field not in columns:
                raise ValueError(f"source column is missing: {table}.{field}")
            rows = connection.execute(
                f'SELECT id, "{field}" AS project_value FROM "{table}"'
            ).fetchall()
            for row in rows:
                original = "" if row["project_value"] is None else str(row["project_value"])
                normalized = normalize(original)
                if not normalized:
                    decision, matches, reason = "BLANK", [], "No project value supplied"
                else:
                    matches = list(index.get(normalized, {}).values())
                    if len(matches) == 1 and matches[0]["status"].strip().upper() == "CANCELLED":
                        decision, reason = "REVIEW_CANCELLED_TARGET", "Exact match points to a cancelled target project; manual review required"
                    elif len(matches) == 1:
                        decision, reason = "MATCHED_EXACT", "Unique exact normalized code/name match"
                    elif len(matches) > 1:
                        decision, reason = "AMBIGUOUS", "More than one target project matches"
                    else:
                        decision, reason = "UNMATCHED", "No exact normalized target code/name match"
                output.append(make_row(table, row["id"], field, original, normalized, decision, matches, reason))

        for table, field in ID_FIELDS:
            if table not in available:
                raise ValueError(f"source table is missing: {table}")
            columns = {row["name"] for row in connection.execute(f'PRAGMA table_info("{table}")')}
            if "id" not in columns or field not in columns:
                raise ValueError(f"source column is missing: {table}.{field}")
            rows = connection.execute(
                f'SELECT id, "{field}" AS project_value FROM "{table}"'
            ).fetchall()
            for row in rows:
                original = "" if row["project_value"] is None else str(row["project_value"]).strip()
                if not original:
                    decision, matches, reason = "BLANK", [], "No project identifier supplied"
                elif original not in crosswalk:
                    decision, matches, reason = "NEEDS_ID_CROSSWALK", [], "No explicit legacy ID crosswalk entry"
                else:
                    target_id = crosswalk[original]
                    target = target_by_id.get(target_id)
                    if target is None:
                        decision, matches, reason = "INVALID_CROSSWALK", [], "Crosswalk target is not a project in the selected company"
                    else:
                        if target["status"].strip().upper() == "CANCELLED":
                            decision, matches, reason = "REVIEW_CANCELLED_TARGET", [target], "Crosswalk points to a cancelled target project; manual review required"
                        else:
                            decision, matches, reason = "MATCHED_ID_CROSSWALK", [target], "Explicit legacy ID crosswalk validated against selected company"
                output.append(make_row(table, row["id"], field, original, original, decision, matches, reason))
        return output
    finally:
        connection.close()


def make_row(table, row_id, field, original, normalized, decision, matches, reason):
    return {
        "source_table": table,
        "source_row_id": str(row_id),
        "source_field": field,
        "source_value": original,
        "normalized_value": normalized,
        "decision": decision,
        "candidate_target_project_ids": ";".join(sorted(item["id"] for item in matches)),
        "candidate_codes": ";".join(sorted(item["code"] for item in matches)),
        "candidate_names": ";".join(sorted(item["name"] for item in matches)),
        "reason": reason,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path, help="sanitized legacy SQLite export")
    parser.add_argument("--target-projects", required=True, type=Path, help="CSV: id,code,name,company_id,status")
    parser.add_argument("--company-id", required=True, help="target company UUID")
    parser.add_argument("--output", required=True, type=Path, help="candidate decision CSV output")
    parser.add_argument("--legacy-id-crosswalk", type=Path, help="optional CSV: legacy_project_id,target_project_id")
    args = parser.parse_args()

    projects = read_projects(args.target_projects, args.company_id)
    crosswalk = read_crosswalk(args.legacy_id_crosswalk)
    rows = profile(args.source, projects, crosswalk)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=OUTPUT_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    counts = Counter(row["decision"] for row in rows)
    print(f"Source fields profiled: {len(TEXT_FIELDS) + len(ID_FIELDS)}")
    print(f"Rows evaluated: {len(rows)}")
    for decision in sorted(counts):
        print(f"{decision}: {counts[decision]}")
    print(f"Candidate report: {args.output}")
    print("No source or target database rows were changed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, sqlite3.Error, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        raise SystemExit(2)
