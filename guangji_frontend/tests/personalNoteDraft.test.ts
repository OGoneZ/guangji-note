import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearSavedDraft, draftKey, readNoteDraft, writeNoteDraft, type DraftStorage } from '../src/lib/personalNoteDraft.ts'

function storage(): DraftStorage {
  const values = new Map<string, string>()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value) }, removeItem: key => { values.delete(key) } }
}

test('empty edits and drafts from separate items/backends survive round-trip', () => {
  const db = storage()
  for (const [scope, id, content] of [['a', 'one', ''], ['a', 'two', 'second'], ['b', 'one', 'another server']]) {
    assert.equal(writeNoteDraft(draftKey(scope, id), content, db), true)
    assert.equal(readNoteDraft(draftKey(scope, id), db).content, content)
  }
})

test('a slow completed save cannot delete a newer draft', () => {
  const db = storage(), key = draftKey('race', 'one')
  writeNoteDraft(key, 'submitted', db)
  writeNoteDraft(key, 'typed while saving', db)
  clearSavedDraft(key, 'submitted', db)
  assert.equal(readNoteDraft(key, db).content, 'typed while saving')
  clearSavedDraft(key, 'typed while saving', db)
  assert.equal(readNoteDraft(key, db).content, undefined)
})

test('restricted storage preserves an in-memory fallback and reports it honestly', () => {
  const db: DraftStorage = { getItem() { throw Error('restricted') }, setItem() { throw Error('quota') }, removeItem() { throw Error('restricted') } }
  const key = draftKey('restricted', 'one')
  assert.equal(writeNoteDraft(key, 'keep me', db), false)
  assert.deepEqual(readNoteDraft(key, db), { content: 'keep me', persisted: false })
  clearSavedDraft(key, 'old request', db)
  assert.equal(readNoteDraft(key, db).content, 'keep me')
})

test('malformed persisted drafts do not crash the editor', () => {
  const db = storage(), key = draftKey('corrupted', 'one')
  db.setItem(key, '{invalid')
  assert.equal(readNoteDraft(key, db).content, undefined)
})

test('a quota failure does not restore an older disk copy over newer typing', () => {
  const db = storage(), key = draftKey('quota-after-write', 'one')
  writeNoteDraft(key, 'older disk copy', db)
  db.setItem = () => { throw Error('quota') }
  writeNoteDraft(key, 'newer in-memory typing', db)
  assert.deepEqual(readNoteDraft(key, db), { content: 'newer in-memory typing', persisted: false })
  clearSavedDraft(key, 'newer in-memory typing', db)
  assert.equal(readNoteDraft(key, db).content, undefined, 'successful server save also clears the superseded disk draft')
})
