/**
 * Absolute URL for backend-served files (media, article resources, exports).
 *
 * The web build calls the backend through the same origin (``/api``), but the
 * Tauri desktop build serves the UI from tauri://localhost, where a relative
 * ``/api/...`` would resolve against the webview instead of the sidecar.
 */
const configured = (import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? ''
export const API_BASE = (configured || '/api').replace(/\/$/, '')

export function apiUrl(path: string): string {
  if (!path) return path
  if (/^https?:\/\//i.test(path) || path.startsWith('blob:') || path.startsWith('data:')) return path
  if (path.startsWith('/api/')) return `${API_BASE}${path.slice('/api'.length)}`
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`
}
