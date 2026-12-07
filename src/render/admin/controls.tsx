import { forwardRef, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react'

import { t } from './i18n.ts'
import type { Lang } from './types.ts'

/** One control box everywhere; an input is 44px on a phone and 40px from `sm` up, a text area grows with its rows. */
const BOX = 'w-full rounded-lg border bg-card px-3 text-base text-foreground outline-none transition-colors hover:border-ring focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm'
const FIELD = `${BOX} h-11 sm:h-10`
const AREA = `${BOX} min-h-24 resize-y py-2`
const BUTTON = 'inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 sm:h-9'
const PRIMARY = `${BUTTON} bg-primary text-primary-foreground hover:opacity-90`
const SECONDARY = `${BUTTON} border bg-card text-foreground hover:bg-secondary`
const QUIET = `${BUTTON} text-muted-foreground hover:bg-secondary hover:text-foreground`
const DANGER = `${BUTTON} bg-destructive text-white hover:opacity-90 dark:text-[#1a1917]`

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'quiet' | 'danger' }

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'secondary', className = '', ...props }, ref) {
  const classes = variant === 'primary' ? PRIMARY : variant === 'quiet' ? QUIET : variant === 'danger' ? DANGER : SECONDARY
  return <button ref={ref} type="button" className={`${classes} ${className}`} {...props} />
})

function describedBy(id: string, error?: string, help?: string): string | undefined {
  return [error ? `${id}-error` : '', help ? `${id}-help` : ''].filter(Boolean).join(' ') || undefined
}

/**
 * One setting: its name and help on the left, its control on the right from `sm`
 * up, the control under the name on a phone. The name column keeps a 12rem floor
 * so a narrow card cannot squeeze it under the control. `wide` puts a long
 * control (a text area) under its name at every width. `group` labels a control
 * that is not a single input, so the name is a span the control points at instead
 * of a label.
 */
export function Field({ id, label, help, error, wide, group, children }: { id: string; label: string; help?: string; error?: string; wide?: boolean; group?: boolean; children: ReactNode }) {
  const name = <span id={`${id}-label`} className="block text-sm font-medium">{label}</span>
  return (
    <div className={wide ? 'py-3.5' : 'grid gap-2 py-3.5 sm:grid-cols-[minmax(12rem,1fr)_minmax(0,24rem)] sm:items-start sm:gap-8'}>
      <div className="min-w-0">
        {group ? name : <label htmlFor={id} className="block text-sm font-medium">{label}</label>}
        {help && <p id={`${id}-help`} className="mt-1 text-xs leading-relaxed text-muted-foreground">{help}</p>}
      </div>
      <div className={wide ? 'mt-2' : 'min-w-0'}>
        {children}
        {error && <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-destructive">{error}</p>}
      </div>
    </div>
  )
}

export function TextField({ name, label, value, onChange, type = 'text', error, help, placeholder, autoComplete, min, max, step, required = false, disabled = false, inputMode, wide }: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  type?: 'text' | 'password' | 'number' | 'date' | 'url'
  error?: string
  help?: string
  placeholder?: string
  autoComplete?: string
  min?: number | string
  max?: number | string
  step?: number | string
  required?: boolean
  disabled?: boolean
  inputMode?: 'text' | 'numeric' | 'decimal' | 'url'
  wide?: boolean
}) {
  const id = `field-${name}`
  return (
    <Field id={id} label={label} help={help} error={error} wide={wide}>
      <input
        id={id}
        name={name}
        type={type as 'text'}
        value={value}
        onChange={event => onChange(event.currentTarget.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, help)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        min={min}
        max={max}
        step={step}
        required={required}
        disabled={disabled}
        inputMode={inputMode}
        className={FIELD}
      />
    </Field>
  )
}

/** A number with the unit it is counted in, drawn inside the field. */
export function NumberField({ name, label, value, onChange, unit, error, help, placeholder, min, max, step, required = false, disabled = false, wide }: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  unit?: string
  error?: string
  help?: string
  placeholder?: string
  min?: number
  max?: number
  step?: number | 'any'
  required?: boolean
  disabled?: boolean
  wide?: boolean
}) {
  const id = `field-${name}`
  return (
    <Field id={id} label={label} help={help} error={error} wide={wide}>
      <div className="relative">
        <input
          id={id}
          name={name}
          type="number"
          inputMode="decimal"
          value={value}
          onChange={event => onChange(event.currentTarget.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, error, help)}
          placeholder={placeholder}
          min={min}
          max={max}
          step={step}
          required={required}
          disabled={disabled}
          className={`${FIELD} ${unit ? 'pr-14' : ''}`}
        />
        {unit && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">{unit}</span>}
      </div>
    </Field>
  )
}

/** A secret, hidden until the reader asks to see it. */
export function SecretField({ lang, name, label, value, onChange, error, help, placeholder, autoComplete = 'new-password', disabled = false, wide }: {
  lang: Lang
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  help?: string
  placeholder?: string
  autoComplete?: string
  disabled?: boolean
  wide?: boolean
}) {
  const [shown, setShown] = useState(false)
  const id = `field-${name}`
  return (
    <Field id={id} label={label} help={help} error={error} wide={wide}>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={(shown ? 'text' : 'password') as 'text'}
          value={value}
          onChange={event => onChange(event.currentTarget.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, error, help)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          disabled={disabled}
          className={`${FIELD} pr-16`}
        />
        <button
          type="button"
          aria-pressed={shown}
          aria-label={t(lang, shown ? 'hideValue' : 'showValue')}
          onClick={() => setShown(!shown)}
          disabled={disabled}
          className="absolute inset-y-1 right-1 cursor-pointer rounded-md px-2.5 text-xs text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t(lang, shown ? 'hide' : 'show')}
        </button>
      </div>
    </Field>
  )
}

export function SelectField({ name, label, value, onChange, choices, error, help, disabled = false, wide }: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  choices: ReadonlyArray<readonly [string, string]>
  error?: string
  help?: string
  disabled?: boolean
  wide?: boolean
}) {
  const id = `field-${name}`
  const options = choices.some(([choice]) => choice === value) ? choices : [...choices, [value, value] as const]
  return (
    <Field id={id} label={label} help={help} error={error} wide={wide}>
      <select
        id={id}
        name={name}
        value={value}
        onChange={event => onChange(event.currentTarget.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, help)}
        disabled={disabled}
        className={FIELD}
      >
        {options.map(([choice, text]) => <option key={choice} value={choice}>{text}</option>)}
      </select>
    </Field>
  )
}

export function TextareaField({ name, label, value, onChange, error, help, placeholder, rows = 4, mono = false, disabled = false, inputRef }: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  help?: string
  placeholder?: string
  rows?: number
  mono?: boolean
  disabled?: boolean
  inputRef?: Ref<HTMLTextAreaElement>
}) {
  const id = `field-${name}`
  return (
    <Field id={id} label={label} help={help} error={error} wide>
      <textarea
        ref={inputRef}
        id={id}
        name={name}
        value={value}
        onChange={event => onChange(event.currentTarget.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, help)}
        placeholder={placeholder}
        rows={rows}
        disabled={disabled}
        className={`${AREA} ${mono ? 'font-mono text-xs' : ''}`}
      />
    </Field>
  )
}

/** A setting that is on or off: the whole row is the switch's hit area. */
export function SwitchField({ name, label, help, checked, onChange, error, disabled = false }: {
  name: string
  label: string
  help?: string
  checked: boolean
  onChange: (checked: boolean) => void
  error?: string
  disabled?: boolean
}) {
  const id = `field-${name}`
  return (
    <div className="py-3.5">
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center justify-between gap-6 rounded-lg outline-none sm:min-h-0">
        <span className="min-w-0">
          <span id={`${id}-label`} className="block text-sm font-medium">{label}</span>
          {help && <span id={`${id}-help`} className="mt-1 block text-xs leading-relaxed text-muted-foreground">{help}</span>}
        </span>
        <button
          id={id}
          name={name}
          type="button"
          role="switch"
          aria-checked={checked}
          aria-labelledby={`${id}-label`}
          aria-describedby={describedBy(id, error, help)}
          onClick={() => onChange(!checked)}
          disabled={disabled}
          className="group/switch relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-foreground/15 transition-colors duration-200 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-checked:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span aria-hidden className="absolute left-0.5 size-4 rounded-full bg-card shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-aria-checked/switch:translate-x-4" />
        </button>
      </label>
      {error && <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-destructive">{error}</p>}
    </div>
  )
}

/** Two to five choices shown side by side; native radios, so the arrow keys move between them. */
export function SegmentedField({ name, label, value, onChange, choices, error, help, disabled = false }: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  choices: ReadonlyArray<readonly [string, string]>
  error?: string
  help?: string
  disabled?: boolean
}) {
  const id = `field-${name}`
  const index = choices.findIndex(([choice]) => choice === value)
  return (
    <Field id={id} label={label} help={help} error={error} group>
      <div role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedBy(id, error, help)} className="relative grid w-full auto-cols-fr grid-flow-col rounded-lg bg-secondary p-0.5">
        <span
          aria-hidden
          className={`settings-thumb absolute top-0.5 bottom-0.5 left-0.5 rounded-md bg-card shadow-xs ${index < 0 ? 'opacity-0' : ''}`}
          style={{ width: `calc((100% - 0.25rem) / ${choices.length})`, transform: `translateX(${Math.max(0, index) * 100}%)` }}
        />
        {choices.map(([choice, text]) => (
          <label key={choice} className="relative z-10 cursor-pointer">
            <input type="radio" name={name} value={choice} checked={value === choice} onChange={() => onChange(choice)} disabled={disabled} className="peer sr-only" />
            <span className={`flex min-h-11 items-center justify-center rounded-md px-2 text-center text-sm leading-tight transition-colors peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 sm:min-h-8 ${value === choice ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'} ${disabled ? 'opacity-50' : ''}`}>{text}</span>
          </label>
        ))}
      </div>
    </Field>
  )
}

/** Comma-separated text as chips: Enter or a comma adds, Backspace on an empty box removes the last. */
export function TagField({ lang, name, label, value, onChange, error, help, placeholder }: {
  lang: Lang
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  help?: string
  placeholder?: string
}) {
  const [draft, setDraft] = useState('')
  const id = `field-${name}`
  const tags = value.split(',').map(tag => tag.trim()).filter(Boolean)
  const commit = (next: string[]) => onChange(next.join(','))
  const add = () => {
    const tag = draft.trim()
    setDraft('')
    if (!tag || tags.includes(tag)) return
    commit([...tags, tag])
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      add()
    } else if (event.key === 'Backspace' && !draft && tags.length > 0) {
      commit(tags.slice(0, -1))
    }
  }
  return (
    <Field id={id} label={label} help={help} error={error}>
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-lg border bg-card px-2 py-1.5 transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 sm:min-h-10">
        {tags.map(tag => (
          <span key={tag} className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs text-foreground">
            {tag}
            <button type="button" aria-label={t(lang, 'removeTag', { tag })} onClick={() => commit(tags.filter(item => item !== tag))} className="cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">×</button>
          </span>
        ))}
        <input
          id={id}
          name={name}
          value={draft}
          onChange={event => setDraft(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          onBlur={add}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, error, help)}
          className="min-w-24 flex-1 bg-transparent text-base outline-none sm:text-sm"
        />
      </div>
    </Field>
  )
}

/** Any number of choices from a set, as pressed or unpressed pills. */
export function ChipSelect({ label, options, selected, onChange, disabled = false }: {
  label: string
  options: ReadonlyArray<readonly [string, string]>
  selected: readonly string[]
  onChange: (next: string[]) => void
  disabled?: boolean
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(([value, text]) => {
        const on = selected.includes(value)
        return (
          <button
            key={value}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? selected.filter(item => item !== value) : [...selected, value])}
            className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-3 text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 ${on ? 'border-transparent bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'}`}
          >
            {text}
          </button>
        )
      })}
    </div>
  )
}

export interface AdminTab { id: string; label: string; dirty?: boolean }

/** One page's views, as a tablist: the arrow keys move between them, one stop for the lot. */
export function Tabs({ label, dirtyLabel, tabs, active, onChange }: {
  label: string
  dirtyLabel: string
  tabs: readonly AdminTab[]
  active: string
  onChange: (id: string) => void
}) {
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({})
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    const jump = event.key === 'Home' ? -index : event.key === 'End' ? tabs.length - 1 - index : step
    if (!jump) return
    event.preventDefault()
    const next = tabs[(index + jump + tabs.length) % tabs.length]
    onChange(next.id)
    buttons.current[next.id]?.focus()
  }
  return (
    <div role="tablist" aria-label={label} className="-mx-1 flex gap-1 overflow-x-auto px-1">
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={element => { buttons.current[tab.id] = element }}
          id={`tab-${tab.id}`}
          type="button"
          role="tab"
          aria-selected={tab.id === active}
          aria-controls={`panel-${tab.id}`}
          tabIndex={tab.id === active ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={event => move(event, index)}
          className={`inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 ${tab.id === active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'}`}
        >
          {tab.label}
          {tab.dirty && <span aria-label={dirtyLabel} className="size-1.5 rounded-full bg-marker" />}
        </button>
      ))}
    </div>
  )
}

export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} className="space-y-4 outline-none">{children}</div>
}

/** A titled group of settings, each row divided from the next. */
export function Section({ title, description, actions, grid = false, children }: {
  title: string
  description?: string
  actions?: ReactNode
  grid?: boolean
  children: ReactNode
}) {
  return (
    <section className="rounded-xl border bg-card">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{title}</h3>
          {description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      <div className={grid ? 'grid gap-x-6 px-4 sm:grid-cols-2 sm:px-5' : 'divide-y px-4 sm:px-5'}>{children}</div>
    </section>
  )
}

/** The page's one save, pinned to the bottom of the window so it is in reach wherever the reader is. */
export function SaveBar({ dirty, pending, status, saveLabel, discardLabel, onSave, onDiscard, canDiscard = dirty, canSave = dirty }: {
  dirty: boolean
  pending: boolean
  status: ReactNode
  saveLabel: string
  discardLabel: string
  onSave: () => void
  onDiscard?: () => void
  canDiscard?: boolean
  canSave?: boolean
}) {
  return (
    <div className="sticky bottom-3 z-10 mt-6 flex flex-col gap-2 rounded-xl border bg-popover/95 px-4 py-3 shadow-[0_10px_30px_rgb(0_0_0/0.12)] backdrop-blur sm:bottom-4 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div className="min-w-0 flex-1 text-sm">{status}</div>
      <div className="flex justify-end gap-2">
        {onDiscard && <Button variant="quiet" onClick={onDiscard} disabled={pending || !canDiscard}>{discardLabel}</Button>}
        <Button variant="primary" onClick={onSave} disabled={pending || !canSave}>{saveLabel}</Button>
      </div>
    </div>
  )
}
