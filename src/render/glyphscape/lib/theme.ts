export type ThemeChoice = 'light' | 'dark' | 'auto'
export type ThemeMode = ThemeChoice | null | undefined

export function resolveTheme(mode: ThemeMode, saved: string | null, systemDark: boolean): boolean {
  if (saved === 'light' || saved === 'dark') return saved === 'dark'
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return systemDark
}
