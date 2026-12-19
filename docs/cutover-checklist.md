# Cutover checklist: from demo to one real practice

Nothing below has been done. Items marked **(Rohit)** need a decision, an account or money. Do them in this order; each stage should leave the demo still working.

## 0. Decisions and accounts (Rohit)

- [ ] Supabase: the account is at its free two-project limit (`chairside-dev`, `drpatel-clinical-portal`). Choose: reuse `chairside-dev`, or pay for a new project. Region must be London (`eu-west-2`).
- [ ] Email provider for order and invitation emails (cost).
- [ ] Payment or invoice provider, or decide payments stay "paid outside the app" for the pilot (recommended: stay outside).
- [ ] Photo checks: stay off for the pilot (recommended), or choose a provider, budget and consented photo set.
- [ ] ICO registration, privacy notice update, supplier portal terms (`docs/dpia-supplier-accounts.md`).
- [ ] Cyber Essentials (self-assessment, fee) before approaching NHS-contracted practices; NHS DSPT if any pilot practice is NHS-contracted.

## 1. Database

- [ ] Split `0003_workflow.sql`: move `alter type role add value 'finance'` into its own file that runs before it. The test harness shows the exact workaround.
- [ ] Apply 0001 to 0009 to a branch database first (Supabase branch), never straight to the main project.
- [ ] Run Supabase's security and performance advisors. Check especially: every `security definer` function has `set search_path`; no internal helper is executable by `anon` or `authenticated` (0009 fixes the 0004 ones; 0005 to 0007 have not been re-audited for this).
- [ ] Re-run `npx vitest run src/test/db` and compare with the advisor output.
- [ ] Turn on point-in-time recovery or daily backups, and test one restore.
- [ ] Enable realtime only on `purchase_orders`, `shipment_events`, `notifications`, `chairside_requests`.

## 2. Sign-in

- [ ] Practice staff: Supabase Auth, one `memberships` row each, sites set.
- [ ] Supplier staff: separate sign-in page, invitation accept screen calling `supplier_accept_invite`, multi-factor for admins and billing.
- [ ] Replace the demo person switcher behind a build flag (keep it for the demo build).
- [ ] Wire "Sign out and clear this device" to the real session, and add sign-out after inactivity.

## 3. App to server

- [ ] Set `VITE_SUPABASE_URL` and the publishable key in Vercel. No other key goes in the browser; `npm run build` fails if a provider key name appears in the bundle.
- [ ] Point `src/lib/supplierPortal.ts` at the SQL functions (`supplier_list_orders`, `supplier_acknowledge`, `supplier_propose_changes`, `supplier_dispatch`, `supplier_post_shipment_event`, `supplier_submit_invoice`, ...). The device rules stay as the first check; the server is the authority.
- [ ] Add a server function for goods-in that locks the order row and applies one delivery at a time, and a test with two devices booking in the same box.
- [ ] Enforce staff site limits in the database policies (today they are practice-wide), with tests.
- [ ] Filter confidential supplier prices on the device by role, to match the database.
- [ ] Two-device test: edit the same order offline on both, reconnect, check the conflict card and the stuck-outbox card.

## 4. Real devices

- [ ] iPhone (Safari, installed PWA) and Android (Chrome): camera permission, torch, scan speed.
- [ ] Real boxes: EAN-13, GS1 DataMatrix with lot, expiry and serial, GS1-128, and at least one HIBCC implant label (not read today).
- [ ] Gloved use: nitrile gloves, wet gloves, one-handed, the bottom rail and the big buttons.
- [ ] Offline: airplane mode through a full stock-take and a Done with end check, then reconnect.
- [ ] Time ten real cupboard counts. This is the only honest source for the "under two minutes" claim.

## 5. Suppliers

- [ ] Verify the supplier org before switching its portal on (Companies House number, named contact).
- [ ] Supplier terms accepted.
- [ ] First supplier admin invited by us; they invite their own staff.
- [ ] One real order end to end with the supplier on the phone, before leaving them to it.
- [ ] Suppliers not on the portal carry on by email, PDF and CSV, or the assisted checklist. No supplier site is scraped and no supplier login or card is stored.

## 6. Go live for one site

- [ ] Opening counts (install day flow).
- [ ] One week with the manager checking the weekly summary against the shelves.
- [ ] Rollback: the practice can keep ordering by phone or email at any point; export stock and orders to CSV before and after.

## Do not do

- Do not apply migrations to `drpatel-clinical-portal`.
- Do not send the supplier CEO emails, invitations or any order email without Rohit's say-so.
- Do not turn on photo checks or shelf counting with a paid model without a budget and the DPIA updated.
