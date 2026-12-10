from __future__ import annotations

import csv
import importlib.util
import sqlite3
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("reconcile-legacy-project-strings.py")
SPEC = importlib.util.spec_from_file_location("legacy_project_reconciler", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MODULE)


class LegacyProjectReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / "legacy.sqlite"
        self.projects_csv = self.root / "projects.csv"
        self.crosswalk_csv = self.root / "crosswalk.csv"
        self._create_source()
        self._create_projects()
        self._create_crosswalk()

    def tearDown(self):
        self.temp.cleanup()

    def _create_source(self):
        connection = sqlite3.connect(self.source)
        try:
            for table, field in MODULE.TEXT_FIELDS + MODULE.ID_FIELDS:
                connection.execute(f'CREATE TABLE "{table}" (id TEXT PRIMARY KEY, "{field}" TEXT)')
            connection.executemany(
                'INSERT INTO EmployeeContract (id, project) VALUES (?, ?)',
                [
                    ("exact", "  QRS  "),
                    ("ambiguous", "Qaisar Road"),
                    ("unmatched", "Unknown Legacy Project"),
                    ("blank", "   "),
                    ("foreign", "FOREIGN"),
                    ("cancelled-target", "Cancelled Project"),
                ],
            )
            connection.execute(
                'INSERT INTO StockTransaction (id, projectId) VALUES (?, ?)',
                ("crosswalk-valid", "legacy-42"),
            )
            connection.execute(
                'INSERT INTO StockTransaction (id, projectId) VALUES (?, ?)',
                ("crosswalk-cancelled", "legacy-cancelled"),
            )
            connection.execute(
                'INSERT INTO MachinerySupply (id, projectId) VALUES (?, ?)',
                ("crosswalk-invalid", "legacy-foreign"),
            )
            connection.commit()
        finally:
            connection.close()

    def _create_projects(self):
        with self.projects_csv.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=["id", "code", "name", "company_id", "status"])
            writer.writeheader()
            writer.writerows([
                {"id": "p1", "code": "QRS", "name": "Qaisar Road", "company_id": "company-a", "status": "ACTIVE"},
                {"id": "p2", "code": "QRS-ALT", "name": "Qaisar Road", "company_id": "company-a", "status": "ACTIVE"},
                {"id": "p3", "code": "NEW", "name": "New Project", "company_id": "company-a", "status": "COMPLETED"},
                {"id": "foreign", "code": "FOREIGN", "name": "Foreign Project", "company_id": "company-b", "status": "ACTIVE"},
                {"id": "cancelled", "code": "CANCELLED", "name": "Cancelled Project", "company_id": "company-a", "status": "CANCELLED"},
            ])

    def _create_crosswalk(self):
        with self.crosswalk_csv.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=["legacy_project_id", "target_project_id"])
            writer.writeheader()
            writer.writerows([
                {"legacy_project_id": "legacy-42", "target_project_id": "p3"},
                {"legacy_project_id": "legacy-foreign", "target_project_id": "foreign"},
                {"legacy_project_id": "legacy-cancelled", "target_project_id": "cancelled"},
            ])

    def test_classifies_exact_ambiguous_unmatched_blank_and_crosswalk_values(self):
        projects = MODULE.read_projects(self.projects_csv, "company-a")
        crosswalk = MODULE.read_crosswalk(self.crosswalk_csv)
        rows = MODULE.profile(self.source, projects, crosswalk)
        by_source = {(row["source_table"], row["source_row_id"]): row for row in rows}

        self.assertEqual(by_source[("EmployeeContract", "exact")]["decision"], "MATCHED_EXACT")
        self.assertEqual(by_source[("EmployeeContract", "exact")]["candidate_target_project_ids"], "p1")
        self.assertEqual(by_source[("EmployeeContract", "ambiguous")]["decision"], "AMBIGUOUS")
        self.assertEqual(by_source[("EmployeeContract", "unmatched")]["decision"], "UNMATCHED")
        self.assertEqual(by_source[("EmployeeContract", "blank")]["decision"], "BLANK")
        self.assertEqual(by_source[("EmployeeContract", "foreign")]["decision"], "UNMATCHED")
        self.assertEqual(by_source[("EmployeeContract", "cancelled-target")]["decision"], "REVIEW_CANCELLED_TARGET")
        self.assertEqual(by_source[("StockTransaction", "crosswalk-valid")]["decision"], "MATCHED_ID_CROSSWALK")
        self.assertEqual(by_source[("StockTransaction", "crosswalk-valid")]["candidate_target_project_ids"], "p3")
        self.assertEqual(by_source[("MachinerySupply", "crosswalk-invalid")]["decision"], "INVALID_CROSSWALK")
        self.assertEqual(by_source[("StockTransaction", "crosswalk-cancelled")]["decision"], "REVIEW_CANCELLED_TARGET")

    def test_missing_id_crosswalk_is_not_fuzzy_matched(self):
        rows = MODULE.profile(self.source, MODULE.read_projects(self.projects_csv, "company-a"), {})
        row = next(item for item in rows if item["source_row_id"] == "crosswalk-valid")
        self.assertEqual(row["decision"], "NEEDS_ID_CROSSWALK")

    def test_source_database_is_never_modified(self):
        before = self.source.stat().st_size
        MODULE.profile(self.source, MODULE.read_projects(self.projects_csv, "company-a"), {})
        self.assertEqual(self.source.stat().st_size, before)
        connection = sqlite3.connect(f"file:{self.source}?mode=ro", uri=True)
        try:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM EmployeeContract").fetchone()[0], 6)
        finally:
            connection.close()


if __name__ == "__main__":
    unittest.main()
