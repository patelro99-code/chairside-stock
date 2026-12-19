# DPIA delta: supplier accounts and the order portal

> **Draft for Rohit and the practice's data protection lead.** It extends the v1 DPIA and the v4 notes. It is not legal advice, and nothing in it has been reviewed by a lawyer or the ICO.

## What is new

Until now the only people with accounts were practice staff. Supplier staff (order desk, warehouse, billing, admin) will have accounts too. This adds a second group of data subjects and a new direction of data flow: practice to supplier, inside our system.

## Roles under UK GDPR (to confirm)

- For practice data, the practice is the controller and Chairside Stock is its processor, as before.
- For supplier staff accounts (name, work email, role, what they did and when), the likely position is that Chairside Stock is the controller, because we decide why and how those accounts exist. **This needs confirming**, and the privacy notice needs a supplier-staff section.
- Each supplier remains controller of its own records of the orders it fulfils. A short data-sharing clause in the supplier terms should say so. No such terms exist yet.

## Personal data involved

| Data | Whose | Who sees it | Note |
|---|---|---|---|
| Name, work email, role | Supplier staff | Their own org's admin; us | Invitation tokens are stored only as a hash |
| Actions (accepted, dispatched, posted update) with time | Supplier staff | The practice sees the first name on the order timeline; us in the audit log | Supplier user ids are kept out of what other suppliers see |
| Practice name, site, delivery address, account number | The practice (a business) | The linked supplier only | Mostly not personal data; a sole-trader practice's address can be |
| Order contents, dates, urgency | The practice | The linked supplier only | "Urgent: needed for a booked treatment" is shown without any patient detail |
| Prices and totals | The practice and supplier | Supplier roles with price access; practice managers, finance, owners | Commercially confidential rather than personal |

## What suppliers never receive

Patient data of any kind, case references, implant records, stock levels, usage, appointments, staff names or ids on the practice side, approval or rejection reasons, internal notes, any other supplier's prices or orders, or any order for a practice whose portal link is not active. These are enforced in the database functions and tested (`src/test/db/isolation.test.ts`, `supplier-portal.test.ts`), not only hidden on screen.

One thing to watch: free-text fields. A reason typed by a supplier ("practice closed at 5:40pm") or by the practice is shown to the other side. Staff should be told not to put patient details in any note. Supplier notes are capped at 280 characters.

## Risks and what is in place

| Risk | In place | Still to do |
|---|---|---|
| One supplier sees another's orders or prices | No table access for suppliers; every function checks org, active link and role; "Not found" for anything else | Independent penetration test before a second real supplier joins |
| Supplier staff see more than their job needs | Scoped roles; warehouse gets no prices | Review role contents with a real supplier |
| Account takeover of a supplier login | Nothing yet (no real sign-in) | Require multi-factor sign-in for supplier admins and billing; session expiry; sign-in alerts |
| Someone joins a supplier org who should not | Hashed, one-time, email-bound, 7-day invitations; admins cannot add members directly; last admin cannot be removed | Verify each supplier org (Companies House, named contact) before switching a portal on |
| Leaver keeps access | Admin can remove a member | Periodic access review prompt for supplier admins |
| Data left on a shared device | "Sign out and clear this device" | Make it automatic after inactivity once real sign-in exists |
| Practice's commercial terms leak inside the supplier | Price access is per role | Supplier terms should cover confidentiality |
| Model provider sees photos | Photo checks are off | If Claude Fable 5.2 or any model is used: it requires 30-day retention (no zero-retention option), so record that, confirm processing location, and never send patient-area photos without the DPIA updated |

## Retention (proposed, to decide)

- Supplier staff accounts: while the membership is active, then anonymised in the audit log display after 6 years (in line with keeping order and invoice records for tax).
- Invitations: delete 30 days after expiry or acceptance.
- Shipment events and proposals: with the order they belong to.

## Lawful basis (proposed, to confirm)

Legitimate interests for supplier staff account data (running the ordering service they use for work), with a short legitimate-interests assessment. Contract for the practice-supplier order data.

## Before any real supplier account exists

1. Confirm the controller and processor positions above.
2. Add supplier staff to the privacy notice.
3. Write supplier portal terms with the data-sharing and confidentiality clauses.
4. Register with the ICO and pay the data protection fee, if not already done. **I do not know whether this has been done.**
5. Decide retention and record it.
6. Turn on multi-factor sign-in for supplier admins.
