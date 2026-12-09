-- The events `mapper ga4` converts, one row each, from the public GA4 sample
-- of the Google Merchandise Store (2020-11-01 to 2021-01-31). Narrow the
-- `_TABLE_SUFFIX` range for a smaller export.
--
-- Small ranges (up to a few days) can be written straight to a file:
--   bq query --use_legacy_sql=false --format=json --max_rows=10000000 --project_id=<your project> \
--     < packages/pp-server/sql/ga4-export.sql > data/ga4/raw.json
--
-- For the full range, write to a table and extract newline-delimited JSON:
--   bq query --use_legacy_sql=false --destination_table=<dataset>.ga4_export --project_id=<your project> \
--     < packages/pp-server/sql/ga4-export.sql
--   bq extract --destination_format=NEWLINE_DELIMITED_JSON --compression=GZIP \
--     <dataset>.ga4_export 'gs://<bucket>/ga4/raw-*.ndjson.gz'
--   gcloud storage cp 'gs://<bucket>/ga4/raw-*.ndjson.gz' data/ga4/
--
-- Then: pnpm --filter pp-server mapper ga4 --in data/ga4
SELECT
  user_pseudo_id,
  (SELECT value.int_value FROM UNNEST(event_params) WHERE key = 'ga_session_id') AS ga_session_id,
  event_timestamp,
  event_name,
  (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'page_location') AS page_location,
  (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'page_title') AS page_title,
  (SELECT value.int_value FROM UNNEST(event_params) WHERE key = 'engagement_time_msec') AS engagement_time_msec,
  device.category AS device_category
FROM `bigquery-public-data.ga4_obfuscated_sample_ecommerce.events_*`
WHERE _TABLE_SUFFIX BETWEEN '20201101' AND '20210131'
  AND event_name IN (
    'page_view', 'scroll', 'user_engagement',
    'add_to_cart', 'begin_checkout', 'add_shipping_info', 'add_payment_info', 'purchase'
  )
