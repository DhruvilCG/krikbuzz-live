-- Run-outs: whether the batters had crossed when the wicket was broken. Under Law 18.12.1 this decides
-- which end the not-out batter is at, and so who faces next. Nullable: deliveries stored before this
-- column existed keep NULL and replay exactly as they were scored (as if the batters had crossed).
-- AlterTable
ALTER TABLE "Ball" ADD COLUMN     "runOutCrossed" BOOLEAN;
