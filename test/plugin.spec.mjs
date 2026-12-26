import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, mountProjectionGuard } from '../lib/index.js'

const IMAGE = { type: 'image/offload', project() { return new Map() } }
const OTHER = { type: 'other/type', project() { return new Map() } }

/** Mirrors SessionStore.registerMessageProjection: first wins, second throws. */
class FakeStore {
  constructor() { this.projections = [] }

  get messageProjections() { return this.projections }

  registerMessageProjection(projection) {
    if (this.projections.some(item => item.type === projection.type)) {
      throw new Error(`session message projection "${projection.type}" is already registered`)
    }
    this.projections.push(projection)
    return async () => { this.projections.splice(this.projections.indexOf(projection), 1) }
  }
}

test('a duplicate registration is ignored instead of throwing and the first owner stays', async () => {
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store)
  const first = store.registerMessageProjection(IMAGE)
  assert.deepEqual(store.messageProjections, [IMAGE])
  const second = store.registerMessageProjection({ type: 'image/offload', project() { return new Map() } })
  assert.equal(typeof second, 'function')
  assert.deepEqual(store.messageProjections, [IMAGE], 'the first registration is still the only owner')
  assert.equal(store.messageProjections.length, 1)
  await second()
  assert.deepEqual(store.messageProjections, [IMAGE], 'disposing the ignored registration removes nothing')
  await first()
  assert.deepEqual(store.messageProjections, [])
  dispose()
})

test('the ignored registration logs one warning naming the type', () => {
  const lines = []
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store, undefined, message => lines.push(message))
  store.registerMessageProjection(IMAGE)
  store.registerMessageProjection(IMAGE)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /projection "image\/offload" is already registered; this registration is ignored/)
  dispose()
})

test('report false logs nothing for an ignored duplicate', () => {
  const lines = []
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store, { onDuplicate: 'ignore', report: false }, message => lines.push(message))
  store.registerMessageProjection(IMAGE)
  store.registerMessageProjection(IMAGE)
  assert.deepEqual(lines, [])
  dispose()
})

test('onDuplicate throw delegates to the original method and keeps its error', () => {
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store, { onDuplicate: 'throw', report: true })
  store.registerMessageProjection(IMAGE)
  assert.throws(() => store.registerMessageProjection(IMAGE), /already registered/)
  dispose()
})

test('a new type still goes through the original method and registers by fiber', async () => {
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store)
  store.registerMessageProjection(IMAGE)
  const free = store.registerMessageProjection(OTHER)
  assert.deepEqual(store.messageProjections, [IMAGE, OTHER], 'a distinct type reaches the original method')
  const ignored = store.registerMessageProjection(OTHER)
  assert.equal(typeof ignored, 'function', 'a duplicate of any type is answered, not thrown')
  assert.deepEqual(store.messageProjections, [IMAGE, OTHER])
  await free()
  assert.deepEqual(store.messageProjections, [IMAGE])
  dispose()
})

test('after the first owner disposes, the type is free and a later registration succeeds', async () => {
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store)
  const first = store.registerMessageProjection(IMAGE)
  await store.registerMessageProjection(IMAGE)
  await first()
  assert.deepEqual(store.messageProjections, [])
  const again = store.registerMessageProjection(OTHER)
  assert.deepEqual(store.messageProjections, [OTHER])
  await again()
  dispose()
})

test('a store whose messageProjections getter throws delegates to the original', () => {
  const store = new FakeStore()
  Object.defineProperty(store, 'messageProjections', { get() { throw new Error('unavailable') } })
  const dispose = mountProjectionGuard(store)
  store.registerMessageProjection(IMAGE)
  assert.throws(() => store.registerMessageProjection(IMAGE), /already registered/)
  dispose()
})

test('the disposer removes the own property and restores the prototype method', () => {
  const store = new FakeStore()
  const dispose = mountProjectionGuard(store)
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), true)
  dispose()
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), false)
  store.registerMessageProjection(IMAGE)
  assert.throws(() => store.registerMessageProjection(IMAGE), /already registered/)
})

test('a stale disposer does not remove a newer mount, and the outer disposer restores', () => {
  const store = new FakeStore()
  const outer = []
  const inner = []
  const first = mountProjectionGuard(store, { onDuplicate: 'ignore', report: true }, message => outer.push(message))
  const second = mountProjectionGuard(store, { onDuplicate: 'ignore', report: true }, message => inner.push(message))
  first()
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), true, 'the newer wrapper is still installed')
  store.registerMessageProjection(IMAGE)
  store.registerMessageProjection(IMAGE)
  assert.equal(inner.length, 1, 'the newer wrapper handles the duplicate')
  assert.equal(outer.length, 0)
  second()
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), true, 'disposing the inner mount restores the outer wrapper')
  store.registerMessageProjection(IMAGE)
  assert.equal(outer.length, 1, 'the restored outer wrapper handles duplicates again')
  first()
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), false, 'disposing the outer mount restores the prototype method')
  assert.throws(() => store.registerMessageProjection(IMAGE), /already registered/, 'the core first-wins throw is back')
})

test('apply shadows the service instance through a traced view and registers its disposer', () => {
  const store = new FakeStore()
  const view = { [Symbol.for('cordis.original')]: store }
  const effects = []
  const warns = []
  const pluginCtx = {
    sessions: view,
    get: name => (name === 'sessions' ? view : undefined),
    logger: { warn: message => warns.push(message) },
    effect: (factory) => { const dispose = factory(); effects.push(dispose); return dispose },
  }
  apply(pluginCtx, {})
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), true, 'the original instance is shadowed, not the view')
  store.registerMessageProjection(IMAGE)
  store.registerMessageProjection(IMAGE)
  assert.equal(store.messageProjections.length, 1)
  assert.equal(warns.length, 1)
  assert.equal(effects.length, 1)
  effects[0]()
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), false)
})

test('apply reads sessions through ctx.get when the property is absent', () => {
  const store = new FakeStore()
  const pluginCtx = {
    get: name => (name === 'sessions' ? store : undefined),
    effect: () => () => {},
  }
  apply(pluginCtx, {})
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), true)
})

test('apply does nothing when no sessions service is present or it has no method', () => {
  const pluginCtx = { get: () => undefined, effect: () => { throw new Error('must not register an effect') } }
  apply(pluginCtx, {})
  const bare = { get: () => ({}), effect: () => { throw new Error('must not register an effect') } }
  apply(bare, {})
})

test('apply rejects an unknown onDuplicate value before touching the store', () => {
  const store = new FakeStore()
  const pluginCtx = { sessions: store, get: () => store, effect: () => () => {} }
  assert.throws(() => apply(pluginCtx, { onDuplicate: 'merge' }), /onDuplicate/)
  assert.equal(Object.hasOwn(store, 'registerMessageProjection'), false)
})
