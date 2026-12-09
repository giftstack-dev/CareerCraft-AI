-- ==============================================================================
-- Migration 005: Backward-Compatible Structured Link Storage
-- Adds non-destructive jsonb links arrays to career_experience, education,
-- projects, and certifications while preserving existing legacy columns.
-- ==============================================================================

ALTER TABLE public.career_experience
    ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.education
    ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.certifications
    ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Backfill legacy single-URL project and certification records safely
UPDATE public.projects
SET links = jsonb_build_array(
    jsonb_build_object(
        'label', 'Project Link',
        'url', trim(project_url),
        'category', 'project_repository',
        'confirmed', true
    )
)
WHERE project_url IS NOT NULL
  AND length(trim(project_url)) > 0
  AND (links IS NULL OR jsonb_array_length(links) = 0);

UPDATE public.certifications
SET links = jsonb_build_array(
    jsonb_build_object(
        'label', 'Verify Credential',
        'url', trim(credential_url),
        'category', 'credential_verification',
        'confirmed', true
    )
)
WHERE credential_url IS NOT NULL
  AND length(trim(credential_url)) > 0
  AND (links IS NULL OR jsonb_array_length(links) = 0);

INSERT INTO public.schema_migrations (version)
VALUES ('005_structured_links')
ON CONFLICT (version) DO NOTHING;
