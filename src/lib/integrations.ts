// Outbound integrations behind small interfaces, so real providers can be plugged in later
// without touching the workflow code.
//
// Real-world boundary (not built, by design):
//  - Email: a server function (Vercel or Supabase Edge) holding the provider key (e.g. Postmark, SES),
//    sending from a verified practice domain. The browser never holds the key.
//  - Payments: a regulated provider (e.g. Stripe for card, or an Open Banking / Bacs provider for
//    supplier bank transfers), called from a server function with an idempotency key; the app stores
//    only the provider's reference and status, never card or bank details.
// In this build both are mocks: nothing leaves the device.

export interface EmailMessage {
  to: string
  subject: string
  body: string
  attachment?: { name: string; bytes: Uint8Array; type: string }
}

export interface EmailAdapter {
  readonly name: string
  readonly live: boolean
  send(msg: EmailMessage): Promise<{ ok: true; providerRef: string } | { ok: false; error: string; retryable: boolean }>
}

export interface PaymentRequest {
  invoiceId: string
  amountPence: number
  payee: string
  method: 'card' | 'bank_transfer'
  idempotencyKey: string
}

export interface PaymentAdapter {
  readonly name: string
  readonly live: boolean
  pay(req: PaymentRequest): Promise<{ ok: true; providerRef: string } | { ok: false; error: string }>
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Records the email locally and pretends to send it. Can be told to fail, to show recovery. */
export class MockEmailAdapter implements EmailAdapter {
  readonly name = 'Demo mailer (nothing is sent)'
  readonly live = false
  failNext = false
  sent: EmailMessage[] = []
  async send(msg: EmailMessage) {
    if (!EMAIL_RE.test(msg.to)) return { ok: false as const, error: `Not a valid email address: ${msg.to || '(none)'}`, retryable: false }
    if (this.failNext) { this.failNext = false; return { ok: false as const, error: 'Mail server timed out (simulated)', retryable: true } }
    this.sent.push(msg)
    return { ok: true as const, providerRef: `mock-${Date.now().toString(36)}` }
  }
}

/** Approves every payment except when told to fail. Remembers idempotency keys so a retry never pays twice. */
export class MockPaymentAdapter implements PaymentAdapter {
  readonly name = 'Demo payments (no money moves)'
  readonly live = false
  failNext = false
  private seen = new Map<string, string>()
  async pay(req: PaymentRequest) {
    const prior = this.seen.get(req.idempotencyKey)
    if (prior) return { ok: true as const, providerRef: prior }
    if (req.amountPence <= 0) return { ok: false as const, error: 'Amount must be more than zero' }
    if (this.failNext) { this.failNext = false; return { ok: false as const, error: 'Card declined by issuer (simulated)' } }
    const ref = `mockpay-${Date.now().toString(36)}`
    this.seen.set(req.idempotencyKey, ref)
    return { ok: true as const, providerRef: ref }
  }
}

export const emailAdapter = new MockEmailAdapter()
export const paymentAdapter = new MockPaymentAdapter()
