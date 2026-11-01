export interface ProgressPayload {
  position_seconds?: number
  anchor?: Record<string, unknown>
  event_time?: string
}

/** Capture ordering when the event occurs, before its request can be delayed. */
export function progressEvent(payload: ProgressPayload): ProgressPayload & { event_time: string } {
  return { ...payload, event_time: payload.event_time ?? new Date().toISOString() }
}
