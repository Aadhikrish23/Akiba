-- Hina-ready: every row of user data carries the workspace of its owner (docs: Hina module guide for Akiba).
--
-- The rule this migration builds: a row's `workspace_id` is always its owner's workspace.
--   * "user".workspace_id is the user's personal workspace. Standalone Akiba gives every account its own
--     (the column default); inside Hina the host's workspace id is written there when the user first appears.
--   * Every other table of user data gets `workspace_id`. Its default is the nil uuid, which a BEFORE INSERT
--     trigger replaces with the owner's workspace, so code that inserts a row never has to know it. A row that
--     names a different workspace than its owner's is refused. Inside Hina, row-level security (installed by
--     the host) then limits every query to the caller's workspace; standalone, those policies do not exist.
--   * Rows that already exist are stamped by joining to their owner. The statements only touch rows that still
--     hold the nil uuid, so running this twice changes nothing.
--   * "event" is append-only. The backfill opts in with akiba.event_maintenance = 'workspace', a third documented
--     exception next to 'purge' and 'merge': it may change workspace_id of a row that still holds the nil uuid,
--     and nothing else.
-- The catalog (title, franchise, studio, genre, character, ...) is shared and has no workspace_id.

-- 1. The user's personal workspace. gen_random_uuid() as a (volatile) default gives each existing account its own.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT gen_random_uuid();
CREATE INDEX IF NOT EXISTS "user_workspace_id_idx" ON "user" ("workspace_id");

-- 2. The guard of "event" learns the backfill (and only the backfill).
CREATE OR REPLACE FUNCTION event_append_only_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    mode text := coalesce(current_setting('akiba.event_maintenance', true), '');
BEGIN
    IF TG_OP = 'DELETE' AND mode = 'purge' THEN
        RETURN OLD;
    END IF;
    IF TG_OP = 'TRUNCATE' AND mode = 'purge' THEN
        RETURN NULL;
    END IF;
    IF TG_OP = 'UPDATE' AND mode = 'merge'
        AND (NEW.id, NEW.user_id, NEW.type, NEW.payload, NEW.occurred_at, NEW.created_at)
            IS NOT DISTINCT FROM
            (OLD.id, OLD.user_id, OLD.type, OLD.payload, OLD.occurred_at, OLD.created_at)
    THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND mode = 'workspace'
        AND OLD.workspace_id = '00000000-0000-0000-0000-000000000000'
        AND (NEW.id, NEW.user_id, NEW.entry_id, NEW.title_id, NEW.run_id, NEW.type, NEW.payload,
             NEW.occurred_at, NEW.created_at, NEW.seq)
            IS NOT DISTINCT FROM
            (OLD.id, OLD.user_id, OLD.entry_id, OLD.title_id, OLD.run_id, OLD.type, OLD.payload,
             OLD.occurred_at, OLD.created_at, OLD.seq)
    THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'event is append-only: % is not allowed', TG_OP
        USING ERRCODE = 'AKB01',
              HINT = 'Record a correction as a new event. Account purge, title merge and the workspace backfill must opt in with akiba.event_maintenance.';
END;
$$;

-- 3. The trigger that pins a new row to its owner's workspace.
CREATE OR REPLACE FUNCTION akiba_pin_workspace() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    nil constant uuid := '00000000-0000-0000-0000-000000000000';
    owned uuid;
BEGIN
    -- TG_ARGV[0] is the owner's table, TG_ARGV[1] the column of this table that points at it.
    EXECUTE format('SELECT workspace_id FROM %I WHERE id = ($1).%I', TG_ARGV[0], TG_ARGV[1])
        INTO owned USING NEW;
    IF owned IS NULL THEN
        -- No owner visible: the foreign key (or row-level security) refuses the row.
        RETURN NEW;
    END IF;
    IF NEW.workspace_id = nil THEN
        NEW.workspace_id := owned;
    ELSIF NEW.workspace_id <> owned THEN
        RAISE EXCEPTION 'workspace_id % is not the workspace of the row''s owner', NEW.workspace_id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- 4. The column, its backfill, its index and the pinning trigger, table by table (owners before the rows they own).
-- library_entry
ALTER TABLE "library_entry" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "library_entry" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "library_entry_workspace_id_user_id_idx" ON "library_entry" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "library_entry_pin_workspace" ON "library_entry";
CREATE TRIGGER "library_entry_pin_workspace" BEFORE INSERT ON "library_entry"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- viewing_run
ALTER TABLE "viewing_run" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "viewing_run" AS t SET "workspace_id" = o."workspace_id" FROM library_entry AS o
 WHERE o."id" = t."entry_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "viewing_run_workspace_id_idx" ON "viewing_run" ("workspace_id");
DROP TRIGGER IF EXISTS "viewing_run_pin_workspace" ON "viewing_run";
CREATE TRIGGER "viewing_run_pin_workspace" BEFORE INSERT ON "viewing_run"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('library_entry', 'entry_id');

-- event
ALTER TABLE "event" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
SELECT set_config('akiba.event_maintenance', 'workspace', true);
UPDATE "event" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
SELECT set_config('akiba.event_maintenance', '', true);
CREATE INDEX IF NOT EXISTS "event_workspace_id_user_id_idx" ON "event" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "event_pin_workspace" ON "event";
CREATE TRIGGER "event_pin_workspace" BEFORE INSERT ON "event"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- notification
ALTER TABLE "notification" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "notification" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "notification_workspace_id_user_id_idx" ON "notification" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "notification_pin_workspace" ON "notification";
CREATE TRIGGER "notification_pin_workspace" BEFORE INSERT ON "notification"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- import_job
ALTER TABLE "import_job" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "import_job" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "import_job_workspace_id_user_id_idx" ON "import_job" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "import_job_pin_workspace" ON "import_job";
CREATE TRIGGER "import_job_pin_workspace" BEFORE INSERT ON "import_job"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- import_item
ALTER TABLE "import_item" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "import_item" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "import_item_workspace_id_user_id_idx" ON "import_item" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "import_item_pin_workspace" ON "import_item";
CREATE TRIGGER "import_item_pin_workspace" BEFORE INSERT ON "import_item"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- share_link
ALTER TABLE "share_link" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "share_link" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "share_link_workspace_id_user_id_idx" ON "share_link" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "share_link_pin_workspace" ON "share_link";
CREATE TRIGGER "share_link_pin_workspace" BEFORE INSERT ON "share_link"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- ai_consent
ALTER TABLE "ai_consent" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_consent" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_consent_workspace_id_user_id_idx" ON "ai_consent" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "ai_consent_pin_workspace" ON "ai_consent";
CREATE TRIGGER "ai_consent_pin_workspace" BEFORE INSERT ON "ai_consent"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- ai_usage
ALTER TABLE "ai_usage" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_usage" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_usage_workspace_id_user_id_idx" ON "ai_usage" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "ai_usage_pin_workspace" ON "ai_usage";
CREATE TRIGGER "ai_usage_pin_workspace" BEFORE INSERT ON "ai_usage"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- ai_recommendation_cache
ALTER TABLE "ai_recommendation_cache" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_recommendation_cache" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_recommendation_cache_workspace_id_user_id_idx" ON "ai_recommendation_cache" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "ai_recommendation_cache_pin_workspace" ON "ai_recommendation_cache";
CREATE TRIGGER "ai_recommendation_cache_pin_workspace" BEFORE INSERT ON "ai_recommendation_cache"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- ai_dismissal
ALTER TABLE "ai_dismissal" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_dismissal" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_dismissal_workspace_id_user_id_idx" ON "ai_dismissal" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "ai_dismissal_pin_workspace" ON "ai_dismissal";
CREATE TRIGGER "ai_dismissal_pin_workspace" BEFORE INSERT ON "ai_dismissal"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- ai_conversation
ALTER TABLE "ai_conversation" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_conversation" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_conversation_workspace_id_user_id_idx" ON "ai_conversation" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "ai_conversation_pin_workspace" ON "ai_conversation";
CREATE TRIGGER "ai_conversation_pin_workspace" BEFORE INSERT ON "ai_conversation"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- ai_message
ALTER TABLE "ai_message" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_message" AS t SET "workspace_id" = o."workspace_id" FROM ai_conversation AS o
 WHERE o."id" = t."conversation_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_message_workspace_id_idx" ON "ai_message" ("workspace_id");
DROP TRIGGER IF EXISTS "ai_message_pin_workspace" ON "ai_message";
CREATE TRIGGER "ai_message_pin_workspace" BEFORE INSERT ON "ai_message"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('ai_conversation', 'conversation_id');

-- ai_action
ALTER TABLE "ai_action" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "ai_action" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "ai_action_workspace_id_user_id_idx" ON "ai_action" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "ai_action_pin_workspace" ON "ai_action";
CREATE TRIGGER "ai_action_pin_workspace" BEFORE INSERT ON "ai_action"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- oauth_account
ALTER TABLE "oauth_account" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "oauth_account" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "oauth_account_workspace_id_user_id_idx" ON "oauth_account" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "oauth_account_pin_workspace" ON "oauth_account";
CREATE TRIGGER "oauth_account_pin_workspace" BEFORE INSERT ON "oauth_account"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- refresh_token
ALTER TABLE "refresh_token" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "refresh_token" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "refresh_token_workspace_id_user_id_idx" ON "refresh_token" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "refresh_token_pin_workspace" ON "refresh_token";
CREATE TRIGGER "refresh_token_pin_workspace" BEFORE INSERT ON "refresh_token"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

-- one_time_token
ALTER TABLE "one_time_token" ADD COLUMN IF NOT EXISTS "workspace_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid;
UPDATE "one_time_token" AS t SET "workspace_id" = o."workspace_id" FROM "user" AS o
 WHERE o."id" = t."user_id" AND t."workspace_id" = '00000000-0000-0000-0000-000000000000'::uuid;
CREATE INDEX IF NOT EXISTS "one_time_token_workspace_id_user_id_idx" ON "one_time_token" ("workspace_id", "user_id");
DROP TRIGGER IF EXISTS "one_time_token_pin_workspace" ON "one_time_token";
CREATE TRIGGER "one_time_token_pin_workspace" BEFORE INSERT ON "one_time_token"
    FOR EACH ROW EXECUTE FUNCTION akiba_pin_workspace('user', 'user_id');

