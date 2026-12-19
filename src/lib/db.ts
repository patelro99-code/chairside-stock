// Local-first storage (IndexedDB via Dexie). Every write also goes to an outbox,
// which the sync engine pushes to Supabase when a connection and a project are available.

import Dexie, { type Table } from 'dexie'
import type {
  AdvanceShipNotice, AppNotification, StocktakeSession, Appointment, AuditEntry, Batch, ChairsideRequest, CreditNote, EmailDispatch, GoodsReceipt, ImplantRecord, Invoice, Location,
  Movement, Payment, Photo, PracticeSupplierAccount, PriceProposal, Product, PurchaseOrder, ReturnRequest, StockLevelRule, Supplier, SupplierItem,
  SupplierOrg, SupplierUser, SyncConflict, User, ShipmentEvent,
  GenericItem, AttributeSchema, Manufacturer, DataSource, CatalogueImport, CatalogueEntry, MatchSuggestion, ImageAsset, ImageLicence, ClinicianPreference, ProductAlias, MappingTemplate,
  PracticeSetup, InstallerUser, KitTemplate, AppointmentLog, ShelfCheck, KitSuggestion, InstallGrant, InstallSession, CapturePhoto, Detection, ProductReference, LevelSuggestion, VisionUsage, DemandEstimate,
} from './types'

export interface OutboxEntry {
  seq?: number
  table: string
  op: 'upsert' | 'delete'
  row: Record<string, unknown>
  at: string
  /** Sync confidence: set on the head row when a push of it fails, so a stuck change is visible. */
  attempts?: number
  lastError?: string
  lastTriedAt?: string
  firstFailedAt?: string
}

export interface Meta { key: string; value: unknown }

export class ChairsideDB extends Dexie {
  locations!: Table<Location, string>
  products!: Table<Product, string>
  suppliers!: Table<Supplier, string>
  supplierItems!: Table<SupplierItem, string>
  rules!: Table<StockLevelRule, string>
  batches!: Table<Batch, string>
  movements!: Table<Movement, string>
  pos!: Table<PurchaseOrder, string>
  emails!: Table<EmailDispatch, string>
  receipts!: Table<GoodsReceipt, string>
  invoices!: Table<Invoice, string>
  payments!: Table<Payment, string>
  requests!: Table<ChairsideRequest, string>
  conflicts!: Table<SyncConflict, string>
  implants!: Table<ImplantRecord, string>
  users!: Table<User, string>
  audit!: Table<AuditEntry, string>
  appointments!: Table<Appointment, string>
  photos!: Table<Photo, string>
  returns!: Table<ReturnRequest, string>
  creditNotes!: Table<CreditNote, string>
  supplierOrgs!: Table<SupplierOrg, string>
  supplierAccounts!: Table<PracticeSupplierAccount, string>
  supplierUsers!: Table<SupplierUser, string>
  asns!: Table<AdvanceShipNotice, string>
  priceProposals!: Table<PriceProposal, string>
  notifications!: Table<AppNotification, string>
  stocktakes!: Table<StocktakeSession, string>
  practiceSetup!: Table<PracticeSetup, string>
  installerUsers!: Table<InstallerUser, string>
  installGrants!: Table<InstallGrant, string>
  installSessions!: Table<InstallSession, string>
  capturePhotos!: Table<CapturePhoto, string>
  detections!: Table<Detection, string>
  productReferences!: Table<ProductReference, string>
  levelSuggestions!: Table<LevelSuggestion, string>
  visionUsage!: Table<VisionUsage, string>
  demandEstimates!: Table<DemandEstimate, string>
  kitTemplates!: Table<KitTemplate, string>
  appointmentLogs!: Table<AppointmentLog, string>
  shelfChecks!: Table<ShelfCheck, string>
  kitSuggestions!: Table<KitSuggestion, string>
  genericItems!: Table<GenericItem, string>
  attributeSchemas!: Table<AttributeSchema, string>
  manufacturers!: Table<Manufacturer, string>
  dataSources!: Table<DataSource, string>
  catalogueImports!: Table<CatalogueImport, string>
  catalogueEntries!: Table<CatalogueEntry, string>
  matchSuggestions!: Table<MatchSuggestion, string>
  imageAssets!: Table<ImageAsset, string>
  imageLicences!: Table<ImageLicence, string>
  clinicianPreferences!: Table<ClinicianPreference, string>
  productAliases!: Table<ProductAlias, string>
  mappingTemplates!: Table<MappingTemplate, string>
  shipmentEvents!: Table<ShipmentEvent, string>
  outbox!: Table<OutboxEntry, number>
  meta!: Table<Meta, string>

  constructor(name = 'chairside-stock') {
    super(name)
    this.version(1).stores({
      locations: 'id, parentId, kind, code',
      products: 'id, gtin, category',
      suppliers: 'id',
      supplierItems: 'id, productId, supplierId, sku',
      rules: 'id, locationId, productId',
      batches: 'id, productId, lot, expiry',
      movements: 'id, locationId, productId, batchId, at, groupId',
      orders: 'id, status, createdAt',
      implants: 'id, caseRef, batchId, placedAt',
      users: 'id',
      audit: 'id, at, entity',
      appointments: 'id, date, siteId',
      photos: 'id',
      outbox: '++seq, table',
      meta: 'key',
    })
    // v2: chairside requests, per-supplier POs, email dispatch, goods-in, invoices, payments, sync conflicts.
    this.version(2).stores({
      orders: null,
      pos: 'id, status, supplierId, siteId, createdAt, ref',
      emails: 'id, poId, status, at',
      receipts: 'id, poId, at',
      invoices: 'id, poId, status, dueAt',
      payments: 'id, invoiceId, status, idempotencyKey, at',
      requests: 'id, status, siteId, roomId, requestedBy, requestedAt',
      conflicts: 'id, resolved, at',
      audit: 'id, at, entity, seq',
    })
    // v3: returns to suppliers and their credit notes. Existing stores unchanged.
    this.version(3).stores({
      returns: 'id, poId, status',
      creditNotes: 'id, supplierId, poId, status',
    })
    // v4: the supplier network. Supplier users live in their own table, never in users. Existing stores unchanged.
    this.version(4).stores({
      supplierOrgs: 'id',
      supplierAccounts: 'id, supplierId, supplierOrgId',
      supplierUsers: 'id, supplierOrgId',
      asns: 'id, poId, supplierOrgId, status, sentAt',
      priceProposals: 'id, supplierOrgId, status, effectiveFrom',
      notifications: 'id, audience, at, readAt',
    })
    // v5: timed stock-takes for the pilot panel.
    this.version(5).stores({ stocktakes: 'id, locationId, at' })
    // v6: onboarding and learning stock. Installers have their own table, like supplier users. demandEstimates is a
    // device-only cache (never synced). Existing stores unchanged.
    this.version(6).stores({
      practiceSetup: 'id',
      installerUsers: 'id',
      installGrants: 'id, practiceId, expiresAt',
      installSessions: 'id, siteId, status',
      capturePhotos: 'id, sessionId, locationId, status, takenAt',
      detections: 'id, photoId, sessionId, locationId, status',
      productReferences: 'id, productId, hash',
      levelSuggestions: 'id, siteId, productId, status, origin',
      visionUsage: 'id, month, at',
      demandEstimates: 'key, siteId, productId',
    })
    // v7: the chairside flow. Kits become practice data; appointments gain a status index. Tray photos have no store
    // at all (A10): only the outcome of a tray check is kept, in appointmentLogs. Existing stores unchanged.
    this.version(7).stores({
      appointments: 'id, date, siteId, status',
      kitTemplates: 'id, treatment, discipline',
      appointmentLogs: 'id, appointmentId, at',
      shelfChecks: 'id, locationId, at',
      kitSuggestions: 'id, kitTemplateId, status',
    })
    // v8: the branded catalogue. Products gain indexes (old rows simply lack the fields). catalogueEntries is a
    // reference store for imported rows: written in bulk, never through the outbox (see docs/v6-branded-catalogue.md).
    this.version(8).stores({
      products: 'id, gtin, category, genericId, refNorm, manufacturerId, *gtinList',
      genericItems: 'id, category, name',
      attributeSchemas: 'id',
      manufacturers: 'id, name',
      dataSources: 'id, kind, status',
      catalogueImports: 'id, dataSourceId, supplierId, status, at',
      catalogueEntries: 'id, importId, supplierId, gtin14, refNorm, sku, productId',
      matchSuggestions: 'id, status, kind',
      imageAssets: 'id, productId, origin',
      imageLicences: 'id, status',
      clinicianPreferences: 'id, userId, genericId',
      productAliases: 'id, dropId, keepId',
      mappingTemplates: 'id, supplierId, dataSourceId',
    })
    // v9: the supplier order portal. Shipment tracking events, and ASNs indexed by the client's request id
    // (one dispatch per request, however often it is retried). Existing stores unchanged.
    this.version(9).stores({
      asns: 'id, poId, supplierOrgId, status, sentAt, requestId',
      shipmentEvents: 'id, asnId, poId, supplierOrgId, at, requestId',
    })
  }
}

export let db = new ChairsideDB()

/** Tests use a fresh database per run. */
export function useDatabase(name: string) {
  db = new ChairsideDB(name)
  return db
}

export const uid = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)

export const nowIso = () => new Date().toISOString()
