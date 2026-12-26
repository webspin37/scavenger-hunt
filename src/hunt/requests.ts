import type { Dispatch, SetStateAction } from 'react'

export type SetError = Dispatch<SetStateAction<string>>

export const SUBMISSIONS_ERR =
  'Couldn’t load submissions. Check your connection and try again.'
export const JUDGES_ONLY = 'Judges only'
export const PERMISSION_ERR =
  'You no longer have permission to perform this action.'
export const CONNECTION_UNSURE =
  'Your request may have succeeded, but the connection was interrupted. '
  + 'Please refresh to verify.'

/** A load applies only when no later load has started. */
export function createLoadGate() {
  let latest = 0
  return {
    start() {
      latest += 1
      return latest
    },
    isCurrent(gen: number) {
      return gen === latest
    },
  }
}

/** Claims one action across all IDs until the caller releases it. */
export function claimAction(inflight: Set<string>, id: string): boolean {
  if (inflight.size > 0) return false
  inflight.add(id)
  return true
}

/** A lost connection can hide a successful write, even with a SQLSTATE. */
export function isUncertainFailure(error: unknown): boolean {
  const code = errorCode(error)
  if (code.startsWith('08') || code === '40003') return true
  const sqlState = /^[0-9A-Z]{5}$/.test(code) && /\d/.test(code)
  return !sqlState && !/^PGRST\d{3}$/.test(code)
}

export function isPermissionFailure(error: unknown): boolean {
  const code = errorCode(error)
  return code === '42501' || code === 'PGRST301'
}

/** Keep a refresh failure separate from the result of the write. */
export async function refreshQuietly(
  refresh: () => Promise<void>,
  notify?: (message: string) => void,
) {
  try {
    await refresh()
  } catch (refreshErr) {
    logFailure('Could not refresh hunt data', refreshErr)
    notify?.(SUBMISSIONS_ERR)
  }
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) return ''
  return String(error.code ?? '')
}

export function logFailure(what: string, detail: unknown) {
  console.error(what, detail)
}
