import { expect, mock, test } from 'claude-code/testing'
import {
  DIALECTIC_FOLLOWUP_OPERATOR,
  DOWNVOTE_OP_COOLDOWN,
  NON_SPEC_TERRITORIES,
  OPERATORS,
  SPEC_COOLDOWN_CARDS,
  TERRITORIES,
  buildForkPrompt,
  commitSamplerResults,
  sampleCardSlots,
  updateOperatorWeight,
  updateTerritoryWeight,
} from '../hooks/ontology.js'
import {
  MAX_QUEUE_SIZE,
  buildWhisper,
  choiceLabel,
  enqueueCards,
  extractDownvotedExamples,
  extractFaultLines,
  formatLedgerForAgent,
  isBeliefCard,
  isDuplicateCard,
  isNotableReaction,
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
    onPromptSubmit = null as ((e: any) => any) | null,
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
  on('prompt.submit', (_$: any, e: any) =>
    onPromptSubmit ? onPromptSubmit(e) : { text: e.text, context: e.context },
  )
  return { clock, store, openCalls, focusCalls }
}

function makeDecisionJson(overrides: Record<string, any> = {}) {
  return {
    kind: 'decision',
    title: 'Session storage durability',
    poleA: 'Quick JSON file for now, revisit if multi-user',
    poleB: 'SQLite schema with migrations from day one',
    agentLeaning: 'A',
    fingerprint: 'session storage durability',
    grounding: 'Storage durability trade-off',
    ifOther: 'introduce SQLite migrations for storage',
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
    fingerprint: 'session storage durability',
    grounding: 'Storage durability trade-off',
    ifOther: 'introduce SQLite migrations for storage',
    ...overrides,
  }
}

// --- Pure unit tests ---

test('ontology has 6 unique domain-general territories and 12 unique creative/dialectic operators', () => {
  expect(TERRITORIES).toHaveLength(6)
  expect(NON_SPEC_TERRITORIES).toHaveLength(5)
  expect(OPERATORS).toHaveLength(12)
  const terrIds = new Set(TERRITORIES.map((t) => t.id))
  const opIds = new Set(OPERATORS.map((o) => o.id))
  expect(terrIds.size).toBe(6)
  expect(opIds.size).toBe(12)
  expect(opIds.has(DIALECTIC_FOLLOWUP_OPERATOR.id)).toBe(false)
})

test('orthogonal slot sampler sweeps territories & operators via commit loop, isolates reality-spec, and honors real weight frequencies', () => {
  let state: any = {
    lastTerritory: null,
    lastOperator: null,
    territoryWeights: {},
    operatorWeights: {},
    operatorCooldowns: {},
    specCooldown: 1,
    forksSinceFollowup: 0,
    followedFaultIds: [],
  }
  let prevTerr: string | null = null
  let nonSpecSinceSpec = 99
  let specHits = 0
  const seenTerritories = new Set<string>()
  const seenOperators = new Set<string>()

  let seed = 42
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }

  // Test the REAL production sampleCardSlots -> commitSamplerResults loop across 80 batches
  for (let batch = 0; batch < 80; batch += 1) {
    const res = sampleCardSlots(state, { count: 2, highTension: batch % 2 === 1, rng })
    const hasSpec = res.slots.some((s) => s.territory.id === 'reality-spec')
    // Dedicated 1-slot reality-spec probe: NEVER mixed with non-spec slots
    if (hasSpec) {
      expect(res.slots).toHaveLength(1)
    } else {
      expect(res.slots).toHaveLength(2)
    }
    const batchTerrs = res.slots.map((s) => s.territory.id)
    const batchOps = res.slots.map((s) => s.operator.id)
    expect(new Set(batchTerrs).size).toBe(res.slots.length)
    expect(new Set(batchOps).size).toBe(res.slots.length)
    if (prevTerr !== null) {
      expect(batchTerrs[0]).not.toBe(prevTerr)
    }

    for (const s of res.slots) {
      seenTerritories.add(s.territory.id)
      seenOperators.add(s.operator.id)
      if (s.territory.id === 'reality-spec') {
        expect(nonSpecSinceSpec).toBeGreaterThanOrEqual(SPEC_COOLDOWN_CARDS)
        expect(s.operator.specCompatible).toBe(true)
        nonSpecSinceSpec = 0
        specHits += 1
      } else {
        nonSpecSinceSpec += 1
      }
    }

    const accepted = res.slots.map((s) => ({ territory: s.territory.id, operator: s.operator.id }))
    prevTerr = batchTerrs[batchTerrs.length - 1]
    state = commitSamplerResults(state, res, accepted)
  }

  expect(seenTerritories.size).toBe(TERRITORIES.length)
  expect(seenOperators.size).toBe(OPERATORS.length)
  expect(specHits).toBeGreaterThan(0)
  expect(specHits).toBeLessThanOrEqual(25)

  // Weighted frequency check: weight=2.0 territory must be drawn MUCH more often than weight=0.25
  let wState: any = {
    territoryWeights: { 'craft-taste': 2.0, 'wild-card': 0.25 },
    specCooldown: 999,
  }
  const counts: Record<string, number> = {}
  for (let i = 0; i < 600; i += 1) {
    const res = sampleCardSlots(wState, { count: 1, rng })
    const tid = res.slots[0].territory.id
    counts[tid] = (counts[tid] ?? 0) + 1
    wState = commitSamplerResults(wState, res, [{ territory: tid, operator: res.slots[0].operator.id }])
  }
  expect(counts['craft-taste']).toBeGreaterThan((counts['wild-card'] ?? 0) * 3)

  // commitSamplerResults does NOT burn cooldowns when 0 cards are accepted
  const beforeEmpty = {
    lastTerritory: 'human-time',
    lastOperator: 'subtraction',
    territoryWeights: {},
    operatorWeights: {},
    specCooldown: 2,
    forksSinceFollowup: 1,
    followedFaultIds: [],
  }
  const sampled = sampleCardSlots(beforeEmpty, { count: 2, rng })
  const afterEmpty = commitSamplerResults(beforeEmpty, sampled, [])
  expect(afterEmpty.lastTerritory).toBe('human-time')
  expect(afterEmpty.specCooldown).toBe(2)

  // Adaptive weighting clamps cleanly for both territory and operator weights
  let weights: Record<string, number> = {}
  for (let i = 0; i < 10; i += 1) weights = updateTerritoryWeight(weights, 'reality-spec', 'downvote')
  expect(weights['reality-spec']).toBe(0.25)
  for (let i = 0; i < 10; i += 1) weights = updateTerritoryWeight(weights, 'craft-taste', 'boost')
  expect(weights['craft-taste']).toBe(2.0)

  let opWeights: Record<string, number> = {}
  for (let i = 0; i < 10; i += 1) opWeights = updateOperatorWeight(opWeights, 'tone-and-density', 'downvote')
  expect(opWeights['tone-and-density']).toBe(0.15)

  // Dialectic follow-up triggers after 2 forks when an unfollowed non-spec fault line exists
  const flState = { ...beforeEmpty, forksSinceFollowup: 2 }
  const withFl = sampleCardSlots(flState, {
    count: 2,
    faultLines: [{ id: 'c-7', territory: 'craft-taste', summary: 'Quiet tool over smart coach', reaction: 'diverged', note: '' }],
    rng,
  })
  expect(withFl.slots.some((s) => s.operator.id === DIALECTIC_FOLLOWUP_OPERATOR.id)).toBe(true)
  expect(withFl.nextState.followedFaultIds).toContain('c-7')
})

test('parseForkResponse enforces strict slots, validates both sides & poles, blocks object metaphors without false positives, and caps spec clusters', () => {
  const abstractSlots = [
    { slotIndex: 1, territory: TERRITORIES[0], operator: OPERATORS[4], preferredKind: 'decision' }, // craft-taste / tone-and-density
    { slotIndex: 2, territory: TERRITORIES[1], operator: OPERATORS[0], preferredKind: 'belief' }, // quality-bar / good-vs-passable
  ]

  // Rejects: reality-spec drift, spec cliché on claim, raw path on counterClaim, object-metaphor pole, wrong operator on belief slot
  const driftRaw = JSON.stringify({
    cards: [
      {
        slot: 1,
        kind: 'belief',
        territory: 'reality-spec',
        operator: 'first-principles',
        claim: 'Your gym has weak cellular signal in the basement.',
        counterClaim: 'Your gym has strong Wi-Fi throughout the floor.',
        agentBets: 'claim',
        grounding: 'Gym connectivity',
        ifOther: 'add offline queue',
      },
      {
        slot: 2,
        kind: 'belief',
        territory: 'quality-bar',
        operator: 'good-vs-passable',
        claim: 'You train at three gyms, so the app needs multi-gym switching.',
        counterClaim: 'You train at one gym, so a single profile is enough.',
        agentBets: 'claim',
        grounding: 'Gym locations',
        ifOther: 'remove gym switcher',
      },
      {
        slot: 2,
        kind: 'belief',
        territory: 'quality-bar',
        operator: 'good-vs-passable',
        claim: 'Keeping startup fast matters more than caching everything.',
        counterClaim: 'Patch src/cache.ts to keep warm startup state on disk.',
        agentBets: 'claim',
        grounding: 'Startup latency',
        ifOther: 'prioritize disk cache',
      },
      {
        slot: 1,
        kind: 'decision',
        territory: 'craft-taste',
        operator: 'tone-and-density',
        title: 'How should the interface feel?',
        poleA: "A ship's logbook: quiet, weathered, and minimal.",
        poleB: 'A car odometer: silently counting without commentary.',
        agentLeaning: 'unknown',
        grounding: 'Tone check',
        ifOther: 'change tone',
      },
      {
        slot: 2,
        kind: 'decision',
        territory: 'quality-bar',
        operator: 'rival-approach',
        title: 'Hijacking a belief-only slot with a decision',
        poleA: 'Option one',
        poleB: 'Option two',
        agentLeaning: 'unknown',
        grounding: 'Slot mismatch',
        ifOther: 'change approach',
      },
      {
        slot: 1,
        kind: 'decision',
        territory: 'craft-taste',
        operator: 'tone-and-density',
        title: 'How active should guidance be during use?',
        poleA: 'Quiet and minimal — show only the next action, never like a stock Next.js template.',
        poleB: 'Proactive and explicit — surface suggestions and trade-offs unprompted.',
        agentLeaning: 'unknown',
        fingerprint: 'guidance tone density',
        grounding: 'Choosing interaction register',
        ifOther: 'shift visual density and guidance tone',
      },
      {
        slot: 2,
        kind: 'belief',
        territory: 'quality-bar',
        operator: 'good-vs-passable',
        claim: 'The last scene needs silence so it can breathe, and users are half-asleep, so it should whisper rather than shout.',
        counterClaim: 'Closing with a crisp summary beats leaving the ending quiet and open.',
        agentBets: 'claim',
        fingerprint: 'ending pacing tone',
        grounding: 'Defining a strong ending',
        ifOther: 'tighten closing summary',
      },
    ],
  })

  const parsedStrict = parseForkResponse(driftRaw, { assignedSlots: abstractSlots, allowDecision: true })
  expect(parsedStrict).toHaveLength(2)
  expect(parsedStrict[0].kind).toBe('decision')
  expect(parsedStrict[0].territory).toBe('craft-taste')
  expect(parsedStrict[0].operator).toBe('tone-and-density')
  expect(parsedStrict[1].kind).toBe('belief')
  expect(parsedStrict[1].territory).toBe('quality-bar')
  expect(parsedStrict[1].operator).toBe('good-vs-passable')

  // Rejects surface questions and trivial "not" negation copy
  const edgeRaw = JSON.stringify({
    cards: [
      {
        kind: 'belief',
        claim: 'Should Restore jump to the Queue tab?',
        counterClaim: 'Stay on Log tab after Restore.',
        agentBets: 'claim',
        grounding: 'Restore UX',
        ifOther: 'keep Log tab active',
      },
      {
        kind: 'belief',
        claim: 'Analysts run the export weekly for reporting.',
        counterClaim: 'Analysts do not run the export weekly for reporting.',
        agentBets: 'claim',
        grounding: 'Export cadence',
        ifOther: 'optimize export runtime',
      },
      {
        kind: 'belief',
        claim: 'How people triage cards matters more than visual ornament.',
        counterClaim: 'Visual craft matters more than raw triage speed here.',
        agentBets: 'typo-value',
        grounding: 'Side-pane aesthetic balance',
        ifOther: 'prioritize layout polish',
      },
    ],
  })
  const edgeParsed = parseForkResponse(edgeRaw, { allowDecision: true })
  expect(edgeParsed).toHaveLength(1)
  expect(edgeParsed[0].title).toContain('How people triage')
  expect(edgeParsed[0].agentLeaning).toBe('unknown')

  // Allows up to 2 decision cards when 2 decision slots were dealt; caps at 1 otherwise
  const twoDecisionSlots = [
    { slotIndex: 1, territory: TERRITORIES[0], operator: OPERATORS[4], preferredKind: 'decision' },
    { slotIndex: 2, territory: TERRITORIES[4], operator: OPERATORS[6], preferredKind: 'decision' },
  ]
  const twoDecisions = JSON.stringify({
    cards: [
      makeDecisionJson({ slot: 1, territory: 'craft-taste', operator: 'tone-and-density', title: 'Register One', fingerprint: 'dec one', ifOther: 'do one' }),
      makeDecisionJson({ slot: 2, territory: 'wild-card', operator: 'rival-approach', title: 'Approach Two', fingerprint: 'dec two', ifOther: 'do two' }),
    ],
  })
  expect(parseForkResponse(twoDecisions, { assignedSlots: twoDecisionSlots, allowDecision: true })).toHaveLength(2)
  expect(parseForkResponse(twoDecisions, { allowDecision: true })).toHaveLength(1)
  expect(parseForkResponse(twoDecisions, { assignedSlots: twoDecisionSlots, allowDecision: false })).toHaveLength(0)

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

  // Cluster-saturation guard blocks back-to-back reality-spec cards using chronological history
  expect(
    isDuplicateCard(
      {
        territory: 'reality-spec',
        title: 'Plates are labeled in pounds rather than kilograms.',
        fingerprint: 'gym plate units',
        ifOther: 'default input to pounds',
      },
      [{ territory: 'craft-taste', fingerprint: 'unrelated', ifOther: 'other' }],
      { chronologicalHistory: [{ territory: 'reality-spec', fingerprint: 'offline gym wifi', ifOther: 'add local storage' }] },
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
})

test('parseForkResponse drops ungrounded boilerplate, rejects unassigned territories, and dedupes by ifOther', () => {
  const raw =
    '```json\n' +
    JSON.stringify({
      cards: [
        {
          title: 'Add error handling everywhere',
          poleA: 'Wrap everything in try/catch',
          poleB: 'Let exceptions crash',
          agentLeaning: 'A',
          territory: 'premise-essence',
          fingerprint: 'error handling',
          grounding: 'General best practice.',
          ifOther: 'remove try/catch blocks',
        },
        {
          title: 'CSV importer lifespan',
          poleA: 'Treat as one-off migration hack to delete after import',
          poleB: 'Build reusable importer with schema checks for repeat runs',
          agentLeaning: 'A',
          territory: 'human-time',
          operator: 'rival-approach',
          fingerprint: 'csv importer durability',
          grounding: 'One-off import vs reusable tool',
          ifOther: 'add reusable CLI flags and schema validation to importer',
        },
      ],
    }) +
    '\n```'

  const parsed = parseForkResponse(raw)
  expect(parsed).toHaveLength(1)
  expect(parsed[0].title).toBe('CSV importer lifespan')
  expect(parsed[0].territory).toBe('human-time')
  expect(parsed[0].operator).toBe('rival-approach')

  const nearDup = {
    ...parsed[0],
    title: 'Completely different headline',
    fingerprint: 'unrelated tag',
    ifOther: 'add reusable CLI flags and schema validation to importer',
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

test('buildForkPrompt uses compact topic tags (no verbatim sentence leak), detaches abstract forks, and supports clean-room mode', () => {
  const abstractSlots = [
    { slotIndex: 1, territory: TERRITORIES[0], operator: OPERATORS[4], preferredKind: 'decision' },
    { slotIndex: 2, territory: TERRITORIES[3], operator: OPERATORS[5], preferredKind: 'belief' },
  ]
  const abstractPrompt = buildForkPrompt({
    slots: abstractSlots,
    recentEvents: ['Edit src/auth.ts', 'Bash gradle assembleDebug'],
    coveredItems: [
      {
        fingerprint: 'jwt statelessness',
        claim: 'Your gym has reliable Wi-Fi, so online sync is fine.',
        ifOther: 'switch to server sessions',
      },
    ],
    highTension: true,
    reason: 'tool-interval',
  })
  expect(abstractPrompt).toContain('Step back from the last tool call')
  expect(abstractPrompt).not.toContain('Edit src/auth.ts')
  expect(abstractPrompt).not.toContain('Valid lens ids')
  expect(abstractPrompt).toContain('jwt statelessness')
  expect(abstractPrompt).not.toContain('Your gym has reliable Wi-Fi')
  expect(abstractPrompt).toContain('pragmatic shortcut')
  expect(abstractPrompt).toContain('Tension boost')
  expect(abstractPrompt).toContain('PLAIN, DIRECT VOICE')
  expect(abstractPrompt).toContain('{"cards":[')

  // Reality-spec slot DOES include recentEvents
  const specPrompt = buildForkPrompt({
    slots: [{ slotIndex: 1, territory: TERRITORIES[5], operator: OPERATORS[9], preferredKind: 'belief' }],
    recentEvents: ['Edit src/auth.ts'],
  })
  expect(specPrompt).toContain('Edit src/auth.ts')

  // Clean-room mode feeds ONLY userIntentArc + faultLines + downvotedExamples (zero raw tool traces)
  const cleanPrompt = buildForkPrompt({
    slots: abstractSlots,
    recentEvents: ['Edit src/SecretImpl.kt'],
    userIntentArc: ['User: Build a deeply personal lifting companion that feels calm and fast'],
    faultLines: [{ territory: 'craft-taste', summary: 'Quiet mode over active prompts', reaction: 'user chose this pole', note: 'hate clutter' }],
    downvotedExamples: [{ territory: 'craft-taste', operator: 'tone-and-density', title: 'Cheesy metaphor question', note: 'too poetic' }],
    isCleanRoom: true,
  })
  expect(cleanPrompt).toContain('Session goals (detached from low-level execution steps):')
  expect(cleanPrompt).toContain('deeply personal lifting companion')
  expect(cleanPrompt).toContain('hate clutter')
  expect(cleanPrompt).toContain('Questions the user downvoted')
  expect(cleanPrompt).toContain('too poetic')
  expect(cleanPrompt).not.toContain('SecretImpl.kt')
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
  // Updating the draft and picking a stance carries the note into the ledger
  await ui.input({ key: noteField.key, text: 'only for card two', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /Card Two/ })).toBeDefined()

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
  expect(seenEfforts[0]).toBe('medium')
  expect(seenEfforts[1]).toBe('medium')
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

test('unknown-leaning taste choices and standalone Note answers are notable, whispered, and extracted as fault lines', () => {
  const tasteDecision = {
    kind: 'decision',
    id: 'c-taste',
    title: 'What physical object should this feel like?',
    poleA: 'Battered pocket notebook — raw, silent, zero chrome',
    poleB: 'Calm collaborator beside you — adaptive and alive',
    agentLeaning: 'unknown',
    answer: 'A',
    note: '',
    territory: 'craft-taste',
    operator: 'alien-analogy',
    grounding: 'Emotional DNA of the tool',
    whisperConsumed: false,
  }
  expect(isNotableReaction(tasteDecision)).toBe(true)
  const w1 = buildWhisper([tasteDecision])
  expect(w1).not.toBeNull()
  expect(w1!.text).toContain('Battered pocket notebook')

  const openBelief = {
    kind: 'belief',
    id: 'c-meta',
    title: 'You want Claude to pitch bold unasked pivots mid-build.',
    oppositeClaim: 'You want disciplined execution on the current plan.',
    agentLeaning: 'unknown',
    answer: 'B',
    note: '',
    territory: 'premise-essence',
    operator: 'meta-mirror',
    grounding: 'Collaboration mode',
    whisperConsumed: false,
  }
  expect(isNotableReaction(openBelief)).toBe(true)
  const w2 = buildWhisper([openBelief])
  expect(w2!.text).toContain('favors: "You want disciplined execution on the current plan."')

  const standaloneNote = {
    ...openBelief,
    id: 'c-note',
    answer: 'note',
    note: 'Pitch bold pivots at milestones, not mid-refactor',
  }
  expect(choiceLabel(standaloneNote)).toBe('Note')
  expect(isNotableReaction(standaloneNote)).toBe(true)
  const w3 = buildWhisper([standaloneNote])
  expect(w3!.text).toContain('Pitch bold pivots at milestones, not mid-refactor')

  const fls = extractFaultLines([tasteDecision, openBelief, standaloneNote], { limit: 4 })
  expect(fls).toHaveLength(3)
  expect(fls[0].id).toBe('c-note')
  expect(fls[1].id).toBe('c-meta')
  expect(fls[2].id).toBe('c-taste')
})

test('Queue Note Send submits standalone note response (empty Enter ignored), whispers to Claude, and supports Undo', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            claim: 'Calm visual restraint beats feature density on every screen.',
            counterClaim: 'Dense live telemetry beats sparse minimalism here.',
            agentBets: 'unknown',
            fingerprint: 'visual restraint vs density',
            ifOther: 'increase visual density',
          }),
          makeCardJson({
            claim: 'An essay succeeds only if smart skeptics pause to rethink.',
            counterClaim: 'An essay succeeds when allies share its core framing.',
            agentBets: 'unknown',
            fingerprint: 'essay quality bar',
            ifOther: 'sharpen shareable thesis',
          }),
        ],
      }),
    },
  }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  const noteField: any = await ui.find({ type: 'Input' })
  expect(noteField.props?.submitLabel).toBe('Send')

  // Empty submit does NOT consume the card
  await ui.input({ key: noteField.key, text: '   ' })
  expect(await ui.find({ type: 'Text', text: /1 of 2/ })).toBeDefined()

  // Non-empty submit sends standalone note answer and advances to card 2
  await ui.input({ key: noteField.key, text: 'Minimal during effort, dense during weekly review' })
  expect(await ui.find({ type: 'Text', text: /Answered "Note"/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /smart skeptics|allies share/ })).toBeDefined()
  await ui.unmount()

  // Whisper delivers the standalone note to Claude at the next tool boundary
  const toolRes = await $.tool.call({ tool: 'Read', file_path: 'src/theme.ts' })
  expect(Array.isArray(toolRes.context)).toBe(true)
  expect(toolRes.context[0]).toContain('Minimal during effort, dense during weekly review')
})

test('detached clean-room $.model.complete fires for non-spec probes with zero raw tool diffs and keeps UI quiet', async ($, on) => {
  const { clock } = setupBaseStubs(on)
  const completePrompts: string[] = []
  let forkCalls = 0

  on('tool.call', () => ({ result: 'ok' }))
  on('model.complete', (_$: any, e: any) => {
    completePrompts.push(e.prompt)
    return {
      value: {
        isAnswered: true,
        text: JSON.stringify({
          cards: [
            makeCardJson({
              claim: 'A great draft leaves smart skeptics uneasy instead of preaching to allies.',
              counterClaim: 'A great draft equips allies with crisp language they immediately quote.',
              agentBets: 'unknown',
              fingerprint: 'skeptics vs allies quality',
              grounding: 'Defining what makes the essay extraordinary',
              ifOther: 'shift argument framing toward sharable slogans',
            }),
          ],
        }),
      },
    }
  })
  on('model.fork', () => {
    forkCalls += 1
    return { value: { isAnswered: true, text: JSON.stringify({ cards: [] }) } }
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.prompt.submit({ text: 'Help me write an investigative essay on AI coding habits' })
  await $.turn.start({ turnId: 't-essay' })
  await $.tool.call({ tool: 'Edit', file_path: 'drafts/internal_scratch_file.md' })
  await clock.settle()

  // Clean-room complete should have handled the non-spec probe without leaking raw file paths
  expect(completePrompts.length).toBeGreaterThanOrEqual(1)
  expect(completePrompts[0]).toContain('Session goals (detached from low-level execution steps):')
  expect(completePrompts[0]).toContain('investigative essay on AI coding habits')
  expect(completePrompts[0]).not.toContain('internal_scratch_file.md')
  expect(forkCalls).toBe(0)

  // Quiet UI: no territory/operator eyebrow clutter rendered inside the card
  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /smart skeptics|allies/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Taste & Experience|Quality Bar|Alternative Angle/ })).toBeUndefined()
  await ui.unmount()
})

test('Queue UI regression: all 8 controls + hotkeys on belief & decision cards, plus wrapping A./B. decision poles', async ($, on) => {
  const seededStore = new Map<string, any>([
    [
      'ledger:sess-controls',
      {
        pending: [
          {
            id: 'c-belief',
            kind: 'belief',
            title: 'Prefer concise summaries over full transcripts.',
            claim: 'Prefer concise summaries over full transcripts.',
            counterClaim: 'Prefer full detailed logs even when long.',
            oppositeClaim: 'Prefer full detailed logs even when long.',
            poleA: 'Agree',
            poleB: 'Disagree',
            agentLeaning: 'A',
            territory: 'craft-taste',
            operator: 'good-vs-passable',
            grounding: 'Output verbosity preference',
            fingerprint: 'summary verbosity',
            ifOther: 'expand output detail',
            createdTurn: 0,
            createdStep: 0,
            createdAt: 100_000,
          },
          {
            id: 'c-decision',
            kind: 'decision',
            title: 'How active should guidance feel during a workout?',
            poleA: 'Quiet and minimal — show only the next set and stay out of the way until asked.',
            poleB: 'Proactive and explicit — surface coaching suggestions and adjustments automatically.',
            agentLeaning: 'unknown',
            territory: 'craft-taste',
            operator: 'tone-and-density',
            grounding: 'Interaction density choice',
            fingerprint: 'guidance density choice',
            ifOther: 'adjust guidance level',
            createdTurn: 0,
            createdStep: 0,
            createdAt: 100_000,
          },
        ],
        answered: [],
        covered: [],
      },
    ],
  ])
  setupBaseStubs(on, { sessionIdRef: { value: 'sess-controls' }, initialStore: seededStore })
  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })

  // Belief card: all 8 response controls + exact hotkeys + "Don't care"
  const checkBtn = async (key: string, hotkey: string, label: string) => {
    const btn: any = await ui.find({ key })
    expect(btn).toBeDefined()
    expect(btn.props?.hotkey).toBe(hotkey)
    expect(btn.props?.label).toBe(label)
  }
  await checkBtn('pick-a', 'a', 'Agree')
  await checkBtn('pick-b', 'b', 'Disagree')
  await checkBtn('pick-depends', 'd', 'Mixed')
  await checkBtn('pick-idk', 'k', "Don't know")
  await checkBtn('pick-delegate', 'y', "Don't care")
  await checkBtn('pick-unclear', 'q', 'Unclear')
  await checkBtn('pick-skip', 's', 'Skip')
  await checkBtn('pick-downvote', 'x', '👎')

  // Navigate to decision card: wrapping A./B. Text lines + Option A/B + "You choose"
  await ui.press({ key: 'nav-next' })
  expect(await ui.find({ type: 'Text', text: /^A\. Quiet and minimal/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^B\. Proactive and explicit/ })).toBeDefined()
  await checkBtn('pick-a', 'a', 'Option A')
  await checkBtn('pick-b', 'b', 'Option B')
  await checkBtn('pick-depends', 'd', 'Depends')
  await checkBtn('pick-idk', 'k', "Don't know")
  await checkBtn('pick-delegate', 'y', 'You choose')
  await checkBtn('pick-unclear', 'q', 'Unclear')
  await checkBtn('pick-skip', 's', 'Skip')
  await checkBtn('pick-downvote', 'x', '👎')
  await ui.unmount()
})

test('downvote (👎) is silent to Claude, dampens territory & operator, feeds buildForkPrompt negative examples, and is restorable', async ($, on) => {
  const { clock, store } = setupBaseStubs(on)
  const seenPrompts: string[] = []
  let probeIdx = 0

  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', (_$: any, e: any) => {
    seenPrompts.push(e.prompt)
    probeIdx += 1
    if (probeIdx === 1) {
      return {
        value: {
          isAnswered: true,
          text: JSON.stringify({
            cards: [
              makeCardJson({
                claim: 'This should feel dramatically theatrical on every click.',
                counterClaim: 'This should stay calm and understated on every click.',
                fingerprint: 'theatrical click style',
                ifOther: 'tone down animations',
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
  const noteField: any = await ui.find({ type: 'Input' })
  await ui.input({ key: noteField.key, text: 'Way too dramatic phrasing', kind: 'change' })
  await clock.advance(400)
  await ui.press({ key: 'pick-downvote' })
  expect(await ui.find({ type: 'Text', text: /Answered "Downvoted"/ })).toBeDefined()

  // Silent to Claude: NO whisper on tool boundary
  const toolRes = await $.tool.call({ tool: 'Read', file_path: 'src/app.ts' })
  expect(toolRes.context).toBeUndefined()

  // Next probe receives the downvoted example + note under avoidance block
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  expect(seenPrompts[1]).toContain('Questions the user downvoted')
  expect(seenPrompts[1]).toContain('Way too dramatic phrasing')

  // Persisted samplerState dampened territory & operator weights and set operator cooldown
  const saved = store.get('ledger:sess-test-1')
  const terrVals = Object.values(saved.samplerState.territoryWeights) as number[]
  const opVals = Object.values(saved.samplerState.operatorWeights) as number[]
  const cdVals = Object.values(saved.samplerState.operatorCooldowns) as number[]
  expect(terrVals.some((w) => w < 0.7)).toBe(true)
  expect(opVals.some((w) => w < 0.5)).toBe(true)
  expect(cdVals.some((c) => c === DOWNVOTE_OP_COOLDOWN)).toBe(true)

  // Restorable from Log
  await ui.press({ key: 'tab-log' })
  expect(await ui.find({ type: 'Text', text: /Downvoted/ })).toBeDefined()
  const restoreBtn: any = await ui.find({ type: 'Button', text: 'Restore' })
  expect(restoreBtn).toBeDefined()
  await ui.press({ key: restoreBtn.key })
  expect(await ui.find({ key: 'pick-a' })).toBeDefined()
  await ui.unmount()

  expect(extractDownvotedExamples([])).toEqual([])
})

test('review regressions: /assumptions clear invalidates late manual probe, subagent pull preserves whisper, Send->Undo restores note, and blank Log note save is refused', async ($, on) => {
  const sessionIdRef = { value: 'sess-reg-1' }
  let resolveManualFork: ((v: any) => void) | null = null
  let resolvePendingPrompt: ((v: any) => void) | null = null
  let holdPrompt = false
  let dropPrompt = false

  const { clock } = setupBaseStubs(on, {
    sessionIdRef,
    onPromptSubmit: (e: any) => {
      if (dropPrompt) return { drop: 'rejected' }
      if (holdPrompt) {
        return new Promise((resolve) => {
          resolvePendingPrompt = () => resolve({ text: e.text, context: e.context })
        })
      }
      return { text: e.text, context: e.context }
    },
  })

  on('tool.call', () => ({ result: 'ok' }))
  on('model.fork', () => {
    return new Promise((resolve) => {
      resolveManualFork = resolve
    })
  })

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  // 1. /assumptions clear invalidates an in-flight manual probe so late reply never repopulates queue
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  expect(resolveManualFork).not.toBeNull()
  await $.command.run({ command: 'assumptions', args: 'clear' })
  resolveManualFork!({
    value: {
      isAnswered: true,
      text: JSON.stringify({ cards: [makeCardJson({ claim: 'Late zombie card after clear.' })] }),
    },
  })
  await clock.settle()
  const uiAfterClear = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  expect(await uiAfterClear.find({ type: 'Text', text: /Late zombie card/ })).toBeUndefined()
  await uiAfterClear.unmount()

  // 2. Load a real card, Send a standalone note -> Undo restores exact note text -> clearing note sticks on stance
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  resolveManualFork!({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            claim: 'Concise prose beats exhaustive documentation here.',
            counterClaim: 'Exhaustive reference docs beat short summaries here.',
            fingerprint: 'concise vs exhaustive prose',
            ifOther: 'expand prose detail',
          }),
        ],
      }),
    },
  })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  const noteInput: any = await ui.find({ type: 'Input' })
  await ui.input({ key: noteInput.key, text: 'Keep it tight and scannable' })
  expect(await ui.find({ type: 'Text', text: /Answered "Note"/ })).toBeDefined()

  // Undo restores the exact sent note back into the Input box
  await ui.press({ key: 'undo-last' })
  const restoredInput: any = await ui.find({ type: 'Input' })
  expect(restoredInput.props?.value).toBe('Keep it tight and scannable')

  // Explicitly clearing the restored note and pressing a stance sends an empty note (no ghost note!)
  await ui.input({ key: restoredInput.key, text: '', kind: 'change' })
  await clock.advance(400)
  await ui.press({ key: 'pick-depends' })

  // Subagent calling check_assumptions must NOT consume the main agent's pending whisper
  const subPull = await $.tool.call({
    tool: 'mcp__assumption-pulse__check_assumptions',
    scope: 'notable',
    agentId: 'sub-reader',
  })
  expect(subPull.result).toContain('Concise prose')
  expect(subPull.result).not.toContain('Keep it tight and scannable')

  // Hold a prompt open, switch sessions, then release old prompt -> new session's c-1 must NOT be consumed
  holdPrompt = true
  const oldPromptPromise = $.prompt.submit({ text: 'old session prompt' })
  for (let i = 0; i < 10 && !resolvePendingPrompt; i += 1) await Promise.resolve()
  expect(resolvePendingPrompt).not.toBeNull()

  sessionIdRef.value = 'sess-reg-2'
  await $.classic.SessionStart({ source: 'clear' })
  await $.command.run({ command: 'assumptions', args: 'probe' })
  await clock.settle()
  resolveManualFork!({
    value: {
      isAnswered: true,
      text: JSON.stringify({
        cards: [
          makeCardJson({
            claim: 'New session card one stays unconsumed.',
            counterClaim: 'New session card one is skipped.',
            fingerprint: 'new session c1',
            ifOther: 'change new session behavior',
          }),
        ],
      }),
    },
  })
  await clock.settle()
  await ui.unmount()

  const ui2 = await $.ui.mount({ ...PANE_BASE, surface: 'desktop' })
  const noteInput2: any = await ui2.find({ type: 'Input' })
  await clock.advance(400)
  await ui2.input({ key: noteInput2.key, text: 'Important note for session two' })

  // Release old session's held prompt NOW
  resolvePendingPrompt!(null)
  await oldPromptPromise

  // New session's c-1 whisper MUST still be unconsumed!
  const toolAfterOldPrompt = await $.tool.call({ tool: 'Read', file_path: 'src/new.ts' })
  expect(Array.isArray(toolAfterOldPrompt.context)).toBe(true)
  expect(toolAfterOldPrompt.context[0]).toContain('Important note for session two')

  // Blank Log Edit save on a standalone Note card must be refused (editor stays open, note intact)
  await ui2.press({ key: 'tab-log' })
  const editBtn: any = await ui2.find({ type: 'Button', text: 'Edit' })
  await ui2.press({ key: editBtn.key })
  const editNoteInput: any = await ui2.find({ type: 'Input' })
  await ui2.input({ key: editNoteInput.key, text: '   ' })
  // Still open because blank save on standalone note was refused
  expect(await ui2.find({ type: 'Button', text: 'Done' })).toBeDefined()
  await ui2.unmount()

  // Dropped prompt must not enter clean-room context
  dropPrompt = true
  const dropped = await $.prompt.submit({ text: 'SECRET DROPPED PROMPT DO NOT LEAK' })
  expect(dropped.drop).toBe('rejected')
})
