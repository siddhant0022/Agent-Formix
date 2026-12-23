import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app import application_manager, config, resume_manager
from app.main import sanitize_user_id
from app.models import ApplicationCreate, ScreeningPreferences
from app.vector_store import ResumeVectorStore


class UserIsolationTests(unittest.TestCase):
    def test_header_user_id_is_sanitized(self):
        self.assertEqual(sanitize_user_id(None), "default")
        self.assertEqual(sanitize_user_id("../friend-123"), "friend-123")
        self.assertEqual(sanitize_user_id(""), "default")

    def test_preferences_and_application_history_are_separate_per_user(self):
        with tempfile.TemporaryDirectory() as directory:
            users_dir = Path(directory) / "users"
            with patch.object(config, "USERS_DIR", users_dir):
                preferences_a = ScreeningPreferences(
                    tech_stack="Python",
                    preferred_locations="Remote",
                )
                preferences_b = ScreeningPreferences(
                    tech_stack="JavaScript",
                    preferred_locations="London",
                )
                resume_manager.save_screening_preferences(preferences_a, "friend-a")
                resume_manager.save_screening_preferences(preferences_b, "friend-b")

                application = ApplicationCreate(
                    company="Example",
                    role="Engineer",
                    url="https://example.test",
                    selected_resume="resume.pdf",
                    filled_count=1,
                    needs_review_count=0,
                )
                _, _, applications_a = config.get_user_paths("friend-a")
                _, _, applications_b = config.get_user_paths("friend-b")
                application_manager.add_application(application, applications_a)

                self.assertEqual(
                    resume_manager.get_screening_preferences("friend-a").tech_stack,
                    ["Python"],
                )
                self.assertEqual(
                    resume_manager.get_screening_preferences("friend-b").tech_stack,
                    ["JavaScript"],
                )
                self.assertEqual(
                    len(application_manager.list_applications(applications_a)), 1
                )
                self.assertEqual(
                    len(application_manager.list_applications(applications_b)), 0
                )

    def test_vector_metadata_and_filters_include_user_id(self):
        class FakeCollection:
            def __init__(self):
                self.deleted_where = None
                self.added_metadata = None

            def delete(self, where):
                self.deleted_where = where

            def add(self, ids, documents, embeddings, metadatas):
                self.added_metadata = metadatas

        collection = FakeCollection()
        store = ResumeVectorStore.__new__(ResumeVectorStore)
        store.collection = collection
        store._embedder = lambda: SimpleNamespace(
            embed_documents=lambda chunks: [[0.0] for _ in chunks]
        )

        store.add_resume("resume-id", "resume text", "friend-a")

        expected_where = {
            "$and": [
                {"resume_id": "resume-id"},
                {"user_id": "friend-a"},
            ]
        }
        self.assertEqual(collection.deleted_where, expected_where)
        self.assertEqual(
            collection.added_metadata,
            [{"resume_id": "resume-id", "user_id": "friend-a"}],
        )


if __name__ == "__main__":
    unittest.main()
