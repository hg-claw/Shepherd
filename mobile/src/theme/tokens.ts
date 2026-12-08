// Shepherd v0.40 — DStatus-inspired Obsidian Telemetry design tokens.
// Synchronized with web/src/index.css: deep slate-black dark surface,
// crisp cool-neutral light surface, multi-channel metric semantics
// (CPU blue / MEM violet / Disk emerald / Traffic cyan / Rx green / Tx blue),
// and 5 selectable accent palettes.

export type Mode = 'light' | 'dark'
export type Accent = 'cobalt' | 'emerald' | 'violet' | 'cyan' | 'amber'

export const ACCENTS: readonly Accent[] = ['cobalt', 'emerald', 'violet', 'cyan', 'amber'] as const

// token name → "H S% L%"
const LIGHT = {
  background: '220 27% 96%',
  foreground: '222 47% 11%',
  card: '0 0% 100%',
  bgElev: '0 0% 100%',
  bgSunken: '216 28% 95%',
  primary: '217 91% 53%',
  primaryFg: '0 0% 100%',
  accentSoft: '217 91% 95%',
  accentFg: '217 91% 40%',
  border: '216 20% 88%',
  borderStrong: '216 18% 79%',
  input: '216 20% 88%',
  muted: '215 16% 45%',
  fgDim: '215 14% 58%',
  ok: '142 71% 38%',
  okSoft: '142 62% 93%',
  warn: '36 92% 46%',
  warnSoft: '38 92% 93%',
  err: '0 78% 52%',
  errSoft: '0 80% 95%',
  destructive: '0 78% 50%',
  destructiveFg: '0 0% 100%',
  metricCpu: '217 91% 54%',
  metricMem: '271 78% 56%',
  metricDisk: '142 71% 38%',
  metricTraffic: '189 88% 38%',
  metricRx: '142 71% 38%',
  metricTx: '217 91% 54%',
} as const

const DARK: Record<keyof typeof LIGHT, string> = {
  background: '223 24% 6%',
  foreground: '220 28% 95%',
  card: '224 25% 9%',
  bgElev: '224 25% 9%',
  bgSunken: '224 24% 12%',
  primary: '217 91% 62%',
  primaryFg: '223 30% 7%',
  accentSoft: '217 48% 18%',
  accentFg: '213 94% 78%',
  border: '223 20% 16%',
  borderStrong: '223 20% 24%',
  input: '223 20% 16%',
  muted: '218 14% 62%',
  fgDim: '218 14% 46%',
  ok: '142 69% 52%',
  okSoft: '145 40% 13%',
  warn: '38 92% 56%',
  warnSoft: '36 42% 14%',
  err: '0 80% 62%',
  errSoft: '0 42% 15%',
  destructive: '0 74% 60%',
  destructiveFg: '0 0% 100%',
  metricCpu: '217 91% 62%',
  metricMem: '271 84% 68%',
  metricDisk: '142 69% 52%',
  metricTraffic: '189 85% 50%',
  metricRx: '142 69% 52%',
  metricTx: '217 91% 62%',
}

type AccentOverrides = { primary: string; accentSoft: string; accentFg: string }

export const ACCENT_TOKENS: Record<Accent, Record<Mode, AccentOverrides>> = {
  cobalt: {
    light: { primary: '217 91% 53%', accentSoft: '217 91% 95%', accentFg: '217 91% 40%' },
    dark: { primary: '217 91% 62%', accentSoft: '217 48% 18%', accentFg: '213 94% 78%' },
  },
  emerald: {
    light: { primary: '158 72% 38%', accentSoft: '158 60% 93%', accentFg: '158 72% 28%' },
    dark: { primary: '158 68% 48%', accentSoft: '158 42% 15%', accentFg: '158 72% 72%' },
  },
  violet: {
    light: { primary: '263 75% 56%', accentSoft: '263 70% 94%', accentFg: '263 72% 40%' },
    dark: { primary: '263 82% 68%', accentSoft: '263 40% 18%', accentFg: '263 85% 82%' },
  },
  cyan: {
    light: { primary: '192 85% 40%', accentSoft: '192 75% 93%', accentFg: '192 82% 28%' },
    dark: { primary: '192 88% 52%', accentSoft: '192 48% 15%', accentFg: '192 88% 76%' },
  },
  amber: {
    light: { primary: '34 92% 46%', accentSoft: '36 85% 93%', accentFg: '32 88% 32%' },
    dark: { primary: '38 92% 56%', accentSoft: '36 45% 15%', accentFg: '38 92% 76%' },
  },
}

export type TokenName = keyof typeof LIGHT
export const TOKENS: Record<Mode, Record<TokenName, string>> = { light: LIGHT, dark: DARK }

// Render a triplet ("H S% L%") as an RN-acceptable hsl()/hsla() color string.
export function hslOf(triplet: string, alpha?: number): string {
  const [h, s, l] = triplet.split(/\s+/)
  return alpha == null ? `hsl(${h}, ${s}, ${l})` : `hsla(${h}, ${s}, ${l}, ${alpha})`
}

// Geist family names registered by @expo-google-fonts in the root layout.
export const FONT = { 400: 'Geist_400Regular', 500: 'Geist_500Medium', 600: 'Geist_600SemiBold', 700: 'Geist_700Bold' } as const
export const MONO = { 400: 'GeistMono_400Regular', 500: 'GeistMono_500Medium', 600: 'GeistMono_600SemiBold' } as const

// Dense type scale (px) from the design.
export const FS = { micro: 10.5, tiny: 11.5, xs: 12, sm: 12.5, base: 13.5, md: 14, lg: 18, xl: 22, xxl: 26 } as const
export const RADIUS = { sm: 4, base: 6, lg: 10, pill: 9999 } as const
