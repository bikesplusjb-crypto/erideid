# Changelog

## Phone scanning + dashboard (2026-11-30)
- **Scan with camera:** the 📷 Scan button (top bar and dashboard) reads a bike's QR label with a phone, tablet or webcam. It uses the browser's built-in reader where available, otherwise jsQR (pinned 1.4.0). Tested with a simulated camera, phone and desktop layouts: 13/13.
- **Installable:** add erideid.com/app to the home screen and it opens full screen with the eRideID icon (`app/manifest.webmanifest`, icons).
- **Dashboard:** customer, bike, stock and completed-ticket counts, plus a "Recently added" list. List screens refresh every 30 s and when you return to the tab or app, so changes from another device appear without reloading.

## eRideID launch (2026-11-30)
- Moved out of the EbikeBuy repo into its own brand and repo. The landing page is at `/`, the staff app at `/app/`.
- Landing page: features, how it works, data and privacy, roadmap (clearly marked planned), FAQ, and a request-access form.
- `sql/005_access_requests.sql`: visitors can add a request but can't read, edit or delete any. Checked on the live project.
- App rebranded eRideID (teal/navy). Same database and rules; nothing about the data changed.
- Tests: `node tests/run.js`, 58/58 app click-through checks and 12/12 landing page checks (local), and 52/52 security checks on the live project.

## Build 28: connected to Supabase (2026-11-30)
- New Supabase project `ebikebuy-passport` (Card Gauge org, us-east-1). Ran 001 and 002, plus new `004_tighten_permissions.sql` after Supabase's security advisor flagged that signed-out users could call `rls_auto_enable()`.
- `sql/003_rls_tests.sql` on the real project: **52 passed, 0 failed**, nothing left behind. A follow-up smoke test after 004 passed too.
- `config.js` now points at the project, using the publishable key (public by design).
- Remaining advisor notes are intended: signed-in users can call the app's functions, and each one checks shop membership.

## Build 28: first full shop app (2026-11-30)
Moved into the ebikebuy repo at `shop/` so Render publishes it with the site.

**App**
- Left navigation: Dashboard, Repair queue, Customers, Bikes, Inventory, Settings. Works on phones.
- Repair tickets with per-shop numbers (#1, #2…), complaint, drop-off condition, safety flag, rush.
- Workflow: checked in → inspection → estimate pending → approved → waiting for parts / in progress → ready for pickup → completed (or cancelled). Only allowed moves are offered, and the database enforces them too.
- Inspection findings (edits logged).
- Estimates: part/labor/other lines, quantity, price, per-line taxable, tax rate, totals. Versions lock when sent; new versions copy the old lines; old versions are kept and marked replaced.
- Customer decisions recorded by staff, clearly labelled **pilot simulation**: approve / changes wanted / decline, with a note. Applies to one version only.
- Change orders: extra work after approval, with their own versions and decisions. They never touch the original approval.
- Inventory: items, SKU, supplier, cost, price, reorder level. Counts change only through Receive / Adjust / Take from stock, all recorded in stock history. Parts can't be deducted twice.
- Bikes: brand, model, year, type, private serial, odometer (mi/km), passport code, printable QR label (code only, no owner details).
- USB scanner box (F2): passport codes, ticket numbers, serials; works with or without Enter.
- Search by ticket #, customer name, phone digits, bike, serial, passport code.
- Ticket print view; CSV export of queue, customers, bikes, estimate lines, inventory and stock history (formula-safe).
- Staff join codes and roles (owner can change roles / remove); shop settings; switch shops.
- Demo mode: a separate shop marked DEMO with practice data. It can never write into a real shop.
- Archive instead of delete for customers, bikes and stock items.

**Database** (`sql/002_build28.sql`, run after 001)
- New tables: ticket_inspections, estimate_versions, estimate_items, approval_events, change_orders, inventory_items, inventory_movements, ticket_part_usage, ticket_status_transitions; ticket_activity renamed to ticket_activity_log.
- Row Level Security on every shop table; access only through shop membership; no anon access.
- Approvals, estimate versions, stock history and the activity log are read-only to users and written only by checked database functions. No deletes on tickets or ledgers.
- Converts Build 27 test data (statuses, priority → safety flag, ticket numbers, inspection notes).
- Doesn't depend on pgcrypto (Supabase installs it in a different schema).

**Tests**
- `sql/003_rls_tests.sql`: 52 security and rules checks across two shops, plus signed-out access. Rolls everything back.
- `tests/run.js` → "Shop app" section: money math, status rules match the database, double-deduction guard, scanner, search, CSV, no secret keys.
- Checked before handover against a local Postgres with Supabase-style roles and RLS, in headless Chrome: 58 click-through checks across all 12 acceptance tests. Run against the real Supabase project on Nov 30, 2026 (see entry above).

## Build 27
Supabase starter: sign-in, shop creation, customers, bikes, tickets, first RLS policies.

## 2026-11-30 · Tech library and scooters
- Tech library (menu → Tech library): guided diagnosis, 91 Bosch/Bafang/Shimano error codes with maker sources, 37 articles (incl. 4 scooter articles), 32 CPSC recalls, battery safety, pre-ride customer handout, e-bike and e-scooter intake checklists. Content moved over from EbikeBuy (no affiliate store), rewritten shop-neutral, Florida-only law page removed.
- From a ticket: Tech help card opens diagnosis, codes filtered to the vehicle's motor system, recall check by brand; "Add to ticket" saves findings to the ticket activity; checklist drops into inspection findings.
- Bikes can be e-bikes, e-scooters or other, with a motor system (sql/008_vehicles.sql).
- Edit content in library/, then `node tools/build-library.js && node tools/build-app.js`.

## 2026-12-02 · Pre-launch hardening
- USB/Bluetooth scanners work anywhere on the page (not only in the scan box).
- Error log: crashes and failed saves are reported (no customer data) and listed on Admin → App errors; max 30/user/hour, kept 90 days (sql/009).
- Background refresh fetches only changed records; full reload every 10 minutes and on "Refresh now".
- Database: 29 indexes added, 2 security rules rewritten to the faster form (same meaning) (sql/009, checks in sql/010).
- Offline helper (app/sw.js): app opens on bad Wi-Fi; always newest version when online.
- Phone numbers checked and tidied; warning when a new customer has an existing customer's phone.
- GitHub Actions runs app + database checks on every push (.github/workflows/tests.yml).

## 2026-12-02 · Describe-the-problem helper
- Tech library → "Describe the problem": plain-word complaint → which guided diagnosis to start, matching error codes (using the bike's motor system), likely parts; battery-danger words show the 911 warning first.
- New ticket: suggestions appear live under the complaint box. Ticket page: Tech help shows suggestions from the complaint, with Add-to-ticket kept.
- Runs entirely in the browser on eRideID's own library; nothing is sent anywhere.

## 2026-12-02 · Customer texts, emails and approve-by-link
- Customers: "OK to text" / "OK to email" consent ticks; STOP replies turn texting off for good.
- Ticket → Message the customer: Ready for pickup, Waiting for parts, custom message, and "Send estimate to approve" (private link, 14 days).
- /approve/: customer sees shop, bike, line items, total; types their name and approves or declines; the ticket updates itself.
- Settings → Customer messages: shop phone (added to texts), reply-to email, whether texting/email are switched on.
- sql/012 (+ checks in sql/013), Edge Function `notify` (Twilio/Resend), limits: 300 messages/shop/day, 10/ticket/day.
- Open tickets refresh themselves every 30 s (approvals arrive without reopening).

## Stolen-bike protection
- Sticker QR now opens erideid.com/p/?c=CODE: anyone's phone shows "Registered bike" or a red REPORTED STOLEN warning, and can message the shop (optional location/contact). Owner details and serial never shown.
- Bike page: Report stolen (police report #, note) / Mark recovered; STOLEN badges; messages from sticker scans with map links; dashboard alert card.
- Network check: any shop scanning a sticker or typing a serial that another shop reported stolen gets a red alert; adding a bike with a stolen serial is stopped until staff tick "I've checked".
- Hidden mini sticker (QR + code only) on the label page; Colour field on bikes.
- sql/014_stolen_bikes.sql + 015 tests (28). Theft reporting is free on every plan.
