#!/usr/bin/env bash
# Loads the schema into an empty Postgres and runs the database safety checks.
# Used by GitHub Actions (.github/workflows/tests.yml). Needs: psql, $PGURL.
set -euo pipefail
cd "$(dirname "$0")/../.."
q() { psql "$PGURL" -v ON_ERROR_STOP=1 -q "$@"; }
q -f tests/sql/supabase_stub.sql
for f in sql/001_schema_rls.sql sql/002_build28.sql sql/004_tighten_permissions.sql sql/005_access_requests.sql \
         sql/006_billing_admin.sql sql/008_vehicles.sql sql/009_speed_and_error_log.sql sql/011_more_indexes.sql sql/012_customer_messages.sql sql/014_stolen_bikes.sql sql/016_public_stolen_check.sql sql/018_theft_protection_plans.sql sql/020_protection_mail_kits.sql sql/022_kit_pages.sql sql/024_crash_id.sql sql/026_kit_finder.sql sql/028_kit_orders.sql sql/030_alerts_and_reminders.sql sql/033_preprinted_kits.sql; do
  echo "loading $f"; q -f "$f" >/dev/null
done
fail=0
for t in sql/003_rls_tests.sql sql/007_billing_tests.sql sql/010_error_log_tests.sql sql/013_message_tests.sql sql/015_stolen_tests.sql sql/017_public_stolen_tests.sql sql/019_protection_tests.sql sql/021_mail_kit_tests.sql sql/023_kit_page_tests.sql sql/025_crash_id_tests.sql sql/027_kit_finder_tests.sql sql/029_kit_order_tests.sql sql/031_alerts_tests.sql sql/034_preprinted_kit_tests.sql; do
  out=$(psql "$PGURL" -v ON_ERROR_STOP=1 -q -tA -f "$t" 2>&1)
  summary=$(echo "$out" | grep -E '^[0-9]+ passed, [0-9]+ failed' | head -1)
  echo "$t: ${summary:-no summary}"
  if [[ -z "$summary" || ! "$summary" =~ ", 0 failed" ]]; then
    echo "$out" | grep -E '\|FAIL\|' || echo "$out" | tail -20
    fail=1
  fi
done
exit $fail
