-- A rematch points at the match it replays; unique, so a match has at most one rematch.
ALTER TABLE "Match" ADD COLUMN "rematchOfId" TEXT;

CREATE UNIQUE INDEX "Match_rematchOfId_key" ON "Match"("rematchOfId");

ALTER TABLE "Match" ADD CONSTRAINT "Match_rematchOfId_fkey" FOREIGN KEY ("rematchOfId") REFERENCES "Match"("id") ON DELETE SET NULL ON UPDATE CASCADE;
