import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ChevronDown, ChartBarBig, ClipboardPen, List, Plus, Search } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { getClientLogoUrl } from '@/hooks/useClientLogo'
import { emblemTransitionName } from '@/lib/clientWorld'
import {
  CLIENT_COLUMNS, CLIENT_GROUPS, clientAbout, clientPath, clientSummary, groupClients, money, owedNow,
  type ClientGroupKey, type ClientTableMode,
} from '@/lib/clientTable'
import type { ClientRelationshipRow } from '@/types/database'
import { ClientFillSheet } from './ClientFillSheet'
import { ClientMoneyBars } from './ClientMoneyBars'

interface Props {
  mode: ClientTableMode
  rows: ClientRelationshipRow[]
  isLoading: boolean
  error?: Error | null
  onNew?: () => void
  /** Hovering a client (the Sales page lends the page their colours). */
  onPeek?: (r: ClientRelationshipRow | null) => void
  /** A menu at the end of each row. */
  rowMenu?: (r: ClientRelationshipRow) => ReactNode
}

type Folds = Partial<Record<ClientGroupKey, boolean>>
const AMOUNT = { owes: 'text-orange-700 dark:text-orange-400', check: 'text-blue-700 dark:text-blue-300' }

type View = 'list' | 'bars' | 'fill'
type Sort = { key: string; down: boolean } | null

function readFolds(mode: ClientTableMode): Folds {
  try { return JSON.parse(localStorage.getItem(`clients-folded-${mode}`) ?? '{}') as Folds } catch { return {} }
}

function readView(mode: ClientTableMode): View {
  try { return localStorage.getItem(`clients-view-${mode}`) === 'bars' ? 'bars' : 'list' } catch { return 'list' }
}

/**
 * Every client, under what needs doing: owes us, said paid, open deal, job running,
 * paid up, nothing billed yet. The Sales and Money pages share it with their
 * own columns. Two other views of the same clients: money bars (received
 * against still owed) and the sheet for missing phones, TINs, emails and types.
 */
export function ClientsTable({ mode, rows, isLoading, error, onNew, onPeek, rowMenu }: Props) {
  const { role } = useAuth()
  // Same people the clients table lets update a client.
  const canFill = role === 'admin' || role === 'finance' || (role as string) === 'sales'
  const [q, setQ] = useState('')
  const [view, setView] = useState<View>(() => readView(mode))
  const [sort, setSort] = useState<Sort>(null)
  const [folds, setFolds] = useState<Folds>(() => readFolds(mode))
  const [all, setAll] = useState<Folds>({})
  const term = q.trim().toLowerCase()
  const cols = CLIENT_COLUMNS[mode]

  const found = useMemo(() => (term
    ? rows.filter(r => [r.client_name, r.phone_number, r.tin, r.email, clientAbout(r)].some(x => x?.toLowerCase().includes(term)))
    : rows), [rows, term])
  const groups = useMemo(() => {
    const g = groupClients(found)
    if (sort) {
      const col = cols.find(c => c.key === sort.key)
      const cmp = col
        ? (a: ClientRelationshipRow, b: ClientRelationshipRow) => col.sort(b) - col.sort(a)
        : (a: ClientRelationshipRow, b: ClientRelationshipRow) => a.client_name.localeCompare(b.client_name)
      for (const k of Object.keys(g) as ClientGroupKey[]) g[k].sort((a, b) => cmp(a, b) * (sort.down ? 1 : -1))
    }
    return g
  }, [found, sort, cols])

  const byId = useMemo(() => new Map(rows.map(r => [r.client_id, r])), [rows])

  const isFolded = (k: ClientGroupKey) => !term && (folds[k] ?? k === 'rest')
  function toggle(k: ClientGroupKey) {
    const next = { ...folds, [k]: !isFolded(k) }
    setFolds(next)
    try { localStorage.setItem(`clients-folded-${mode}`, JSON.stringify(next)) } catch { /* private window */ }
  }
  /** The list or the bars are remembered; the sheet is a job you open and finish. */
  function show(v: View) {
    setView(v)
    if (v === 'fill') return
    try { localStorage.setItem(`clients-view-${mode}`, v) } catch { /* private window */ }
  }
  const views = [
    { key: 'list', label: 'List', icon: List },
    { key: 'bars', label: 'Money bars', icon: ChartBarBig },
    ...(canFill ? [{ key: 'fill', label: 'Fill in', icon: ClipboardPen }] : []),
  ] as { key: View; label: string; icon: typeof List }[]
  const sortBy = (key: string) => setSort(s => (s?.key !== key ? { key, down: true } : s.down ? { key, down: false } : null))

  return (
    <section className="@container" aria-label="Clients">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {mode === 'sales'
          ? <h2 className="mr-auto text-lg font-bold text-slate-800 dark:text-slate-100">Clients</h2>
          : <h1 className="mr-auto text-xl font-bold text-slate-800 dark:text-slate-100">Clients</h1>}
        <div role="group" aria-label="View" className="order-last flex w-full rounded-lg border bg-white p-0.5 dark:border-slate-600 dark:bg-slate-800 @2xl:order-none @2xl:w-auto">
          {views.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" onClick={() => show(key)} aria-pressed={view === key}
              className={`inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium ${view === key ? 'bg-slate-200 text-slate-900 dark:bg-slate-600 dark:text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700'}`}>
              <Icon className="h-4 w-4 shrink-0" /> {label}
            </button>
          ))}
        </div>
        {onNew && (
          <button type="button" onClick={onNew}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-brand px-3 text-sm font-semibold text-brand-foreground hover:opacity-90">
            <Plus className="h-4 w-4" /> New client
          </button>
        )}
        <label className="relative w-full order-last @2xl:order-none @2xl:w-52">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a client" aria-label="Find a client"
            className="min-h-10 w-full rounded-lg border bg-white pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
        </label>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border bg-white p-6 text-center text-sm text-red-600 dark:border-slate-700 dark:bg-slate-800 dark:text-red-400">The clients did not load: {error.message}</p>
      ) : isLoading ? (
        <p className="rounded-xl border bg-white p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">Loading clients…</p>
      ) : found.length === 0 ? (
        <p className="rounded-xl border bg-white p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">{term ? `No client matches "${q.trim()}".` : 'No clients yet.'}</p>
      ) : view === 'bars' ? (
        <ClientMoneyBars mode={mode} rows={found} total={rows} searching={!!term} onPeek={onPeek} />
      ) : view === 'fill' && canFill ? (
        <ClientFillSheet rows={found} total={rows} canChangeTin={(role as string) !== 'sales'} />
      ) : (
        <div className="space-y-3" onMouseLeave={() => onPeek?.(null)}>
          {CLIENT_GROUPS.map(g => {
            const list = groups[g.key]
            if (!list.length) return null
            const folded = isFolded(g.key)
            const open = !!term || !!all[g.key]
            const shown = open ? list : list.slice(0, g.first)
            const owed = list.reduce((s, r) => s + owedNow(r), 0)
            return (
              <div key={g.key} className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
                <button type="button" onClick={() => toggle(g.key)} aria-expanded={!folded}
                  className="flex min-h-12 w-full flex-wrap items-center gap-x-2.5 px-4 py-2.5 text-left">
                  <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${folded ? '-rotate-90' : ''}`} />
                  <span className="text-base font-bold text-slate-800 dark:text-slate-100">{g.label}</span>
                  <span className="order-last w-full pl-6.5 text-[13px] text-slate-500 dark:text-slate-400 @2xl:order-none @2xl:w-auto @2xl:pl-0">
                    {list.length} client{list.length === 1 ? '' : 's'}. {sort ? 'In the order you chose' : g.hint}
                  </span>
                  {owed > 0 && <span className={`ml-auto text-[15px] font-bold tabular-nums ${AMOUNT[g.key === 'check' ? 'check' : 'owes']}`}>ETB {money(owed)}</span>}
                </button>
                {!folded && (
                  <>
                    <table className="w-full table-fixed border-t text-sm tabular-nums dark:border-slate-700">
                      <thead>
                        <tr className="border-b dark:border-slate-700">
                          <SortHead label="Client" col="name" sort={sort} onSort={sortBy} className="@3xl:w-[34%]" />
                          {cols.map(c => (
                            <SortHead key={c.key} label={c.owed && g.key === 'check' ? 'Said paid' : c.label} col={c.key} sort={sort} onSort={sortBy} right
                              className={c.owed ? 'w-28 @3xl:w-auto' : 'hidden @3xl:table-cell'} />
                          ))}
                          {rowMenu && <th className="w-12"><span className="sr-only">Actions</span></th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y dark:divide-slate-700">
                        {shown.map(r => (
                          <Row key={r.client_id} r={r} full={byId.get(r.client_id) ?? r} mode={mode} said={g.key === 'check'} onPeek={onPeek} menu={rowMenu?.(r)} />
                        ))}
                      </tbody>
                    </table>
                    {!term && list.length > g.first && (
                      <button type="button" onClick={() => setAll(a => ({ ...a, [g.key]: !a[g.key] }))}
                        className="min-h-11 w-full border-t text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700/40">
                        {open ? 'Show fewer' : `Show all ${list.length}`}
                      </button>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function SortHead({ label, col, sort, onSort, right, className = '' }: { label: string; col: string; sort: Sort; onSort: (k: string) => void; right?: boolean; className?: string }) {
  const on = sort?.key === col
  // A name's first click runs A to Z, a number's biggest to smallest.
  const up = col === 'name' ? sort?.down : !sort?.down
  return (
    <th scope="col" aria-sort={on ? (up ? 'ascending' : 'descending') : undefined} className={`p-0 [&:last-child>button]:pr-4 ${className}`}>
      <button type="button" onClick={() => onSort(col)}
        className={`flex min-h-10 w-full items-center gap-1 text-[13px] font-semibold hover:text-slate-800 dark:hover:text-slate-100 ${right ? 'justify-end px-2.5 text-right' : 'pl-4 pr-2'} ${on ? 'text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>
        {label}{on && (up ? <ArrowUp className="h-3.5 w-3.5 shrink-0" /> : <ArrowDown className="h-3.5 w-3.5 shrink-0" />)}
      </button>
    </th>
  )
}

/** r is what the group shows; full is the whole client, for the page that opens. */
function Row({ r, full, mode, said, onPeek, menu }: { r: ClientRelationshipRow; full: ClientRelationshipRow; said: boolean; mode: ClientTableMode; onPeek?: Props['onPeek']; menu?: ReactNode }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const to = clientPath(r.client_id, mode)
  // The client page reads the same row; handing it over means the page (and
  // its logo) is there the moment it opens, so the logo can morph.
  const enter = () => {
    onPeek?.(full)
    if (mode === 'sales' && !qc.getQueryData(['client-relationship', r.client_id])) qc.setQueryData(['client-relationship', r.client_id], full)
  }
  return (
    <tr onClick={() => navigate(to, { viewTransition: mode === 'sales' })} onMouseEnter={enter}
      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40">
      <td className="py-2.5 pl-4 pr-2">
        <div className="flex items-center gap-3">
          <Tile r={r} morph={mode === 'sales' && !(said && owedNow(full) > 0)} />
          <div className="min-w-0">
            <Link to={to} viewTransition={mode === 'sales'} onClick={e => e.stopPropagation()} onFocus={enter}
              className="block break-words font-semibold leading-snug text-slate-800 hover:underline dark:text-slate-100">{r.client_name}</Link>
            <p className="hidden text-[13px] text-slate-500 dark:text-slate-400 @3xl:block">{clientAbout(r)}</p>
            <p className="text-[13px] text-slate-500 dark:text-slate-400 @3xl:hidden">{clientSummary(r, mode)}</p>
          </div>
        </div>
      </td>
      {CLIENT_COLUMNS[mode].map(c => {
        const t = c.text(r)
        return (
          <td key={c.key} className={`whitespace-nowrap px-2.5 py-2.5 text-right last:pr-4 ${c.owed ? '' : 'hidden @3xl:table-cell'} ${t && c.owed ? `font-semibold ${AMOUNT[said ? 'check' : 'owes']}` : t ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400 dark:text-slate-500'}`}>
            {t ?? (c.key === 'spoke' ? 'Not logged' : '–')}
          </td>
        )
      })}
      {menu && <td className="pr-2 text-right" onClick={e => e.stopPropagation()}>{menu}</td>}
    </tr>
  )
}

function Tile({ r, morph }: { r: ClientRelationshipRow; morph: boolean }) {
  const [failed, setFailed] = useState(false)
  const logo = getClientLogoUrl(r.logo_url, r.email)
  const words = r.client_name.trim().split(/\s+/)
  return (
    <span aria-hidden style={morph ? { viewTransitionName: emblemTransitionName(r.client_id) } : undefined}
      className="hidden h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-lg border bg-slate-50 text-xs font-bold text-slate-600 @lg:grid dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200">
      {logo && !failed
        ? <img src={logo} alt="" className="h-full w-full bg-white object-contain p-1" onError={() => setFailed(true)} />
        : (words.length > 1 ? words[0][0] + words[1][0] : r.client_name.slice(0, 2)).toUpperCase()}
    </span>
  )
}
