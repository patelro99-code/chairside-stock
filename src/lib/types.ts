// Core domain types for Chairside Stock.
// Stock levels are never stored directly: they are derived from an append-only
// ledger of movements, which makes offline edits from several phones merge safely.

export type Role = 'nurse' | 'dentist' | 'associate' | 'manager' | 'finance' | 'owner'

export type LocationKind = 'practice' | 'site' | 'room' | 'cupboard' | 'shelf'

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
}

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
}

export interface StockLevelRule {
  id: string
  locationId: string // usually a cupboard or shelf
  productId: string
  min: number
  max: number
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
  photoId?: string
  userId: string
  at: string
  note?: string
}

// ---------- purchase orders ----------

export type POStatus =
  | 'draft' | 'pending_approval' | 'approved' | 'rejected'
  | 'sending' | 'send_failed' | 'sent' | 'acknowledged' | 'dispatched'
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
  /** Message id from the email provider (mock: "mock-…"). */
  providerRef?: string
  at: string
  by: string
}

export type DiscrepancyKind = 'short' | 'over' | 'damaged' | 'wrong_item' | 'expired' | 'recalled' | 'short_dated'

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
}

export interface AuditEntry {
  id: string
  practiceId: string
  userId: string
  action: string
  entity: string
  entityId: string
  detail?: string
  at: string
  /** Position in this device's chain, and a hash over the previous hash plus this entry. Editing any entry breaks the chain. */
  seq?: number
  prevHash?: string
  hash?: string
}

export interface Appointment {
  id: string
  siteId: string
  date: string // ISO date
  treatment: string // treatment type only, no clinical notes
  clinicianId?: string
}

export interface Photo {
  id: string
  blob: Blob
  takenAt: string
}
