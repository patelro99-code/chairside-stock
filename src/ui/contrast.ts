// v5 design system: WCAG 2.x relative luminance and contrast ratio, and the colour tokens the components use.
// Pure. The tokens here must match :root in src/index.css (a test reads the stylesheet and checks they agree),
// and every text/background pair the components draw is listed in PAIRS so a test can hold it to WCAG AA.

/** sRGB channel (0-255) to linear light. */
const linear = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }

export function parseHex(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`Not a colour: ${hex}`)
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map(linear)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** AA minimums: 4.5 for body text, 3 for large text (24px, or 18.66px bold) and for icons and graphics. */
export const AA = { body: 4.5, large: 3, icon: 3 } as const
/** Glove mode asks for more: 7 (AAA) for every pair. */
export const GLOVE_MIN = 7

export const TOKENS = {
  ink: '#14151A', bg: '#F6F5F1', card: '#FFFFFF', muted: '#5E6270', line: '#E6E3DC', surface: '#EFEDE7',
  brand: '#4F2FE0', brandDeep: '#3B2399', brandSoft: '#EEEAFE', brandInk: '#FFFFFF',
  go: '#2BD9A0', goInk: '#14151A', goSoft: '#E3F8F0', goText: '#0B6B4B',
  wait: '#FFB020', waitInk: '#14151A', waitSoft: '#FFF4DE', waitText: '#8A5300',
  bad: '#C8102E', badInk: '#FFFFFF', badSoft: '#FDECEC', badText: '#9B1C22',
} as const

/** Glove mode overrides (html.glove in the stylesheet). */
export const GLOVE_TOKENS = { ...TOKENS, muted: '#3A3D47', brand: '#4527D0', bad: '#990B22', goText: '#075239', waitText: '#6B3F00' } as const

export type TokenName = keyof typeof TOKENS
export interface Pair { fg: TokenName; bg: TokenName; use: string; size: keyof typeof AA }

/** Every text or icon colour drawn on every background in the components. */
export const PAIRS: Pair[] = [
  { fg: 'ink', bg: 'bg', use: 'body text on the page', size: 'body' },
  { fg: 'ink', bg: 'card', use: 'body text on a card', size: 'body' },
  { fg: 'muted', bg: 'card', use: 'secondary text on a card', size: 'body' },
  { fg: 'muted', bg: 'bg', use: 'secondary text on the page', size: 'body' },
  { fg: 'muted', bg: 'surface', use: 'secondary text on a grey tile', size: 'body' },
  { fg: 'ink', bg: 'surface', use: 'text on a grey tile', size: 'body' },
  { fg: 'brandInk', bg: 'brand', use: 'primary button label', size: 'body' },
  { fg: 'brand', bg: 'card', use: 'links and the active nav item', size: 'body' },
  { fg: 'brand', bg: 'bg', use: 'links on the page', size: 'body' },
  { fg: 'brandDeep', bg: 'brandSoft', use: 'chip, tag and count on violet tint', size: 'body' },
  { fg: 'ink', bg: 'brandSoft', use: 'selected row text', size: 'body' },
  { fg: 'goInk', bg: 'go', use: 'ready / done pill and the Done tick', size: 'body' },
  { fg: 'goText', bg: 'goSoft', use: 'ready text on mint tint', size: 'body' },
  { fg: 'goText', bg: 'card', use: 'ready text on a card', size: 'body' },
  { fg: 'waitInk', bg: 'wait', use: 'waiting pill', size: 'body' },
  { fg: 'waitText', bg: 'waitSoft', use: 'waiting text on amber tint', size: 'body' },
  { fg: 'badInk', bg: 'bad', use: 'red button and badge', size: 'body' },
  { fg: 'badText', bg: 'badSoft', use: 'red card text', size: 'body' },
  { fg: 'bad', bg: 'card', use: 'red icon on a card', size: 'icon' },
  { fg: 'bad', bg: 'badSoft', use: 'red icon on a red card', size: 'icon' },
  { fg: 'brand', bg: 'brandSoft', use: 'icon on violet tint', size: 'icon' },
]

/** Glove mode holds every pair, text and icons, to 7:1. */
export const GLOVE_PAIRS: Pair[] = PAIRS

export function pairRatio(p: Pair, tokens: Record<TokenName, string> = TOKENS) {
  return contrast(tokens[p.fg], tokens[p.bg])
}
