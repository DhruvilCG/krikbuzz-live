-- Corrects "Ball_crossing_only_on_run_out" from the previous migration. A CHECK passes when its expression is NULL,
-- and on a delivery with no dismissal "wicketType" = 'RUN_OUT' is NULL, not false, so the old check let a crossing
-- value through on any delivery without a wicket. IS NOT DISTINCT FROM is false, never NULL, when wicketType is NULL.
ALTER TABLE "Ball" DROP CONSTRAINT "Ball_crossing_only_on_run_out";
ALTER TABLE "Ball" ADD CONSTRAINT "Ball_crossing_only_on_run_out" CHECK ("runOutCrossed" IS NULL OR "wicketType" IS NOT DISTINCT FROM 'RUN_OUT');
