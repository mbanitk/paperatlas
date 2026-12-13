import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ExperimentSearchResult, FacetCount } from '../../api/types'
import { CheckIcon, FilterIcon, SearchIcon, XIcon } from '../../components/Icons'
import { InfoPopover } from '../../components/Tooltip'
import { Button, cx, useDebounced } from '../../components/ui'
import {
  ADOPTION_ORDER,
  STATUS_ORDER,
  VERDICT_ORDER,
  adoptionLabel,
  categoryLabel,
  checkLabel,
  filterChips,
  hasActiveFilters,
  statusLabel,
  toggleValue,
  verdictLabel,
  type ChangeCheck,
  type ChangeDirection,
  type ExperimentFilters,
} from '../../lib/experimentFilters'

interface Option {
  value: string
  label: string
  count?: number
}

/** Options in a fixed order with their counts; `all` keeps zero-count values (fixed vocabularies). */
function optionsFor(order: readonly string[], facet: FacetCount[] | undefined, selected: string[], label: (value: string) => string, all = false): Option[] {
  const counts = new Map((facet ?? []).map((entry) => [entry.value, entry.count]))
  const values = [...order, ...(facet ?? []).map((entry) => entry.value).filter((value) => !order.includes(value))]
  return values
    .filter((value) => all || (counts.get(value) ?? 0) > 0 || selected.includes(value))
    .map((value) => ({ value, label: label(value), count: facet ? (counts.get(value) ?? 0) : undefined }))
}

const PILL =
  'relative inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium select-none has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent'

/** A pill that is a real checkbox or radio (keyboard and screen-reader native), with its match count. */
function Pill({ type, name, checked, onChange, label, count }: { type: 'checkbox' | 'radio'; name: string; checked: boolean; onChange: () => void; label: string; count?: number }) {
  return (
    <label className={cx(PILL, checked ? 'border-accent bg-info-subtle text-info-fg' : 'border-line bg-canvas hover:border-fg', !checked && count === 0 ? 'text-muted' : !checked && 'text-fg')}>
      <input type={type} name={name} checked={checked} onChange={onChange} className="sr-only" />
      {checked && type === 'checkbox' && <CheckIcon size={12} aria-hidden="true" />}
      {label}
      {count !== undefined && (
        <span className="text-muted tabular-nums">
          {count}
          <span className="sr-only"> {count === 1 ? 'experiment' : 'experiments'}</span>
        </span>
      )}
    </label>
  )
}

function Group({ legend, hint, children }: { legend: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="min-w-0">
      <legend className="label">{legend}</legend>
      {hint && <p className="-mt-0.5 mb-1.5 text-xs text-muted">{hint}</p>}
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </fieldset>
  )
}

function OptionGroup({ legend, hint, name, options, selected, onToggle }: {
  legend: string
  hint?: ReactNode
  name: string
  options: Option[]
  selected: string[]
  onToggle: (value: string) => void
}) {
  return (
    <Group legend={legend} hint={hint}>
      {options.length ? (
        options.map((option) => (
          <Pill key={option.value} type="checkbox" name={name} checked={selected.includes(option.value)} onChange={() => onToggle(option.value)} label={option.label} count={option.count} />
        ))
      ) : (
        <span className="text-xs text-muted">None in this view</span>
      )}
    </Group>
  )
}

function useMinimumChange(filters: ExperimentFilters, onChange: (next: ExperimentFilters) => void) {
  const [min, setMin] = useState(filters.minChange === null ? '' : String(filters.minChange))
  const debounced = useDebounced(min.trim(), 400)
  // The last value sent to the URL: only a different URL value (chip removed, "Clear all") rewrites the box.
  const sent = useRef(filters.minChange)
  useEffect(() => {
    const value = debounced === '' ? null : Number(debounced)
    if (value !== null && (!Number.isFinite(value) || value < 0)) return
    if (value === sent.current) return
    sent.current = value
    if (value !== filters.minChange) onChange({ ...filters, minChange: value })
  }, [debounced])
  useEffect(() => {
    if (filters.minChange === sent.current) return
    sent.current = filters.minChange
    setMin(filters.minChange === null ? '' : String(filters.minChange))
  }, [filters.minChange])
  const invalid = min.trim() !== '' && (!Number.isFinite(Number(min)) || Number(min) < 0)
  return { min, setMin, invalid }
}

/** Measured change: direction, minimum size and which check it applies to. */
function ChangeGroup({ filters, onChange, minimum }: {
  filters: ExperimentFilters
  onChange: (next: ExperimentFilters) => void
  minimum: ReturnType<typeof useMinimumChange>
}) {
  const id = useId()
  const { min, setMin, invalid } = minimum

  const directions: { value: ChangeDirection | null; label: string }[] = [
    { value: null, label: 'Any' },
    { value: 'gain', label: 'Gains only' },
    { value: 'loss', label: 'Losses only' },
  ]
  const checks: ChangeCheck[] = ['claim', 'adoption']
  return (
    <Group legend="Measured change" hint="The median change measured in the A/B test. Positive is better.">
      <div className="flex w-full flex-wrap gap-1.5" role="radiogroup" aria-label="Direction">
        {directions.map((direction) => (
          <Pill
            key={direction.label}
            type="radio"
            name={`${id}-direction`}
            checked={filters.change === direction.value}
            onChange={() => onChange({ ...filters, change: direction.value })}
            label={direction.label}
          />
        ))}
      </div>
      <div className="mt-1 flex w-full flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={`${id}-min`} className="text-xs text-fg">
          At least
        </label>
        <span className="inline-flex items-center gap-1">
          <input
            id={`${id}-min`}
            type="number"
            inputMode="decimal"
            min={0}
            step={1}
            placeholder="e.g. 5"
            className={cx('input h-7 w-20 py-0.5', invalid && 'border-danger')}
            value={min}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `${id}-min-error` : undefined}
            onChange={(event) => setMin(event.target.value)}
          />
          <span className="text-xs text-muted">%</span>
        </span>
        {invalid && (
          <span id={`${id}-min-error`} className="text-xs text-negative-fg">
            Enter a size of 0 or more
          </span>
        )}
      </div>
      <div className="mt-1 flex w-full flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Measured in">
        <span className="text-xs text-fg">In the</span>
        {checks.map((check) => (
          <Pill key={check} type="radio" name={`${id}-check`} checked={filters.changeOf === check} onChange={() => onChange({ ...filters, changeOf: check })} label={checkLabel(check)} />
        ))}
      </div>
    </Group>
  )
}

function FilterHeader({ title, active, children }: { title: string; active: boolean; children: ReactNode }) {
  const label = `Filter ${title}`
  return (
    <span className="inline-flex items-center gap-1">
      {title}
      <InfoPopover title={label} label={active ? `${label} (active)` : label} hover={false} placement="bottom-start" maxWidth={360} triggerClassName={cx(
        'inline-flex size-6 items-center justify-center rounded-md hover:bg-canvas-inset hover:text-fg',
        active ? 'bg-info-subtle text-info-fg' : 'text-muted',
      )} content={children}>
        <FilterIcon size={14} />
      </InfoPopover>
    </span>
  )
}

export function useExperimentFilterHeaders({ filters, onChange, onClear, search, onSearch, facets }: {
  filters: ExperimentFilters
  onChange: (next: ExperimentFilters) => void
  /** Clears every filter and the search box. */
  onClear: () => void
  search: string
  onSearch: (value: string) => void
  facets: ExperimentSearchResult['facets'] | undefined
}) {
  const searchId = useId()
  const minimum = useMinimumChange(filters, onChange)
  const chips = filterChips(filters)
  const searching = search.trim() !== ''

  return {
    title: (
      <FilterHeader title="Experiment" active={searching || !!filters.q || filters.status.length > 0 || filters.category.length > 0 || filters.change !== null || filters.minChange !== null}>
        <div className="space-y-3">
          <div className="relative">
            <label htmlFor={searchId} className="sr-only">
              Search title, technique, paper or #id
            </label>
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <input
              id={searchId}
              type="search"
              className="input pl-8"
              placeholder="Title, technique, paper or #id"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
            />
          </div>
          <OptionGroup
            legend="Status"
            name="status"
            options={optionsFor(STATUS_ORDER, facets?.status, filters.status, statusLabel)}
            selected={filters.status}
            onToggle={(value) => onChange(toggleValue(filters, 'status', value as ExperimentFilters['status'][number]))}
          />
          <OptionGroup
            legend="Technique category"
            name="category"
            options={optionsFor([], facets?.category, filters.category, categoryLabel)}
            selected={filters.category}
            onToggle={(value) => onChange(toggleValue(filters, 'category', value))}
          />
          <ChangeGroup filters={filters} onChange={onChange} minimum={minimum} />
          {(searching || hasActiveFilters(filters)) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {chips.map((chip) => (
                <button key={chip.key} type="button" className="tag min-h-6 text-left whitespace-normal text-fg hover:border-fg" onClick={() => onChange(chip.without)} aria-label={`Remove filter: ${chip.label}`}>
                  {chip.label}
                  <XIcon size={12} className="shrink-0" />
                </button>
              ))}
              <Button size="sm" variant="invisible" onClick={onClear}>Clear all</Button>
            </div>
          )}
        </div>
      </FilterHeader>
    ),
    claim: (
      <FilterHeader title="Claim" active={filters.verdict.length > 0}>
        <OptionGroup
          legend="Claim check"
          hint="Did the paper’s claim hold, against the paper’s setup?"
          name="verdict"
          options={optionsFor(VERDICT_ORDER, facets?.verdict, filters.verdict, verdictLabel, true)}
          selected={filters.verdict}
          onToggle={(value) => onChange(toggleValue(filters, 'verdict', value as ExperimentFilters['verdict'][number]))}
        />
      </FilterHeader>
    ),
    here: (
      <FilterHeader title="Here" active={filters.adoption.length > 0}>
        <OptionGroup
          legend="Adoption check"
          hint="Is it worth adopting on your default workload? Only where it ran separately."
          name="adoption"
          options={optionsFor(ADOPTION_ORDER, facets?.adoption, filters.adoption, adoptionLabel, true)}
          selected={filters.adoption}
          onToggle={(value) => onChange(toggleValue(filters, 'adoption', value as ExperimentFilters['adoption'][number]))}
        />
      </FilterHeader>
    ),
  }
}
