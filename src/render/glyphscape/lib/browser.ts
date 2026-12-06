export interface MediaQueryListLike {
  matches: boolean
  addEventListener: (type: 'change', listener: () => void) => void
  removeEventListener: (type: 'change', listener: () => void) => void
}

const inert: MediaQueryListLike = {
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
}

export function mediaQuery(query: string): MediaQueryListLike {
  return typeof matchMedia === 'function' ? matchMedia(query) : inert
}

export function pageHidden(): boolean {
  return typeof document === 'undefined' || document.hidden
}
