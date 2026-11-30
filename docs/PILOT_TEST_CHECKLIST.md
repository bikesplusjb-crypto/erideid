# Bikes Plus pilot test checklist

Use **made-up customers** for all of this. Tick each box at the counter, on the computer you'll really use, with the real USB scanner.

## Before testing
- [ ] Supabase project created; `001`, `002` run with "Success"
- [ ] `003_rls_tests.sql` shows **52 passed, 0 failed**
- [ ] `shop/config.js` filled in (URL + publishable/anon key only)
- [ ] Supabase sign-in URLs set to `https://ebikebuy.com/shop/`
- [ ] Merged and live at ebikebuy.com/shop/
- [ ] `node tests/run.js` passes

## Accounts and shop
- [ ] Create account, confirm email, sign in
- [ ] Create shop "Bikes Plus", set sales tax %
- [ ] Sign out, sign back in: everything still there
- [ ] Forgot password: email arrives, link lets you set a new password
- [ ] Settings → Create join code; a second person signs up and joins with it; they show as Front desk
- [ ] Second person with their **own separate shop** can't see any Bikes Plus customers, bikes or tickets (paste a Bikes Plus ticket link into their browser: "Not found")

## Counter workflow
- [ ] Add customer (name, phone)
- [ ] Add their bike (brand, model, serial); a passport code appears
- [ ] Print QR label; stick it on a test bike
- [ ] Scan the label with the USB scanner: the bike pops up
- [ ] Scan a made-up code: friendly "not recognised" message
- [ ] New ticket from the scan result: complaint, drop-off condition, safety flag
- [ ] Ticket shows on the dashboard under Safety flagged
- [ ] Save inspection findings; ticket moves to Inspection
- [ ] Start estimate: add a part from stock (price fills in), add labor, check tax and total by hand with a calculator
- [ ] Lock & mark sent: lines can no longer be edited
- [ ] Start new version: the old one shows "Replaced", the new one copies the lines
- [ ] Lock it, then Record approval with a note: ticket moves to Approved; the stock part shows as Planned
- [ ] Add a change order, add a line, lock it, Record decline: the original estimate still shows Approved
- [ ] Move to In progress, then Waiting for parts, then back to In progress
- [ ] Take from stock: the stock count drops once; the button disappears; the item's Stock history shows "Used on ticket"
- [ ] Ready for pickup, then Completed
- [ ] The activity list on the ticket shows every step above with times

## Stock
- [ ] Add a stock item with a starting quantity and a reorder level
- [ ] Receive stock with an invoice # note; Adjust by −1 with a reason
- [ ] Try to type over the on-hand number: not possible (only Receive/Adjust)
- [ ] Item at or below reorder level shows on the dashboard as Low stock

## Search, print, export
- [ ] Top search finds the ticket by number, last 4 of phone, customer name, bike brand, serial
- [ ] Queue filters: status, safety only, include archived
- [ ] Print a ticket: no menus or buttons on paper; says "pilot record"
- [ ] Export CSV from the queue and from Settings (each type) and open it in Excel or Google Sheets
- [ ] Archive a customer, then find them with "Show archived" and Restore

## Phone / tablet
- [ ] Open ebikebuy.com/shop/ on a phone: no sideways scrolling; you can check in a bike

## Before real customers
- [ ] Decide who gets accounts, and remove anyone who shouldn't have one
- [ ] Supabase backups turned on (paid plan) or a weekly CSV export routine
- [ ] Privacy notice for customers about what you store
- [ ] Delete the demo shop's practice data, or just never switch to it
