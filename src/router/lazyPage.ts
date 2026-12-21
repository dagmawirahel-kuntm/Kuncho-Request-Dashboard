import { lazy, type ComponentType } from 'react'

// A page loaded the first time it is opened. If its file can't be fetched —
// usually because a new version was deployed while the tab was open and the
// old file is gone — reload to pick up the new version instead of leaving the
// page stuck. It reloads at most once a minute, so a real outage doesn't loop;
// then the page's error screen (RouteError) offers a reload by hand.
const RELOADED_AT = 'kuncho-page-reload-at'
const AGAIN_AFTER = 60_000

export function lazyPage<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load()
    } catch (e) {
      let last = 0
      try { last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0) } catch { /* private mode */ }
      if (Date.now() - last > AGAIN_AFTER) {
        try { sessionStorage.setItem(RELOADED_AT, String(Date.now())) } catch { /* private mode */ }
        window.location.reload()
        return new Promise<{ default: T }>(() => {})
      }
      throw e
    }
  })
}

/** A page's code that could not be loaded (Chrome, Firefox and Safari each say it their own way). */
export function isPageLoadError(e: unknown) {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e ?? '')
  return /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Load failed/i.test(m)
}
