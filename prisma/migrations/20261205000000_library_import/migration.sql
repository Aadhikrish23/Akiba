-- CreateEnum
CREATE TYPE "import_source" AS ENUM ('akiba_json', 'akiba_csv', 'myanimelist_xml', 'anilist_xml');

-- CreateEnum
CREATE TYPE "import_policy" AS ENUM ('keep_mine', 'newer_wins', 'overwrite');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('running', 'done');

-- CreateEnum
CREATE TYPE "import_item_state" AS ENUM ('pending', 'added', 'updated', 'skipped', 'not_found', 'failed');

-- CreateTable
CREATE TABLE "import_job" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "source" "import_source" NOT NULL,
    "policy" "import_policy" NOT NULL,
    "status" "import_status" NOT NULL DEFAULT 'running',
    "total" INTEGER NOT NULL,
    "added" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "not_found" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "import_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_item" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "job_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT,
    "anilist_id" TEXT,
    "mal_id" TEXT,
    "kitsu_id" TEXT,
    "state" "import_item_state" NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "row" JSONB NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_job_user_id_created_at_idx" ON "import_job"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "import_job_status_idx" ON "import_job"("status");

-- CreateIndex
CREATE INDEX "import_item_state_created_at_idx" ON "import_item"("state", "created_at");

-- CreateIndex
CREATE INDEX "import_item_job_id_state_position_idx" ON "import_item"("job_id", "state", "position");

-- CreateIndex
CREATE INDEX "import_item_user_id_idx" ON "import_item"("user_id");

-- AddForeignKey
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_item" ADD CONSTRAINT "import_item_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "import_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_item" ADD CONSTRAINT "import_item_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (Prisma cannot express CHECK constraints): counters never go negative, positions start at 1.
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_counts_check"
  CHECK ("total" >= 0 AND "added" >= 0 AND "updated" >= 0 AND "skipped" >= 0 AND "not_found" >= 0 AND "failed" >= 0);
ALTER TABLE "import_item" ADD CONSTRAINT "import_item_position_check" CHECK ("position" >= 1);
ALTER TABLE "import_item" ADD CONSTRAINT "import_item_attempts_check" CHECK ("attempts" >= 0);
