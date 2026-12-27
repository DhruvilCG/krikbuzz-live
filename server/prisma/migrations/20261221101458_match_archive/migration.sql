-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MatchArchive" (
    "matchId" TEXT NOT NULL,
    "ballCount" INTEGER NOT NULL,
    "payload" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchArchive_pkey" PRIMARY KEY ("matchId")
);

-- CreateTable
CREATE TABLE "PlayerMatchStats" (
    "matchId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "runs" INTEGER NOT NULL,
    "faced" INTEGER NOT NULL,
    "fours" INTEGER NOT NULL,
    "sixes" INTEGER NOT NULL,
    "outs" INTEGER NOT NULL,
    "bowled" INTEGER NOT NULL,
    "conceded" INTEGER NOT NULL,
    "wickets" INTEGER NOT NULL,
    "catches" INTEGER NOT NULL,

    CONSTRAINT "PlayerMatchStats_pkey" PRIMARY KEY ("matchId","playerId")
);

-- CreateIndex
CREATE INDEX "PlayerMatchStats_playerId_idx" ON "PlayerMatchStats"("playerId");

-- CreateIndex
CREATE INDEX "Match_archivedAt_completedAt_idx" ON "Match"("archivedAt", "completedAt");

-- AddForeignKey
ALTER TABLE "MatchArchive" ADD CONSTRAINT "MatchArchive_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerMatchStats" ADD CONSTRAINT "PlayerMatchStats_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerMatchStats" ADD CONSTRAINT "PlayerMatchStats_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
