#!/usr/bin/env python3
"""Mutation arms: each arm breaks one behaviour in a scratch copy of src/index.ts
and checks that the named tests fail. The working src/ is restored afterwards."""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, 'src', 'index.ts')
TMP_ROOT = os.path.join(ROOT, 'redarm')

ARMS = [
    ('A1-double-registers-anyway', "return async () => {}", "return original.call(store, projection)", 'a duplicate registration is ignored'),
    ('A2-no-throw-mode', "if (settings.onDuplicate === 'throw') return original.call(store, projection)", "", 'onDuplicate throw delegates'),
    ('A3-no-warning', "if (settings.report) log?.(`message-projection-guard: projection \"${projection.type}\" is already registered; this registration is ignored`)", "", 'logs one warning naming the type'),
    ('A4-report-ignored', "if (settings.report) log?.(", "if (true) log?.(", 'report false logs nothing'),
    ('A5-stale-disposer-removes', "if (store.registerMessageProjection !== wrapper) return", "if (false) return", 'a stale disposer does not remove'),
    ('A6-outer-disposer-drops-wrapper', "if (hadOwn && previous !== undefined) {", "if (false) {", 'a stale disposer does not remove'),
    ('A7-no-instance-unwrap', "((view as Record<symbol, unknown>)[Symbol.for('cordis.original')] ?? view) as ProjectionStore", "view as ProjectionStore", 'apply shadows the service instance through a traced view'),
    ('A8-apply-without-effect', "host.effect(() => dispose)", "host.effect(() => () => {})", 'apply shadows the service instance through a traced view'),
    ('A9-no-delegation-for-new-type', "    return original.call(store, projection)\n  }", "    return async () => {}\n  }", 'a new type still goes through the original method'),
    ('A10-hasProjection-throws', "  try {\n    list = store.messageProjections\n  } catch {\n    return false\n  }", "  list = store.messageProjections", 'messageProjections getter throws delegates'),
    ('A11-entry-without-ctx-get', "const view = host.sessions ?? host.get('sessions')", "const view = host.sessions", 'apply reads sessions through ctx.get'),
]

env = dict(os.environ)
env['PATH'] = '/Users/argszero/.asdf/installs/nodejs/26.5.0/bin:' + env.get('PATH', '')

with open(SRC, 'r', encoding='utf-8') as f:
    original = f.read()

failures = []
try:
    for arm, old, new, expected in ARMS:
        if old not in original:
            print(f'{arm}: PATTERN NOT FOUND: {old!r}')
            failures.append(arm)
            continue
        mutated = original.replace(old, new, 1)
        work = os.path.join(TMP_ROOT, arm)
        shutil.rmtree(work, ignore_errors=True)
        shutil.copytree(SRC.rsplit('/', 1)[0], os.path.join(work, 'src'))
        with open(os.path.join(work, 'src', 'index.ts'), 'w', encoding='utf-8') as f:
            f.write(mutated)
        shutil.copy(os.path.join(ROOT, 'tsconfig.json'), work)
        subprocess.run(['npx', 'tsc'], cwd=work, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.copytree(os.path.join(work, 'lib'), os.path.join(ROOT, 'lib'), dirs_exist_ok=True)
        run = subprocess.run(['node', '--test', 'test/*.spec.mjs'], cwd=ROOT, env=env, capture_output=True, text=True)
        out = run.stdout + run.stderr
        failed = sorted({line.split('✖ ', 1)[1].split(' (', 1)[0].strip() for line in out.splitlines()
                         if line.strip().startswith('✖ ') and '(' in line})
        hit = [name for name in failed if expected in name]
        status = 'CAUGHT' if hit and run.returncode != 0 else 'SURVIVED'
        print(f'{arm}: {status} ({len(failed)} failed) hit={hit[:2]}')
        if status != 'CAUGHT':
            failures.append(arm)
finally:
    with open(SRC, 'w', encoding='utf-8') as f:
        f.write(original)
    subprocess.run(['npx', 'tsc'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shutil.rmtree(TMP_ROOT, ignore_errors=True)

print('FAILED ARMS:', failures if failures else 'none')
sys.exit(1 if failures else 0)
