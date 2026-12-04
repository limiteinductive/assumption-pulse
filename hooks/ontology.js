// Orthogonal Spark Engine: 6 domain-general territories × 12 cognitive operators +
// closed-loop downvote & fault-line adaptation + strict per-slot prompt binding.
// Relies on structural mechanisms (clean-room detachment, weighted rotation, strict slots,
// and user feedback) with lean, plain, neutral prompts.

export const SPEC_COOLDOWN_CARDS = 4
export const MIN_TERRITORY_WEIGHT = 0.25
export const MAX_TERRITORY_WEIGHT = 2.0
export const MIN_OPERATOR_WEIGHT = 0.15
export const MAX_OPERATOR_WEIGHT = 2.0
export const DOWNVOTE_OP_COOLDOWN = 4
export const MAX_FAULT_ATTEMPTS = 2

export const TERRITORIES = [
  {
    id: 'craft-taste',
    label: 'Taste & Experience',
    guidance:
      'Surface a preference about tone, layout, pacing, density, or how the result should feel to use or read.',
  },
  {
    id: 'quality-bar',
    label: 'Quality Bar',
    guidance:
      'Surface what makes the result genuinely good versus merely acceptable or wrong for this user.',
  },
  {
    id: 'premise-essence',
    label: 'Framing & Scope',
    guidance:
      'Question the core framing, underlying goal, scope boundary, or how Claude and the user are working together.',
  },
  {
    id: 'human-time',
    label: 'People & Time',
    guidance:
      'Look ahead to real usage weeks or months later: habits, friction, other readers or users, reversibility, and durability.',
  },
  {
    id: 'wild-card',
    label: 'Alternative Angle',
    guidance:
      'Explore a non-obvious alternative, inversion, or constraint that has not been discussed yet.',
  },
  {
    id: 'reality-spec',
    label: 'Real-World Constraints',
    guidance:
      'Check one concrete, unverified fact about the user’s real-world environment, resources, or external constraints.',
  },
]

export const NON_SPEC_TERRITORIES = TERRITORIES.filter((t) => t.id !== 'reality-spec')

export const OPERATORS = [
  {
    id: 'good-vs-passable',
    label: 'Good vs. passable',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: true,
    move: 'Identify what separates a genuinely good outcome from a technically correct but underwhelming one.',
  },
  {
    id: 'anti-goal',
    label: 'Anti-goal',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: true,
    move: 'Name a specific outcome, style, or side effect the user would strongly want to avoid.',
  },
  {
    id: 'subtraction',
    label: 'Subtraction',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: true,
    move: 'Test whether removing an assumed part or step would improve the result, not just shrink it.',
  },
  {
    id: 'inversion',
    label: 'Inversion',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: true,
    move: 'Flip the assumed direction of flow, initiative, or timing (for example, automatic vs. manual, upfront vs. on-demand).',
  },
  {
    id: 'tone-and-density',
    label: 'Tone & density',
    preferredKind: 'decision',
    tension: 'normal',
    specCompatible: false,
    move: 'Contrast two plain-language options for tone, density, pacing, or level of guidance in practice.',
  },
  {
    id: 'pre-mortem',
    label: 'Pre-mortem',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: true,
    move: 'Assume this falls out of use or misses the mark a month from now; name the most likely practical or human reason.',
  },
  {
    id: 'rival-approach',
    label: 'Rival approach',
    preferredKind: 'decision',
    tension: 'high',
    specCompatible: true,
    move: 'Contrast the current direction with a genuinely different, coherent alternative approach.',
  },
  {
    id: 'taste-tradeoff',
    label: 'Taste trade-off',
    preferredKind: 'decision',
    tension: 'normal',
    specCompatible: false,
    move: 'Frame a concrete preference trade-off (such as simplicity vs. control, opinionated defaults vs. flexibility, or brevity vs. detail).',
  },
  {
    id: 'meta-collaboration',
    label: 'Collaboration style',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: false,
    move: 'Check how Claude should collaborate right now: how much to push back, when to explore vs. execute, or which judgments belong to the user.',
  },
  {
    id: 'first-principles',
    label: 'Core unit',
    preferredKind: 'belief',
    tension: 'normal',
    specCompatible: true,
    move: 'Question the basic unit, concept, or assumption the current approach is built on.',
  },
  {
    id: 'second-order',
    label: 'Second-order effect',
    preferredKind: 'belief',
    tension: 'normal',
    specCompatible: true,
    move: 'Consider how people will change their behavior once this exists, and whether that helps or hurts.',
  },
  {
    id: 'constraint-test',
    label: 'Constraint test',
    preferredKind: 'belief',
    tension: 'high',
    specCompatible: true,
    move: 'Apply a tight hypothetical constraint (such as a 3-second limit, minimal elements, or a first-time user) to expose a hidden trade-off.',
  },
]

export const DIALECTIC_FOLLOWUP_OPERATOR = {
  id: 'dialectic-followup',
  label: 'Follow-up',
  preferredKind: 'belief',
  tension: 'high',
  specCompatible: true,
  move: 'Go one level deeper on the user reaction below—test the underlying preference or implication without repeating the original card.',
}

const TERRITORY_BY_ID = new Map(TERRITORIES.map((t) => [t.id, t]))
const OPERATOR_BY_ID = new Map([
  ...OPERATORS.map((o) => [o.id, o]),
  [DIALECTIC_FOLLOWUP_OPERATOR.id, DIALECTIC_FOLLOWUP_OPERATOR],
])

export function getTerritory(id) {
  return typeof id === 'string' ? (TERRITORY_BY_ID.get(id) ?? null) : null
}

export function getOperator(id) {
  return typeof id === 'string' ? (OPERATOR_BY_ID.get(id) ?? null) : null
}

/**
 * Gracefully map pre-v0.4 stored cards (dimension/altitude) onto the 6 territories.
 */
export function mapLegacyTerritory(dimension, altitude) {
  if (altitude === 'mechanism' || dimension === 'evidence') return 'reality-spec'
  if (dimension === 'values') return 'craft-taste'
  if (dimension === 'horizon' || dimension === 'people' || altitude === 'behavior') return 'human-time'
  if (dimension === 'framing' || dimension === 'process' || dimension === 'legibility' || altitude === 'frame') {
    return 'premise-essence'
  }
  if (altitude === 'strategy') return 'quality-bar'
  return 'premise-essence'
}

export function clampTerritoryWeight(w) {
  const num = Number(w)
  if (!Number.isFinite(num)) return 1.0
  return Math.max(MIN_TERRITORY_WEIGHT, Math.min(MAX_TERRITORY_WEIGHT, Number(num.toFixed(3))))
}

export function clampOperatorWeight(w) {
  const num = Number(w)
  if (!Number.isFinite(num)) return 1.0
  return Math.max(MIN_OPERATOR_WEIGHT, Math.min(MAX_OPERATOR_WEIGHT, Number(num.toFixed(3))))
}

/**
 * Update per-territory sampling weight from user reaction:
 * - 'dampen' (skip / delegate): × 0.7 (floor 0.25)
 * - 'downvote' (👎): × 0.55 (floor 0.25)
 * - 'boost' (diverged / Mixed / Note): × 1.3 (cap 2.0)
 */
export function updateTerritoryWeight(weights, territoryId, direction) {
  const resolved = getTerritory(territoryId)
  if (!resolved) return { ...(weights ?? {}) }
  const next = { ...(weights ?? {}) }
  const current = clampTerritoryWeight(next[resolved.id] ?? 1.0)
  if (direction === 'downvote') {
    next[resolved.id] = clampTerritoryWeight(current * 0.55)
  } else if (direction === 'dampen') {
    next[resolved.id] = clampTerritoryWeight(current * 0.7)
  } else if (direction === 'boost') {
    next[resolved.id] = clampTerritoryWeight(current * 1.3)
  }
  return next
}

/**
 * Update per-operator sampling weight from user reaction:
 * - 'downvote' (👎): × 0.3 (floor 0.15)
 * - 'boost' (diverged / Mixed / Note): × 1.2 (cap 2.0)
 */
export function updateOperatorWeight(weights, operatorId, direction) {
  const resolved = getOperator(operatorId)
  if (!resolved || resolved.id === DIALECTIC_FOLLOWUP_OPERATOR.id) return { ...(weights ?? {}) }
  const next = { ...(weights ?? {}) }
  const current = clampOperatorWeight(next[resolved.id] ?? 1.0)
  if (direction === 'downvote') {
    next[resolved.id] = clampOperatorWeight(current * 0.3)
  } else if (direction === 'boost') {
    next[resolved.id] = clampOperatorWeight(current * 1.2)
  }
  return next
}

export function sanitizeSamplerState(raw = {}) {
  const validTerrSet = new Set(TERRITORIES.map((t) => t.id))
  const validNonSpecSet = new Set(NON_SPEC_TERRITORIES.map((t) => t.id))
  const validOpSet = new Set(OPERATORS.map((o) => o.id))

  const territoryWeights = {}
  if (raw?.territoryWeights && typeof raw.territoryWeights === 'object') {
    for (const [k, v] of Object.entries(raw.territoryWeights)) {
      if (validTerrSet.has(k)) territoryWeights[k] = clampTerritoryWeight(v)
    }
  }

  const operatorWeights = {}
  if (raw?.operatorWeights && typeof raw.operatorWeights === 'object') {
    for (const [k, v] of Object.entries(raw.operatorWeights)) {
      if (validOpSet.has(k)) operatorWeights[k] = clampOperatorWeight(v)
    }
  }

  const operatorCooldowns = {}
  if (raw?.operatorCooldowns && typeof raw.operatorCooldowns === 'object') {
    for (const [k, v] of Object.entries(raw.operatorCooldowns)) {
      if (validOpSet.has(k) && typeof v === 'number' && v > 0) {
        operatorCooldowns[k] = Math.min(12, Math.floor(v))
      }
    }
  }

  const territoryStaleness = {}
  if (raw?.territoryStaleness && typeof raw.territoryStaleness === 'object') {
    for (const [k, v] of Object.entries(raw.territoryStaleness)) {
      if (validNonSpecSet.has(k) && typeof v === 'number' && v >= 0) {
        territoryStaleness[k] = Math.min(20, Math.floor(v))
      }
    }
  }

  const operatorStaleness = {}
  if (raw?.operatorStaleness && typeof raw.operatorStaleness === 'object') {
    for (const [k, v] of Object.entries(raw.operatorStaleness)) {
      if (validOpSet.has(k) && typeof v === 'number' && v >= 0) {
        operatorStaleness[k] = Math.min(30, Math.floor(v))
      }
    }
  }

  const faultLineAttempts = {}
  if (raw?.faultLineAttempts && typeof raw.faultLineAttempts === 'object') {
    for (const [k, v] of Object.entries(raw.faultLineAttempts)) {
      if (typeof k === 'string' && typeof v === 'number' && v > 0) {
        faultLineAttempts[k] = Math.floor(v)
      }
    }
  }

  return {
    lastTerritory: getTerritory(raw?.lastTerritory)?.id ?? null,
    lastOperator: getOperator(raw?.lastOperator)?.id ?? null,
    territoryWeights,
    operatorWeights,
    operatorCooldowns,
    territoryStaleness,
    operatorStaleness,
    specCooldown:
      typeof raw?.specCooldown === 'number' && Number.isFinite(raw.specCooldown)
        ? Math.max(0, Math.floor(raw.specCooldown))
        : SPEC_COOLDOWN_CARDS,
    forksSinceFollowup:
      typeof raw?.forksSinceFollowup === 'number' && Number.isFinite(raw.forksSinceFollowup)
        ? Math.max(0, Math.floor(raw.forksSinceFollowup))
        : 0,
    followedFaultIds: Array.isArray(raw?.followedFaultIds)
      ? raw.followedFaultIds.filter((id) => typeof id === 'string').slice(-40)
      : [],
    faultLineAttempts,
  }
}

function pickWeightedFromList(items, weightFn, rng) {
  if (items.length <= 1) return items[0] ?? null
  let total = 0
  const weights = items.map((item) => {
    const w = Math.max(0.01, Number(weightFn(item)) || 0.01)
    total += w
    return w
  })
  let r = rng() * total
  for (let i = 0; i < items.length; i += 1) {
    r -= weights[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

/**
 * Deal `count` structurally orthogonal (territory, operator, preferredKind) slots.
 * - Uses recency-guarded weighted sampling so `territoryWeights` and `operatorWeights`
 *   genuinely change long-run frequency while staleness prevents total starvation.
 * - `reality-spec` is ONLY ever dealt as a dedicated 1-slot probe when `specCooldown <= 0`,
 *   so non-spec slots never get mixed with raw execution traces.
 * - Reserves dialectic follow-up BEFORE drawing fresh slots and retires stubborn fault lines
 *   after `MAX_FAULT_ATTEMPTS` unsuccessful tries.
 */
export function sampleCardSlots(
  rawState = {},
  { count = 2, highTension = false, faultLines = [], allowSpec = true, rng = Math.random } = {},
) {
  const state = sanitizeSamplerState(rawState)
  const slotCount = Math.max(1, Math.min(3, Number(count) || 2))
  const nonSpecIds = NON_SPEC_TERRITORIES.map((t) => t.id)
  const allOpIds = OPERATORS.map((o) => o.id)

  let lastTerritory = state.lastTerritory
  let lastOperator = state.lastOperator
  let specCooldown = state.specCooldown
  let forksSinceFollowup = state.forksSinceFollowup
  const territoryWeights = { ...state.territoryWeights }
  const operatorWeights = { ...state.operatorWeights }
  const operatorCooldowns = { ...state.operatorCooldowns }
  const territoryStaleness = { ...state.territoryStaleness }
  const operatorStaleness = { ...state.operatorStaleness }
  const followedFaultIds = [...state.followedFaultIds]
  const faultLineAttempts = { ...state.faultLineAttempts }
  const followedSet = new Set(followedFaultIds)

  const pickOperatorFor = (territoryId, pickedOps) => {
    const isSpec = territoryId === 'reality-spec'
    const baseFilter = (id) => {
      const op = getOperator(id)
      if (!op) return false
      if (pickedOps.includes(id)) return false
      if (id === lastOperator) return false
      if (isSpec && !op.specCompatible) return false
      return true
    }

    let pool = allOpIds.filter((id) => baseFilter(id) && (operatorCooldowns[id] ?? 0) <= 0)
    if (pool.length === 0) pool = allOpIds.filter(baseFilter)
    if (pool.length === 0) pool = allOpIds.filter((id) => !pickedOps.includes(id) && (!isSpec || getOperator(id)?.specCompatible))
    if (pool.length === 0) pool = [allOpIds[0]]

    if (highTension) {
      const intense = pool.filter((id) => getOperator(id)?.tension === 'high')
      if (intense.length > 0) pool = intense
    }

    return pickWeightedFromList(
      pool,
      (id) => {
        const w = clampOperatorWeight(operatorWeights[id] ?? 1.0)
        const stale = Math.min(8, operatorStaleness[id] ?? 0)
        const staleBoost = w < 0.5 ? stale * 0.05 : stale * 0.25
        return w * (1 + staleBoost)
      },
      rng,
    )
  }

  // Dedicated 1-slot reality-spec probe (ONLY when cooldown elapsed & allowed; never mixed with non-spec slots)
  const specWeight = clampTerritoryWeight(territoryWeights['reality-spec'] ?? 1.0)
  const specProb = Math.min(0.42, 0.32 * specWeight)
  if (allowSpec && specCooldown <= 0 && lastTerritory !== 'reality-spec' && rng() < specProb) {
    const opId = pickOperatorFor('reality-spec', [])
    const specTerritory = getTerritory('reality-spec')
    const op = getOperator(opId) ?? OPERATORS[0]
    const slots = [
      {
        slotIndex: 1,
        territory: specTerritory,
        operator: op,
        preferredKind: op.preferredKind,
      },
    ]
    const nextOpStale = { ...operatorStaleness }
    for (const id of allOpIds) nextOpStale[id] = id === opId ? 0 : Math.min(30, (nextOpStale[id] ?? 0) + 1)
    const nextOpCd = {}
    for (const [k, v] of Object.entries(operatorCooldowns)) {
      if (v > 1) nextOpCd[k] = v - 1
    }
    return {
      slots,
      nextState: {
        ...state,
        lastTerritory: 'reality-spec',
        lastOperator: opId,
        specCooldown: SPEC_COOLDOWN_CARDS,
        operatorStaleness: nextOpStale,
        operatorCooldowns: nextOpCd,
        forksSinceFollowup: forksSinceFollowup + 1,
      },
    }
  }

  // Reserve dialectic follow-up FIRST so it never duplicates territories or triggers double spec.
  let reservedFollowup = null
  if (forksSinceFollowup >= 2 && Array.isArray(faultLines)) {
    const candidateFl = faultLines.find((fl) => {
      if (!fl || !fl.id) return false
      if (followedSet.has(fl.id)) return false
      if ((faultLineAttempts[fl.id] ?? 0) >= MAX_FAULT_ATTEMPTS) return false
      const flTerr = getTerritory(fl.territory)?.id ?? mapLegacyTerritory(fl.dimension, fl.altitude)
      return flTerr !== 'reality-spec'
    })
    if (candidateFl) {
      const flTerrId = getTerritory(candidateFl.territory)?.id ?? mapLegacyTerritory(candidateFl.dimension, candidateFl.altitude)
      reservedFollowup = {
        territory: getTerritory(flTerrId) ?? getTerritory('premise-essence'),
        faultLine: candidateFl,
      }
    }
  }

  const pickedTerritoryIds = reservedFollowup ? [reservedFollowup.territory.id] : []
  const pickedOperatorIds = []
  const freshSlotsNeeded = reservedFollowup ? slotCount - 1 : slotCount
  const slots = []

  const nextTerrStale = { ...territoryStaleness }
  const nextOpStale = { ...operatorStaleness }

  for (let i = 0; i < freshSlotsNeeded; i += 1) {
    let terrPool = nonSpecIds.filter((id) => !pickedTerritoryIds.includes(id) && id !== lastTerritory)
    if (terrPool.length === 0) terrPool = nonSpecIds.filter((id) => !pickedTerritoryIds.includes(id))
    if (terrPool.length === 0) terrPool = [...nonSpecIds]

    const territoryId = pickWeightedFromList(
      terrPool,
      (id) => {
        const w = clampTerritoryWeight(territoryWeights[id] ?? 1.0)
        const stale = Math.min(6, nextTerrStale[id] ?? 0)
        const staleBoost = w < 0.5 ? stale * 0.08 : stale * 0.28
        return w * (1 + staleBoost)
      },
      rng,
    )

    pickedTerritoryIds.push(territoryId)
    lastTerritory = territoryId
    specCooldown = Math.max(0, specCooldown - 1)
    for (const id of nonSpecIds) {
      nextTerrStale[id] = id === territoryId ? 0 : Math.min(20, (nextTerrStale[id] ?? 0) + 1)
    }

    const operatorId = pickOperatorFor(territoryId, pickedOperatorIds)
    pickedOperatorIds.push(operatorId)
    lastOperator = operatorId
    for (const id of allOpIds) {
      nextOpStale[id] = id === operatorId ? 0 : Math.min(30, (nextOpStale[id] ?? 0) + 1)
    }

    const territory = getTerritory(territoryId) ?? NON_SPEC_TERRITORIES[0]
    const operator = getOperator(operatorId) ?? OPERATORS[0]
    slots.push({
      slotIndex: slots.length + 1,
      territory,
      operator,
      preferredKind: operator.preferredKind,
    })
  }

  let nextFollowedFaultIds = followedFaultIds
  if (reservedFollowup) {
    slots.push({
      slotIndex: slots.length + 1,
      territory: reservedFollowup.territory,
      operator: DIALECTIC_FOLLOWUP_OPERATOR,
      preferredKind: 'belief',
      faultLine: reservedFollowup.faultLine,
    })
    lastTerritory = reservedFollowup.territory.id
    specCooldown = Math.max(0, specCooldown - 1)
    nextFollowedFaultIds = [...followedFaultIds, reservedFollowup.faultLine.id].slice(-40)
    forksSinceFollowup = 0
  } else {
    forksSinceFollowup += 1
  }

  const nextOpCd = {}
  for (const [k, v] of Object.entries(operatorCooldowns)) {
    if (v > 1) nextOpCd[k] = v - 1
  }

  return {
    slots,
    nextState: {
      lastTerritory,
      lastOperator,
      territoryWeights,
      operatorWeights,
      operatorCooldowns: nextOpCd,
      territoryStaleness: nextTerrStale,
      operatorStaleness: nextOpStale,
      specCooldown,
      forksSinceFollowup,
      followedFaultIds: nextFollowedFaultIds,
      faultLineAttempts,
    },
  }
}

/**
 * Commit sampler progression ONLY for cards that were actually accepted into the queue.
 */
export function commitSamplerResults(rawPrevState = {}, sampled = {}, acceptedCards = []) {
  const prev = sanitizeSamplerState(rawPrevState)
  const nonSpecIds = NON_SPEC_TERRITORIES.map((t) => t.id)
  const allOpIds = OPERATORS.map((o) => o.id)
  const nonSpecSet = new Set(nonSpecIds)
  const opSet = new Set(allOpIds)

  let lastTerritory = prev.lastTerritory
  let lastOperator = prev.lastOperator
  let specCooldown = prev.specCooldown
  let forksSinceFollowup = prev.forksSinceFollowup
  const territoryStaleness = { ...prev.territoryStaleness }
  const operatorStaleness = { ...prev.operatorStaleness }
  const operatorCooldowns = { ...prev.operatorCooldowns }
  const followedFaultIds = [...prev.followedFaultIds]
  const faultLineAttempts = { ...prev.faultLineAttempts }

  const slots = Array.isArray(sampled?.slots) ? sampled.slots : []
  const flSlot = slots.find((s) => s.operator?.id === DIALECTIC_FOLLOWUP_OPERATOR.id && s.faultLine?.id)

  if (!Array.isArray(acceptedCards) || acceptedCards.length === 0) {
    if (flSlot?.faultLine?.id) {
      const fid = flSlot.faultLine.id
      const tries = (faultLineAttempts[fid] ?? 0) + 1
      faultLineAttempts[fid] = tries
      if (tries >= MAX_FAULT_ATTEMPTS && !followedFaultIds.includes(fid)) {
        followedFaultIds.push(fid)
      }
    }
    return {
      ...prev,
      followedFaultIds: followedFaultIds.slice(-40),
      faultLineAttempts,
    }
  }

  let acceptedFollowup = false
  for (const card of acceptedCards) {
    const tId = card.territory
    const oId = card.operator

    if (tId === 'reality-spec') {
      specCooldown = SPEC_COOLDOWN_CARDS
      lastTerritory = tId
    } else if (nonSpecSet.has(tId)) {
      specCooldown = Math.max(0, specCooldown - 1)
      lastTerritory = tId
      for (const id of nonSpecIds) {
        territoryStaleness[id] = id === tId ? 0 : Math.min(20, (territoryStaleness[id] ?? 0) + 1)
      }
    }

    if (oId === DIALECTIC_FOLLOWUP_OPERATOR.id) {
      acceptedFollowup = true
      if (flSlot?.faultLine?.id && !followedFaultIds.includes(flSlot.faultLine.id)) {
        followedFaultIds.push(flSlot.faultLine.id)
      }
    } else if (opSet.has(oId)) {
      lastOperator = oId
      for (const id of allOpIds) {
        operatorStaleness[id] = id === oId ? 0 : Math.min(30, (operatorStaleness[id] ?? 0) + 1)
      }
    }
  }

  if (flSlot?.faultLine?.id && !acceptedFollowup) {
    const fid = flSlot.faultLine.id
    const tries = (faultLineAttempts[fid] ?? 0) + 1
    faultLineAttempts[fid] = tries
    if (tries >= MAX_FAULT_ATTEMPTS && !followedFaultIds.includes(fid)) {
      followedFaultIds.push(fid)
    }
  }

  const nextOpCd = {}
  for (const [k, v] of Object.entries(operatorCooldowns)) {
    const rem = v - acceptedCards.length
    if (rem > 0) nextOpCd[k] = rem
  }

  forksSinceFollowup = acceptedFollowup ? 0 : forksSinceFollowup + 1

  return {
    lastTerritory,
    lastOperator,
    territoryWeights: { ...prev.territoryWeights },
    operatorWeights: { ...prev.operatorWeights },
    operatorCooldowns: nextOpCd,
    territoryStaleness,
    operatorStaleness,
    specCooldown,
    forksSinceFollowup,
    followedFaultIds: followedFaultIds.slice(-40),
    faultLineAttempts,
  }
}

/**
 * Build a lean, plain, neutral prompt for either clean-room or attached-fork probes.
 * Structural affordances (detachment, slot rotation, compact covered tags, user signals,
 * and downvote avoidance) carry the variety instead of stylized few-shot examples.
 */
export function buildForkPrompt({
  slots = [],
  recentEvents = [],
  userIntentArc = [],
  coveredItems = [],
  faultLines = [],
  downvotedExamples = [],
  highTension = false,
  currentUserPrompt = '',
  isStandaloneFallback = false,
  isCleanRoom = false,
  reason = 'interval',
} = {}) {
  const effectiveSlots =
    Array.isArray(slots) && slots.length > 0
      ? slots
      : [
          {
            slotIndex: 1,
            territory: TERRITORIES[0],
            operator: OPERATORS[4],
            preferredKind: OPERATORS[4].preferredKind,
          },
          {
            slotIndex: 2,
            territory: TERRITORIES[1],
            operator: OPERATORS[0],
            preferredKind: OPERATORS[0].preferredKind,
          },
        ]

  const hasSpecSlot = effectiveSlots.some((s) => s.territory.id === 'reality-spec')
  const hasHorizonSlot = effectiveSlots.some(
    (s) => s.territory.id === 'human-time' || s.territory.id === 'premise-essence',
  )

  const slotsBlock = effectiveSlots
    .map((s) => {
      const base =
        `- Slot ${s.slotIndex} | territory="${s.territory.id}" | operator="${s.operator.id}" | kind="${s.preferredKind}"\n` +
        `  Area: ${s.territory.guidance}\n` +
        `  Angle: ${s.operator.move}`
      if (s.faultLine) {
        const noteBit = s.faultLine.note ? ` | user note: "${s.faultLine.note}"` : ''
        return `${base}\n  Prior reaction: "${s.faultLine.summary}" (${s.faultLine.reaction}${noteBit})`
      }
      return base
    })
    .join('\n')

  // Compact 2-4 word topic tags only (never paste verbatim past sentences)
  const coveredTopics = []
  const seenTopic = new Set()
  for (const item of coveredItems.slice(-30)) {
    const rawTag =
      typeof item?.fingerprint === 'string' && item.fingerprint.trim()
        ? item.fingerprint.trim()
        : typeof item?.title === 'string' && item.title.trim()
          ? item.title.trim().split(/\s+/).slice(0, 4).join(' ')
          : ''
    const norm = rawTag.toLowerCase()
    if (rawTag && !seenTopic.has(norm)) {
      seenTopic.add(norm)
      coveredTopics.push(rawTag)
    }
  }
  const coveredBlock = coveredTopics.length > 0 ? coveredTopics.join(' · ') : '(none yet)'

  const faultLinesBlock =
    Array.isArray(faultLines) && faultLines.length > 0
      ? [
          '',
          'Recent user reactions (context for user preferences—do not repeat):',
          ...faultLines.slice(0, 4).map((fl) => {
            const noteBit = fl.note ? ` [note: "${fl.note}"]` : ''
            return `- [${fl.territory}] "${fl.summary}" → ${fl.reaction}${noteBit}`
          }),
        ].join('\n')
      : ''

  const downvotedBlock =
    Array.isArray(downvotedExamples) && downvotedExamples.length > 0
      ? [
          '',
          'Questions the user downvoted — avoid this style, framing, or angle:',
          ...downvotedExamples.slice(0, 3).map((dv) => {
            const whyBit = dv.note ? ` (note: "${dv.note}")` : ''
            return `- [${dv.territory}/${dv.operator}] "${dv.title}"${whyBit}`
          }),
        ].join('\n')
      : ''

  let contextBlock
  if (isCleanRoom) {
    const arcLines =
      Array.isArray(userIntentArc) && userIntentArc.length > 0
        ? userIntentArc.slice(-8).map((line) => `- ${line}`)
        : currentUserPrompt
          ? [`- User goal: ${currentUserPrompt.slice(0, 800)}`]
          : ['- (session in progress)']
    contextBlock = ['Session goals (detached from low-level execution steps):', ...arcLines].join('\n')
  } else if (hasSpecSlot) {
    const eventsBlock =
      recentEvents.length > 0
        ? recentEvents.slice(-8).map((ev) => `- ${ev}`).join('\n')
        : '- (recent conversation steps)'
    contextBlock = ['Recent session activity:', eventsBlock].join('\n')
  } else {
    contextBlock =
      'Step back from the last tool call or edit; focus on the overall goal, quality bar, user preferences, or collaboration.'
  }

  const fallbackContext = isStandaloneFallback
    ? [
        '',
        'Current user request:',
        currentUserPrompt ? currentUserPrompt.slice(0, 1200) : '(see session goal)',
      ].join('\n')
    : !isCleanRoom && currentUserPrompt && !hasSpecSlot
      ? ['', `User goal: ${currentUserPrompt.slice(0, 320)}`].join('\n')
      : ''

  const durabilityNote = hasHorizonSlot
    ? '\nFor durability/horizon cards, distinguish single-use hack, pragmatic shortcut (with revisit trigger), and long-term commitment.'
    : ''

  const tensionLine = highTension
    ? 'Tension boost: the user agreed with the last few cards—surface a genuinely non-obvious or lower-confidence premise (omit a slot if none fits).'
    : 'Only emit a card if the user might plausibly disagree, pause, or reveal a real preference; omit obvious checks.'

  // Dynamic schema matching ONLY the dealt slots
  const exampleEntries = effectiveSlots.map((s) =>
    s.preferredKind === 'decision'
      ? `  {"slot":${s.slotIndex},"kind":"decision","territory":"${s.territory.id}","operator":"${s.operator.id}","title":"<short plain framing <= 68 chars>","poleA":"<plain concrete option A <= 72 chars>","poleB":"<plain contrasting option B <= 72 chars>","agentLeaning":"A|B|unknown","fingerprint":"2-4 word topic","grounding":"why this matters now <= 80 chars","ifOther":"what changes if the other option is picked"}`
      : `  {"slot":${s.slotIndex},"kind":"belief","territory":"${s.territory.id}","operator":"${s.operator.id}","claim":"<positive declarative premise <= 135 chars>","counterClaim":"<mutually exclusive positive alternative <= 135 chars>","agentBets":"claim|counterClaim|unknown","fingerprint":"2-4 word topic","grounding":"why this matters now <= 80 chars","ifOther":"what changes if the alternative holds"}`,
  )

  return [
    'SIDE-CHANNEL ASSUMPTION CHECK — you have NO tools here. Output STRICT JSON ONLY (no markdown fences, no prose, do not continue the task).',
    '',
    `Trigger: ${reason}`,
    contextBlock,
    fallbackContext,
    '',
    'Assigned slots (emit at most 1 card per slot, matching its exact slot, kind, territory, and operator):',
    slotsBlock,
    faultLinesBlock,
    downvotedBlock,
    durabilityNote,
    '',
    'Already covered topics (do not repeat or rephrase):',
    coveredBlock,
    '',
    tensionLine,
    '',
    'Rules:',
    '1. STRICT SLOT FIDELITY: match each card to its assigned slot, kind, territory, and operator. Omit a slot rather than drifting into an unassigned area.',
    '2. PLAIN, DIRECT VOICE: write like a sharp, grounded colleague. State the actual trade-off or premise plainly; avoid forced object metaphors ("A Leica shutter:", "A ship\'s logbook:", "A Swiss watch:"), poetic filler, or buzzwords.',
    '3. STAY OUT OF IMPLEMENTATION TRIVIA: on non-"reality-spec" slots, do not write "<fact>, so the app/system needs <feature>" or anchor claims on source filenames.',
    '4. USER-JUDGEABLE ONLY: ask only about things the user is better placed to judge (intent, taste, priorities, risk tolerance, habits, or real-world constraints).',
    '5. MUTUALLY EXCLUSIVE PAIRS: for "belief" cards, `claim` and `counterClaim` must be incompatible positive declarative sentences (never a "not ..." mirror, never ending in "?").',
    '6. Set `agentBets` / `agentLeaning` honestly ("unknown" when genuinely open). No generic "add tests / error handling / logging" boilerplate.',
    '',
    'Return STRICT JSON ONLY inside {"cards":[...]}:',
    '{"cards":[',
    exampleEntries.join(',\n'),
    ']}',
  ]
    .filter((line) => line !== undefined)
    .join('\n')
}
