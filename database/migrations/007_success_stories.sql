-- ==============================================================================
-- Migration 007: Customer Success Stories & Testimonials with Moderation & Consent
-- Creates public.testimonials, least-privilege RLS policies, private photo
-- storage bucket ('testimonial-photos'), and migration tracking record.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.testimonials (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 2 AND 100),
    role_or_category text NOT NULL CHECK (char_length(trim(role_or_category)) BETWEEN 2 AND 100),
    experience_type text NOT NULL CHECK (
        experience_type IN (
            'secured_employment',
            'interview_invitations',
            'cover_letter_improvement',
            'application_quality',
            'interview_preparation',
            'other_features'
        )
    ),
    feature_used text NOT NULL CHECK (
        feature_used IN (
            'cv_builder',
            'cover_letter_generator',
            'job_analyser',
            'application_studio',
            'interview_prep',
            'cv_upload_extraction',
            'application_tracker',
            'other'
        )
    ),
    career_outcome text NOT NULL CHECK (char_length(trim(career_outcome)) BETWEEN 3 AND 160),
    testimonial_text text NOT NULL CHECK (char_length(trim(testimonial_text)) BETWEEN 20 AND 1200),
    rating smallint CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
    photo_path text,
    photo_mime_type text CHECK (
        photo_mime_type IS NULL OR photo_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
    ),
    consent_testimonial boolean NOT NULL DEFAULT false,
    consent_display_name boolean NOT NULL DEFAULT false,
    consent_photo boolean NOT NULL DEFAULT false,
    moderation_status text NOT NULL DEFAULT 'pending' CHECK (
        moderation_status IN ('pending', 'approved', 'rejected')
    ),
    moderation_notes text,
    moderated_by text,
    moderated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_testimonials_updated_at ON public.testimonials;
CREATE TRIGGER trg_testimonials_updated_at
    BEFORE UPDATE ON public.testimonials
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_testimonials_public_approved
    ON public.testimonials (moderation_status, created_at DESC)
    WHERE moderation_status = 'approved' AND consent_testimonial = true;

CREATE INDEX IF NOT EXISTS idx_testimonials_user_created
    ON public.testimonials (user_id, created_at DESC);

ALTER TABLE public.testimonials ENABLE ROW LEVEL SECURITY;

-- Public visitors and signed-in users can read ONLY approved & consented testimonials.
-- Pending and rejected testimonials remain strictly private unless accessed by server service_role.
DROP POLICY IF EXISTS "testimonials_select_public_approved" ON public.testimonials;
CREATE POLICY "testimonials_select_public_approved"
    ON public.testimonials FOR SELECT
    TO anon, authenticated
    USING (moderation_status = 'approved' AND consent_testimonial = true);

DROP POLICY IF EXISTS "testimonials_select_own" ON public.testimonials;
CREATE POLICY "testimonials_select_own"
    ON public.testimonials FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

-- Least-privilege grants: reads only for anon/authenticated; writes & moderation strictly server-side
GRANT SELECT ON TABLE public.testimonials TO anon, authenticated;
GRANT ALL ON TABLE public.testimonials TO service_role;

-- Dedicated private bucket for optional approved profile photos (2 MB, safe raster images only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'testimonial-photos',
    'testimonial-photos',
    false,
    2097152,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

INSERT INTO public.schema_migrations (version)
VALUES ('007_success_stories')
ON CONFLICT (version) DO NOTHING;
