# @argszero/dsh-message-projection-guard

Keep a duplicate session message projection registration from throwing, so a plugin whose registration loses the first-wins race does not fail its fiber.

Answers [discussion #16602](https://github.com/deepseek-ai/deepseek-harness/discussions/16602).

## The gap

`SessionStore.registerMessageProjection` (`packages/core/session-store/src/index.ts:626-633`) refuses a second projection with the same `type`:

```ts
registerMessageProjection(projection: SessionMessageProjection): () => Promise<void> {
  if (this.projections.some(item => item.type === projection.type)) {
    throw new Error(`session message projection "${projection.type}" is already registered`)
  }
  return this.ctx.effect(() => { ... }, 'sessions.registerMessageProjection()')
}
```

The official `@deepseek-ai/dsh-compaction-image-offload` plugin registers `image/offload` in its `apply` (`packages/compaction/compaction-image-offload/src/index.ts:26`). A third-party plugin that registers the same type first wins, and the official registration throws. Its fiber ends `failed`. HMR (a file save) does not retry failed fibers, so after the user removes the duplicate registration by hand the projection has no owner; the next `Session.append` hits `_assertProjections` (`packages/core/session-store/src/surface.ts`) and throws `session message projection "image/offload" was removed or replaced`, which is a fatal load failure and exits the host with code 1.

## What the plugin does

Mounted, it shadows `registerMessageProjection` as an own property of the `sessions` service instance (`ctx.sessions` is a Cordis service; an own property wins over the prototype method however a view resolves the service). The wrapper:

1. Reads the store's `messageProjections` getter. If a projection with the incoming `type` is already registered, it logs one warning line (naming the type) and returns a no-op disposer (`async () => {}`). The original method is not called, so nothing throws and the first owner keeps its contribution; disposing the ignored registration removes nothing.
2. Delegates every other registration to the original method unchanged — the core first-wins rule and the fiber-owned disposal of the first owner are exactly what they were. Once the first owner disposes, the type is free again and a later registration succeeds.

The plugin does not touch `_assertProjections` and does not change what the store does when an owner is genuinely gone; it removes the duplicate-registration throw that starts the reported chain.

## Install

```sh
dsh plugin --profile <profile> add github:argszero/dsh-message-projection-guard#v0.1.0
```

The plugin ships its own Cordis patch (`cordis.patch.yml`), which inserts the `message-projection-guard` row. Restart the host after installing; the patch applies at the next launch.

## Configuration

```yaml
message-projection-guard:
  onDuplicate: ignore    # default ignore; throw keeps the core "already registered" error
  report: true           # default true; false logs no warning for ignored duplicates
```

Setting `onDuplicate: throw` makes the plugin a no-op (every call reaches the original method).

## Limits

- **First registration owns the type.** The ignored second registration's `project` function is never called. That is the same ownership the core picks today — this plugin only turns the second registrant's throw into a no-op — so if two plugins register the same type with different `project` logic, the one that loads first wins. Use `onDuplicate: throw` if you would rather see the error.
- **HMR not retrying failed fibers is core.** This plugin prevents the failed fiber from arising when the duplicate is what failed it; it cannot revive a fiber that already failed for another reason.
- **Verified on 0.3.0-rc.4 and 0.4.0-alpha.1.** `registerMessageProjection` is unchanged between the reported rc.4 line and the current tree; the peer range admits both.

## Tests

```sh
npm test
```

Runs the compiled `lib/` against Node's test runner; `pretest` builds with `tsc`.
