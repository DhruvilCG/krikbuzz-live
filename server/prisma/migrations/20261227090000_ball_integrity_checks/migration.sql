-- Delivery history integrity, enforced by the database itself.
-- The scorecards and history read the stored columns directly (totalRuns, isLegal, isWicket...), so a row that is
-- inconsistent in itself would silently corrupt history. The scoring engine already refuses such deliveries; these
-- checks make the database refuse them too, whoever writes. They add no columns and change no stored data: every
-- existing row satisfied them when this migration was written, and the migration fails rather than alter data.
ALTER TABLE "Ball"
  ADD CONSTRAINT "Ball_seq_positive" CHECK ("seq" >= 1),
  ADD CONSTRAINT "Ball_innings_valid" CHECK ("innings" IN (1, 2)),
  ADD CONSTRAINT "Ball_position_valid" CHECK ("over" >= 1 AND "ball" BETWEEN 1 AND 6),
  ADD CONSTRAINT "Ball_runs_not_negative" CHECK ("batterRuns" >= 0 AND "extras" >= 0 AND "runsRun" >= 0),
  ADD CONSTRAINT "Ball_total_is_bat_plus_extras" CHECK ("totalRuns" = "batterRuns" + "extras"),
  ADD CONSTRAINT "Ball_extras_have_a_type" CHECK (("extraType" IS NULL) = ("extras" = 0)),
  ADD CONSTRAINT "Ball_no_bat_runs_on_wide_bye_legbye" CHECK ("extraType" IS NULL OR "extraType" = 'NO_BALL' OR "batterRuns" = 0),
  ADD CONSTRAINT "Ball_legal_matches_extra" CHECK ("isLegal" = ("extraType" IS NULL OR "extraType" IN ('BYE', 'LEG_BYE'))),
  ADD CONSTRAINT "Ball_wicket_has_a_type" CHECK ("isWicket" = ("wicketType" IS NOT NULL)),
  ADD CONSTRAINT "Ball_dismissal_needs_a_wicket" CHECK ("dismissedId" IS NULL OR "isWicket"),
  ADD CONSTRAINT "Ball_crossing_only_on_run_out" CHECK ("runOutCrossed" IS NULL OR "wicketType" = 'RUN_OUT');
