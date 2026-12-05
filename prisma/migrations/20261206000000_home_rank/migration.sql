-- AlterTable
ALTER TABLE "library_entry" ADD COLUMN "home_rank" SMALLINT;

-- ── Hand-written: CHECK constraint ────────────────────────────────────────────────────────────
-- Home's arrangeable tickets: 0 is the featured ticket. At most 12 pins per user (HOME_MAX_PINS in
-- packages/shared); the one-per-rank and 0..n-1 rules are the service's job (it renumbers in one
-- transaction under a per-user advisory lock), because a unique constraint would make every
-- reorder trip over itself half-way.
ALTER TABLE "library_entry"
    ADD CONSTRAINT "library_entry_home_rank_check"
        CHECK ("home_rank" IS NULL OR ("home_rank" >= 0 AND "home_rank" < 12));
