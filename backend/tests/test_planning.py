import json
import tempfile
import unittest
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch

from app import graph, resume_manager
from app.graph import (
    _field_char_limit,
    _option_supported_by_evidence,
    _enforce_answer_limits,
    _field_word_limit,
    classify_fields,
    map_static_fields,
    validate_actions,
)
from app.models import FormField, ResumeProfile, ScreeningPreferences


class MultiSelectPlanningTests(unittest.TestCase):
    def test_selects_all_resume_and_profile_supported_skills_and_locations(self):
        profile = ResumeProfile(
            id="test-resume",
            name="Test",
            filename="test.pdf",
            uploaded_at="2026-01-01T00:00:00+00:00",
            facts={"skills": ["Java"], "location": ""},
            text="",
        )
        preferences = ScreeningPreferences(
            tech_stack="MERN, React, Javascript, Java",
            preferred_locations="Noida / Delhi NCR, Remote",
            open_to_relocate="Yes",
        )
        fields = [
            FormField(
                id="skills",
                label="14. Primary Technical Skills",
                type="checkbox",
                multiple=True,
                options=[
                    "Java",
                    "Python",
                    "JavaScript / TypeScript",
                    "React.js / Next.js",
                    "Node.js / Express",
                    "LangChain / RAG / Vector DBs",
                    "SQL / MongoDB",
                    "Docker / AWS",
                ],
            ),
            FormField(
                id="locations",
                label="15. Preferred Work Locations",
                type="checkbox",
                multiple=True,
                options=["Noida / Delhi NCR", "Bengaluru", "Hyderabad", "Pune", "Remote"],
            ),
        ]
        state = {
            "fields": fields,
            "profile": profile,
            "categories": {field.id: "static" for field in fields},
            "screening_defaults": preferences.model_dump(),
        }

        planned = map_static_fields(state)["actions"]
        validated = validate_actions({"fields": fields, "actions": planned})["actions"]
        actions = {action.field_id: action for action in validated}

        expected_skills = [
            "Java",
            "JavaScript / TypeScript",
            "React.js / Next.js",
            "Node.js / Express",
            "SQL / MongoDB",
        ]
        self.assertEqual(actions["skills"].values, expected_skills)
        self.assertEqual(json.loads(actions["skills"].value), expected_skills)
        self.assertEqual(actions["locations"].values, ["Noida / Delhi NCR", "Remote"])
        self.assertEqual(
            json.loads(actions["locations"].value),
            ["Noida / Delhi NCR", "Remote"],
        )

    def test_profile_list_strings_and_answer_limits_are_normalized(self):
        preferences = ScreeningPreferences(
            tech_stack="MERN, React | Java",
            preferred_locations="Noida / Delhi NCR, Remote",
        )
        self.assertEqual(preferences.tech_stack, ["MERN", "React", "Java"])
        self.assertEqual(
            preferences.preferred_locations,
            ["Noida / Delhi NCR", "Remote"],
        )
        field = FormField(
            id="answer",
            label="Describe a technical challenge",
            type="textarea",
            description="Maximum 36 characters; word limit 7",
        )
        self.assertEqual(_field_char_limit(field), 36)
        self.assertEqual(_field_word_limit(field), 7)
        answer = _enforce_answer_limits(
            "I built a robust retrieval system and improved the answer quality significantly.",
            field,
        )
        self.assertLessEqual(len(answer), 36)
        self.assertLessEqual(len(answer.split()), 7)
        self.assertEqual(classify_fields({
            "fields": [field],
        })["categories"]["answer"], "open_ended")
        self.assertTrue(_option_supported_by_evidence("Angular / MongoDB", "MEAN"))
        self.assertTrue(
            _option_supported_by_evidence("LangChain / RAG / Vector DBs", "GenAI")
        )

    def test_legacy_profile_preferences_are_loaded_and_migrated(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "profiles.json"
            path.write_text(json.dumps({
                "resumes": {},
                "preferences": {
                    "tech_stack": "MERN, React, Java",
                    "preferred_locations": "Noida / Delhi NCR, Remote",
                    "cgpa": "8.6",
                },
            }), encoding="utf-8")
            with patch.object(resume_manager, "PROFILES_FILE", path):
                preferences = resume_manager.get_screening_preferences()
                resume_manager.initialize_profile_store()
                stored = json.loads(path.read_text(encoding="utf-8"))

        self.assertEqual(preferences.tech_stack, ["MERN", "React", "Java"])
        self.assertEqual(preferences.preferred_locations, ["Noida / Delhi NCR", "Remote"])
        self.assertEqual(preferences.cgpa, "8.6")
        self.assertEqual(stored["screening_defaults"]["tech_stack"], ["MERN", "React", "Java"])
        self.assertEqual(stored["screening_defaults"]["cgpa"], "8.6")

    def test_academic_ctc_and_notice_preferences_map_to_their_fields(self):
        profile = ResumeProfile(
            id="test-resume",
            name="Test",
            filename="test.pdf",
            uploaded_at="2026-01-01T00:00:00+00:00",
        )
        preferences = ScreeningPreferences(
            tenth_percentage="91%",
            twelfth_percentage="88%",
            cgpa="8.6",
            graduation_month_year="June 2027",
            current_ctc="4 LPA",
            expected_ctc="8 LPA",
            notice_period="30 days",
        )
        fields = [
            FormField(id="tenth", label="10th Percentage"),
            FormField(id="twelfth", label="12th marks"),
            FormField(id="cgpa", label="CGPA"),
            FormField(id="graduation", label="Graduation month and year"),
            FormField(id="current", label="Current CTC"),
            FormField(id="expected", label="Expected CTC"),
            FormField(id="notice", label="Notice period"),
        ]
        actions = map_static_fields({
            "fields": fields,
            "profile": profile,
            "categories": {field.id: "static" for field in fields},
            "screening_defaults": preferences.model_dump(),
        })["actions"]
        self.assertEqual(
            {action.field_id: action.value for action in actions},
            {
                "tenth": "91%",
                "twelfth": "88%",
                "cgpa": "8.6",
                "graduation": "June 2027",
                "current": "4 LPA",
                "expected": "8 LPA",
                "notice": "30 days",
            },
        )

    def test_split_name_phone_eeo_and_section_mapping(self):
        profile = ResumeProfile(
            id="test-resume",
            name="Test",
            filename="test.pdf",
            uploaded_at="2026-01-01T00:00:00+00:00",
            facts={
                "name": "Aarav Kumar Sharma",
                "phone": "+91 98765 43210",
                "education": [{
                    "institution": "IIT Delhi",
                    "city": "New Delhi",
                    "startDate": "08/2022",
                }],
                "experience": [{
                    "company": "Acme",
                    "title": "SDE Intern",
                    "startDate": "05/2025",
                }],
            },
        )
        preferences = ScreeningPreferences().model_dump()
        fields = [
            FormField(id="first", label="First Name"),
            FormField(id="middle", label="Middle Name"),
            FormField(id="last", label="Last Name"),
            FormField(
                id="code", label="Phone Country Code", type="select",
                options=["+1", "+91", "+44"],
            ),
            FormField(id="phone", label="Phone Number"),
            FormField(
                id="disability", label="Disability Status", type="select",
                options=[
                    "Yes, I have a disability",
                    "No, I do not have a disability",
                    "I do not want to answer",
                ],
            ),
            FormField(
                id="veteran", label="Veteran Status", type="select",
                options=[
                    "I am not a protected veteran",
                    "I identify as one or more protected classifications",
                ],
            ),
            FormField(
                id="worked", label="Have you previously worked here?", type="select",
                options=["Yes", "No"],
            ),
            FormField(
                id="heard", label="How did you hear about us?", type="select",
                options=["LinkedIn", "Referral", "Other"],
            ),
            FormField(id="city", label="City", section_context="Education"),
            FormField(id="start", label="Start Date", section_context="Experience"),
        ]
        planned = map_static_fields({
            "fields": fields,
            "profile": profile,
            "categories": {field.id: "static" for field in fields},
            "screening_defaults": preferences,
        })
        actions = {action.field_id: action for action in planned["actions"]}
        self.assertEqual(actions["first"].value, "Aarav")
        self.assertEqual(actions["middle"].value, "Kumar")
        self.assertEqual(actions["last"].value, "Sharma")
        self.assertEqual(actions["code"].value, "+91")
        self.assertEqual(actions["phone"].value, "9876543210")
        self.assertEqual(actions["disability"].value, "No, I do not have a disability")
        self.assertEqual(actions["veteran"].value, "I am not a protected veteran")
        self.assertEqual(actions["worked"].value, "No")
        self.assertEqual(actions["heard"].value, "LinkedIn")
        self.assertEqual(actions["city"].value, "New Delhi")
        self.assertEqual(actions["start"].value, "05/2025")
        self.assertEqual(planned["unresolved"], [])

    def test_regeneration_uses_full_resume_jd_chunks_and_respects_limits(self):
        profile = ResumeProfile(
            id="test-resume",
            name="Test",
            filename="test.pdf",
            uploaded_at="2026-01-01T00:00:00+00:00",
            text="Full resume text with the candidate's actual project.",
            facts={"projects": ["Actual project"]},
        )
        field = FormField(
            id="answer",
            label="Describe a technical challenge",
            type="textarea",
            max_chars=36,
        )
        prompts = []

        class FakeLLM:
            def __init__(self, **kwargs):
                self.options = kwargs

            def invoke(self, prompt):
                prompts.append(prompt)
                return SimpleNamespace(content=json.dumps({
                    "actions": [{
                        "field_id": "answer",
                        "value": "I solved a complex issue in the actual project and improved the result.",
                        "confidence": 0.85,
                        "reason": "Resume-grounded answer.",
                    }]
                }))

        with (
            patch.object(graph, "GEMINI_API_KEY", "test-key"),
            patch.object(graph, "ChatGoogleGenerativeAI", FakeLLM),
            patch.object(graph.vector_store, "search", return_value="Top resume chunk"),
        ):
            action = graph.regenerate_field_answer(
                profile,
                field,
                "The job description values engineering problem-solving.",
                {},
                "Previous answer about a different subject.",
            )

        self.assertLessEqual(len(action.value), 36)
        self.assertIn("Full resume text", prompts[0])
        self.assertIn("Top resume chunk", prompts[0])
        self.assertIn("job description values", prompts[0])
        self.assertIn("Previous answer about a different subject", prompts[0])


if __name__ == "__main__":
    unittest.main()
