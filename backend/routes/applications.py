"""Private Job Application Tracker & Connected 6-Stage Workflow Blueprint."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

from flask import Blueprint, g, request

from services.profile_service import (
    execute_write_with_optional_columns,
    get_full_profile,
    handle_supabase_error,
    record_notification,
)
from services.supabase_service import get_user_client
from utils.auth import require_auth
from utils.errors import NotFoundError, ValidationError, success_response
from utils.validators import is_valid_uuid, sanitize_external_url

applications_bp = Blueprint("applications", __name__, url_prefix="/api/applications")

APPLICATION_STATUSES = (
    "Saved",
    "Preparing",
    "Ready to Apply",
    "Applied",
    "Interview",
    "Assessment",
    "Offer Received",
    "Not Selected",
)

WORKFLOW_OPTIONAL_COLS = (
    "workflow_stage",
    "completed_stages",
    "job_url",
    "application_deadline",
    "last_workflow_step_at",
)


def _parse_optional_date(raw: Any, field_name: str) -> str | None:
    val = str(raw or "").strip()
    if not val:
        return None
    try:
        date.fromisoformat(val)
        return val
    except ValueError as exc:
        raise ValidationError(f"Invalid date for {field_name}. Use YYYY-MM-DD.") from exc


def _parse_optional_datetime(raw: Any, field_name: str) -> str | None:
    val = str(raw or "").strip()
    if not val:
        return None
    normalized = val[:-1] + "+00:00" if val.endswith("Z") else val
    try:
        datetime.fromisoformat(normalized)
        return val
    except ValueError as exc:
        raise ValidationError(f"Invalid date/time for {field_name}.") from exc


def _parse_optional_job_url(raw: Any) -> str | None:
    val = str(raw or "").strip()
    if not val:
        return None
    cleaned = sanitize_external_url(val, max_length=1000)
    if not cleaned:
        raise ValidationError("Job URL must be a valid http:// or https:// web address.")
    return cleaned


def _parse_workflow_stage(raw: Any, default: int = 1) -> int:
    if raw is None or raw == "":
        return default
    try:
        num = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationError("workflow_stage must be an integer between 1 and 6.") from exc
    if num < 1 or num > 6:
        raise ValidationError("workflow_stage must be between 1 and 6.")
    return num


def _normalize_completed_stages(raw: Any) -> list[int]:
    if not isinstance(raw, list):
        return []
    out: list[int] = []
    for item in raw:
        try:
            num = int(item)
        except (TypeError, ValueError):
            continue
        if 1 <= num <= 6 and num not in out:
            out.append(num)
    return sorted(out)


def _validate_linked_job(client, user_id: str, job_id: str | None) -> str | None:
    if not job_id:
        return None
    if not is_valid_uuid(job_id):
        raise ValidationError("Invalid job_opportunity_id.")
    res = (
        client.table("job_opportunities")
        .select("id")
        .eq("id", job_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise NotFoundError("Linked job opportunity not found.")
    return job_id


def _sync_linked_documents(client, user_id: str, application_id: str, doc_ids: list[str]) -> None:
    valid_ids = [str(did).strip() for did in doc_ids if is_valid_uuid(str(did).strip())]
    client.table("generated_documents").update({"application_id": None}).eq("user_id", user_id).eq(
        "application_id", application_id
    ).execute()
    for did in valid_ids[:20]:
        client.table("generated_documents").update({"application_id": application_id}).eq("id", did).eq(
            "user_id", user_id
        ).execute()


@applications_bp.get("")
@require_auth(require_verified_email=True)
def list_applications():
    user_id = g.current_user.user_id
    status_filter = request.args.get("status", "").strip()
    search = request.args.get("search", "").strip().lower()
    client = get_user_client()

    try:
        query = (
            client.table("applications")
            .select("*")
            .eq("user_id", user_id)
            .order("updated_at", desc=True)
        )
        if status_filter in APPLICATION_STATUSES:
            query = query.eq("status", status_filter)
        apps_res = query.execute()

        docs_res = (
            client.table("generated_documents")
            .select("id, document_title, document_type, document_status, application_id")
            .eq("user_id", user_id)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        handle_supabase_error(exc)

    docs_by_app: dict[str, list[dict[str, Any]]] = {}
    for doc in docs_res.data or []:
        aid = doc.get("application_id")
        if aid:
            docs_by_app.setdefault(aid, []).append(doc)

    items = []
    for app_row in apps_res.data or []:
        if search:
            haystack = f"{app_row.get('company_name', '')} {app_row.get('job_title', '')} {app_row.get('notes', '')}".lower()
            if search not in haystack:
                continue
        row_copy = dict(app_row)
        row_copy["linked_documents"] = docs_by_app.get(app_row["id"], [])
        items.append(row_copy)

    return success_response(data={"items": items}, message="Applications loaded.")


@applications_bp.post("/draft")
@require_auth(require_verified_email=True)
def create_or_resume_draft():
    """Idempotently create or update an incomplete connected-workflow draft without duplicates."""
    payload = request.get_json(silent=True) or {}
    user_id = g.current_user.user_id
    client = get_user_client()

    app_id = str(payload.get("application_id") or "").strip() or None
    if app_id and not is_valid_uuid(app_id):
        raise ValidationError("Invalid application_id.")

    raw_job_id = str(payload.get("job_opportunity_id") or "").strip() or None
    job_url = _parse_optional_job_url(payload.get("job_url")) if "job_url" in payload else None
    deadline = (
        _parse_optional_date(payload.get("application_deadline"), "application_deadline")
        if "application_deadline" in payload
        else None
    )
    workflow_stage = _parse_workflow_stage(payload.get("workflow_stage"), default=1)
    completed_stages = _normalize_completed_stages(payload.get("completed_stages"))
    now_iso = datetime.now(timezone.utc).isoformat()

    try:
        job_id = _validate_linked_job(client, user_id, raw_job_id)

        existing_row = None
        if app_id:
            res = (
                client.table("applications")
                .select("*")
                .eq("id", app_id)
                .eq("user_id", user_id)
                .limit(1)
                .execute()
            )
            if not res.data:
                raise NotFoundError("Application draft not found.")
            existing_row = res.data[0]
        elif job_id:
            res = (
                client.table("applications")
                .select("*")
                .eq("user_id", user_id)
                .eq("job_opportunity_id", job_id)
                .order("updated_at", desc=True)
                .limit(1)
                .execute()
            )
            if res.data:
                existing_row = res.data[0]

        if existing_row:
            updates: dict[str, Any] = {
                "workflow_stage": max(int(existing_row.get("workflow_stage") or 1), workflow_stage)
                if "workflow_stage" not in payload
                else workflow_stage,
                "last_workflow_step_at": now_iso,
            }
            if "company_name" in payload and str(payload.get("company_name") or "").strip():
                updates["company_name"] = str(payload.get("company_name") or "").strip()[:160]
            if "job_title" in payload and str(payload.get("job_title") or "").strip():
                updates["job_title"] = str(payload.get("job_title") or "").strip()[:160]
            if job_id:
                updates["job_opportunity_id"] = job_id
            if "job_url" in payload:
                updates["job_url"] = job_url
            if "application_deadline" in payload:
                updates["application_deadline"] = deadline
            if "completed_stages" in payload:
                merged_done = sorted(
                    set(_normalize_completed_stages(existing_row.get("completed_stages")) + completed_stages)
                )
                updates["completed_stages"] = merged_done

            upd_res = execute_write_with_optional_columns(
                lambda p: client.table("applications").update(p).eq("id", existing_row["id"]).eq("user_id", user_id).execute(),
                updates,
                WORKFLOW_OPTIONAL_COLS,
            )
            item = (upd_res.data or [existing_row])[0] if upd_res else existing_row
            return success_response(data={"item": item}, message="Application draft resumed.")

        company_name = str(payload.get("company_name") or "Target Employer").strip()[:160] or "Target Employer"
        job_title = str(payload.get("job_title") or "New Application").strip()[:160] or "New Application"
        if job_id and (company_name == "Target Employer" or job_title == "New Application"):
            jr = (
                client.table("job_opportunities")
                .select("company_name, job_title")
                .eq("id", job_id)
                .eq("user_id", user_id)
                .limit(1)
                .execute()
            )
            if jr.data:
                if company_name == "Target Employer" and jr.data[0].get("company_name"):
                    company_name = str(jr.data[0]["company_name"])[:160]
                if job_title == "New Application" and jr.data[0].get("job_title"):
                    job_title = str(jr.data[0]["job_title"])[:160]

        new_row = {
            "user_id": user_id,
            "job_opportunity_id": job_id,
            "company_name": company_name,
            "job_title": job_title,
            "status": "Preparing",
            "workflow_stage": workflow_stage,
            "completed_stages": completed_stages,
            "job_url": job_url,
            "application_deadline": deadline,
            "last_workflow_step_at": now_iso,
        }
        ins_res = execute_write_with_optional_columns(
            lambda p: client.table("applications").insert(p).execute(),
            new_row,
            WORKFLOW_OPTIONAL_COLS,
        )
        item = (ins_res.data or [new_row])[0]
        record_notification(user_id, "application", f"Started application draft: {job_title} at {company_name}.")
    except Exception as exc:  # noqa: BLE001
        handle_supabase_error(exc)

    return success_response(data={"item": item}, message="Application draft created.", status_code=201)


@applications_bp.get("/<application_id>/workspace")
@require_auth(require_verified_email=True)
def get_application_workspace(application_id: str):
    """Aggregate application draft, linked job, job analysis, documents, and profile readiness in one call."""
    if not is_valid_uuid(application_id):
        raise ValidationError("Invalid application ID.")

    user_id = g.current_user.user_id
    client = get_user_client()

    try:
        app_res = (
            client.table("applications")
            .select("*")
            .eq("id", application_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        if not app_res.data:
            raise NotFoundError("Application draft not found.")
        app_row = app_res.data[0]

        job_row = None
        analysis_row = None
        job_id = app_row.get("job_opportunity_id")
        if job_id:
            jr = (
                client.table("job_opportunities")
                .select("*")
                .eq("id", job_id)
                .eq("user_id", user_id)
                .limit(1)
                .execute()
            )
            if jr.data:
                job_row = jr.data[0]
            ar = (
                client.table("job_analyses")
                .select("*")
                .eq("job_opportunity_id", job_id)
                .eq("user_id", user_id)
                .order("updated_at", desc=True)
                .limit(1)
                .execute()
            )
            analysis_row = (ar.data or [None])[0]

        app_docs_res = (
            client.table("generated_documents")
            .select("*")
            .eq("user_id", user_id)
            .eq("application_id", application_id)
            .order("updated_at", desc=True)
            .execute()
        )
        docs = app_docs_res.data or []
        if not docs and job_id:
            job_docs_res = (
                client.table("generated_documents")
                .select("*")
                .eq("user_id", user_id)
                .eq("job_opportunity_id", job_id)
                .order("updated_at", desc=True)
                .execute()
            )
            docs = [
                d
                for d in (job_docs_res.data or [])
                if not d.get("application_id") or d.get("application_id") == application_id
            ]

        cvs_res = (
            client.table("uploaded_cvs")
            .select("id, original_filename, parsing_status, confirmation_status, created_at")
            .eq("user_id", user_id)
            .order("created_at", desc=True)
            .limit(5)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        handle_supabase_error(exc)

    profile_bundle = get_full_profile(user_id, client=client)
    has_profile_facts = bool(
        (profile_bundle.get("experience") or [])
        or (profile_bundle.get("education") or [])
        or (profile_bundle.get("skills") or [])
        or (profile_bundle.get("projects") or [])
        or (profile_bundle.get("certifications") or [])
        or ((profile_bundle.get("profile") or {}).get("professional_summary") or "").strip()
    )

    return success_response(
        data={
            "application": app_row,
            "job": job_row,
            "analysis": analysis_row,
            "documents": docs,
            "uploaded_cvs": cvs_res.data or [],
            "profile_bundle": profile_bundle,
            "profile_ready": has_profile_facts,
        },
        message="Application workspace loaded.",
    )


@applications_bp.post("")
@require_auth(require_verified_email=True)
def create_application():
    payload = request.get_json(silent=True) or {}
    user_id = g.current_user.user_id
    company_name = str(payload.get("company_name") or "").strip()[:160]
    job_title = str(payload.get("job_title") or "").strip()[:160]
    if not company_name or not job_title:
        raise ValidationError("Company name and job title are required.")

    status = str(payload.get("status") or "Saved").strip()
    if status not in APPLICATION_STATUSES:
        raise ValidationError(f"Status must be one of: {', '.join(APPLICATION_STATUSES)}.")

    job_url = _parse_optional_job_url(payload.get("job_url")) if "job_url" in payload else None
    deadline = (
        _parse_optional_date(payload.get("application_deadline"), "application_deadline")
        if "application_deadline" in payload
        else None
    )

    client = get_user_client()
    try:
        job_id = _validate_linked_job(client, user_id, str(payload.get("job_opportunity_id") or "").strip() or None)
        row = {
            "user_id": user_id,
            "job_opportunity_id": job_id,
            "company_name": company_name,
            "job_title": job_title,
            "application_date": _parse_optional_date(payload.get("application_date"), "application_date"),
            "status": status,
            "workflow_stage": _parse_workflow_stage(payload.get("workflow_stage"), default=1),
            "completed_stages": _normalize_completed_stages(payload.get("completed_stages")),
            "job_url": job_url,
            "application_deadline": deadline,
            "last_workflow_step_at": datetime.now(timezone.utc).isoformat(),
            "notes": str(payload.get("notes") or "").strip()[:4000] or None,
            "interview_date": _parse_optional_datetime(payload.get("interview_date"), "interview_date"),
            "follow_up_date": _parse_optional_date(payload.get("follow_up_date"), "follow_up_date"),
        }
        res = execute_write_with_optional_columns(
            lambda p: client.table("applications").insert(p).execute(),
            row,
            WORKFLOW_OPTIONAL_COLS,
        )
        app_row = (res.data or [row])[0]

        doc_ids = payload.get("document_ids")
        if isinstance(doc_ids, list) and app_row.get("id"):
            _sync_linked_documents(client, user_id, app_row["id"], doc_ids)

        record_notification(user_id, "application", f"Added application record: {job_title} at {company_name}.")
    except Exception as exc:  # noqa: BLE001
        handle_supabase_error(exc)

    return success_response(data={"item": app_row}, message="Application record created.", status_code=201)


@applications_bp.route("/<application_id>", methods=["GET", "PUT", "DELETE"])
@require_auth(require_verified_email=True)
def application_detail(application_id: str):
    if not is_valid_uuid(application_id):
        raise ValidationError("Invalid application ID.")

    user_id = g.current_user.user_id
    client = get_user_client()

    if request.method == "DELETE":
        try:
            res = client.table("applications").delete().eq("id", application_id).eq("user_id", user_id).execute()
        except Exception as exc:  # noqa: BLE001
            handle_supabase_error(exc)
        if not res.data:
            raise NotFoundError("Application record not found.")
        return success_response(data={"deleted_id": application_id}, message="Application record deleted.")

    try:
        existing = (
            client.table("applications")
            .select("*")
            .eq("id", application_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        if not existing.data:
            raise NotFoundError("Application record not found.")
        current_app_row = existing.data[0]
    except Exception as exc:  # noqa: BLE001
        handle_supabase_error(exc)

    if request.method == "GET":
        try:
            docs_res = (
                client.table("generated_documents")
                .select("id, document_title, document_type, document_status, application_id")
                .eq("user_id", user_id)
                .eq("application_id", application_id)
                .execute()
            )
        except Exception as exc:  # noqa: BLE001
            handle_supabase_error(exc)
        item = dict(current_app_row)
        item["linked_documents"] = docs_res.data or []
        return success_response(data={"item": item}, message="Application record loaded.")

    payload = request.get_json(silent=True) or {}
    updates: dict[str, Any] = {}

    if "company_name" in payload:
        company = str(payload.get("company_name") or "").strip()[:160]
        if not company:
            raise ValidationError("Company name cannot be empty.")
        updates["company_name"] = company

    if "job_title" in payload:
        title = str(payload.get("job_title") or "").strip()[:160]
        if not title:
            raise ValidationError("Job title cannot be empty.")
        updates["job_title"] = title

    if payload.get("mark_submitted") is True:
        updates["status"] = "Applied"
        if not current_app_row.get("application_date") and "application_date" not in payload:
            updates["application_date"] = date.today().isoformat()
        updates["workflow_stage"] = 6
        existing_done = _normalize_completed_stages(current_app_row.get("completed_stages"))
        updates["completed_stages"] = sorted(set(existing_done + [1, 2, 3, 4, 5, 6]))
        updates["last_workflow_step_at"] = datetime.now(timezone.utc).isoformat()

    if "status" in payload and payload.get("mark_submitted") is not True:
        status = str(payload.get("status") or "").strip()
        if status not in APPLICATION_STATUSES:
            raise ValidationError("Invalid application status.")
        updates["status"] = status

    if "workflow_stage" in payload:
        updates["workflow_stage"] = _parse_workflow_stage(payload.get("workflow_stage"), default=1)
        updates["last_workflow_step_at"] = datetime.now(timezone.utc).isoformat()
    if "completed_stages" in payload:
        existing_done = _normalize_completed_stages(current_app_row.get("completed_stages"))
        incoming_done = _normalize_completed_stages(payload.get("completed_stages"))
        updates["completed_stages"] = sorted(set(existing_done + incoming_done))
    if "job_url" in payload:
        updates["job_url"] = _parse_optional_job_url(payload.get("job_url"))
    if "application_deadline" in payload:
        updates["application_deadline"] = _parse_optional_date(
            payload.get("application_deadline"), "application_deadline"
        )
    if "application_date" in payload:
        updates["application_date"] = _parse_optional_date(payload.get("application_date"), "application_date")
    if "follow_up_date" in payload:
        updates["follow_up_date"] = _parse_optional_date(payload.get("follow_up_date"), "follow_up_date")
    if "interview_date" in payload:
        updates["interview_date"] = _parse_optional_datetime(payload.get("interview_date"), "interview_date")
    if "notes" in payload:
        updates["notes"] = str(payload.get("notes") or "").strip()[:4000] or None

    try:
        if "job_opportunity_id" in payload:
            updates["job_opportunity_id"] = _validate_linked_job(
                client, user_id, str(payload.get("job_opportunity_id") or "").strip() or None
            )

        if updates:
            res = execute_write_with_optional_columns(
                lambda p: client.table("applications").update(p).eq("id", application_id).eq("user_id", user_id).execute(),
                updates,
                WORKFLOW_OPTIONAL_COLS,
            )
            if res and res.data:
                current_app_row = res.data[0]

        if "document_ids" in payload and isinstance(payload.get("document_ids"), list):
            _sync_linked_documents(client, user_id, application_id, payload["document_ids"])

        docs_res = (
            client.table("generated_documents")
            .select("id, document_title, document_type, document_status, application_id")
            .eq("user_id", user_id)
            .eq("application_id", application_id)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        handle_supabase_error(exc)

    item = dict(current_app_row)
    item["linked_documents"] = docs_res.data or []
    return success_response(data={"item": item}, message="Application record updated.")
