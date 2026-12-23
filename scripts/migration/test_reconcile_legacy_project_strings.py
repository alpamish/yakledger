from __future__ import annotations

import csv
import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("reconcile-legacy-project-strings.py")
SPEC = importlib.util.spec_from_file_location("legacy_project_reconciler", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MODULE)


class LegacyProjectReconciliationHelperTests(unittest.TestCase):
    """Test pure CSV/normalization helpers without creating a SQLite test DB."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.projects_csv = self.root / "projects.csv"
        self.crosswalk_csv = self.root / "crosswalk.csv"
        with self.projects_csv.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=["id", "code", "name", "company_id", "status"])
            writer.writeheader()
            writer.writerows([
                {"id": "p1", "code": "QRS", "name": "Qaisar Road", "company_id": "company-a", "status": "ACTIVE"},
                {"id": "p2", "code": "QRS-ALT", "name": "Qaisar Road", "company_id": "company-a", "status": "ACTIVE"},
                {"id": "foreign", "code": "FOREIGN", "name": "Foreign Project", "company_id": "company-b", "status": "ACTIVE"},
            ])
        with self.crosswalk_csv.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=["legacy_project_id", "target_project_id"])
            writer.writeheader()
            writer.writerows([
                {"legacy_project_id": " legacy-42 ", "target_project_id": " p1 "},
                {"legacy_project_id": "", "target_project_id": "ignored"},
            ])

    def tearDown(self):
        self.temp.cleanup()

    def test_normalize_uses_unicode_compatibility_and_whitespace_folding(self):
        self.assertEqual(MODULE.normalize("  ＱＲＳ\t Road  "), "qrs road")

    def test_project_reader_is_company_scoped(self):
        projects = MODULE.read_projects(self.projects_csv, "company-a")
        self.assertEqual([row["id"] for row in projects], ["p1", "p2"])

    def test_crosswalk_reader_trims_and_ignores_blank_pairs(self):
        self.assertEqual(MODULE.read_crosswalk(self.crosswalk_csv), {"legacy-42": "p1"})

    def test_project_index_preserves_ambiguous_names(self):
        projects = MODULE.read_projects(self.projects_csv, "company-a")
        index = MODULE.project_index(projects)
        self.assertEqual(set(index["qaisar road"]), {"p1", "p2"})
        self.assertEqual(set(index["qrs"]), {"p1"})


if __name__ == "__main__":
    unittest.main()
