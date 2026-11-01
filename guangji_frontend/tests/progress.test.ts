import { test } from 'node:test'
import assert from 'node:assert/strict'
import { progressEvent } from '../src/lib/progress.ts'

test('both video and article requests carry the event capture time', () => {
  for (const payload of [{ position_seconds: 120 }, { anchor: { block: 'b1', offset: .2 } }]) {
    const before = Date.now()
    const result = progressEvent(payload)
    assert.ok(Date.parse(result.event_time) >= before)
    assert.ok(Date.parse(result.event_time) <= Date.now())
    assert.deepEqual({ ...result, event_time: undefined }, { ...payload, event_time: undefined })
    assert.equal('event_time' in payload, false)
  }
})

test('an already captured timestamp survives delayed/retried delivery', () => {
  const old = '2026-11-01T10:00:00.000Z'
  assert.equal(progressEvent({ position_seconds: 20, event_time: old }).event_time, old)
})
