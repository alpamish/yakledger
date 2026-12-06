#!/usr/bin/env bash
# End-to-end smoke test for the Phase 1–5 API.
# Requires: curl, python3, and a running API with seeded data.
#
#   BASE_URL=http://127.0.0.1:8080 ./scripts/smoke.sh
#
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:8080}"
EMAIL="${YL_SEED_EMAIL:-admin@yakhsilger.local}"
PASSWORD="${YL_SEED_PASSWORD:-admin123}"
COOKIE="$(mktemp)"
trap 'rm -f "$COOKIE"' EXIT

json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

echo "== health =="
curl -fsS "$BASE_URL/health" | json 'd["status"]'

echo "== login =="
curl -fsS -c "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
  "$BASE_URL/api/v1/auth/login" | json 'd["email"]'

echo "== me =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/auth/me" | json 'd["permissions"][:3]'

PROJECT_ID="$(curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/projects" | json 'd[0]["id"]')"
echo "== project =="
echo "$PROJECT_ID"

ACCOUNTS="$(curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/accounts")"
SUB_ACCOUNT_ID="$(echo "$ACCOUNTS" | json '[a["id"] for a in d if a["code"] == "5003"][0]')"
MATERIAL_ACCOUNT_ID="$(echo "$ACCOUNTS" | json '[a["id"] for a in d if a["code"] == "5002"][0]')"
CC_ID="$(curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/cost-centers" |
  json '[c["id"] for c in d if c["code"] == "CC-000"][0]')"
echo "== dimensions =="
echo "$CC_ID"

TODAY="$(date +%F)"
FUTURE="$(date -d '+2 years' +%F 2>/dev/null || date -v+2y +%F)"

# ── Phase 1–3: expense and payment ─────────────────────────────────────────
EXPENSE_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"expense_date\":\"$TODAY\",\"account_code\":\"5002\",\"amount_minor\":2500,\"project_id\":\"$PROJECT_ID\",\"description\":\"Smoke test materials\"}" \
  "$BASE_URL/api/v1/expenses" | json 'd["id"]')"
echo "== expense posted =="
echo "$EXPENSE_ID"

echo "== trial balance =="
curl -fsS -b "$COOKIE" \
  "$BASE_URL/api/v1/reports/trial-balance?from=$TODAY&to=$TODAY" |
  json '(d["total_debit_minor"], d["total_credit_minor"], d["balanced"])'

echo "== payment =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"payment_date\":\"$TODAY\",\"total_minor\":2500,\"allocations\":[{\"target_type\":\"EXPENSE\",\"target_id\":\"$EXPENSE_ID\",\"amount_minor\":2500}]}" \
  "$BASE_URL/api/v1/payments" | json 'd["payment_no"]'

# ── Phase 4: personal wallet ───────────────────────────────────────────────
WALLET_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke partner wallet","wallet_type":"PERSONAL","holder_type":"PARTNER","holder_name":"Smoke Partner"}' \
  "$BASE_URL/api/v1/wallets" | json 'd["id"]')"
echo "== personal wallet =="
echo "$WALLET_ID"

# ── Phase 4: custodial wallet funding ──────────────────────────────────────
CUSTODIAL_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke custodial wallet","wallet_type":"CUSTODIAL","holder_type":"EMPLOYEE","holder_name":"Smoke Custodian"}' \
  "$BASE_URL/api/v1/wallets" | json 'd["id"]')"
echo "== custodial wallet funded =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"wallet_id\":\"$CUSTODIAL_ID\",\"amount_minor\":100000,\"cash_account_code\":\"1002\"}" \
  "$BASE_URL/api/v1/wallets/$CUSTODIAL_ID/fund" | json '(d["wallet_type"], d["balance_minor"])'

# ── Phase 4: contractor, contract, compliance, advance ─────────────────────
CONTRACTOR_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke Contractor","contact_person":"S. Contractor","payment_limit_minor":100000000}' \
  "$BASE_URL/api/v1/contractors" | json 'd["id"]')"
echo "== contractor =="
echo "$CONTRACTOR_ID"

curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"doc_type\":\"NATIONAL_ID\",\"reference\":\"NID-SMOKE\",\"expiry_date\":\"$FUTURE\",\"blocking\":true}" \
  "$BASE_URL/api/v1/contractors/$CONTRACTOR_ID/compliance" | json 'd["doc_type"]'

CONTRACT_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"contractor_id\":\"$CONTRACTOR_ID\",\"project_id\":\"$PROJECT_ID\",\"title\":\"Smoke subcontract\",\"start_date\":\"$TODAY\",\"base_value_minor\":10000000,\"retention_percent\":10,\"advance_recovery_percent\":25}" \
  "$BASE_URL/api/v1/contracts" | json 'd["id"]')"
echo "== contract =="
echo "$CONTRACT_ID"

ADVANCE_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"contractor_id\":\"$CONTRACTOR_ID\",\"contract_id\":\"$CONTRACT_ID\",\"project_id\":\"$PROJECT_ID\",\"cost_center_id\":\"$CC_ID\",\"amount_minor\":500000,\"wallet_id\":\"$WALLET_ID\",\"description\":\"Smoke advance\"}" \
  "$BASE_URL/api/v1/contractors/advances" | json 'd["id"]')"
echo "== contractor advance =="
echo "$ADVANCE_ID"

# ── Phase 4: claim lifecycle and posting ───────────────────────────────────
CLAIM_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"contract_id\":\"$CONTRACT_ID\",\"project_id\":\"$PROJECT_ID\",\"cost_center_id\":\"$CC_ID\",\"period_start\":\"$TODAY\",\"period_end\":\"$TODAY\",\"retention_percent\":10,\"lines\":[{\"line_no\":1,\"account_id\":\"$SUB_ACCOUNT_ID\",\"description\":\"Smoke claim line\",\"amount_minor\":2000000}],\"deductions\":[]}" \
  "$BASE_URL/api/v1/claims" | json 'd["id"]')"
echo "== claim draft =="
echo "$CLAIM_ID"

for ACTION in submit verify finance-review post; do
  curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' -d '{}' \
    "$BASE_URL/api/v1/claims/$CLAIM_ID/$ACTION" > /dev/null
done

echo "== claim posted =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/claims/$CLAIM_ID" |
  json '(d["claim"]["status"], d["claim"]["gross_minor"], d["claim"]["retention_minor"], d["claim"]["advance_recovery_minor"], d["claim"]["net_minor"])'

# ── Phase 4: settle claim from the personal wallet ─────────────────────────
echo "== claim payment from wallet =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"payment_date\":\"$TODAY\",\"total_minor\":1300000,\"wallet_id\":\"$WALLET_ID\",\"party_type\":\"CONTRACTOR\",\"party_id\":\"$CONTRACTOR_ID\",\"allocations\":[{\"target_type\":\"CLAIM\",\"target_id\":\"$CLAIM_ID\",\"amount_minor\":1300000}]}" \
  "$BASE_URL/api/v1/payments" | json 'd["payment_no"]'

echo "== claim after payment =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/claims/$CLAIM_ID" |
  json '(d["claim"]["paid_minor"], d["claim"]["net_minor"])'

echo "== retention release =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"claim_id\":\"$CLAIM_ID\",\"amount_minor\":200000}" \
  "$BASE_URL/api/v1/claims/$CLAIM_ID/retention-release" |
  json '(d["retention_minor"], d["retention_released_minor"])'

# ── Phase 4: payroll through the same wallet ───────────────────────────────
EMPLOYEE_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"full_name":"Smoke Employee","position":"Engineer","salary_minor":900000}' \
  "$BASE_URL/api/v1/payroll/employees" | json 'd["id"]')"
echo "== employee =="
echo "$EMPLOYEE_ID"

RUN_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"period_start\":\"$TODAY\",\"period_end\":\"$TODAY\",\"lines\":[{\"employee_id\":\"$EMPLOYEE_ID\",\"project_id\":\"$PROJECT_ID\",\"cost_center_id\":\"$CC_ID\",\"gross_minor\":900000}]}" \
  "$BASE_URL/api/v1/payroll/runs" | json 'd["id"]')"

for ACTION in approve post; do
  curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' -d '{}' \
    "$BASE_URL/api/v1/payroll/runs/$RUN_ID/$ACTION" > /dev/null
done

echo "== payroll run posted =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/payroll/runs/$RUN_ID" |
  json '(d["run"]["status"], d["run"]["gross_minor"], d["run"]["net_minor"])'

echo "== payroll payment from wallet =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"run_id\":\"$RUN_ID\",\"employee_id\":\"$EMPLOYEE_ID\",\"payment_date\":\"$TODAY\",\"amount_minor\":900000,\"wallet_id\":\"$WALLET_ID\"}" \
  "$BASE_URL/api/v1/payroll/pay" | json 'd["payment_no"]'

echo "== wallet before reimbursement =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/wallets/$WALLET_ID" |
  json '(d["wallet_type"], d["balance_minor"])'

echo "== wallet reimbursement =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"wallet_id\":\"$WALLET_ID\",\"amount_minor\":300000,\"cash_account_code\":\"1002\"}" \
  "$BASE_URL/api/v1/wallets/$WALLET_ID/reimburse" | json 'd["balance_minor"]'

echo "== wallet transactions =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/wallets/$WALLET_ID/transactions" |
  json '[(t["transaction_type"], t["amount_minor"]) for t in d]'

echo "== trial balance (Phase 4) =="
curl -fsS -b "$COOKIE" \
  "$BASE_URL/api/v1/reports/trial-balance?from=$TODAY&to=$TODAY" |
  json '(d["total_debit_minor"], d["total_credit_minor"], d["balanced"])'

echo "== balance sheet =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/reports/balance-sheet?as_of=$TODAY" |
  json '(d["balanced"], d["total_assets_minor"], d["total_equity_and_earnings_minor"] + d["total_liabilities_minor"])'

# ── Phase 5: procurement → inventory → supplier invoice → payment ──────────
echo "== supplier =="
SUPPLIER_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke Supplier","payment_term_days":15}' \
  "$BASE_URL/api/v1/suppliers" | json 'd["id"]')"
echo "$SUPPLIER_ID"

echo "== warehouse and items =="
WAREHOUSE_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Smoke Store\",\"project_id\":\"$PROJECT_ID\",\"cost_center_id\":\"$CC_ID\"}" \
  "$BASE_URL/api/v1/inventory/warehouses" | json 'd["id"]')"
ITEM_MAT_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke cement","category":"MATERIAL","unit":"BAG"}' \
  "$BASE_URL/api/v1/inventory/items" | json 'd["id"]')"
ITEM_FUEL_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke diesel","category":"FUEL","unit":"L"}' \
  "$BASE_URL/api/v1/inventory/items" | json 'd["id"]')"
echo "$WAREHOUSE_ID"

echo "== purchase order =="
PO_JSON="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"supplier_id\":\"$SUPPLIER_ID\",\"project_id\":\"$PROJECT_ID\",\"cost_center_id\":\"$CC_ID\",\"order_date\":\"$TODAY\",\"lines\":[{\"item_id\":\"$ITEM_MAT_ID\",\"description\":\"Cement 100 bags\",\"quantity\":100,\"unit_price\":10},{\"item_id\":\"$ITEM_FUEL_ID\",\"description\":\"Diesel 500 L\",\"quantity\":500,\"unit_price\":0.70}]}" \
  "$BASE_URL/api/v1/purchase-orders")"
PO_ID="$(echo "$PO_JSON" | json 'd["purchase_order"]["id"]')"
PO_LINE1="$(echo "$PO_JSON" | json 'd["lines"][0]["id"]')"
PO_LINE2="$(echo "$PO_JSON" | json 'd["lines"][1]["id"]')"
echo "$PO_ID total=$(echo "$PO_JSON" | json 'd["purchase_order"]["total_minor"]')"
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' -X POST \
  "$BASE_URL/api/v1/purchase-orders/$PO_ID/approve" | json 'd["status"]'

echo "== goods receipt =="
GRN_JSON="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"po_id\":\"$PO_ID\",\"warehouse_id\":\"$WAREHOUSE_ID\",\"receipt_date\":\"$TODAY\",\"lines\":[{\"po_line_id\":\"$PO_LINE1\",\"quantity\":100},{\"po_line_id\":\"$PO_LINE2\",\"quantity\":500}]}" \
  "$BASE_URL/api/v1/goods-receipts")"
GRN_ID="$(echo "$GRN_JSON" | json 'd["goods_receipt"]["id"]')"
echo "$GRN_ID total=$(echo "$GRN_JSON" | json 'd["goods_receipt"]["total_value_minor"]')"

echo "== stock on hand =="
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/inventory/on-hand" |
  json '[(r["item_name"], str(r["quantity"]), r["value_minor"]) for r in d]'

echo "== supplier invoice =="
SINV_JSON="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"supplier_id\":\"$SUPPLIER_ID\",\"po_id\":\"$PO_ID\",\"supplier_invoice_no\":\"SMOKE-P5-1\",\"invoice_date\":\"$TODAY\",\"lines\":[{\"description\":\"Cement and diesel\",\"amount_minor\":135000}]}" \
  "$BASE_URL/api/v1/supplier-invoices")"
SINV_ID="$(echo "$SINV_JSON" | json 'd["supplier_invoice"]["id"]')"
echo "$SINV_ID status=$(echo "$SINV_JSON" | json 'd["supplier_invoice"]["status"]')"
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' -d '{}' \
  "$BASE_URL/api/v1/supplier-invoices/$SINV_ID/post" | json 'd["supplier_invoice"]["status"]'

echo "== supplier payment =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"payment_date\":\"$TODAY\",\"party_type\":\"SUPPLIER\",\"party_id\":\"$SUPPLIER_ID\",\"total_minor\":135000,\"cash_account_code\":\"1002\",\"allocations\":[{\"target_type\":\"INVOICE\",\"target_id\":\"$SINV_ID\",\"amount_minor\":135000}]}" \
  "$BASE_URL/api/v1/payments" | json 'd["payment_no"]'
curl -fsS -b "$COOKIE" "$BASE_URL/api/v1/supplier-invoices/$SINV_ID" |
  json '(d["supplier_invoice"]["paid_minor"], d["supplier_invoice"]["total_minor"])'

echo "== stock issue =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"item_id\":\"$ITEM_MAT_ID\",\"warehouse_id\":\"$WAREHOUSE_ID\",\"quantity\":20,\"project_id\":\"$PROJECT_ID\",\"cost_center_id\":\"$CC_ID\",\"description\":\"Issue cement to site\"}" \
  "$BASE_URL/api/v1/inventory/issues" |
  json '(d["movement_type"], str(d["quantity"]), d["value_minor"])'

# ── Phase 5: fixed asset acquisition, depreciation, disposal ───────────────
echo "== fixed asset =="
CAT_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke machinery","useful_life_months":12,"salvage_percent":0}' \
  "$BASE_URL/api/v1/assets/categories" | json 'd["id"]')"
ASSET_ID="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Smoke mixer\",\"category_id\":\"$CAT_ID\",\"acquisition_date\":\"$TODAY\",\"cost_minor\":1200000,\"funding_type\":\"CASH\",\"cash_account_code\":\"1002\"}" \
  "$BASE_URL/api/v1/assets" | json 'd["id"]')"
echo "$ASSET_ID"

echo "== depreciation run =="
DEP_START="$(date -d '-1 month' +%F 2>/dev/null || date -v-1m +%F)"
set +e
DEP_RESP="$(curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"period_start\":\"$DEP_START\",\"period_end\":\"$TODAY\"}" \
  "$BASE_URL/api/v1/assets/depreciation-runs")"
DEP_CODE=$?
set -e
if [ "$DEP_CODE" -eq 0 ]; then
  echo "$DEP_RESP" | json '(d["run"]["total_minor"], len(d["lines"]))'
else
  echo "already posted for $TODAY (re-run)"
fi

echo "== asset disposal =="
curl -fsS -b "$COOKIE" -H 'Content-Type: application/json' \
  -d "{\"proceeds_minor\":1150000,\"cash_account_code\":\"1002\",\"reason\":\"smoke sale\"}" \
  "$BASE_URL/api/v1/assets/$ASSET_ID/dispose" |
  json '(d["status"], d["disposal_proceeds_minor"])'

echo "== trial balance (Phase 5) =="
curl -fsS -b "$COOKIE" \
  "$BASE_URL/api/v1/reports/trial-balance?from=$TODAY&to=$TODAY" |
  json '(d["total_debit_minor"], d["total_credit_minor"], d["balanced"])'

echo "OK"
