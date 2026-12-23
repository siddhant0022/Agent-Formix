from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class FormField(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    label: str = Field(min_length=1, max_length=500)
    type: str = Field(default="text", max_length=40)
    required: bool = False
    already_filled: bool = False
    options: list[str] = Field(default_factory=list, max_length=100)
    multiple: bool = False
    value: str | bool | list[str] | None = None
    placeholder: str | None = None
    description: str = Field(default="", max_length=2000)
    section_context: str = Field(default="", max_length=200)
    max_length: int | None = Field(default=None, ge=1)
    max_chars: int | None = Field(default=None, ge=1)
    max_words: int | None = Field(default=None, ge=1)


class PlannedAction(BaseModel):
    field_id: str
    value: Any = None
    values: list[str] | None = None
    action_type: Literal["fill", "file", "manual_upload", "needs_user_input"] = "fill"
    confidence: float = Field(ge=0, le=1)
    source: str = "resume"
    reason: str = ""
    needs_review: bool = False
    highlight: Literal["green", "gold", "amber"] | None = None


class ScreeningPreferences(BaseModel):
    open_to_relocate: Literal["Yes", "No"] | None = "Yes"
    willing_to_travel: Literal["Yes", "No"] | None = "Yes"
    work_mode_preference: str | None = "Onsite / Hybrid / Remote (Flexible)"
    communication_rating_out_of_5: str | None = "5"
    communication_rating_out_of_10: str | None = "10"
    english_proficiency_rating_out_of_5: str | None = "5"
    english_proficiency_rating_out_of_10: str | None = "10"
    english_proficiency_text: str | None = "Fluent / Native-level"
    availability_to_join: str | None = "Immediate"
    notice_period: str | None = None
    phone_country_code: str | None = None
    legally_authorized_to_work: Literal["Yes", "No"] | None = "Yes"
    require_visa_sponsorship: Literal["Yes", "No"] | None = "No"
    night_shift: Literal["Yes", "No"] | None = None
    expected_role: str | None = None
    gender: str | None = None
    disability_status: str | None = "No, I do not have a disability"
    veteran_status: str | None = "I am not a protected veteran"
    previously_worked_here: Literal["Yes", "No"] | None = "No"
    how_did_you_hear: str | None = "LinkedIn"
    tenth_percentage: str | None = None
    twelfth_percentage: str | None = None
    cgpa: str | None = None
    graduation_month_year: str | None = None
    current_ctc: str | None = None
    expected_ctc: str | None = None
    github_url: str | None = None
    linkedin_url: str | None = None
    portfolio_url: str | None = None
    tech_stack: list[str] = Field(default_factory=list)
    preferred_locations: list[str] = Field(
        default_factory=lambda: ["Noida / Delhi NCR", "Remote"]
    )

    @field_validator("tech_stack", "preferred_locations", mode="before")
    @classmethod
    def normalize_preference_lists(cls, value: Any) -> list[str]:
        if value is None:
            return []
        if isinstance(value, str):
            return [
                item.strip()
                for item in value.replace("\n", ",").replace("|", ",").split(",")
                if item.strip()
            ]
        return value


class ResumeProfile(BaseModel):
    id: str
    name: str
    filename: str
    uploaded_at: str
    facts: dict[str, Any] = Field(default_factory=dict)
    text: str = ""
    warnings: list[str] = Field(default_factory=list)


class ResumeSummary(BaseModel):
    id: str
    name: str
    filename: str
    uploaded_at: str
    warnings: list[str] = Field(default_factory=list)


class PlanRequest(BaseModel):
    fields: list[FormField] = Field(min_length=1, max_length=200)
    job_description: str = Field(default="", max_length=12000)
    resume_id: str | None = None


class RegenerateFieldRequest(BaseModel):
    resume_id: str
    field: FormField
    job_description: str = Field(default="", max_length=12000)
    previous_answer: str = Field(default="", max_length=5000)


class PlanResponse(BaseModel):
    selected_resume_id: str
    selected_resume_name: str
    selected_resume_filename: str
    selected_resume_score: float | None = Field(default=None, ge=0, le=1)
    actions: list[PlannedAction]
    warnings: list[str] = Field(default_factory=list)


class ResumeListResponse(BaseModel):
    resumes: list[ResumeSummary]


class LLMAction(BaseModel):
    field_id: str
    value: Any = None
    confidence: float | None = 0.5
    reason: str = ""


class LLMPlan(BaseModel):
    actions: list[LLMAction] = Field(default_factory=list)


class GeneratedQA(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    answer: str = Field(min_length=1, max_length=5000)


class ApplicationCreate(BaseModel):
    company: str = Field(min_length=1, max_length=200)
    role: str = Field(min_length=1, max_length=300)
    url: str = Field(min_length=1, max_length=2048)
    selected_resume: str = Field(min_length=1, max_length=255)
    filled_count: int = Field(ge=0, le=200)
    needs_review_count: int = Field(ge=0, le=200)
    generated_qa: list[GeneratedQA] = Field(default_factory=list, max_length=50)


class ApplicationRecord(ApplicationCreate):
    id: str
    timestamp: str


class FieldCategory(BaseModel):
    field_id: str
    category: Literal["static", "open_ended", "strict_url", "unknown"]
