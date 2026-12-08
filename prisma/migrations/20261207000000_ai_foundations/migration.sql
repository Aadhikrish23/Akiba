-- CreateTable
CREATE TABLE "ai_consent" (
    "user_id" UUID NOT NULL,
    "recommendations" BOOLEAN NOT NULL DEFAULT false,
    "policy_version" INTEGER NOT NULL,
    "consented_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_consent_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "ai_usage" (
    "user_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("user_id","day")
);

-- CreateTable
CREATE TABLE "ai_recommendation_cache" (
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "input_hash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "model" TEXT,
    "generated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_recommendation_cache_pkey" PRIMARY KEY ("user_id","kind","input_hash")
);

-- CreateTable
CREATE TABLE "ai_dismissal" (
    "user_id" UUID NOT NULL,
    "title_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_dismissal_pkey" PRIMARY KEY ("user_id","title_id")
);

-- CreateIndex
CREATE INDEX "ai_recommendation_cache_expires_at_idx" ON "ai_recommendation_cache"("expires_at");

-- CreateIndex
CREATE INDEX "ai_dismissal_title_id_idx" ON "ai_dismissal"("title_id");

-- AddForeignKey
ALTER TABLE "ai_consent" ADD CONSTRAINT "ai_consent_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_recommendation_cache" ADD CONSTRAINT "ai_recommendation_cache_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_dismissal" ADD CONSTRAINT "ai_dismissal_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_dismissal" ADD CONSTRAINT "ai_dismissal_title_id_fkey" FOREIGN KEY ("title_id") REFERENCES "title"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Not expressible in schema.prisma (and invisible to `prisma migrate diff`): counters never go negative.
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_counts_check" CHECK ("requests" >= 0 AND "input_tokens" >= 0 AND "output_tokens" >= 0);
