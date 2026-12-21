import { Link, useRouteError } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { isPageLoadError } from './lazyPage'

/**
 * What a page shows when it breaks, inside the app's frame. A page whose code
 * could not be loaded (a new version came out while the tab was open, or the
 * connection dropped) asks for a reload; anything else says what went wrong.
 */
export function RouteError() {
  const error = useRouteError()
  const loading = isPageLoadError(error)
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : (error as { statusText?: string } | null)?.statusText ?? ''
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border bg-white p-6 text-center shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">{loading ? 'This page could not load' : 'Something went wrong on this page'}</h1>
      <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
        {loading
          ? 'The app was probably updated while this tab was open, or the connection dropped. Reload to get the latest version.'
          : 'Reload to try again. If it keeps happening, send a screenshot of this message.'}
      </p>
      {!loading && message && <p className="mt-3 break-words rounded bg-slate-50 px-3 py-2 text-left font-mono text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300">{message}</p>}
      <div className="mt-5 flex justify-center gap-2">
        <button onClick={() => window.location.reload()} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-semibold text-white"><RefreshCw className="h-4 w-4" /> Reload</button>
        <Link to="/" reloadDocument className="rounded-md border px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300">Go home</Link>
      </div>
    </div>
  )
}
