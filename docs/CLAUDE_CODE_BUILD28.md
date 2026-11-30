# CLAUDE CODE — BUILD 28: CONSOLIDATE INTO A DEPLOYABLE EBikeBuy SHOP APPLICATION

## Goal
Turn the Build 27 starter into the first unified, deployable MVP for Bikes Plus as pilot shop. Do not merely create another disconnected mockup. Work in the existing repository/files, preserve useful existing functionality, and produce a tested app that can be deployed after the owner configures Supabase and hosting.

## Owner context
The owner runs a real bike shop and is nontechnical. Prioritize simple desktop-counter workflows with responsive/mobile layouts. Explain every setup step in plain language. Avoid requiring complex terminal workflows from the owner where possible; create copy/paste commands and screenshots/clear steps in docs.

## Technology / constraints
- Use Supabase Auth + PostgreSQL as cloud backend, and the Supabase JS client.
- Static deployment should work on Netlify or Vercel (choose one and provide exact instructions; Netlify preferred for initial simplicity).
- Never put service-role secrets in browser code. Use only the public anon/publishable key with RLS.
- Avoid hard-coded shop/user IDs. Shop tenancy must be enforced by database policy.
- Use UUIDs, timestamps, soft-delete/archive where appropriate, validation, and error states.
- Do not falsely label data as secured or deployed before actual tests.
- Preserve the prior Build 27 starter, but refactor if necessary.

## Unified MVP scope
1. Auth: sign up, sign in, sign out, session persistence, password reset if supported.
2. Shop workspace: create/join a shop profile; first signed-in user creating a shop becomes its owner. MVP may omit invitations, but model membership explicitly.
3. Customer CRUD: customer name, phone, email, optional notes. Private shop records; avoid excessive PII.
4. Bike CRUD: customer-linked bikes with brand/model/year/type, serial number (private), QR/passport identifier, odometer and units.
5. Repair ticket: ticket number, customer, bike, reported complaint, intake condition, safety flag, status, created/updated timestamps.
6. Ticket workflow: checked_in, inspection, estimate_pending, approved, waiting_parts, in_progress, ready_pickup, completed, cancelled. Enforce reasonable transitions in UI and document them.
7. Inspection notes: editable inspection findings.
8. Estimates: line items (parts/labor/other), qty, unit price, totals and tax. Show estimate history/versions; do not overwrite previously approved estimate silently.
9. Approval simulation for MVP only: clearly marked internal pilot simulation. No actual outbound messaging or legal signature claims. Record approve/decline/change-request event and timestamp, user/action, estimate version.
10. Change orders: additional work separate from initial approval, with its own estimate/version and simulated decision; preserve history.
11. Inventory: catalog items, SKU, supplier, cost, sale price, quantity, low-stock threshold; add items to ticket/estimate. Deduct stock only on an explicit completion/consumption action and guard against duplicate deduction. Inventory ledger must record movements.
12. Dashboard: queue totals and filters for status, safety flag, and search by ticket/customer/bike.
13. Ticket print view and CSV export. No pretend email/SMS integrations.
14. USB QR scanner input: dedicated focused field accepts keyboard-wedge scanners, optional Enter suffix. Resolve QR to an internal identifier and show safe result. Do not expose customer PII via static/public QR. Live QR sharing remains out of scope until tokenized consent and secure backend routes exist.
15. Data export and archive; avoid irreversible delete for tickets and ledger.

## Data model required
Use migrations in `supabase/migrations` (or existing `sql/`) and include tables at minimum:
- shops
- shop_members (shop_id, user_id, role)
- customers
- bikes
- repair_tickets
- ticket_inspections
- estimate_versions
- estimate_items
- approval_events
- change_orders (or clearly model as estimate_versions with parent/change-order flag)
- inventory_items
- inventory_movements
- ticket_part_usage
- ticket_activity_log

Use explicit foreign keys and indexes for shop_id, customer_id, bike_id, ticket_number and statuses. Ticket numbering must be unique per shop. Prefer database-generated ticket numbers or a safe sequence strategy rather than client-side random numbers.

## Security / RLS
- Enable RLS on every tenant-owned table.
- Membership is the authorization source: access is granted only to members of that shop.
- Include helper SQL functions if needed, with safe search_path and appropriate grants.
- Never allow a user to read/update another shop's rows by guessing IDs.
- Keep serial numbers and customer details private to shop membership.
- Audit significant actions (ticket status, estimate changes, approval events, stock movements).
- Test RLS using at least two distinct users and two shops, including cross-tenant negative tests.
- No QR public endpoints in this build. Explicitly explain that public QR profile sharing is not ready.

## UX
- Create a simple left navigation: Dashboard, Repair Queue, Customers, Bikes, Inventory, Settings.
- Responsive, counter-first layout, accessible labels, keyboard support, clear loading/empty/error states.
- Search box at top; keep scanner input discoverable.
- Avoid bloated wizard. Forms can be concise with sensible defaults.
- Add demo/test data only behind an explicit button and only in a clearly labelled demo mode; never inject demo data into a live shop accidentally.

## Required files and deliverables
- Working application source.
- `README.md`: setup, configuration, migrations, local run, deployment, rollback, pilot test checklist in plain language.
- `.env.example` (no secrets).
- SQL migration files.
- `CLAUDE_CODE_BUILD28.md` retained as project specification.
- `PILOT_TEST_CHECKLIST.md` with a shop-counter test plan.
- Automated tests: unit tests for totals, workflow transition rules and inventory deduction guard; SQL/RLS test instructions or runnable tests.
- `DEPLOY_NETLIFY.md` exact deploy instructions.
- `CHANGELOG.md`.

## Acceptance tests
1. A user can register, sign in, create shop, add customer and bike, create ticket and view it in queue.
2. Search works by ticket, customer, bike brand/model, and available phone digits.
3. Ticket workflow statuses change and activity is logged.
4. Estimates calculate accurately, including quantities, tax, and totals; estimate version is preserved.
5. Simulated approvals attach to the correct version and never silently authorize a change order.
6. Inventory stock is not deducted twice; stock movement ledger records each change.
7. QR scanner keyboard input can populate the lookup field and resolve a valid internal bike ID; unknown scan produces friendly error.
8. Print view hides navigation and unrelated UI.
9. CSV export is usable.
10. RLS tests prove shop A user cannot read/write shop B data.
11. No secrets are committed and browser bundle contains no service-role key.
12. Build/lint/test commands pass. Report any failure honestly.

## Execution instruction
Inspect the current project first. Make the implementation, not just a plan. If critical credentials are unavailable, build/configure the code so the owner only needs to supply Supabase URL and public key, and clearly list the steps blocked by credentials. Keep changes in a branch if Git is available. Finish by reporting exact files changed, test results, and the next owner action in nontechnical language.
