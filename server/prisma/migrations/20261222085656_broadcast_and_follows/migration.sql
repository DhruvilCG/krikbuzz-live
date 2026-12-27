-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "playerOfMatchId" TEXT,
ADD COLUMN     "tossCall" TEXT;

-- AlterTable
ALTER TABLE "MatchState" ADD COLUMN     "phase" TEXT NOT NULL DEFAULT 'PRE',
ADD COLUMN     "phaseData" JSONB,
ADD COLUMN     "phaseEndsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "isCaptain" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "notifyPrefs" JSONB;

-- CreateTable
CREATE TABLE "Follow" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Follow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Follow_kind_targetId_idx" ON "Follow"("kind", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "Follow_userId_kind_targetId_key" ON "Follow"("userId", "kind", "targetId");

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
