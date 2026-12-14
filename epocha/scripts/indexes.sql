EXPLAIN ANALYZE
SELECT * FROM archaism_dicts
WHERE status = 'published' AND "startDate" >= '1700-01-01'
ORDER BY "startDate", id
LIMIT 12 OFFSET 0;

CREATE INDEX idx_archaism_dicts_status_start_date ON archaism_dicts (status, "startDate", id);
VACUUM ANALYZE archaism_dicts;

EXPLAIN ANALYZE
SELECT * FROM archaism_dicts
WHERE status = 'published' AND "startDate" >= '1700-01-01'
ORDER BY "startDate", id
LIMIT 12 OFFSET 0;

DROP INDEX idx_archaism_dicts_status_start_date;
