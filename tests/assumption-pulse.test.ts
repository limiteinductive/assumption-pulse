import { expect, mock, test } from 'claude-code/testing'
import { DIMENSIONS, LENSES, buildForkPrompt, sampleCandidateLenses } from '../hooks/ontology.js'
import {
  MAX_QUEUE_SIZE,
  buildWhisper,
  enqueueCards,
  formatLedgerForAgent,
  isDuplicateCard,
  parseForkResponse,
  placeCardSlots,
  pruneStaleCards,
  rotateJsonl,
} from '../hooks/cards.js'

const PANE_BASE = {
  plugin: 'assumption-pulse',
  component: 'Pane',
  requestId: 'assumption-pulse',
  viewport: { columns: 120, rows: 36 },
  props: {
    title: 'Assumptions',
    isFocused: true,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 24 },
    view: {},
  },
} as const

const ABOVE_PROMPT_DESKTOP = {
  plugin: 'assumption-pulse',
  component: 'AbovePrompt',
  surface: 'desktop',
  viewport: { columns: 120, rows: 36 },
  props: {
    bodyColumns: 80,
    isCollapsed: false,
  },
} as const

function setupBaseStubs(
  on: any,
  {
    openPlaced = true,
    sessionIdRef = { value: 'sess-test-1' },
    initialStore = new Map<string, any>(),
    failStoreRead = false,
  } = {},
) {
  const clock = mock.clock(on, { now: 100_000 })
  const store = initialStore
  const openCalls: any[] = []

  on('session.start', () => ({ cwd: '/work' }))
  on('classic.SessionStart', () => ({}))
  on('session.id', () => ({ value: sessionIdRef.value }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({
    value: { tool: 'mcp__assumption-pulse__check_assumptions' },
  }))
  on('store.get', (_$: any, e: any) => {
    if (failStoreRead) return { deny: 'simulated store read error' }
    return { value: store.get(e.key) }
  })
  on('store.set', (_$: any, e: any) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_$: any, e: any) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('env.get', () => ({ value: undefined }))
  on('ui.open', (_$: any, e: any) => {
    openCalls.push(e)
    return { value: { isPlaced: openPlaced } }
  })
  on('ui.panes', () => ({ value: openPlaced ? [{ id: 'assumption-pulse' }] : [] }))
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text, context: e.context }))
  return { clock, store, openCalls }
}

function makeCardJson(overrides: Record<string, any> = {}) {
  return {
    title: 'Session storage durability',
    poleA: 'Quick JSON file for now, revisit if multi-user',
    poleB: 'SQLite schema with migrations from day one',
    agentLeaning: 'A',
    lens: 'durability-intent',
    dimension: 'horizon',
    fingerprint: 'session storage durability',
    grounding: 'Edit src/store.ts',
    ifOther: 'introduce SQLite migrations in src/store.ts',
    ...overrides,
  }
}

// --- Pure unit tests ---

test('ontology has 8 unique dimensions and 40 unique lenses', () => {
  expect(DIMENSIONS).toHaveLength(8)
  expect(LENSES).toHaveLength(40)
  const dimIds = new Set(DIMENSIONS.map((d) => d.id))
  const lensIds = new Set(LENSES.map((l) => l.id))
  expect(dimIds.size).toBe(8)
  expect(lensIds.size).toBe(40)
  for (const l of LENSES) {
    expect(dimIds.has(l.dimension)).toBe(true)
  }
})

test('8-bag sampler never repeats consecutive dimensions across 50 bag refills', () => {
  let state: any = { dimensionBag: [], lastDimension: null, lensCounts: {} }
  let prevDim: string | null = null

  let seed = 42
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }

  for (let batch = 0; batch < 50; batch += 1) {
    const res = sampleCandidateLenses(state, { count: 3, highTension: batch % 2 === 1, rng })
    expect(res.lenses).toHaveLength(3)
    const batchDims = res.lenses.map((l) => l.dimension)
    expect(new Set(batchDims).size).toBe(3)
    if (prevDim !== null) {
      expect(batchDims[0]).not.toBe(prevDim)
    }
    if (batch % 2 === 1) {
      for (const l of res.lenses) {
        expect(l.tension).toBe('high')
      }
    }
    prevDim = batchDims[batchDims.length - 1]
    state = res.nextState
  }
})

test('parseForkResponse drops boilerplate with trailing-period prose, rejects invented lenses, and dedupes by ifOther', () => {
  const raw =
    '```json\n' +
    JSON.stringify({
      cards: [
        {
          title: 'Add error handling everywhere',
          poleA: 'Wrap everything in try/catch',
          poleB: 'Let exceptions crash',
          agentLeaning: 'A',
          lens: 'failure-experience',
          dimension: 'values',
          fingerprint: 'error handling',
          grounding: 'General best practice.',
          ifOther: 'remove try/catch blocks',
        },
        {
          title: 'CSV importer lifespan',
          poleA: 'Treat as one-off migration hack to delete after import',
          poleB: 'Build reusable importer with schema checks for repeat runs',
          agentLeaning: 'A',
          lens: 'made-up-lens-id',
          dimension: 'made-up-dim',
          fingerprint: 'csv importer durability',
          grounding: 'scripts/import-csv.ts',
          ifOther: 'add reusable CLI flags and schema validation to scripts/import-csv.ts',
        },
      ],
    }) +
    '\n```'

  const parsed = parseForkResponse(raw, { fallbackLens: LENSES[0] })
  expect(parsed).toHaveLength(1)
  expect(parsed[0].title).toBe('CSV importer lifespan')
  expect(parsed[0].lens).toBe(LENSES[0].id)
  expect(parsed[0].dimension).toBe(LENSES[0].dimension)

  const nearDup = {
    ...parsed[0],
    title: 'Completely different headline',
    fingerprint: 'unrelated tag',
    ifOther: 'add reusable CLI flags and schema validation to scripts/import-csv.ts',
  }
  expect(isDuplicateCard(nearDup, parsed)).toBe(true)
})

test('PRD slot placement prevents agentLeaning from camping in the same slot 3x in a row', () => {
  let prd: any = { lastAgentSlot: null, sameSlotStreak: 0, alignedStreak: 0 }
  const slots: string[] = []
  const stubbornRng = () => 0.99

  for (let i = 0; i < 8; i += 1) {
    const res = placeCardSlots(
      { title: `Card ${i}`, poleA: 'Option one', poleB: 'Option two', agentLeaning: 'A' },
      prd,
      stubbornRng,
    )
    slots.push(res.card.agentLeaning)
    prd = res.nextPrdState
  }

  for (let i = 2; i < slots.length; i += 1) {
    const threeSame = slots[i] === slots[i - 1] && slots[i - 1] === slots[i - 2]
    expect(threeSame).toBe(false)
  }
})

test('queue cap, staleness expiry, rotateJsonl newline boundary, and ledger scopes', () => {
  const base = [1, 2, 3, 4].map((n) => ({ id: `c-${n}`, createdTurn: 1, createdStep: n }))
  const { kept, dropped } = enqueueCards(
    base,
    [{ id: 'c-5', createdTurn: 2, createdStep: 5 }],
    MAX_QUEUE_SIZE,
  )
  expect(kept.map((c) => c.id)).toEqual(['c-2', 'c-3', 'c-4', 'c-5'])
  expect(dropped.map((c) => c.id)).toEqual(['c-1'])

  const pruned = pruneStaleCards(kept, { currentTurn: 4, currentStep: 6 })
  expect(pruned.expired.map((c) => c.id)).toEqual(['c-2', 'c-3', 'c-4'])
  expect(pruned.kept.map((c) => c.id)).toEqual(['c-5'])

  // rotateJsonl never leaves a partial JSON line at the start
  const lines = Array.from({ length: 20 }, (_, i) => JSON.stringify({ idx: i, pad: 'xxxxxxxxxx' }) + '\n').join('')
  const rotated = rotateJsonl(lines, 180)
  for (const line of rotated.trim().split('\n')) {
    expect(() => JSON.parse(line)).not.toThrow()
  }

  // Ledger scopes: notable vs recent vs all
  const agreed = { ...makeCardJson(), id: 'c-1', answer: 'A', note: '', whisperConsumed: false }
  const diverged = { ...makeCardJson({ title: 'Second' }), id: 'c-2', answer: 'B', note: '', whisperConsumed: false }
  const agreedNewest = { ...makeCardJson({ title: 'Third' }), id: 'c-3', answer: 'A', note: '', whisperConsumed: false }
  const all = [agreed, diverged, agreedNewest]

  expect(buildWhisper([agreed])).toBeNull()
  expect(formatLedgerForAgent(all, { scope: 'notable' }).returnedIds).toEqual(['c-2'])
  expect(formatLedgerForAgent(all, { scope: 'recent', limit: 2 }).returnedIds).toEqual(['c-3', 'c-2'])
  expect(formatLedgerForAgent(all, { scope: 'all', limit: 2 }).returnedIds).toEqual(['c-2', 'c-3'])
})

test('buildForkPrompt includes durability triad, compact catalog, and fast-answer instruction', () => {
  const prompt = buildForkPrompt({
    recentEvents: ['Edit src/auth.ts'],
    coveredItems: [{ fingerprint: 'jwt statelessness', ifOther: 'switch to server sessions' }],
    suggestedLenses: [{ id: 'durability-intent', dimension: 'horizon', probe: 'What lifespan tier?' }],
    highTension: true,
    reason: 'tool-interval',
  })
  expect(prompt).toContain('minimal deliberation')
  expect(prompt).toContain('Valid lens ids by dimension:')
  expect(prompt).toContain('pragmatic shortcut')
  expect(prompt).toContain('[jwt statelessness] -> if flipped: switch to server sessions')
  expect(prompt).toContain('Tension boost')
})

// --- Full Mod integration & regression tests ---

test('end-to-end: subagents ignored, Option D whisper consumed once, check_assumptions marks consumed', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkCalls = 0

  on('model.fork', () => {
    forkCalls += 1
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({ cards: [makeCardJson()] }),
        usage: {
          input_tokens: 50,
          output_tokens: 90,
          cache_read_input_tokens: 12000,
          cache_creation_input_tokens: 400,
        },
      },
    }
  })

  on('tool.call', () => ({ result: 'ok' }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  // 4 subagent tool calls must NOT increment main step counter or trigger fork
  for (let i = 0; i < 4; i += 1) {
    await $.tool.call({ tool: 'Read', file_path: `sub${i}.ts`, agentId: 'sub-1' })
  }
  await clock.settle()
  expect(forkCalls).toBe(0)

  // 4 main-agent tool calls trigger 1 fork
  for (let i = 0; i < 4; i += 1) {
    await $.tool.call({ tool: 'Edit', file_path: `src/file${i}.ts` })
  }
  await clock.settle()
  expect(forkCalls).toBe(1)

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Session storage durability/ })).toBeDefined()
  await ui.press({ key: 'pick-depends' })
  await clock.advance(400)
  expect(await ui.find({ type: 'Text', text: /Last: depends · agent leaning:/ })).toBeDefined()
  await ui.unmount()

  // Subagent tool call must NOT consume the main agent's whisper
  const subRes = await $.tool.call({ tool: 'Read', file_path: 'sub.ts', agentId: 'sub-1' })
  expect(subRes.context).toBeUndefined()

  // Main-agent call to check_assumptions returns ledger AND marks notable cards consumed
  const pullRes = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'notable',
  })
  expect(pullRes.result).toContain('Session storage durability')

  // Therefore the next main-agent tool call does NOT re-whisper what Claude just read
  const afterPullRes = await $.tool.call({ tool: 'Read', file_path: 'src/store.ts' })
  expect(afterPullRes.context).toBeUndefined()
})

test('Note on card 2 after answering card 1 attaches to card 2 (not card 1) and preserves draft across redraw', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  on('tool.call', () => ({ result: 'ok' }))

  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            title: 'Card One',
            fingerprint: 'sqlite migrations',
            ifOther: 'add sqlite schema migrations',
          }),
          makeCardJson({
            title: 'Card Two',
            fingerprint: 'cli flag deprecation',
            ifOther: 'keep legacy command flag',
          }),
        ],
      }),
    },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  // Answer Card One first
  await ui.press({ key: 'pick-a' })
  await clock.advance(400)

  // Now Card Two is visible; press Note, type partial draft, survive a redraw, then submit
  expect(await ui.find({ type: 'Text', text: /Card Two/ })).toBeDefined()
  await ui.press({ key: 'add-note' })
  await ui.input({ key: 'note-input', text: 'partial draft', kind: 'change' })
  // Trigger a redraw via turn.start
  await $.turn.start({ turnId: 't-redraw' })
  await ui.input({ key: 'note-input', text: 'only for card two' })
  await ui.unmount()

  // Verify Card Two got the note and Card One did NOT
  const ledger = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'all',
  })
  expect(ledger.result).toContain('Card Two')
  expect(ledger.result).toContain('only for card two')
  expect(ledger.result).not.toMatch(/Card One[\s\S]*only for card two/)
})

test('in-flight fork crossing /clear is discarded and does not pollute the new session ledger', async ($, on) => {
  const sessionIdRef = { value: 'sess-old' }
  const { clock, store } = setupBaseStubs(on, { sessionIdRef })
  let resolveOldFork: ((v: any) => void) | null = null

  on('model.fork', () => {
    return new Promise((resolve) => {
      resolveOldFork = resolve
    })
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  expect(resolveOldFork).not.toBeNull()

  // Switch to a brand-new session via /clear while the old fork is still in flight
  sessionIdRef.value = 'sess-new'
  await $.classic.SessionStart({ source: 'clear' })

  // Now the old fork resolves
  resolveOldFork!({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [makeCardJson({ title: 'Stale old-session card' })],
      }),
    },
  })
  await clock.settle()

  // New session must NOT contain the stale card in UI or in store
  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Stale old-session card/ })).toBeUndefined()
  await ui.unmount()
  expect(store.get('ledger:sess-new')).toBeUndefined()
})

test('dropped prompt and /command do not consume Option D whisper; next real prompt receives it', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let dropNext = true

  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify({ cards: [makeCardJson()] }),
    },
  }))
  // Override prompt.submit stub by registering in a clean test below?
  // Register custom behavior here via dropNext toggle:
  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  await ui.press({ key: 'pick-depends' })
  await ui.unmount()

  // Slash command prompt must NOT consume the whisper
  const cmdPrompt = await $.prompt.submit({ text: '/status', command: 'status' })
  expect(cmdPrompt.context).toBeUndefined()

  // Next real user prompt receives the whisper once
  const realPrompt = await $.prompt.submit({ text: 'please proceed' })
  expect(Array.isArray(realPrompt.context)).toBe(true)
  expect(realPrompt.context[0]).toContain('Session storage durability')

  // Subsequent prompt does not repeat it
  const secondPrompt = await $.prompt.submit({ text: 'another question' })
  expect(secondPrompt.context).toBeUndefined()
  expect(dropNext).toBe(true)
})

test('dropped prompt.submit preserves whisper for the following accepted prompt', async ($, on) => {
  const clock = mock.clock(on, { now: 100_000 })
  const store = new Map<string, any>()
  let shouldDrop = true

  on('session.start', () => ({ cwd: '/work' }))
  on('session.id', () => ({ value: 'sess-drop' }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({
    value: { tool: 'mcp__assumption-pulse__check_assumptions' },
  }))
  on('store.get', (_$: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_$: any, e: any) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('env.get', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'assumption-pulse' }] }))
  on('model.fork', () => ({
    value: { isAnswered: true, text: JSON.stringify({ cards: [makeCardJson()] }) },
  }))
  on('prompt.submit', (_$: any, e: any) => {
    if (shouldDrop) return { drop: 'blocked by guard' }
    return { text: e.text, context: e.context }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  await ui.press({ key: 'pick-depends' })
  await ui.unmount()

  const dropped = await $.prompt.submit({ text: 'bad prompt' })
  expect(dropped.drop).toBe('blocked by guard')

  shouldDrop = false
  const accepted = await $.prompt.submit({ text: 'good prompt' })
  expect(Array.isArray(accepted.context)).toBe(true)
  expect(accepted.context[0]).toContain('Session storage durability')
})

test('Undo reverts answer latency and alignedStreak; /assumptions clear clears undo', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkPrompts: string[] = []
  let probeIdx = 0

  on('model.fork', (_$: any, e: any) => {
    forkPrompts.push(e.prompt)
    probeIdx += 1
    if (probeIdx === 1) {
      return {
        value: {
          isAnswered: true,
          text: JSON.stringify({
            cards: [
              makeCardJson({
                title: 'Agree One',
                fingerprint: 'sqlite storage',
                ifOther: 'switch to postgres backend',
              }),
              makeCardJson({
                title: 'Agree Two',
                fingerprint: 'cli output json',
                ifOther: 'emit yaml instead of json',
              }),
            ],
          }),
        },
      }
    }
    return { value: { isAnswered: true, text: JSON.stringify({ cards: [] }) } }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  await clock.advance(2000)
  await ui.press({ key: 'pick-a' })
  await clock.advance(2000)
  await ui.press({ key: 'pick-a' })
  await clock.advance(500)
  await ui.press({ key: 'undo-last' })
  await ui.unmount()

  // Trigger a second fork: alignedStreak should have been reverted to <= 1 (no Tension boost)
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  expect(forkPrompts[1]).not.toContain('Tension boost')

  // /assumptions clear clears pending AND undo
  await $.command.run({ command: 'assumptions', args: 'clear' })
  const ui2 = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await ui2.find({ key: 'undo-last' })).toBeUndefined()
  await ui2.unmount()
})

test('full queue keeps probing: oldest card is pushed to the Log, restorable; navigation and Skip work', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkCalls = 0

  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => {
    forkCalls += 1
    const words = [
      ['Alpha', 'Bravo'],
      ['Charlie', 'Delta'],
    ][forkCalls - 1]
    if (words) {
      return {
        value: {
          isAnswered: true,
          text: JSON.stringify({
            cards: words.map((w) =>
              makeCardJson({ title: w, fingerprint: `${w} ${w}x ${w}y`, ifOther: `${w}1 ${w}2 ${w}3` }),
            ),
          }),
        },
      }
    }
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({
          cards: [makeCardJson({ title: 'Echo', fingerprint: 'echo logging verbosity', ifOther: 'silence echo output completely' })],
        }),
      },
    }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  expect(forkCalls).toBe(2)

  // Cards do not expire with time or tool steps; a full queue still probes.
  await clock.advance(30_000)
  for (let i = 0; i < 17; i += 1) {
    await $.tool.call({ tool: 'Read', file_path: `src/f${i}.ts` })
  }
  await clock.settle()
  expect(forkCalls).toBeGreaterThanOrEqual(3)

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  // Oldest (Alpha) was pushed out; Bravo is now first.
  expect(await ui.find({ type: 'Text', text: /^Bravo$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 of 4/ })).toBeDefined()

  // Navigate forward and back
  await ui.press({ key: 'nav-next' })
  expect(await ui.find({ type: 'Text', text: /^Charlie$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 of 4/ })).toBeDefined()
  await ui.press({ key: 'nav-prev' })
  expect(await ui.find({ type: 'Text', text: /^Bravo$/ })).toBeDefined()

  // Skip the card on screen
  await clock.advance(1000)
  await ui.press({ key: 'pick-skip' })
  expect(await ui.find({ type: 'Text', text: /^Charlie$/ })).toBeDefined()

  // Both the pushed-out and the skipped card sit in the Log with Restore
  await ui.press({ key: 'tab-log' })
  expect(await ui.find({ type: 'Text', text: /Alpha \(pushed out\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bravo$/ })).toBeDefined()
  const restores = await ui.findAll({ type: 'Button', text: 'Restore' })
  expect(restores).toHaveLength(2)

  // Restore puts the card back in front of the queue, on screen
  await ui.press({ key: (restores[0] as any).key })
  expect(await ui.find({ type: 'Text', text: /^Bravo$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 of 4/ })).toBeDefined()

  await ui.unmount()
})

test('store read failure disables writes (protects existing ledger) and nothing-to-fork is not counted', async ($, on) => {
  const { clock, store } = setupBaseStubs(on, { failStoreRead: true })

  on('model.fork', () => ({
    value: { isAnswered: false, reason: 'nothing-to-fork' },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  // Store must remain untouched after read failure
  expect(store.size).toBe(0)
  const statsRes = await $.command.run({ command: 'assumptions', args: 'stats' })
  expect(statsRes.text).toContain('store: degraded')
  expect(statsRes.text).toContain('Forks: 0')
})

test('opt-in evalLog writes valid per-session JSONL when enabled via userConfig', { options: { evalLog: true } }, async ($, on) => {
  const clock = mock.clock(on, { now: 100_000 })
  const store = new Map<string, any>()
  const files = new Map<string, string>()

  on('session.start', () => ({ cwd: '/work' }))
  on('session.id', () => ({ value: 'sess-eval-1' }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({
    value: { tool: 'mcp__assumption-pulse__check_assumptions' },
  }))
  on('store.get', (_$: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_$: any, e: any) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('env.get', (_$: any, e: any) => ({ value: e.name === 'HOME' ? '/Users/tester' : undefined }))
  on('fs.exists', (_$: any, e: any) => ({ value: files.has(e.path) }))
  on('fs.read', (_$: any, e: any) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_$: any, e: any) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'assumption-pulse' }] }))
  on('model.fork', () => ({
    value: { isAnswered: true, text: JSON.stringify({ cards: [makeCardJson()] }) },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const logPath = '/Users/tester/.claude/assumption-pulse-eval-sess-eval-1.jsonl'
  expect(files.has(logPath)).toBe(true)
  const record = JSON.parse(files.get(logPath)!.trim())
  expect(record.kind).toBe('fork')
  expect(record.sessionId).toBe('sess-eval-1')
})

test('unplaced pane shows bare-count AbovePrompt strip', async ($, on) => {
  const { clock } = setupBaseStubs(on, { openPlaced: false })
  on('model.fork', () => ({
    value: { isAnswered: true, text: JSON.stringify({ cards: [makeCardJson()] }) },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const band = await $.ui.mount(ABOVE_PROMPT_DESKTOP)
  expect(await band.find({ type: 'Text', text: /1 assumption/ })).toBeDefined()
  await band.unmount()
})

test('parallel tool calls at steps 4 & 5 still fire interval fork; simultaneous probes run only 1 fork', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkCalls = 0
  const pendingResolvers: Array<(v: any) => void> = []

  on('tool.call', () => {
    return new Promise((resolve) => {
      pendingResolvers.push(resolve)
    })
  })
  on('model.fork', () => {
    forkCalls += 1
    return new Promise((resolve) => {
      clock.sleep(100).then(() =>
        resolve({ value: { isAnswered: true, text: JSON.stringify({ cards: [] }) } }),
      )
    })
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  // Start 5 parallel tool calls before any of them resolve
  const calls = [1, 2, 3, 4, 5].map((n) => $.tool.call({ tool: 'Read', file_path: `p${n}.ts` }))
  // Wait for all 5 tool.call hooks to reach next(e)
  for (let tick = 0; tick < 20 && pendingResolvers.length < 5; tick += 1) {
    await Promise.resolve()
  }
  expect(pendingResolvers).toHaveLength(5)
  for (const r of pendingResolvers) r({ result: 'ok' })
  await Promise.all(calls)
  await clock.advance(200)
  expect(forkCalls).toBe(1)

  // Two simultaneous forced probes must only start 1 fork
  await Promise.all([
    $.command.run({ command: 'assumptions', args: 'probe' }),
    $.command.run({ command: 'assumptions', args: 'probe' }),
  ])
  await clock.advance(200)
  expect(forkCalls).toBe(2)
})

test('seeded ledger in $.store restores pending cards and stats across session reload', async ($, on) => {
  const seededStore = new Map<string, any>([
    [
      'ledger:sess-reload',
      {
        pending: [
          {
            ...makeCardJson({ title: 'Restored from store' }),
            id: 'c-99',
            createdTurn: 0,
            createdStep: 0,
            createdAt: 90_000,
          },
        ],
        answered: [],
        covered: [],
        stats: {
          forksRun: 3,
          forksEmpty: 1,
          cardsShown: 2,
          cardsAnswered: 1,
          cardsDiverged: 1,
          cardsExpired: 0,
          totalAnswerMs: 4000,
          cacheReadTokens: 8000,
          cacheCreateTokens: 200,
        },
        cardSeq: 99,
      },
    ],
  ])
  setupBaseStubs(on, {
    sessionIdRef: { value: 'sess-reload' },
    initialStore: seededStore,
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Restored from store/ })).toBeDefined()
  await ui.unmount()

  const statsRes = await $.command.run({ command: 'assumptions', args: 'stats' })
  expect(statsRes.text).toContain('Forks: 3')
  expect(statsRes.text).toContain('Cache read: 8000 tok')
})

test('You choose: delegates silently (no whisper) and is labelled in the full ledger', () => {
  const delegated = { ...makeCardJson(), id: 'c-1', answer: 'delegate', note: '', whisperConsumed: false }
  expect(buildWhisper([delegated])).toBeNull()
  expect(formatLedgerForAgent([delegated], { scope: 'notable' }).returnedIds).toEqual([])
  const all = formatLedgerForAgent([delegated], { scope: 'all' })
  expect(all.returnedIds).toEqual(['c-1'])
  expect(all.text).toContain('You choose (delegated to agent)')
})
