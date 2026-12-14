-- ==============================================================================
-- Migration 006: Connected Application Workflow Persistence & Draft Tracking
-- Adds stage persistence, job URL, application deadline, and 'Ready to Apply'
-- status so users can pause, refresh, edit, and resume 6-stage applications.
-- ==============================================================================

ALTER TABLE public.job_opportunities
    ADD COLUMN IF NOT EXISTS job_url text,
    ADD COLUMN IF NOT EXISTS application_deadline date;

ALTER TABLE public.applications
    ADD COLUMN IF NOT EXISTS workflow_stage integer NOT NULL DEFAULT 1
        CHECK (workflow_stage >= 1 AND workflow_stage <= 6),
    ADD COLUMN IF NOT EXISTS completed_stages jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS job_url text,
    ADD COLUMN IF NOT EXISTS application_deadline date,
    ADD COLUMN IF NOT EXISTS last_workflow_step_at timestamptz DEFAULT now();

ALTER TABLE public.applications
    DROP CONSTRAINT IF EXISTS applications_status_check;

ALTER TABLE public.applications
    ADD CONSTRAINT applications_status_check CHECK (
        status IN (
            'Saved',
            'Preparing',
            'Ready to Apply',
            'Applied',
            'Interview',
            'Assessment',
            'Offer Received',
            'Not Selected'
        )
    );

CREATE INDEX IF NOT EXISTS idx_applications_user_stage
    ON public.applications(user_id, workflow_stage, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_generated_documents_application_id
    ON public.generated_documents(user_id, application_id);

INSERT INTO public.schema_migrations (version)
VALUES ('006_connected_workflow')
ON CONFLICT (version) DO NOTHING;
