// Core domain types for Chairside Stock.
// Stock levels are never stored directly: they are derived from an append-only
// ledger of movements, which makes offline edits from several phones merge safely.

export type Role = 'nurse' | 'dentist' | 'associate' | 'manager' | 'finance' | 'owner'

export type LocationKind = 'practice' | 'site' | 'room' | 'cupboard' | 'shelf' | 'drawer'

export interface Location {
  id: string
  practiceId: string
  parentId: string | null
  kind: LocationKind
  name: string
  /** Short code printed on the QR label, e.g. "S1-SURG2-C1-SH3". */
  code: string
  /** The site's main stock cupboard/store room: where nurses go when a surgery has run out, and where deliveries land. */
  store?: boolean
  /** v5: a surgery's top-up shelf. Its items have fill-to levels and are checked weekly, never logged per patient. */
  topUp?: boolean
}

export type Category =
  | 'consumable'
  | 'implant'
  | 'component'
  | 'biomaterial'
  | 'emergency_drug'
  | 'emergency_kit'
  | 'medicine'
  | 'instrument'

export interface Product {
  id: string
  practiceId: string
  name: string
  brand?: string
  category: Category
  /** GTIN-14 as read from EAN/GS1 barcodes. */
  gtin?: string
  unit: string // e.g. "box of 100"
  /** Whether batch and expiry must be captured when stock arrives (implants, drugs). */
  trackBatch: boolean
  coshh?: { hazardous: boolean; sdsUrl?: string; notes?: string }
  archived?: boolean
  /** v4: added during an install ("New item"). A manager checks the details and suppliers before ordering it. */
  draft?: boolean
  /** v5: how use is tracked. Absent = derived from category (see usageModeOf in kits.ts). */
  usageMode?: UsageMode
  /** v5: a rendered pack picture under public/demo/packs. Never a supplier's logo. */
  image?: string
  // ---- v6: the branded catalogue. All optional, so every older row stays valid. ----
  /** The clinical need this product is one variant of (GenericItem). */
  genericId?: string
  manufacturerId?: string
  /** e.g. "Venus Diamond", "Vicryl". The brand stays in `brand`. */
  productLine?: string
  /** e.g. "A2", "4-0 · 3/8 reverse cutting · 19mm · 45cm". */
  variantLabel?: string
  /** Attribute values against the generic's schema. Only the schema's clinical fields decide equivalence (C8). */
  attributes?: Record<string, AttrValue>
  /** Manufacturer catalogue number as printed, and normalised (upper case; spaces, dots and hyphens removed). */
  ref?: string
  refNorm?: string
  /** GTINs by packaging level. A distributor's SKU is never a GTIN. */
  gtins?: ProductGtin[]
  /** Every GTIN-14 of this product at any level (derived from gtin and gtins), for the multi-entry index. */
  gtinList?: string[]
  /** v6: the picture chosen for this product (ImageAsset), when there is one. */
  imageId?: string
  /** Where each field came from: field name -> DataSource id. */
  provenance?: Record<string, string>
  /** Invented demo data. */
  demo?: boolean
  /** v6: this product was merged into another (ProductAlias keeps the old id readable). */
  mergedInto?: string
}

export type AttrValue = string | number | boolean
export type GtinLevel = 'each' | 'inner' | 'pack' | 'case'
export interface ProductGtin { gtin14: string; level: GtinLevel; unitsPerLevel: number }

/**
 * v5: the three kinds of stock, tracked the cheapest accurate way, plus instruments.
 * top_up = topped up on a shelf, use found at the weekly shelf check; kit = deducted when an appointment is done;
 * traceable = scanned one by one so the lot reaches the patient record; instrument = checked for readiness, never deducted.
 */
export type UsageMode = 'top_up' | 'kit' | 'traceable' | 'instrument'

export type Discipline = 'restorative' | 'endodontic' | 'prosthodontic' | 'periodontal' | 'oral_surgery'

export interface Supplier {
  id: string
  name: string
  /** Integration tier from the Phase 0 brief. */
  tier: 'A' | 'B' | 'C'
  website: string
  orderEmail?: string
  /**
   * URL template for a product search on the supplier's own site, with {q} for the SKU.
   * Only set where checked by hand; otherwise links fall back to the stored product URL or homepage.
   */
  searchUrlTemplate?: string
  /** Whether the supplier publicly supports a pre-filled basket URL. None verified yet. */
  basketUrlTemplate?: string
  notes?: string
  /** Delivery charge per order in pence ex VAT, waived at or above freeDeliveryOverPence. */
  deliveryPence?: number
  freeDeliveryOverPence?: number
  /** Minimum order value ex VAT; below it the supplier refuses or surcharges. */
  minOrderPence?: number
  /** Typical working days from order to delivery. */
  leadTimeDays?: number
  /** On the practice's buying contract. Off-contract orders always need manager sign-off. */
  onContract?: boolean
  /** The supplier organisation behind this directory entry (portal identity). Commercial terms stay on this row. */
  supplierOrgId?: string
}

export interface SupplierItem {
  id: string
  productId: string
  supplierId: string
  sku: string
  /** Price in pence, ex VAT, per supplier pack. Entered or imported by the practice. */
  pricePence: number
  packQty: number // how many product units in one supplier pack
  productUrl?: string
  priceUpdatedAt: string
  /** Stock at the supplier as last known. false = out of stock / back order. */
  inStock?: boolean
  /** Overrides the supplier's lead time for this line (e.g. made-to-order implants). */
  leadTimeDays?: number
  /** VAT rate as a fraction; most dental consumables are standard-rated (0.2). */
  vatRate?: number
  /** When a portal supplier last confirmed inStock / leadTimeDays. Older than 48 hours = "stock not confirmed". */
  stockUpdatedAt?: string
  // ---- v6 (all optional) ----
  /** GTIN-14 of the pack this supplier sells, when the supplier gave it. */
  gtin14?: string
  manufacturerRef?: string
  packDescription?: string
  /** Units of the product in this supplier pack. Falls back to packQty. */
  unitsPerPack?: number
  /** C3: where the price came from. Absent on older rows (treated as 'manual'). */
  priceSource?: PriceSource
  /** The import, price list or person behind the price. */
  priceSourceId?: string
  listPricePence?: number
  validFrom?: string
  validTo?: string
  demo?: boolean
  /** v6: the last price the practice actually paid, from its own invoices. */
  lastPaidPence?: number
  lastPaidAt?: string
}

/** C3: every price says where it came from. */
export type PriceSource = 'supplier_file' | 'portal' | 'invoice' | 'manual' | 'demo'

/** Who set a stock level. Absent on rules written before v4: they count as 'practice'. */
export type LevelSource = 'installer' | 'practice' | 'suggested' | 'default'

export interface StockLevelRule {
  id: string
  locationId: string // usually a cupboard or shelf
  productId: string
  min: number
  max: number
  /** v4: who set it. 'suggested' = a person accepted the app's suggestion (or the practice's auto-small policy applied it). */
  source?: LevelSource
  setBy?: string
  setAt?: string
}

export interface Batch {
  id: string
  productId: string
  lot: string
  expiry?: string // ISO date
  serial?: string
  udi?: string
  quarantined: boolean
  quarantineReason?: string
  /** Manufacturer or MHRA field safety notice. Recalled batches can never be used. */
  recalled?: boolean
  recallRef?: string
}

export type MovementSource = 'scan' | 'kit' | 'end_check' | 'shelf_check' | 'tray_confirmed' | 'restock'

export type MovementType = 'count' | 'receive' | 'use' | 'transfer_out' | 'transfer_in' | 'adjust' | 'waste' | 'return_out'

export interface Movement {
  id: string
  practiceId: string
  locationId: string
  productId: string
  batchId?: string
  type: MovementType
  /** For 'count' this is the absolute counted quantity; for others a signed delta. */
  qty: number
  /** Links the two halves of a transfer, or the lines of one stock-take. */
  groupId?: string
  /** v5: where the movement came from. Absent on older movements. */
  source?: MovementSource
  /** v5: the appointment a kit deduction, end-check correction or scan belongs to. */
  appointmentId?: string
  photoId?: string
  userId: string
  at: string
  note?: string
}

// ---------- purchase orders ----------

export type POStatus =
  | 'draft' | 'pending_approval' | 'approved' | 'rejected'
  | 'sending' | 'send_failed' | 'sent' | 'acknowledged' | 'changes_proposed' | 'dispatched'
  | 'part_received' | 'received' | 'closed' | 'cancelled'

export interface OrderLine {
  productId: string
  supplierItemId: string
  supplierId: string
  packs: number
  /** Price per supplier pack, pence ex VAT, frozen when the PO is approved. */
  unitPricePence: number
  vatRate?: number
  /** Product units received so far against this line (packs x packQty when complete). */
  receivedUnits?: number
  /** The supplier back-ordered this line; expected by this date. */
  backorderedUntil?: string
  /** v4: why the app suggested this line, in plain words, e.g. "Runs out in about 5 days; delivery takes 2". */
  reason?: string
}

/** One PO per supplier per site. */
export interface PurchaseOrder {
  id: string
  /** Human reference printed on the PO, e.g. RDG-N-0007. */
  ref: string
  practiceId: string
  siteId: string
  supplierId: string
  status: POStatus
  lines: OrderLine[]
  subtotalPence: number
  deliveryPence: number
  vatPence: number
  totalPence: number
  /** Why approval is or isn't needed, shown on the PO. */
  approvalRoute: 'auto' | 'manager' | 'owner'
  approvalReasons: string[]
  createdBy: string
  createdAt: string
  /** 'auto' when the system raised it from a reorder trigger. */
  source: 'auto_reorder' | 'manual'
  approvedBy?: string
  approvedAt?: string
  rejectedReason?: string
  sentAt?: string
  acknowledgedAt?: string
  dispatchedAt?: string
  receivedAt?: string
  closedAt?: string
  expectedBy?: string
  /** Needed for a booked appointment: chase it, and the supplier sees it flagged. */
  urgent?: boolean
  /** ISO date the stock is needed by (the appointment date). */
  neededBy?: string
  history: { at: string; userId: string; from: POStatus | null; to: POStatus; note?: string }[]
  /** The supplier org that receives this order through the portal, when the account's portal is active. */
  supplierOrgId?: string
  /** Changes the supplier proposed (swap, back-order, quantity, price, cancel line). Older orders have none. */
  amendments?: POAmendment[]
  /** Optimistic-concurrency version, bumped on every write. */
  version: number
}

export interface EmailDispatch {
  id: string
  poId: string
  to: string
  subject: string
  body: string
  attachmentName: string
  status: 'queued' | 'sent' | 'failed'
  attempts: number
  error?: string
  /** 'portal' when the order went to the supplier's portal instead of an email. Absent = email. */
  channel?: 'email' | 'portal'
  /** Message id from the email provider (mock: "mock-…"). */
  providerRef?: string
  at: string
  by: string
}

export type DiscrepancyKind = 'short' | 'over' | 'damaged' | 'wrong_item' | 'expired' | 'recalled' | 'short_dated' | 'asn_mismatch'

export interface ReceiptLine {
  productId: string
  units: number
  batchId?: string
  lot?: string
  expiry?: string
  /** Units accepted into stock (units minus rejected). */
  accepted: number
  discrepancy?: DiscrepancyKind
  note?: string
}

export interface GoodsReceipt {
  id: string
  poId: string
  siteId: string
  locationId: string
  lines: ReceiptLine[]
  receivedBy: string
  at: string
}

export type InvoiceStatus = 'received' | 'matched' | 'mismatch' | 'approved' | 'paying' | 'paid' | 'payment_failed' | 'disputed'

export interface Invoice {
  id: string
  poId: string
  supplierId: string
  number: string
  netPence: number
  vatPence: number
  totalPence: number
  issuedAt: string
  dueAt: string
  status: InvoiceStatus
  matchNotes: string[]
  /** Line detail when the supplier sent it (portal invoices). Matched line by line. */
  lines?: InvoiceLine[]
  /** Settled outside the payment adapter: the supplier collects by Direct Debit, or it goes on the monthly account. */
  settledOffline?: { method: 'direct_debit' | 'on_account'; ref?: string; at: string; by: string }
  approvedBy?: string
  approvedAt?: string
  createdBy: string
  createdAt: string
  version: number
}

// ---------- returns and credit notes ----------

export type ReturnReason = 'damaged' | 'wrong_item' | 'short_dated' | 'expired' | 'recalled' | 'over'
export type ReturnStatus = 'requested' | 'authorised' | 'collected' | 'credited' | 'rejected'

export interface ReturnLine {
  productId: string
  batchId?: string
  units: number
  reason: ReturnReason
  photoId?: string
  /** Shelf the units are taken from when they were booked into stock. Absent when they were refused at the door. */
  fromLocationId?: string
}

export interface ReturnRequest {
  id: string
  poId: string
  supplierId: string
  lines: ReturnLine[]
  status: ReturnStatus
  /** The supplier's returns authorisation number. */
  rmaRef?: string
  rejectedReason?: string
  requestedBy: string
  requestedAt: string
  authorisedAt?: string
  collectedAt?: string
  collectedBy?: string
  history: { at: string; userId: string; from: ReturnStatus | null; to: ReturnStatus; note?: string }[]
  version: number
}

export type CreditNoteStatus = 'received' | 'applied' | 'void'

export interface CreditNote {
  id: string
  supplierId: string
  poId: string
  returnId?: string
  number: string
  netPence: number
  vatPence: number
  totalPence: number
  status: CreditNoteStatus
  /** Who entered it: a practice user id, or a supplier user id when the supplier sent it through the portal. */
  createdBy: string
  createdAt: string
  version: number
}

export interface InvoiceLine { supplierItemId?: string; sku: string; packs: number; unitPricePence: number }

export interface Payment {
  id: string
  invoiceId: string
  amountPence: number
  method: 'card' | 'bank_transfer'
  status: 'initiated' | 'succeeded' | 'failed'
  providerRef?: string
  error?: string
  /** Prevents a double-tap or a retried request charging twice. */
  idempotencyKey: string
  by: string
  at: string
}

// ---------- chairside requests ----------

export type RequestStatus =
  | 'requested' | 'checking_room' | 'fulfilled_from_room' | 'to_cupboard' | 'fulfilled_from_cupboard'
  | 'out_of_stock' | 'cancelled'

export interface ChairsideRequest {
  id: string
  siteId: string
  roomId: string
  productId: string
  /** v6: the clinical need behind the request, and what the dentist allows instead of productId. Absent = exact. */
  genericId?: string
  substitution?: Substitution
  listedProductIds?: string[]
  /** v6: the product the nurse actually gave, when it was an allowed equivalent. */
  fulfilledProductId?: string
  qty: number
  urgent: boolean
  status: RequestStatus
  requestedBy: string
  requestedAt: string
  /** Nurse who took the request on. */
  assignedTo?: string
  roomCheckedAt?: string
  fulfilledBy?: string
  fulfilledAt?: string
  fromLocationId?: string
  batchId?: string
  note?: string
  version: number
}

/** A clash found when offline changes from two devices met, kept for a person to resolve. */
export interface SyncConflict {
  id: string
  entity: string
  entityId: string
  summary: string
  local: unknown
  remote: unknown
  at: string
  resolved?: boolean
}

export interface ImplantRecord {
  id: string
  practiceId: string
  siteId: string
  /** Pseudonymised reference only. Never a patient name or NHS number. */
  caseRef: string
  productId: string
  batchId: string
  tooth?: string
  clinicianId: string
  placedAt: string
}

export interface User {
  id: string
  name: string
  role: Role
  siteIds: string[]
  /** Short PIN-free badge initials for fast attribution on shared phones. */
  initials?: string
  /** Dentist's usual room, used as the default for chairside requests. */
  homeRoomId?: string
}

export interface Settings {
  /** POs at or under this total (inc VAT) from on-contract suppliers are approved automatically. */
  autoApproveUnderPence: number
  /** POs over this need the owner, not just the practice manager. */
  ownerApprovalOverPence: number
  /** Default reorder point and top-up level when an item has no rule. */
  defaultMin: number
  defaultMax: number
  /** Invoice may differ from PO and receipt by this much before it is flagged. */
  matchTolerancePence: number
  /** Payments above this need the owner. */
  ownerPaymentOverPence: number
  /** Demo switch: make the next mock email or payment fail, to show recovery. */
  simulateEmailFailure?: boolean
  simulatePaymentFailure?: boolean
  /** v4: what happens to the app's level suggestions. 'ask' = a person decides each one. */
  levelPolicy: LevelPolicy
  /** With levelPolicy 'auto_small', changes up to this percentage apply themselves (never for clinical categories). */
  autoSmallPct: number
  /** Chance of not running out between deliveries, per category (0.95 = 95%). Missing categories use the defaults. */
  serviceLevel: Partial<Record<Category, number>>
  /** How often stock is checked and ordered, in days. */
  reviewPeriodDays: number
  /** AI photo checks allowed per calendar month (photos). 0 = none. */
  visionMonthlyCap: number
  /** v4: send photos for a cloud check when local references don't know the item. Still needs a provider switched on server-side (A7). */
  cloudPhotoChecks: boolean
  /** v4 spike: the on-device recogniser. Off: it did not pass its accuracy gate (see docs/v4-onboarding-ai.md). */
  onDeviceRecogniser: boolean
  /** v5: the weekly shelf check day, 0 = Sunday … 1 = Monday (default). */
  shelfCheckDay?: number
  /** v5: "Check the tray with a photo". Off by default until the tray check passes its gate. */
  trayCheck?: boolean
}

export type LevelPolicy = 'ask' | 'auto_small' | 'off'

export interface AuditEntry {
  id: string
  practiceId: string
  userId: string
  action: string
  entity: string
  entityId: string
  detail?: string
  at: string
  /** 'supplier' when a supplier portal user did it, 'installer' for Chairside Stock install staff. Absent for practice staff, so older chains still verify. */
  actorKind?: 'practice' | 'supplier' | 'installer'
  /** Position in this device's chain, and a hash over the previous hash plus this entry. Editing any entry breaks the chain. */
  seq?: number
  prevHash?: string
  hash?: string
}

export type AppointmentStatus = 'booked' | 'in_chair' | 'done' | 'cancelled' | 'no_show'

export interface Appointment {
  id: string
  siteId: string
  date: string // ISO date
  treatment: string // treatment type only, no clinical notes
  clinicianId?: string
  /** v5: the surgery (room) it is booked in. Kit comes from here first. */
  roomId?: string
  /** v5: 24-hour start time, e.g. "09:30". */
  time?: string
  /** v5: absent on older appointments, which count as 'booked'. */
  status?: AppointmentStatus
  doneAt?: string
  doneBy?: string
  discipline?: Discipline
  /** Optimistic-concurrency version (v5). */
  version?: number
}

// ---------- v5: the chairside flow ----------

export type KitLineMode = 'deduct' | 'scan' | 'check'

/** v6, C8: how far a kit line, request or preference may stray from the named product. */
export type Substitution = 'exact' | 'listed' | 'any_equivalent'

export interface KitTemplateLine {
  /** Text matched against product names, as in v3 kits: any product whose name contains it satisfies the line. */
  match: string
  /** v6: the clinical need (a GenericItem). */
  genericId?: string
  /** v6: the exact product the line names. */
  productId?: string
  /** v6: how the line may be satisfied. Absent = v5 behaviour (name match). */
  substitution?: Substitution
  /** v6: with 'listed', the products that may be used. */
  listedProductIds?: string[]
  perCase: number
  /** deduct = kit item, taken off stock when the appointment is done; scan = traceable, scanned per item; check = instrument, readiness only. */
  mode: KitLineMode
  /** Plain words for the end check, e.g. "Scan the implant". */
  label?: string
  /** Only products in this category satisfy the line (e.g. 'implant' for "Scan the implant"). */
  category?: Category
}

/** The kit for one treatment type. Practice data: editable by managers and dentists. */
export interface KitTemplate {
  id: string
  practiceId: string
  treatment: string
  discipline: Discipline
  lines: KitTemplateLine[]
  /** Set when a person edited the kit. Such a kit stays as they left it until they accept a suggested change (A11). */
  editedBy?: string
  editedAt?: string
  version: number
}

/** What happened at one appointment's end check or tray check: effort and outcome only, never a photo (A10). */
export interface AppointmentLog {
  id: string
  appointmentId: string
  siteId: string
  treatment: string
  discipline?: Discipline
  kind: 'end_check' | 'tray_check'
  at: string
  by: string
  /** end check: seconds and taps from Done to the end of the end check. */
  seconds?: number
  taps?: number
  /** end check: 'no_changes' when the kit was right. */
  outcome?: 'no_changes' | 'changes' | 'agreed' | 'disagreed' | 'nothing' | 'retake' | 'off'
  /** end check: per kit line, units used beyond the kit (+) or not used (-). Only differences. */
  deltas?: { match: string; productId: string; delta: number }[]
  /** traceable lines: scanned (implant record id) or not used today. */
  traceable?: { match: string; outcome: 'scanned' | 'not_used'; implantId?: string }[]
  /** tray check: what the app suggested, how sure, and what the person chose. */
  suggestedTreatment?: string | null
  confidence?: number
  chosenTreatment?: string
  /** tray check: traceable products the photo saw on the tray, to remind the end check to scan them (A9). */
  seen?: string[]
  /** Set when a manager undid Done: the log stays as history but no longer counts. */
  undoneAt?: string
}

/** One weekly check of a surgery's top-up shelf. */
export interface ShelfCheck {
  id: string
  locationId: string
  siteId: string
  at: string
  by: string
  method: 'photo' | 'count'
  lines: number
  /** Lines the nurse changed from what was shown. */
  changed: number
  seconds?: number
  groupId: string
}

export type KitSuggestionStatus = 'open' | 'accepted' | 'changed' | 'dismissed'

/** A suggested kit change (per-case use) or a neutral to-do when weekly counts keep drifting from the kit. */
export interface KitSuggestion {
  id: string
  kitTemplateId: string
  treatment: string
  kind: 'per_case' | 'drift' | 'review'
  match: string
  productId?: string
  current: number
  suggested?: number
  cases?: number
  reason: string
  status: KitSuggestionStatus
  siteId?: string
  createdAt: string
  decidedBy?: string
  decidedAt?: string
}

export interface Photo {
  id: string
  blob: Blob
  /** v4 capture photos also keep the prepared JPEG bytes, so a check can be retried offline-first without re-reading the Blob. */
  bytes?: ArrayBuffer
  takenAt: string
}

// ---------- supplier network (v3) ----------

/** Supplier portal roles. Deliberately not part of Role: suppliers are not practice staff. */
export type SupplierRole = 'supplier_rep' | 'supplier_admin' | 'order_desk' | 'dispatch' | 'billing'

export interface SupplierUser {
  id: string
  name: string
  role: SupplierRole
  supplierOrgId: string
}

export interface SupplierOrg {
  id: string
  name: string
  /** Checked by us against Companies House and a named contact. No org is verified in the demo. */
  verified: boolean
  contactEmail?: string
  supportPhone?: string
  defaultLeadTimeDays?: number
  /** Fictional demo supplier. */
  demo?: boolean
}

export type PortalState = 'off' | 'invited' | 'active'

/** The practice's trading account with a supplier: the link between a directory Supplier row and a portal org. */
export interface PracticeSupplierAccount {
  id: string
  practiceId: string
  supplierId: string
  supplierOrgId: string
  accountNumber?: string
  creditTermsDays?: number
  portal: PortalState
  /** Categories the supplier may never swap without the practice changing this. Default: implant, component, biomaterial. */
  noSubstituteCategories: Category[]
}

export type AmendmentKind = 'substitute' | 'backorder' | 'quantity' | 'price' | 'cancel_line'
export type SignOffRole = 'clinician' | 'manager' | 'owner'

export interface POAmendment {
  id: string
  kind: AmendmentKind
  lineIndex: number
  proposed: { supplierItemId?: string; sku?: string; name?: string; packs?: number; unitPricePence?: number; eta?: string }
  /** The line as it was when the change was proposed (the line itself changes once the change is accepted). */
  was?: { supplierItemId: string; packs: number; unitPricePence: number }
  reason: string
  /** Supplier user id. */
  by: string
  at: string
  status: 'pending' | 'accepted' | 'rejected'
  needs: SignOffRole[]
  signOffs: { role: SignOffRole; userId: string; at: string }[]
  decidedAt?: string
}

export interface ASNLine {
  productId: string
  supplierItemId: string
  sku: string
  units: number
  lot?: string
  expiry?: string
  serial?: string
  gtin?: string
}

/** Advance ship notice: one shipment against an order. An order may have several (split shipments). */
export interface AdvanceShipNotice {
  id: string
  poId: string
  supplierOrgId: string
  carrier?: string
  trackingRef?: string
  /** https only. */
  trackingUrl?: string
  expectedDate: string
  lines: ASNLine[]
  overShipReason?: string
  status: 'in_transit' | 'received'
  sentAt: string
  sentBy: string
  /** v8: the client's request id for this dispatch, so a double tap or a retried request makes one shipment, not two. */
  requestId?: string
}

/** v8: what happened to a shipment after it left, like a delivery app's tracker. Appended, never edited. */
export type ShipmentEventKind = 'dispatched' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'delayed' | 'failed_attempt'

export interface ShipmentEvent {
  id: string
  asnId: string
  poId: string
  supplierOrgId: string
  kind: ShipmentEventKind
  at: string
  /** A new expected date (delayed, failed attempt, or a firmer ETA). */
  eta?: string
  /** Shown to the practice. Required when delayed or a delivery failed. */
  note?: string
  by: string
  /** Client request id: the same id twice records one event. */
  requestId: string
}

export interface PriceProposalRow {
  supplierItemId?: string; sku: string; name?: string; packQty?: number; pricePence: number
  /** v6: the richer columns a portal list may carry. */
  ref?: string; gtin14?: string; unitsPerPack?: number; packDescription?: string; listPricePence?: number
}

export interface PriceProposal {
  id: string
  supplierOrgId: string
  supplierId: string
  rows: PriceProposalRow[]
  effectiveFrom: string
  status: 'pending' | 'accepted' | 'rejected'
  submittedBy: string
  submittedAt: string
  decidedBy?: string
  decidedAt?: string
}

/**
 * One event, for one audience: 'org:<supplierOrgId>' (a supplier), or 'role:manager', 'role:clinician', 'role:nurse',
 * 'role:finance' (practice staff). action = it needs someone to do something.
 */
/** One shelf or cupboard count, timed: the pilot measures how long counting takes. */
export interface StocktakeSession {
  id: string
  locationId: string
  /** The count movements' groupId. */
  groupId: string
  lines: number
  seconds: number
  userId: string
  at: string
}

export interface AppNotification {
  id: string
  audience: string
  kind: 'recount' | 'kit_drift' | 'unusual_drop' | 'shipment_update' | 'level_suggestion' | 'new_order' | 'order_accepted' | 'change_waiting' | 'change_decided' | 'dispatched' | 'delivered' | 'invoice_in' | 'credit_in' | 'return_requested' | 'return_decided' | 'price_list' | 'shortfall'
  text: string
  poId?: string
  at: string
  readAt?: string
  action?: boolean
}

// ---------- v4: onboarding, learning stock and photos ----------

export type SetupMode = 'install_assisted' | 'install_self' | 'as_you_go'
export type LevelsAtStart = 'installers' | 'practice' | 'learn'

/** How the practice chose to start. One row per practice (id 'setup'). Both answers can be changed later. */
export interface PracticeSetup {
  id: string
  practiceId: string
  mode: SetupMode
  levelsAtStart: LevelsAtStart
  status: 'not_started' | 'in_progress' | 'live'
  startedAt?: string
  liveAt?: string
  updatedBy?: string
}

/** Chairside Stock's own install staff. Not practice staff and not supplier users: they reach a practice only through an InstallGrant. */
export interface InstallerUser { id: string; name: string }

export type InstallScope = 'locations' | 'capture' | 'opening_counts' | 'levels'

export interface InstallGrant {
  id: string
  practiceId: string
  siteIds: string[]
  installerIds: string[]
  grantedBy: string
  startsAt: string
  expiresAt: string
  /** What the installers may do. The command names one scope; a grant here carries a list so one grant can cover an install day. */
  scopes: InstallScope[]
  revokedAt?: string
  revokedBy?: string
}

export type InstallStatus = 'planned' | 'capturing' | 'reviewing' | 'complete'

export interface InstallChecklist { access: boolean; dpa: boolean; paperwork: boolean; labels: boolean; wifi: boolean }

export interface InstallSession {
  id: string
  practiceId: string
  siteId: string
  mode: 'assisted' | 'self'
  status: InstallStatus
  /** room id -> person id (installer or practice user). */
  assignments: Record<string, string>
  /** Soft locks: location id -> who is capturing it now. A lock older than LOCK_MINUTES lapses. */
  locks: Record<string, { by: string; at: string }>
  checklist: InstallChecklist
  /** Unassigned label codes printed for this install (CSLOC:<code>). */
  labels: string[]
  grantId?: string
  createdBy: string
  createdAt: string
  startedAt?: string
  completedAt?: string
  version: number
}

export type PhotoQuality = 'ok' | 'blurry' | 'dark' | 'partial'

/** A shelf, drawer or cupboard photo taken during an install or a stock-take. The image itself is in photos (device only until uploaded). */
export interface CapturePhoto {
  id: string
  practiceId: string
  siteId: string
  locationId: string
  sessionId?: string
  blobId: string
  kind: 'overview' | 'shelf'
  width?: number
  height?: number
  bytes?: number
  quality: PhotoQuality
  personalDataSuspected?: boolean
  status: 'queued' | 'uploaded' | 'analysed' | 'excluded'
  /** Storage path once uploaded: <practiceId>/<sessionId>/<id>.jpg */
  storagePath?: string
  takenBy: string
  takenAt: string
  /** Shelf photos are deleted after 90 days (DPIA). */
  deleteAfter: string
}

export interface VisionBox { x: number; y: number; w: number; h: number }

/** One thing the photo check thinks it saw. Draft until a person confirms it. */
export interface Detection {
  id: string
  photoId: string
  sessionId?: string
  locationId: string
  productId: string | null
  suggestedName: string
  brand?: string
  ref?: string
  packsVisible: number
  unitsEstimate: number
  unitsAreEstimate: boolean
  confidence: number
  box?: VisionBox
  lot?: string
  expiry?: string
  status: 'draft' | 'confirmed' | 'rejected'
  confirmedProductId?: string
  confirmedQty?: number
  confirmedBy?: string
  confirmedAt?: string
}

/** A product-only crop the practice confirmed, used to recognise the same product next time. */
export interface ProductReference {
  id: string
  practiceId: string
  productId: string
  blobId?: string
  /** Small image fingerprint (unit vector) for nearest-neighbour matching on the device. */
  embedding: number[]
  hash: string
  sourcePhotoId?: string
  createdBy: string
  createdAt: string
}

export type SuggestionStatus = 'open' | 'accepted' | 'changed' | 'dismissed' | 'auto_applied' | 'undone' | 'skipped' | 'set'

/** A suggested change to a product's levels at a site, or the record that the as-you-go question was answered. */
export interface LevelSuggestion {
  id: string
  practiceId: string
  siteId: string
  productId: string
  /** 'forecast' = the app learned it; 'prompt' = the first-scan question (status 'set' or 'skipped'). */
  origin: 'forecast' | 'prompt'
  currentMin?: number
  currentMax?: number
  min: number
  max: number
  /** Plain reason, e.g. "You use about 1 a week and delivery takes 3 days." */
  reason: string
  status: SuggestionStatus
  createdAt: string
  decidedBy?: string
  decidedAt?: string
  /** The rule the decision wrote, and what it was before, so Undo can put it back. */
  ruleId?: string
  previous?: { min: number; max: number; source?: LevelSource } | null
}

export interface VisionUsage {
  id: string
  practiceId: string
  /** YYYY-MM */
  month: string
  photos: number
  costUnits: number
  provider: string
  outcome: 'ok' | 'invalid' | 'error' | 'refused_cap' | 'off'
  at: string
  by: string
}

/** Device-only cache of the latest forecast per product and site. Never synced: it is derived from the ledger. */
export interface DemandEstimate {
  key: string
  siteId: string
  productId: string
  perDay: number
  sdPerDay: number
  method: 'ewma' | 'croston' | 'prior'
  days: number
  observations: number
  computedAt: string
}

// ---------- v6: the branded catalogue ----------

export type AttrType = 'text' | 'number' | 'enum' | 'bool'
export interface AttributeField { key: string; label: string; type: AttrType; unit?: string; options?: string[]; clinical: boolean }
export interface AttributeSchema { id: string; name: string; fields: AttributeField[] }

/** The clinical need: "Universal composite, A2, compule". Its products are the branded variants that meet it. */
export interface GenericItem {
  id: string
  practiceId: string
  name: string
  category: Category
  discipline?: Discipline
  attributeSchemaId: string
  /** The clinically fixed values, e.g. { shade: 'A2', delivery: 'compule' }. */
  attributes: Record<string, AttrValue>
  defaultSubstitution: Substitution
  /** The unit prices are compared in, e.g. "compule", "suture", "cartridge". */
  clinicalUnit?: string
  /** Groups sibling generics for the picker, e.g. "Universal composite (compule)": shade chips move between them. */
  family?: string
  demo?: boolean
}

export interface Manufacturer { id: string; name: string; country?: string; gs1CompanyPrefix?: string; website?: string; notes?: string; demo?: boolean }

export type DataSourceKind = 'supplier_file' | 'portal' | 'manufacturer_file' | 'public_udi' | 'invoice' | 'manual' | 'demo' | 'licensed_feed'
/** C2: a source starts waiting. Only an owner (or a manager, for supplier files the practice holds) approves it. */
export type DataSourceStatus = 'waiting_for_rohit' | 'waiting_approval' | 'approved' | 'withdrawn' | 'expired'

export interface DataSource {
  id: string
  practiceId: string
  kind: DataSourceKind
  name: string
  /** Who owns the data (a supplier, a manufacturer, a public body). */
  owner: string
  supplierId?: string
  /** How permission was given, e.g. "Email from account manager, 3 Jan 2027". */
  permission: string
  permittedUses: string[]
  attribution?: string
  expiresAt?: string
  /** Image licence carried by this source (C5), if any. */
  imageLicenceId?: string
  /** Days before a price from this source is called stale. Default 90 for files, 30 for the portal. */
  priceFreshDays?: number
  /** Real third-party data: nothing in this build approves it. */
  real?: boolean
  status: DataSourceStatus
  approvedBy?: string
  approvedAt?: string
  notes?: string
  createdBy: string
  createdAt: string
  demo?: boolean
}

export type ImportStatus = 'uploaded' | 'parsed' | 'matched' | 'reviewed' | 'applied' | 'discarded'

export interface MatchReport { exact: number; byGtin: number; byRef: number; packOf: number; skuHistory: number; suggested: number; new: number; conflicts: number; errors: number }

export interface CatalogueImport {
  id: string
  practiceId: string
  dataSourceId: string
  supplierId?: string
  fileName: string
  format: 'supplier_file' | 'portal' | 'invoice' | 'gudid'
  status: ImportStatus
  rows: number
  errors: string[]
  mappingId?: string
  report?: MatchReport
  /** Rows a person chose to stock (entry ids). */
  chosen?: string[]
  at: string
  by: string
  history: { at: string; userId: string; from: ImportStatus | null; to: ImportStatus }[]
  seconds?: number
  version: number
}

export type MatchKind = 'exact' | 'pack_of' | 'sku_history' | 'suggested' | 'new' | 'conflict'

/** One staged row of an import. A reference store: a row becomes a stocked product only when someone stocks, requests or kits it. */
export interface CatalogueEntry {
  id: string
  importId: string
  supplierId?: string
  dataSourceId: string
  rowNo: number
  sku?: string
  description: string
  manufacturer?: string
  brand?: string
  ref?: string
  refNorm?: string
  gtin14?: string
  gtinLevel?: GtinLevel
  packDescription?: string
  unitsPerPack?: number
  unit?: string
  pricePence?: number
  listPricePence?: number
  vatRate?: number
  imageUrl?: string
  categoryHint?: string
  attributes?: Record<string, AttrValue>
  match?: MatchKind
  /** 'gtin' | 'ref' when exact. */
  matchedBy?: 'gtin' | 'ref'
  productId?: string
  score?: number
  reasons?: string[]
  /** GUDID rows: every field is a US record, to be confirmed for UK packs. */
  usRecord?: boolean
  error?: string
}

export type SuggestionKind = 'fuzzy' | 'conflict_gtin' | 'conflict_ref' | 'conflict_pack' | 'conflict_price' | 'merge'
export interface MatchSuggestion {
  id: string
  kind: SuggestionKind
  status: 'open' | 'accepted' | 'rejected' | 'undone'
  importId?: string
  entryId?: string
  productId?: string
  otherProductId?: string
  score?: number
  reasons: string[]
  text: string
  createdAt: string
  decidedBy?: string
  decidedAt?: string
}

export interface ProductAlias { id: string; dropId: string; keepId: string; mergeId: string; at: string; by: string; undoneAt?: string; undoneBy?: string; moved: Record<string, string[]> }

export type ImageOrigin = 'practice_photo' | 'licensed' | 'generated' | 'monogram'
export interface ImageAsset {
  id: string
  productId: string
  origin: ImageOrigin
  licenceId?: string
  attribution?: string
  hash: string
  width: number
  height: number
  /** A blob in photos (device), or a path (generated SVG, storage path). */
  blobId?: string
  path?: string
  /** small 128px copy */
  thumbBlobId?: string
  addedBy: string
  addedAt: string
  hiddenAt?: string
  hiddenReason?: string
}

export interface ImageLicence {
  id: string
  grantor: string
  scope: { practiceOnly: boolean; brands?: string[]; productIds?: string[] }
  evidence: { note: string; fileBlobId?: string }
  attributionText: string
  expiresAt?: string
  /** v6: 'offered' = a supplier offered it through the portal; it becomes active when an owner approves its source. */
  status: 'active' | 'withdrawn' | 'expired' | 'waiting_for_rohit' | 'offered'
  addedBy: string
  addedAt: string
}

/** "Dr Shah: Venus Diamond A2, any equivalent if out". */
export interface ClinicianPreference { id: string; userId: string; genericId: string; productId: string; substitution: Substitution; listedProductIds?: string[]; updatedAt: string }

/** A saved column mapping for one supplier and source: the next file maps itself. */
export interface MappingTemplate { id: string; supplierId?: string; dataSourceId: string; headers: string[]; mapping: Record<string, number>; delimiter: string; pricesInPence?: boolean; savedBy: string; savedAt: string }
