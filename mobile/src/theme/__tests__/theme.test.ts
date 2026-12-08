import { makeTheme, useThemeMode } from '../index'
import { hslOf } from '../tokens'

test('hslOf renders triplets with/without alpha', () => {
  expect(hslOf('217 89% 47%')).toBe('hsl(217, 89%, 47%)')
  expect(hslOf('217 89% 47%', 0.25)).toBe('hsla(217, 89%, 47%, 0.25)')
})

test('makeTheme exposes the legacy + design tokens and differs by mode', () => {
  const dark = makeTheme('dark')
  const light = makeTheme('light')
  // legacy keys still present (used by existing screens)
  for (const k of ['bg', 'surface', 'border', 'text', 'textDim', 'accent', 'error'] as const) {
    expect(typeof dark[k]).toBe('string')
  }
  expect(dark.space(3)).toBe(12)
  expect(dark.bg).not.toBe(light.bg)
  expect(dark.font(600)).toBe('Geist_600SemiBold')
  expect(dark.mono()).toBe('GeistMono_400Regular')
})

test('theme-mode store toggles and persists mode and accent', async () => {
  useThemeMode.setState({ mode: 'dark', accent: 'cobalt', hydrated: false })
  await useThemeMode.getState().toggle()
  await useThemeMode.getState().setAccent('emerald')
  expect(useThemeMode.getState().mode).toBe('light')
  expect(useThemeMode.getState().accent).toBe('emerald')
  await useThemeMode.getState().hydrate()
  expect(useThemeMode.getState().hydrated).toBe(true)
  expect(useThemeMode.getState().mode).toBe('light') // persisted
  expect(useThemeMode.getState().accent).toBe('emerald') // persisted
  expect(makeTheme('dark', 'emerald').primary).not.toBe(makeTheme('dark', 'cobalt').primary)
})
