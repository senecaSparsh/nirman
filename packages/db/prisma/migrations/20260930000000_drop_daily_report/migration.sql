-- The DailyReport model (free-text site ops log) was fully built but never
-- wired to any UI — the structured DailyProgressReport (DPR) is the canonical
-- daily-reporting system. Dropping the orphaned table.
-- nirman:accept-risk DailyReport was removed from the schema and no code reads it
DROP TABLE IF EXISTS "DailyReport";
