-- The most viewed pages of the GA4 sample (Google Merchandise Store), with
-- their titles: check them against `routeOfGa4` in pp-core/src/ga4.ts before
-- converting an export.
--
--   bq query --use_legacy_sql=false --max_rows=200 --project_id=<your project> < packages/pp-server/sql/ga4-top-paths.sql
SELECT
  REGEXP_EXTRACT(page_location, r'^https?://[^/]+(/[^?#]*)') AS path,
  ANY_VALUE(page_title) AS example_title,
  COUNT(*) AS views
FROM (
  SELECT
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'page_location') AS page_location,
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'page_title') AS page_title
  FROM `bigquery-public-data.ga4_obfuscated_sample_ecommerce.events_*`
  WHERE _TABLE_SUFFIX BETWEEN '20201101' AND '20210131'
    AND event_name = 'page_view'
)
GROUP BY path
ORDER BY views DESC
LIMIT 200
