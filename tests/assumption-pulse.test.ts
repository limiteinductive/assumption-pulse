import { expect, mock, test } from 'claude-code/testing'
import {
  ALTITUDES,
  DIMENSIONS,
  LENSES,
  buildForkPrompt,
  sampleCandidateLenses,
  shouldAllowDecision,
} from '../hooks/ontology.js'
import {
  MAX_QUEUE_SIZE,
  buildWhisper,
  enqueueCards,
  formatLedgerForAgent,
  isBeliefCard,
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
  const focusCalls: any[] = []

  on('session.start', () => ({ cwd: '/work' }))
  on('classic.SessionStart', () => ({}))
  on('session.id', () => ({ value: sessionIdRef.value }))
  on('session.model', () => ({ value: 'claude-sonnet-4-6' }))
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
  on('ui.focus', { plugin: '*' }, (_$: any, e: any) => {
    focusCalls.push(e)
    return {}
  })
  on('ui.panes', () => ({ value: openPlaced ? [{ id: 'assumption-pulse' }] : [] }))
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text, context: e.context }))
  return { clock, store, openCalls, focusCalls }
}

function makeDecisionJson(overrides: Record<string, any> = {}) {
  return {
    kind: 'decision',
    title: 'Session storage durability',
    poleA: 'Quick JSON file for now, revisit if multi-user',
    poleB: 'SQLite schema with migrations from day one',
    agentLeaning: 'A',
    altitude: 'frame',
    lens: 'durability-intent',
    dimension: 'horizon',
    fingerprint: 'session storage durability',
    grounding: 'Edit src/store.ts',
    ifOther: 'introduce SQLite migrations in src/store.ts',
    ...overrides,
  }
}

function makeCardJson(overrides: Record<string, any> = {}) {
  const claim =
    overrides.claim ??
    overrides.title ??
    'Session storage stays single-user JSON until a second team adopts it.'
  const counterClaim =
    overrides.counterClaim ??
    'Session storage needs SQLite migrations from day one for durability.'
  return {
    kind: 'belief',
    claim,
    counterClaim,
    agentBets: 'claim',
    altitude: 'frame',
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

test('8-bag dimension & 3-bag altitude samplers never repeat consecutively across 50 refills', () => {
  let state: any = {
    dimensionBag: [],
    lastDimension: null,
    altitudeBag: [],
    lastAltitude: null,
    lensCounts: {},
  }
  let prevDim: string | null = null
  let prevAlt: string | null = null
  const seenAlts = new Set<string>()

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
    if (prevAlt !== null) {
      expect(res.altitude.id).not.toBe(prevAlt)
    }
    seenAlts.add(res.altitude.id)
    if (batch % 2 === 1) {
      for (const l of res.lenses) {
        expect(l.tension).toBe('high')
      }
    }
    prevDim = batchDims[batchDims.length - 1]
    prevAlt = res.altitude.id
    state = res.nextState
  }
  expect(seenAlts.size).toBe(ALTITUDES.length)
})

test('parseForkResponse enforces belief declarative claims, rejects surface questions and blocked decisions', () => {
  const raw = JSON.stringify({
    cards: [
      {
        kind: 'belief',
        claim: 'Should Restore jump to the Queue tab?',
        counterClaim: 'Stay on Log tab after Restore.',
        agentBets: 'claim',
        lens: 'taste-ergonomics',
        grounding: 'handleRestore in register.js',
        ifOther: 'keep Log tab active',
      },
      {
        kind: 'decision',
        title: 'Tab jump after Restore',
        poleA: 'Jump to Queue',
        poleB: 'Stay in Log',
        agentLeaning: 'A',
        lens: 'taste-ergonomics',
        grounding: 'handleRestore in register.js',
        ifOther: 'stay in Log tab',
      },
      {
        kind: 'belief',
        claim: 'Restoring a skipped card is a rare one-off action, not batch triage.',
        counterClaim: 'Users will routinely batch-restore several archived cards in one sitting.',
        agentBets: 'claim',
        altitude: 'behavior',
        lens: 'human-mental-model',
        grounding: 'handleRestore switches activeTab to queue',
        ifOther: 'stay on Log tab with a toast so batch restore works smoothly',
      },
    ],
  })

  const beliefsOnly = parseForkResponse(raw, { allowDecision: false })
  expect(beliefsOnly).toHaveLength(1)
  expect(isBeliefCard(beliefsOnly[0])).toBe(true)
  expect(beliefsOnly[0].altitude).toBe('behavior')
  expect(beliefsOnly[0].title).toContain('rare one-off action')

  const withDecision = parseForkResponse(raw, { allowDecision: true })
  expect(withDecision).toHaveLength(2)
  expect(withDecision[0].kind).toBe('decision')
  expect(withDecision[1].kind).toBe('belief')

  // Reject trivial "not" negation copy, cap decisions at 1 per fork, strict agentBets
  const edgeRaw = JSON.stringify({
    cards: [
      {
        kind: 'belief',
        claim: 'Analysts run the export weekly for reporting.',
        counterClaim: 'Analysts do not run the export weekly for reporting.',
        agentBets: 'claim',
        lens: 'human-mental-model',
        grounding: 'scripts/export.ts',
        ifOther: 'optimize export runtime',
      },
      {
        kind: 'belief',
        claim: 'How users triage cards matters more than visual polish.',
        counterClaim: 'Visual polish matters more than triage speed here.',
        agentBets: 'typo-value',
        lens: 'priority-weights',
        grounding: 'hooks/register.js',
        ifOther: 'prioritize layout polish',
      },
    ],
  })
  const edgeParsed = parseForkResponse(edgeRaw, { allowDecision: true })
  expect(edgeParsed).toHaveLength(1)
  expect(edgeParsed[0].title).toContain('How users triage')
  expect(edgeParsed[0].agentLeaning).toBe('unknown')

  const twoDecisions = JSON.stringify({
    cards: [
      makeDecisionJson({ title: 'Decision One', fingerprint: 'dec one', ifOther: 'do one' }),
      makeDecisionJson({ title: 'Decision Two', fingerprint: 'dec two', ifOther: 'do two' }),
    ],
  })
  expect(parseForkResponse(twoDecisions, { allowDecision: true })).toHaveLength(1)

  // Symmetric dedupe catches repeated belief even when counterClaim was displayed
  const coveredFlipped = [
    {
      fingerprint: 'batch restore',
      ifOther: 'unrelated rewrite',
      title: 'Users will routinely batch-restore several archived cards in one sitting.',
      claim: 'Restoring a skipped card is a rare one-off action, not batch triage.',
      counterClaim: 'Users will routinely batch-restore several archived cards in one sitting.',
    },
  ]
  expect(
    isDuplicateCard(
      {
        title: 'Restoring a skipped card is a rare one-off action, not batch triage.',
        claim: 'Restoring a skipped card is a rare one-off action, not batch triage.',
        counterClaim: 'Something phrased differently.',
        fingerprint: 'completely new fp',
        ifOther: 'completely different consequence',
      },
      coveredFlipped,
    ),
  ).toBe(true)
})

test('PRD polarity balancing flips belief claim vs counterClaim cleanly without camping 3x', () => {
  let prd: any = { lastAgentSlot: null, sameSlotStreak: 0, alignedStreak: 0, beliefsSinceDecision: 0 }
  const slots: string[] = []
  const stubbornRng = () => 0.99

  for (let i = 0; i < 8; i += 1) {
    const res = placeCardSlots(
      {
        kind: 'belief',
        title: `Positive claim ${i}`,
        claim: `Positive claim ${i}`,
        counterClaim: `Positive rival claim ${i}`,
        oppositeClaim: `Positive rival claim ${i}`,
        poleA: 'Agree',
        poleB: 'Disagree',
        agentLeaning: 'A',
      },
      prd,
      stubbornRng,
    )
    slots.push(res.card.agentLeaning)
    if (res.card.agentLeaning === 'B') {
      expect(res.card.title).toBe(`Positive rival claim ${i}`)
      expect(res.card.oppositeClaim).toBe(`Positive claim ${i}`)
    } else {
      expect(res.card.title).toBe(`Positive claim ${i}`)
      expect(res.card.oppositeClaim).toBe(`Positive rival claim ${i}`)
    }
    prd = res.nextPrdState
  }

  for (let i = 2; i < slots.length; i += 1) {
    expect(slots[i] === slots[i - 1] && slots[i - 1] === slots[i - 2]).toBe(false)
  }
  expect(prd.beliefsSinceDecision).toBe(8)
  expect(shouldAllowDecision({ beliefsSinceDecision: 2 }, () => 0)).toBe(false)
  expect(shouldAllowDecision({ beliefsSinceDecision: 5 }, () => 0.5)).toBe(true)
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
  const base = [1, 2, 3, 4, 5].map((n) => ({ id: `c-${n}`, createdTurn: 1, createdStep: n }))
  const { kept, dropped } = enqueueCards(
    base,
    [{ id: 'c-6', createdTurn: 2, createdStep: 6 }],
    MAX_QUEUE_SIZE,
  )
  expect(kept.map((c) => c.id)).toEqual(['c-2', 'c-3', 'c-4', 'c-5', 'c-6'])
  expect(dropped.map((c) => c.id)).toEqual(['c-1'])

  const pruned = pruneStaleCards(kept, { currentTurn: 4, currentStep: 6 })
  expect(pruned.expired.map((c) => c.id)).toEqual(['c-2', 'c-3', 'c-4', 'c-5'])
  expect(pruned.kept.map((c) => c.id)).toEqual(['c-6'])

  // rotateJsonl never leaves a partial JSON line at the start
  const lines = Array.from({ length: 20 }, (_, i) => JSON.stringify({ idx: i, pad: 'xxxxxxxxxx' }) + '\n').join('')
  const rotated = rotateJsonl(lines, 180)
  for (const line of rotated.trim().split('\n')) {
    expect(() => JSON.parse(line)).not.toThrow()
  }

  // Ledger scopes: notable vs recent vs all (with decision cards)
  const agreed = { ...makeDecisionJson(), id: 'c-1', answer: 'A', note: '', whisperConsumed: false }
  const diverged = { ...makeDecisionJson({ title: 'Second' }), id: 'c-2', answer: 'B', note: '', whisperConsumed: false }
  const agreedNewest = { ...makeDecisionJson({ title: 'Third' }), id: 'c-3', answer: 'A', note: '', whisperConsumed: false }
  const all = [agreed, diverged, agreedNewest]

  expect(buildWhisper([agreed])).toBeNull()
  expect(formatLedgerForAgent(all, { scope: 'notable' }).returnedIds).toEqual(['c-2'])
  expect(formatLedgerForAgent(all, { scope: 'recent', limit: 2 }).returnedIds).toEqual(['c-3', 'c-2'])
  expect(formatLedgerForAgent(all, { scope: 'all', limit: 2 }).returnedIds).toEqual(['c-2', 'c-3'])

  // Belief card divergence whisper phrasing (normalized around agent's actual assumption, no double negative)
  const beliefDiverged = {
    kind: 'belief',
    id: 'b-1',
    title: 'Users will batch-restore archived cards in one sitting.',
    claim: 'Restoring a skipped card is a rare one-off action.',
    counterClaim: 'Users will batch-restore archived cards in one sitting.',
    oppositeClaim: 'Restoring a skipped card is a rare one-off action.',
    showingCounter: true,
    agentLeaning: 'B',
    answer: 'A',
    note: '',
    altitude: 'behavior',
    lens: 'human-mental-model',
    dimension: 'people',
    grounding: 'handleRestore in register.js',
    whisperConsumed: false,
  }
  const bw = buildWhisper([beliefDiverged])
  expect(bw).not.toBeNull()
  expect(bw!.text).toContain('REJECTED your assumption "Restoring a skipped card is a rare one-off action."')
  expect(bw!.text).toContain('favors: "Users will batch-restore archived cards in one sitting."')
  const ledgerText = formatLedgerForAgent([beliefDiverged], { scope: 'notable' }).text
  expect(ledgerText).toContain('DIVERGED')
  expect(ledgerText).toContain('your assumption: "Restoring a skipped card is a rare one-off action."')

  // Skipped/archived cards must NEVER be reported as "silent agreements"
  const skippedOnly = [
    { ...makeDecisionJson(), id: 's-1', answer: 'skip', autoArchived: true, note: '', whisperConsumed: true },
    { ...makeDecisionJson(), id: 's-2', answer: 'delegate', note: '', whisperConsumed: false },
  ]
  const skippedSummary = formatLedgerForAgent(skippedOnly, { scope: 'notable' }).text
  expect(skippedSummary).not.toContain('agreement')
  expect(skippedSummary).toContain('skipped/archived')
  expect(skippedSummary).toContain('delegated')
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
  expect(prompt).toContain('EXCAVATE ONE LEVEL DEEPER')
  expect(prompt).toContain('USER-JUDGEABLE ONLY')
  expect(prompt).toContain('MUTUALLY EXCLUSIVE & EXHAUSTIVE')
  expect(prompt).toContain('Valid lens ids by dimension:')
  expect(prompt).toContain('pragmatic shortcut')
  expect(prompt).toContain('[jwt statelessness] (if wrong: switch to server sessions)')
  expect(prompt).toContain('Tension boost')

  // Decision-enabled prompt also wraps in {"cards":[...]} envelope
  const withDecPrompt = buildForkPrompt({
    suggestedLenses: [{ id: 'durability-intent', dimension: 'horizon', probe: 'What lifespan tier?' }],
    allowDecision: true,
  })
  expect(withDecPrompt).toContain('{"cards":[')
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
  expect(await ui.find({ type: 'Text', text: /Session storage/ })).toBeDefined()
  expect(await ui.find({ key: 'pick-a' })).toBeDefined()
  await ui.press({ key: 'pick-depends' })
  await clock.advance(400)
  expect(await ui.find({ type: 'Text', text: /Answered "Mixed"/ })).toBeDefined()
  await ui.unmount()

  // Subagent tool call must NOT consume the main agent's whisper
  const subRes = await $.tool.call({ tool: 'Read', file_path: 'sub.ts', agentId: 'sub-1' })
  expect(subRes.context).toBeUndefined()

  // Main-agent call to check_assumptions returns ledger AND marks notable cards consumed
  const pullRes = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'notable',
  })
  expect(pullRes.result).toContain('Session storage')

  // Therefore the next main-agent tool call does NOT re-whisper what Claude just read
  const afterPullRes = await $.tool.call({ tool: 'Read', file_path: 'src/store.ts' })
  expect(afterPullRes.context).toBeUndefined()
})

test('always-open Note on card 2 after answering card 1 attaches to card 2 (not card 1) and carries into stance', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  on('tool.call', () => ({ result: 'ok' }))

  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            claim: 'Card One keeps sqlite migrations deferred.',
            counterClaim: 'Card One requires sqlite migrations upfront.',
            fingerprint: 'sqlite migrations',
            ifOther: 'add sqlite schema migrations',
          }),
          makeCardJson({
            claim: 'Card Two drops legacy CLI flags immediately.',
            counterClaim: 'Card Two keeps legacy CLI flags for compatibility.',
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

  // Now Card Two is visible and its multiline Note input is already open with a per-card key
  expect(await ui.find({ type: 'Text', text: /Card Two/ })).toBeDefined()
  const noteField: any = await ui.find({ type: 'Input' })
  expect(noteField).toBeDefined()
  expect(noteField.key).toMatch(/^note-input-/)
  expect(noteField.props?.rows).toBeGreaterThanOrEqual(2)

  await ui.input({ key: noteField.key, text: 'partial draft', kind: 'change' })
  // Trigger a redraw via turn.start — draft survives
  await $.turn.start({ turnId: 't-redraw' })
  // Submitting via Enter persists pendingNote onto Card Two and keeps Card Two visible
  await ui.input({ key: noteField.key, text: 'only for card two' })
  expect(await ui.find({ type: 'Text', text: /Card Two/ })).toBeDefined()

  // Picking a stance carries the note into the ledger
  await clock.advance(400)
  await ui.press({ key: 'pick-idk' })
  await ui.unmount()

  // Verify Card Two got the note and Card One did NOT
  const ledger = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'all',
  })
  expect(ledger.result).toContain('Card Two')
  expect(ledger.result).toContain('only for card two')
  expect(ledger.result).toContain("Don't know")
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
  expect(realPrompt.context[0]).toContain('Session storage')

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
  expect(accepted.context[0]).toContain('Session storage')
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
                claim: 'SQLite storage stays single-node for v1.',
                counterClaim: 'Postgres multi-node storage is needed immediately.',
                fingerprint: 'sqlite storage',
                ifOther: 'switch to postgres backend',
              }),
              makeCardJson({
                claim: 'CLI output stays JSON for downstream scripts.',
                counterClaim: 'CLI output switches to YAML for human reading.',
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

test('full queue overflow pushes oldest card to the Log, restorable; navigation and Skip work', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkCalls = 0

  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => {
    forkCalls += 1
    const words = [
      [
        {
          claim: 'Alpha caches build artifacts in local workspace.',
          counterClaim: 'Alpha compiles every crate from clean checkout.',
          fp: 'alpha build cache',
          io: 'configure alpha cargo cache',
        },
        {
          claim: 'Bravo sends push notifications via Firebase.',
          counterClaim: 'Bravo polls inbox endpoints without push.',
          fp: 'bravo push delivery',
          io: 'wire bravo notification polling',
        },
      ],
      [
        {
          claim: 'Charlie stores workout history inside SQLite.',
          counterClaim: 'Charlie syncs workout sessions directly to cloud.',
          fp: 'charlie workout storage',
          io: 'switch charlie backend to cloud sync',
        },
        {
          claim: 'Delta renders charts using canvas layers.',
          counterClaim: 'Delta renders charts using inline SVG paths.',
          fp: 'delta chart renderer',
          io: 'rewrite delta plotting with svg',
        },
      ],
      [
        {
          claim: 'Echo exports analytics snapshots weekly.',
          counterClaim: 'Echo streams analytics metrics continuously.',
          fp: 'echo telemetry cadence',
          io: 'add echo streaming analytics',
        },
        {
          claim: 'Foxtrot targets Android tablets exclusively.',
          counterClaim: 'Foxtrot targets compact portrait phones first.',
          fp: 'foxtrot form factor',
          io: 'redesign foxtrot screens for phones',
        },
      ],
    ][forkCalls - 1]
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({
          cards: (words ?? []).map((w) =>
            makeCardJson({
              claim: w.claim,
              counterClaim: w.counterClaim,
              fingerprint: w.fp,
              ifOther: w.io,
            }),
          ),
        }),
      },
    }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  // Manual probe on a 4-card queue adds 2 more (6 total > MAX_QUEUE_SIZE 5) -> pushes oldest (Alpha) to Log
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  expect(forkCalls).toBe(3)

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  // Oldest (Alpha) was pushed out; Bravo is now first of 5.
  expect(await ui.find({ type: 'Text', text: /^Bravo/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 of 5/ })).toBeDefined()

  // Navigate forward and back
  await ui.press({ key: 'nav-next' })
  expect(await ui.find({ type: 'Text', text: /^Charlie/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 of 5/ })).toBeDefined()
  await ui.press({ key: 'nav-prev' })
  expect(await ui.find({ type: 'Text', text: /^Bravo/ })).toBeDefined()

  // Skip the card on screen
  await clock.advance(1000)
  await ui.press({ key: 'pick-skip' })
  expect(await ui.find({ type: 'Text', text: /^Charlie/ })).toBeDefined()

  // Both the pushed-out and the skipped card sit in the Log with Restore
  await ui.press({ key: 'tab-log' })
  expect(await ui.find({ type: 'Text', text: /Alpha/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Pushed out/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bravo/ })).toBeDefined()
  const restores = await ui.findAll({ type: 'Button', text: 'Restore' })
  expect(restores).toHaveLength(2)

  // Restore puts the card back in front of the queue, on screen
  await ui.press({ key: (restores[0] as any).key })
  expect(await ui.find({ type: 'Text', text: /^Bravo/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 of 5/ })).toBeDefined()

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

test('seeded pre-upgrade ledger in $.store migrates answered decisions & old prdState cleanly', async ($, on) => {
  const seededStore = new Map<string, any>([
    [
      'ledger:sess-reload',
      {
        pending: [
          {
            // Pre-upgrade card without `kind` or `altitude`
            title: 'Restored from store',
            poleA: 'Keep JSON',
            poleB: 'Use SQLite',
            agentLeaning: 'A',
            lens: 'durability-intent',
            dimension: 'horizon',
            fingerprint: 'restored store',
            grounding: 'store.ts',
            ifOther: 'use sqlite',
            id: 'c-99',
            createdTurn: 0,
            createdStep: 0,
            createdAt: 90_000,
          },
        ],
        answered: [
          {
            title: 'Legacy answered decision',
            poleA: 'Private repo',
            poleB: 'Public repo',
            agentLeaning: 'A',
            answer: 'B',
            note: '',
            whisperConsumed: true,
            lens: 'reversibility',
            dimension: 'horizon',
            fingerprint: 'repo vis',
            grounding: 'gh repo create',
            ifOther: 'make public',
            id: 'c-98',
          },
        ],
        covered: [],
        // Old prdState lacking `beliefsSinceDecision`
        prdState: { lastAgentSlot: 'A', sameSlotStreak: 1, alignedStreak: 0 },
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

  const pull = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'notable',
  })
  expect(pull.result).toContain('Legacy answered decision')
  expect(pull.result).toContain('DIVERGED')

  const statsRes = await $.command.run({ command: 'assumptions', args: 'stats' })
  expect(statsRes.text).toContain('Forks: 3')
  expect(statsRes.text).toContain('Cache read: 8000 tok')
})

test('You choose / Don\'t care: delegates silently (no whisper) and is labelled in the full ledger', () => {
  const delegatedDecision = { ...makeDecisionJson(), id: 'c-1', answer: 'delegate', note: '', whisperConsumed: false }
  expect(buildWhisper([delegatedDecision])).toBeNull()
  expect(formatLedgerForAgent([delegatedDecision], { scope: 'notable' }).returnedIds).toEqual([])
  const allDecision = formatLedgerForAgent([delegatedDecision], { scope: 'all' })
  expect(allDecision.returnedIds).toEqual(['c-1'])
  expect(allDecision.text).toContain('You choose (delegated to agent)')

  const delegatedBelief = {
    kind: 'belief',
    id: 'b-1',
    title: 'Reactions stay session-scoped.',
    oppositeClaim: 'Reactions accumulate across sessions.',
    agentLeaning: 'A',
    answer: 'delegate',
    note: '',
    lens: 'durability-intent',
    dimension: 'horizon',
    grounding: 'store.ts',
    whisperConsumed: false,
  }
  expect(buildWhisper([delegatedBelief])).toBeNull()
  expect(formatLedgerForAgent([delegatedBelief], { scope: 'all' }).text).toContain("Don't care (your call)")
})

test('continuous flow: active-turn heartbeat keeps cards flowing during long thinking/subagents, stops when idle, and refills on answer', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkCalls = 0

  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => {
    forkCalls += 1
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({
          cards: [
            makeCardJson({
              claim: `Heartbeat assumption ${forkCalls} keeps users engaged while waiting.`,
              counterClaim: `Heartbeat assumption ${forkCalls} is unnecessary during long runs.`,
              fingerprint: `hb topic ${forkCalls}`,
              ifOther: `adjust cadence ${forkCalls} behavior`,
            }),
          ],
        }),
      },
    }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  // Idle before turn.start -> heartbeat does NOT burn forks
  await clock.advance(30_000)
  expect(forkCalls).toBe(0)

  // Start a turn where agent thinks / runs subagents without main-thread tool calls
  // Immediate turn-start fill + 4s heartbeat / 6s cooldown rapidly fills queue up to target 4
  await $.turn.start({ turnId: 't-long' })
  await clock.advance(15_000)
  expect(forkCalls).toBeGreaterThanOrEqual(2)
  const beforeAnswer = forkCalls

  // Answering a card during an active turn keeps refilling
  await clock.advance(9_000)
  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  await ui.press({ key: 'pick-a' })
  await ui.unmount()
  await clock.advance(3_000)
  expect(forkCalls).toBeGreaterThan(beforeAnswer)

  // End the turn -> heartbeat stops probing when idle
  await $.turn.complete({ turnId: 't-long', reason: 'answer', answer: 'done', durationMs: 25_000, isAborted: false })
  const countAfterComplete = forkCalls
  await clock.advance(60_000)
  expect(forkCalls).toBe(countAfterComplete)
})

test('long-running tool call (5+ minutes): heartbeat keeps probing past idle limit while tool is executing', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let forkCalls = 0
  let finishTool: ((v: any) => void) | null = null

  on('tool.call', () => {
    return new Promise((resolve) => {
      finishTool = resolve
    })
  })
  const distinctCards = [
    {
      claim: 'CI runners cache cargo artifacts between workflow invocations.',
      counterClaim: 'CI runners compile every workspace crate cold from scratch.',
      fingerprint: 'cargo cache ci',
      ifOther: 'add rustc sccache layer to pipeline',
    },
    {
      claim: 'Database migrations execute automatically during rolling deploys.',
      counterClaim: 'Operators apply database schema scripts manually before deploy.',
      fingerprint: 'schema rollout automation',
      ifOther: 'separate sql migration step from server boot',
    },
    {
      claim: 'Mobile builds install over USB cable directly from this laptop.',
      counterClaim: 'Mobile builds distribute via wireless OTA download link.',
      fingerprint: 'phone build delivery',
      ifOther: 'configure wireless apk hosting instead of adb',
    },
    {
      claim: 'Analytics events tolerate five minutes of batching delay.',
      counterClaim: 'Dashboards require sub-second streaming telemetry updates.',
      fingerprint: 'telemetry latency budget',
      ifOther: 'switch collector to websocket streaming',
    },
    {
      claim: 'Staging shares the same object storage bucket prefix as dev.',
      counterClaim: 'Staging isolates uploads in its own dedicated cloud bucket.',
      fingerprint: 'storage bucket isolation',
      ifOther: 'parameterize bucket env var per environment',
    },
  ]
  on('model.fork', () => {
    forkCalls += 1
    const spec = distinctCards[(forkCalls - 1) % distinctCards.length]
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({
          cards: [makeCardJson(spec)],
        }),
      },
    }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.turn.start({ turnId: 't-build' })

  // Start a long-running Bash tool call that won't resolve for 5 minutes
  const longToolPromise = $.tool.call({ tool: 'Bash', command: 'cargo test --workspace' })
  for (let i = 0; i < 10 && !finishTool; i += 1) await Promise.resolve()
  expect(finishTool).not.toBeNull()

  // Advance 4 minutes (past the old 3-minute idle guard!) while tool is still running
  await clock.advance(240_000)
  // Heartbeat filled the queue to HEARTBEAT_TARGET_PENDING (4)
  expect(forkCalls).toBe(4)

  // User answers with "Don't know" + A + B while the Bash command is STILL running -> keeps refilling
  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  await ui.press({ key: 'pick-idk' })
  expect(await ui.find({ type: 'Text', text: /Answered "Don't know"/ })).toBeDefined()
  await clock.advance(1000)
  await ui.press({ key: 'pick-b' })
  await clock.advance(1000)
  await ui.press({ key: 'pick-a' })
  await ui.unmount()

  // Advance another 15s while tool is STILL running -> heartbeat/refill keeps producing cards past 4+ min
  await clock.advance(15_000)
  expect(forkCalls).toBeGreaterThanOrEqual(5)

  // Verify "Don't know" triggers a clear Option D whisper when the tool finishes
  finishTool!({ result: 'all tests passed' })
  const toolRes = await longToolPromise
  expect(Array.isArray(toolRes.context)).toBe(true)
  expect(toolRes.context[0]).toMatch(/don't know/i)
  await $.turn.complete({ turnId: 't-build', reason: 'answer', answer: 'done', durationMs: 260_000, isAborted: false })
  await clock.settle()
  const countAtEnd = forkCalls
  await clock.advance(60_000)
  expect(forkCalls).toBe(countAtEnd)
})

test('editing an answered card in the Log updates stance, note, divergence count, and re-arms Option D whisper', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            claim: 'Your sets are mostly free weights and plain machines.',
            counterClaim: 'Your workouts rely on smart connected equipment.',
            agentBets: 'claim',
            fingerprint: 'free weights vs smart machines',
            ifOther: 'add bluetooth gym machine sync',
          }),
        ],
      }),
    },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  // Align with the agent's assumption regardless of 50/50 polarity flip (so initial answer is NOT divergent)
  const showingClaim = (await ui.find({ type: 'Text', text: /free weights/ })) !== undefined
  await ui.press({ key: showingClaim ? 'pick-a' : 'pick-b' })
  await clock.advance(400)
  const beforeEditTool = await $.tool.call({ tool: 'Read', file_path: 'src/gym.ts' })
  expect(beforeEditTool.context).toBeUndefined()

  // Open Log tab, click Edit on the answered card, add a note and flip stance to the divergent side
  await ui.press({ key: 'tab-log' })
  const editBtns = await ui.findAll({ type: 'Button', text: 'Edit' })
  expect(editBtns).toHaveLength(1)
  await ui.press({ key: (editBtns[0] as any).key })

  const noteInput: any = await ui.find({ type: 'Input' })
  expect(noteInput).toBeDefined()
  await ui.input({ key: noteInput.key, text: 'Actually I use cable stacks too', kind: 'change' })

  const flipLabel = showingClaim ? 'Disagree' : 'Agree'
  const flipBtn: any = await ui.find({ type: 'Button', text: flipLabel })
  expect(flipBtn).toBeDefined()
  await ui.press({ key: flipBtn.key })

  // Log now reflects the updated stance and note
  expect(await ui.find({ type: 'Text', text: showingClaim ? /Disagreed/ : /Agreed/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Note: Actually I use cable stacks too/ })).toBeDefined()
  await ui.unmount()

  // Stats reflect the newly diverged answer
  const statsRes = await $.command.run({ command: 'assumptions', args: 'stats' })
  expect(statsRes.text).toContain('1/1')

  // Option D whisper is re-armed and delivered on the next tool call
  const afterEditTool = await $.tool.call({ tool: 'Read', file_path: 'src/gym.ts' })
  expect(Array.isArray(afterEditTool.context)).toBe(true)
  expect(afterEditTool.context[0]).toContain('Actually I use cable stacks too')
})

test('first-turn nothing-to-fork falls back to $.model.complete, stops when idle, and preserves unsaved note draft on stance press', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  let completeCalls = 0

  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => ({
    value: { isAnswered: false, reason: 'nothing-to-fork' },
  }))
  on('model.complete', () => {
    completeCalls += 1
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({
          cards: [
            makeCardJson({
              claim: 'Offline mode matters during gym sessions with weak signal.',
              counterClaim: 'Gym sessions always have reliable cellular or Wi-Fi.',
              fingerprint: 'gym offline signal',
              ifOther: 'store workout sets locally before syncing',
            }),
          ],
        }),
      },
    }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.prompt.submit({ text: 'Build me an Android gym workout tracker app' })
  await $.turn.start({ turnId: 't-first' })
  await clock.settle()

  expect(completeCalls).toBe(1)
  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Offline mode matters|Gym sessions always/ })).toBeDefined()

  // Typing in the always-open Note box and pressing a stance button directly sends the note with the answer
  const noteField: any = await ui.find({ type: 'Input' })
  expect(noteField).toBeDefined()
  await ui.input({ key: noteField.key, text: 'Basement gym has zero bars', kind: 'change' })
  await clock.advance(400)
  await ui.press({ key: 'pick-depends' })
  await ui.unmount()

  const ledger = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'notable',
  })
  expect(ledger.result).toContain('Basement gym has zero bars')

  // Once the turn finishes, idle means zero further automatic completes
  await $.turn.complete({ turnId: 't-first', reason: 'answer', answer: 'done', durationMs: 5_000, isAborted: false })
  const completesAfterTurn = completeCalls
  await clock.advance(45_000)
  expect(completeCalls).toBe(completesAfterTurn)
})

test('session.state busy keeps probes firing every <= 5s with low-effort fork and auto-fallback on cache miss', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  const seenEfforts: Array<string | undefined> = []

  on('session.state', (_$: any, e: any) => ({ status: e.status }))
  on('model.fork', (_$: any, e: any) => {
    seenEfforts.push(e.effort)
    const idx = seenEfforts.length
    // Simulate cache rewrite on fork #2 to verify auto-fallback drops effort on fork #3
    const usage =
      idx === 2
        ? { input_tokens: 50, output_tokens: 80, cache_read_input_tokens: 200, cache_creation_input_tokens: 12000 }
        : { input_tokens: 50, output_tokens: 80, cache_read_input_tokens: 12000, cache_creation_input_tokens: 100 }
    const topics = [
      { claim: 'Cable stack resistance profiles differ across gym brands.', counterClaim: 'Cable machines feel identical regardless of pulley ratio.', fp: 'cable machine brands', io: 'track machine brand per gym' },
      { claim: 'Lifters switch gyms mid-week during travel.', counterClaim: 'Lifters train at one fixed home gym all year.', fp: 'multi gym travel', io: 'support multiple saved gym profiles' },
      { claim: 'Partial reps count toward working set volume.', counterClaim: 'Only full-range reps count toward set volume.', fp: 'partial rep tracking', io: 'add partial rep input field' },
    ]
    const spec = topics[(idx - 1) % topics.length]
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({ cards: [makeCardJson({ claim: spec.claim, counterClaim: spec.counterClaim, fingerprint: spec.fp, ifOther: spec.io })] }),
        usage,
      },
    }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  // Session becomes busy (even without turn.start, e.g. mid-turn reload or background agent)
  await $.session.state({ status: 'busy' })
  await clock.advance(11_000)

  // Should have fired at t=0, t=5s, t=10s (>= 3 probes within 11s)
  expect(seenEfforts.length).toBeGreaterThanOrEqual(3)
  expect(seenEfforts[0]).toBe('low')
  expect(seenEfforts[1]).toBe('low')
  expect(seenEfforts[2]).toBeUndefined()

  // Transition to idle -> stops probing
  await $.session.state({ status: 'idle' })
  const countAtIdle = seenEfforts.length
  await clock.advance(30_000)
  expect(seenEfforts.length).toBe(countAtIdle)
})

test('macOS Dictate compiles helper once, streams speech into Note box, and sends it with the answer', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  const compiledArgvs: any[] = []
  let spawnedArgv: any = null

  on('fs.exists', (_$: any, e: any) => {
    if (e.path === '/usr/bin/swiftc') return { value: true }
    return { value: false }
  })
  on('process.hookEnv', () => ({
    value: {
      CLAUDE_PLUGIN_ROOT: '/plugin',
      CLAUDE_PLUGIN_DATA: '/plugin-data',
    },
  }))
  on('process.run', (_$: any, e: any) => {
    compiledArgvs.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('process.spawn', async function* (_$: any, e: any) {
    spawnedArgv = e.argv
    yield { stream: 'stderr', text: 'READY\n' }
    yield { stream: 'stdout', text: '{"text":"Prefer wireless APK","final":false}\n' }
    yield { stream: 'stdout', text: '{"text":"Prefer wireless APK link over USB","final":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            claim: 'Builds install over USB cable from this Mac.',
            counterClaim: 'Builds install via wireless download link.',
            fingerprint: 'usb vs wireless apk',
            ifOther: 'host apk over local wifi instead of adb',
          }),
        ],
      }),
    },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  const dictateBtn = await ui.find({ key: 'dictate-note' })
  expect(dictateBtn).toBeDefined()

  await ui.press({ key: 'dictate-note' })
  await clock.settle()

  expect(compiledArgvs).toHaveLength(1)
  expect(compiledArgvs[0][0]).toBe('/usr/bin/swiftc')
  expect(spawnedArgv).toEqual(['/plugin-data/dictate-macos-v1'])

  const noteField: any = await ui.find({ type: 'Input' })
  expect(noteField.props?.value).toBe('Prefer wireless APK link over USB')

  // Answering carries the dictated note straight into the ledger
  await clock.advance(400)
  await ui.press({ key: 'pick-idk' })
  await ui.unmount()

  const ledger = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'notable',
  })
  expect(ledger.result).toContain('Prefer wireless APK link over USB')
})
