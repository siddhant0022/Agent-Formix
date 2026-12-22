import csv
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app import application_manager
from app.models import ApplicationCreate


class ApplicationHistoryTests(unittest.TestCase):
    def test_records_round_trip_and_csv_export(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "applications.json"
            path.write_text("[]\n", encoding="utf-8")
            application = ApplicationCreate(
                company="Example Co",
                role="Software Engineer",
                url="https://example.test/jobs/1",
                selected_resume="resume.pdf",
                filled_count=4,
                needs_review_count=1,
                generated_qa=[
                    {"question": "Why this role?", "answer": "A grounded answer."}
                ],
            )
            with patch.object(application_manager, "APPLICATIONS_FILE", path):
                saved = application_manager.add_application(application)
                records = application_manager.list_applications()
                exported = application_manager.export_applications_csv(records)

            self.assertEqual(len(records), 1)
            self.assertEqual(records[0].id, saved.id)
            self.assertEqual(records[0].generated_qa[0].answer, "A grounded answer.")
            row = next(csv.DictReader(exported.splitlines()))
            self.assertEqual(row["company"], "Example Co")
            self.assertIn("Why this role?", row["generated_qa"])

    def test_csv_export_escapes_spreadsheet_formulas(self):
        record = ApplicationCreate(
            company="=HYPERLINK(\"https://example.test\")",
            role="Engineer",
            url="https://example.test",
            selected_resume="resume.pdf",
            filled_count=1,
            needs_review_count=0,
        )
        from app.models import ApplicationRecord

        application = ApplicationRecord(
            **record.model_dump(),
            id="record-id",
            timestamp="2026-01-01T00:00:00+00:00",
        )
        exported = application_manager.export_applications_csv([application])
        row = next(csv.DictReader(exported.splitlines()))
        self.assertTrue(row["company"].startswith("'="))


if __name__ == "__main__":
    unittest.main()
