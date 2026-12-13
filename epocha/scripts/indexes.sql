
-- 1. План и время БЕЗ индекса
EXPLAIN ANALYZE
SELECT * FROM archaism_dicts
WHERE status = 'published' AND "startDate" >= '1700-01-01'
ORDER BY "startDate", id
LIMIT 12 OFFSET 0;

-- 2. Создание индекса и обновление статистики
CREATE INDEX idx_archaism_dicts_status_start_date ON archaism_dicts (status, "startDate", id);
VACUUM ANALYZE archaism_dicts;

-- 3. Тот же запрос С индексом: в плане должен появиться Index Scan using idx_archaism_dicts_status_start_date
EXPLAIN ANALYZE
SELECT * FROM archaism_dicts
WHERE status = 'published' AND "startDate" >= '1700-01-01'
ORDER BY "startDate", id
LIMIT 12 OFFSET 0;

-- 4. Удаление индекса
-- DROP INDEX idx_archaism_dicts_status_start_date;
