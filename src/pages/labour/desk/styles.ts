// Class names shared by the labour pay desk's tabs.

export const paneCls = 'rounded-2xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800'

/** Header cell for a table whose head sticks while the pane scrolls. */
export const th = 'sticky top-0 z-10 whitespace-nowrap border-b bg-slate-50/95 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 backdrop-blur dark:border-slate-700 dark:bg-slate-800/95 dark:text-slate-400'
export const td = 'whitespace-nowrap px-3 py-2 align-top'
export const rowCls = (selected: boolean) =>
  `cursor-pointer border-b last:border-0 dark:border-slate-700/60 ${selected ? 'bg-brand/5 dark:bg-brand/10' : 'hover:bg-slate-50 dark:hover:bg-slate-700/40'}`
