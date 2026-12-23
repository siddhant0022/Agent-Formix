import csv
import json
import threading
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
from uuid import uuid4

from pydantic import ValidationError

from .config import APPLICATIONS_FILE
from .models import ApplicationCreate, ApplicationRecord


_lock = threading.Lock()


def _read_records(path: Path) -> list[ApplicationRecord]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Unable to read application history: {error}") from error
    if not isinstance(raw, list):
        raise RuntimeError("Application history must be a JSON array.")
    try:
        return [ApplicationRecord.model_validate(item) for item in raw]
    except ValidationError as error:
        raise RuntimeError(f"Application history contains an invalid record: {error}") from error


def list_applications(path: Path | None = None) -> list[ApplicationRecord]:
    path = path or APPLICATIONS_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_text("[]\n", encoding="utf-8")
    with _lock:
        records = _read_records(path)
    return sorted(records, key=lambda record: record.timestamp, reverse=True)


def add_application(
    application: ApplicationCreate, path: Path | None = None
) -> ApplicationRecord:
    path = path or APPLICATIONS_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_text("[]\n", encoding="utf-8")
    record = ApplicationRecord(
        **application.model_dump(),
        id=str(uuid4()),
        timestamp=datetime.now(timezone.utc).isoformat(),
    )
    with _lock:
        records = _read_records(path)
        records.insert(0, record)
        temporary = path.with_suffix(".tmp")
        try:
            temporary.write_text(
                json.dumps([item.model_dump(mode="json") for item in records], indent=2),
                encoding="utf-8",
            )
            temporary.replace(path)
        except OSError as error:
            temporary.unlink(missing_ok=True)
            raise RuntimeError(f"Unable to save application history: {error}") from error
    return record


def export_applications_csv(records: list[ApplicationRecord]) -> str:
    output = StringIO(newline="")
    columns = (
        "id",
        "timestamp",
        "company",
        "role",
        "url",
        "selected_resume",
        "filled_count",
        "needs_review_count",
        "generated_qa",
    )
    writer = csv.DictWriter(output, fieldnames=columns)
    writer.writeheader()
    for record in records:
        values = record.model_dump(mode="json")
        values["generated_qa"] = json.dumps(values["generated_qa"], ensure_ascii=False)
        values = {
            key: (
                f"'{value}"
                if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@"))
                else value
            )
            for key, value in values.items()
        }
        writer.writerow({column: values[column] for column in columns})
    return output.getvalue()
