import assert from 'node:assert/strict'
import test from 'node:test'

import { hasProjection, normalizeConfig } from '../lib/index.js'

class Store {
  constructor(list) { this.list = list }

  get messageProjections() { return this.list }

  registerMessageProjection() { throw new Error('not called') }
}

test('normalizeConfig defaults to ignore and report on, and rejects bad values', () => {
  assert.deepEqual(normalizeConfig(), { onDuplicate: 'ignore', report: true })
  assert.deepEqual(normalizeConfig({ onDuplicate: 'throw' }), { onDuplicate: 'throw', report: true })
  assert.deepEqual(normalizeConfig({ report: false }), { onDuplicate: 'ignore', report: false })
  assert.throws(() => normalizeConfig({ onDuplicate: 'replace' }), /onDuplicate.*ignore.*throw/)
  assert.throws(() => normalizeConfig({ onDuplicate: 1 }), /onDuplicate.*ignore.*throw/)
  assert.throws(() => normalizeConfig({ report: 'no' }), /report.*boolean/)
})

test('hasProjection reads the messageProjections getter by type', () => {
  const image = { type: 'image/offload', project() { return new Map() } }
  assert.equal(hasProjection(new Store([image]), 'image/offload'), true)
  assert.equal(hasProjection(new Store([image]), 'other/type'), false)
  assert.equal(hasProjection(new Store([]), 'image/offload'), false)
})

test('hasProjection tolerates a missing, non-array or throwing getter', () => {
  assert.equal(hasProjection({ registerMessageProjection() {} }, 'image/offload'), false)
  assert.equal(hasProjection({ registerMessageProjection() {}, messageProjections: null }, 'image/offload'), false)
  const throwing = { registerMessageProjection() {}, get messageProjections() { throw new Error('interpreters unavailable') } }
  assert.equal(hasProjection(throwing, 'image/offload'), false)
})

test('hasProjection ignores null entries in the list', () => {
  assert.equal(hasProjection(new Store([null, { type: 'image/offload' }]), 'image/offload'), true)
  assert.equal(hasProjection(new Store([null]), 'image/offload'), false)
})
