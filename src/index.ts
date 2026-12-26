/**
 * Keep a duplicate session message projection registration from throwing.
 *
 * In dsh 0.3.0-rc.4 the official `@deepseek-ai/dsh-compaction-image-offload`
 * plugin registers the `image/offload` message projection in its `apply`
 * (`packages/compaction/compaction-image-offload/src/index.ts:26`). A
 * third-party plugin can register the same type first; the first registration
 * wins and the second throws `session message projection "image/offload" is
 * already registered` (`packages/core/session-store/src/index.ts:626-633`).
 * When the loser is an official fiber, that fiber ends failed, HMR does not
 * retry failed fibers, and after the duplicate is removed the projection has
 * no owner: the next `Session.append` throws `was removed or replaced`
 * (`packages/core/session-store/src/surface.ts`) and the host exits 1.
 *
 * This plugin shadows `registerMessageProjection` as an own property of the
 * `sessions` service instance (Cordis resolves methods on the instance, so an
 * own property wins whatever view resolved the service). A registration whose
 * `type` is already present returns a no-op disposer instead of reaching the
 * original method, so the loser's fiber stays active and nobody's disposer
 * removes the first owner. Every other registration — and every
 * `onDuplicate: 'throw'` call — is delegated to the original method unchanged.
 *
 * @module @argszero/dsh-message-projection-guard
 */

import type {} from '@deepseek-ai/cordis'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'message-projection-guard'

/** The plugin shadows the session store: without it there is no projection registry to guard. */
export const inject = ['sessions']

/** What the loader entry may pass. */
export interface Config {
  /** `ignore` (default) returns a no-op disposer for a duplicate type; `throw` keeps the core error. */
  onDuplicate?: 'ignore' | 'throw'
  /** Log one warning line per ignored duplicate registration; defaults to `true`. */
  report?: boolean
}

/** Resolved configuration. */
export interface Settings {
  readonly onDuplicate: 'ignore' | 'throw'
  readonly report: boolean
}

/** The slice of one message projection this plugin reads. */
export interface ProjectionLike {
  readonly type: string
  project(...args: unknown[]): unknown
}

/** The slice of the session store service this plugin wraps. */
export interface ProjectionStore {
  registerMessageProjection(projection: ProjectionLike): () => Promise<void>
  readonly messageProjections?: readonly ProjectionLike[]
  ctx?: unknown
}

/**
 * Resolve configuration.
 * @param config - what the loader entry passed.
 * @returns the resolved settings; duplicates are ignored and reported by default.
 * @throws when `onDuplicate` is not `ignore` or `throw`, or `report` is not a boolean.
 */
export function normalizeConfig(config: Config = {}): Settings {
  const onDuplicate = config.onDuplicate ?? 'ignore'
  if (onDuplicate !== 'ignore' && onDuplicate !== 'throw') {
    throw new Error(`message-projection-guard: \`onDuplicate\` must be "ignore" or "throw", got ${String(config.onDuplicate)}`)
  }
  const report = config.report ?? true
  if (typeof report !== 'boolean') {
    throw new Error(`message-projection-guard: \`report\` must be a boolean, got ${String(config.report)}`)
  }
  return { onDuplicate, report }
}

/**
 * Whether a projection of this event type is already registered, read from
 * the store's `messageProjections` getter. A store whose getter is absent or
 * throws is treated as "unknown", so the original method decides.
 * @param store - the session store instance.
 * @param type - the event type to look for.
 * @returns true when one registered projection carries this type.
 */
export function hasProjection(store: ProjectionStore, type: string): boolean {
  let list: readonly ProjectionLike[] | undefined
  try {
    list = store.messageProjections
  } catch {
    return false
  }
  return Array.isArray(list) && list.some(item => item !== null && typeof item === 'object' && item.type === type)
}

/**
 * Install the duplicate-tolerant `registerMessageProjection` on one session
 * store instance.
 *
 * A registration whose `type` is already owned is answered with a no-op
 * disposer and never reaches the original method: the first owner keeps its
 * contribution, and disposing the ignored registration removes nothing. Any
 * other registration is delegated unchanged, so the core first-wins rule and
 * the fiber-owned disposal of the first owner are exactly what they were.
 *
 * @param store - the sessions service instance.
 * @param settings - resolved configuration.
 * @param log - optional diagnostic sink for ignored duplicates.
 * @returns the disposer that restores the previous method.
 */
export function mountProjectionGuard(
  store: ProjectionStore,
  settings: Settings = normalizeConfig(),
  log?: (message: string) => void,
): () => void {
  const original = store.registerMessageProjection
  const hadOwn = Object.hasOwn(store, 'registerMessageProjection')
  const previous = hadOwn ? original : undefined

  const wrapper = function registerMessageProjection(projection: ProjectionLike): () => Promise<void> {
    if (projection !== null && typeof projection === 'object' && typeof projection.type === 'string'
      && hasProjection(store, projection.type)) {
      if (settings.onDuplicate === 'throw') return original.call(store, projection)
      if (settings.report) log?.(`message-projection-guard: projection "${projection.type}" is already registered; this registration is ignored`)
      return async () => {}
    }
    return original.call(store, projection)
  }

  Object.defineProperty(store, 'registerMessageProjection', {
    value: wrapper,
    writable: true,
    configurable: true,
    enumerable: false,
  })

  return () => {
    // Identity is the test: a stale disposer must not remove a newer wrapper.
    if (store.registerMessageProjection !== wrapper) return
    if (hadOwn && previous !== undefined) {
      Object.defineProperty(store, 'registerMessageProjection', {
        value: previous,
        writable: true,
        configurable: true,
        enumerable: false,
      })
      return
    }
    delete (store as Partial<ProjectionStore>).registerMessageProjection
  }
}

/** The Cordis context slice this plugin uses. */
interface PluginContext {
  sessions?: unknown
  get(name: string): unknown
  effect(factory: () => () => void): unknown
  logger?: { warn?(message: string): void }
}

/**
 * Install the duplicate-tolerant projection registration for as long as this
 * plugin is mounted.
 * @param ctx - the plugin context.
 * @param config - what the loader entry passed.
 */
export function apply(ctx: unknown, config: Config = {}): void {
  const settings = normalizeConfig(config)
  const host = ctx as PluginContext
  const view = host.sessions ?? host.get('sessions')
  if (view === undefined) return
  // A traced view rebinds `ctx`; the method must be shadowed on the instance every view resolves to.
  const store = ((view as Record<symbol, unknown>)[Symbol.for('cordis.original')] ?? view) as ProjectionStore
  if (store === null || typeof store !== 'object' || typeof store.registerMessageProjection !== 'function') return
  const dispose = mountProjectionGuard(store, settings, message => host.logger?.warn?.(message))
  host.effect(() => dispose)
}
