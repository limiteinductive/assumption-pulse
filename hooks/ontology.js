// Unified 8-dimension, 40-lens epistemic ontology + 3-altitude excavation sampler
// Designed to surface non-obvious hidden assumptions (beliefs/premises) that the
// user is uniquely positioned to judge, rather than surface micro-decisions.

export const DIMENSIONS = [
  { id: 'framing', label: 'Framing' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'solution', label: 'Solution' },
  { id: 'horizon', label: 'Horizon' },
  { id: 'people', label: 'People' },
  { id: 'values', label: 'Values' },
  { id: 'process', label: 'Process' },
  { id: 'legibility', label: 'Legibility' },
]

export const ALTITUDES = [
  {
    id: 'mechanism',
    label: 'Mechanism',
    guidance:
      "Excavate an unverified belief about the user's real-world environment, data scale, deployment/CI setup, or existing system quirks that the agent cannot verify from local files alone.",
  },
  {
    id: 'behavior',
    label: 'Behavior',
    guidance:
      'Excavate an unstated belief about how the user or other people think, work, notice things, or will actually use this in practice.',
  },
  {
    id: 'frame',
    label: 'Frame',
    guidance:
      'Excavate a big-picture/meta belief about the real goal, the true bottleneck, the durability tier (hack vs. shortcut vs. long-term), or whether a whole component needs to exist at all.',
  },
]

const ALTITUDE_BY_ID = new Map(ALTITUDES.map((a) => [a.id, a]))

export function getAltitude(id) {
  return ALTITUDE_BY_ID.get(id) ?? null
}

export const LENSES = [
  // 1. Framing (5)
  {
    id: 'literal-vs-spirit',
    dimension: 'framing',
    label: 'Literal vs. spirit',
    tension: 'high',
    probe: 'What belief about the user’s underlying intent makes your literal vs. loose reading of the prompt right?',
  },
  {
    id: 'problem-substitution',
    dimension: 'framing',
    label: 'Problem substitution',
    tension: 'high',
    probe: 'What belief lets you treat this narrower neighboring problem as sufficient instead of the root issue?',
  },
  {
    id: 'success-criterion',
    dimension: 'framing',
    label: 'Success criterion',
    tension: 'normal',
    probe: 'What observable outcome are you assuming counts as "done" in the user’s eyes?',
  },
  {
    id: 'priority-weights',
    dimension: 'framing',
    label: 'Priority weights',
    tension: 'normal',
    probe: 'What belief about what the user values most makes letting one competing goal win here right?',
  },
  {
    id: 'scope-omission',
    dimension: 'framing',
    label: 'Scope / omission',
    tension: 'high',
    probe: 'What belief about boundaries justifies quietly pulling an adjacent case in-scope or leaving it out?',
  },

  // 2. Evidence & Epistemics (7)
  {
    id: 'provenance',
    dimension: 'evidence',
    label: 'Unverified belief',
    tension: 'high',
    probe: 'What unverified belief about the user’s context, history, or external setup are you relying on without checking?',
  },
  {
    id: 'source-authority',
    dimension: 'evidence',
    label: 'Source authority',
    tension: 'normal',
    probe: 'When two docs, configs, or signals disagree, what makes you believe one is still the true source of truth?',
  },
  {
    id: 'selection-bias',
    dimension: 'evidence',
    label: 'Visibility bias',
    tension: 'normal',
    probe: 'What are you assuming about cases or users that were NOT visible in the files/logs you inspected?',
  },
  {
    id: 'unit-of-analysis',
    dimension: 'evidence',
    label: 'Unit of analysis',
    tension: 'normal',
    probe: 'What belief about the domain justifies counting or grouping entities at this granularity?',
  },
  {
    id: 'magnitudes-env',
    dimension: 'evidence',
    label: 'Scale & environment',
    tension: 'normal',
    probe: 'What real-world volume, latency, OS, or deployment constraint are you silently assuming holds?',
  },
  {
    id: 'causal-attribution',
    dimension: 'evidence',
    label: 'Causal story',
    tension: 'high',
    probe: 'What causal belief about why the problem happens in real life are you betting this fix depends on?',
  },
  {
    id: 'chestertons-fence',
    dimension: 'evidence',
    label: "Chesterton's fence",
    tension: 'high',
    probe: 'What existing quirk are you assuming is obsolete/accidental rather than protecting against a real constraint?',
  },

  // 3. Solution Space (5)
  {
    id: 'necessity-inversion',
    dimension: 'solution',
    label: 'Necessity / inversion',
    tension: 'high',
    probe: 'What belief says a piece of machinery you are building must exist at all?',
  },
  {
    id: 'rejected-alternative',
    dimension: 'solution',
    label: 'Passed-over path',
    tension: 'normal',
    probe: 'What premise about the user or system made a simpler or different approach look unsuitable?',
  },
  {
    id: 'implicit-analogy',
    dimension: 'solution',
    label: 'Implicit analogy',
    tension: 'normal',
    probe: 'What borrowed pattern are you assuming shares the same real-world constraints as this situation?',
  },
  {
    id: 'altitude-placement',
    dimension: 'solution',
    label: 'Altitude & placement',
    tension: 'normal',
    probe: 'What belief about callers or reuse makes intervening at this layer rather than higher/lower right?',
  },
  {
    id: 'build-vs-borrow',
    dimension: 'solution',
    label: 'Build vs. borrow',
    tension: 'normal',
    probe: 'What belief about maintenance or dependency weight justifies hand-rolling vs. pulling in an existing tool?',
  },

  // 4. Time, Horizon & Commitment (4)
  {
    id: 'durability-intent',
    dimension: 'horizon',
    label: 'Hack vs. durable',
    tension: 'high',
    probe:
      'What belief about lifespan makes this investment tier right: single-use hack (discard point), pragmatic shortcut (revisit trigger), or long-term contract?',
  },
  {
    id: 'debt-ledger',
    dimension: 'horizon',
    label: 'Debt ledger',
    tension: 'high',
    probe: 'What belief about who will revisit this shortcut—and what trigger will force it—makes taking the debt safe?',
  },
  {
    id: 'reversibility',
    dimension: 'horizon',
    label: 'Reversibility',
    tension: 'high',
    probe: 'What belief about external consumers or future changes says this interface/schema can safely be locked in now?',
  },
  {
    id: 'next-mutation',
    dimension: 'horizon',
    label: 'Next mutation',
    tension: 'normal',
    probe: 'What are you assuming the next change will (or won’t) be that this design optimizes for?',
  },

  // 5. People, Interests & Authority (5)
  {
    id: 'human-mental-model',
    dimension: 'people',
    label: 'User mental model',
    tension: 'normal',
    probe: 'What are you assuming the user already knows, expects, or will remember without a cue?',
  },
  {
    id: 'unnamed-stakeholders',
    dimension: 'people',
    label: 'Other readers / users',
    tension: 'normal',
    probe: 'What are you assuming about someone outside this chat (teammate, reviewer, on-call, end user) affected by this?',
  },
  {
    id: 'ownership-boundary',
    dimension: 'people',
    label: 'Ownership boundary',
    tension: 'normal',
    probe: 'What belief about who owns maintenance/cleanup justifies leaving a responsibility to the caller, OS, or human?',
  },
  {
    id: 'delegation-contract',
    dimension: 'people',
    label: 'Delegation contract',
    tension: 'high',
    probe: 'What judgment call are you assuming the user wants delegated rather than owning themselves?',
  },
  {
    id: 'signal-authority',
    dimension: 'people',
    label: 'Authority / scope',
    tension: 'high',
    probe: 'What are you assuming existing instructions authorize you to touch, publish, or modify?',
  },

  // 6. Values, Risk & Taste (6)
  {
    id: 'taste-ergonomics',
    dimension: 'values',
    label: 'Taste & ergonomics',
    tension: 'normal',
    probe: 'What belief about the user’s taste or workflow habits makes this ergonomic call feel right?',
  },
  {
    id: 'convention-vs-correctness',
    dimension: 'values',
    label: 'Convention vs. ideal',
    tension: 'normal',
    probe: 'What belief about team consistency vs. modernization justifies matching local style or breaking from it?',
  },
  {
    id: 'failure-experience',
    dimension: 'values',
    label: 'Failure experience',
    tension: 'high',
    probe: 'What belief about real-world tolerance says this specific user-facing failure mode is acceptable?',
  },
  {
    id: 'error-asymmetry',
    dimension: 'values',
    label: 'Error asymmetry',
    tension: 'normal',
    probe: 'What belief about consequences makes false positives cheaper than false negatives here (or vice versa)?',
  },
  {
    id: 'cost-externalities',
    dimension: 'values',
    label: 'Cost & externalities',
    tension: 'normal',
    probe: 'What belief about budget, latency, privacy, or security appetite makes this cost acceptable?',
  },
  {
    id: 'behavioral-adaptation',
    dimension: 'values',
    label: 'Human adaptation',
    tension: 'normal',
    probe: 'What are you assuming people will (or won’t) do once they adapt around this feature or metric?',
  },

  // 7. Agent Process (5)
  {
    id: 'attention-map',
    dimension: 'process',
    label: 'Skimmed / unread',
    tension: 'high',
    probe: 'What belief about an unread file, caller, or config section lets you proceed without inspecting it?',
  },
  {
    id: 'sunk-cost-momentum',
    dimension: 'process',
    label: 'Sunk-cost momentum',
    tension: 'high',
    probe: 'What belief says patching the current approach further will still beat stepping back and rethinking?',
  },
  {
    id: 'tool-trust',
    dimension: 'process',
    label: 'Tool / test trust',
    tension: 'normal',
    probe: 'What belief says your mocked or local checks faithfully represent the real runtime the user cares about?',
  },
  {
    id: 'stopping-rule',
    dimension: 'process',
    label: 'Stopping rule',
    tension: 'normal',
    probe: 'What belief tells you further investigation won’t uncover a surprise that invalidates the plan?',
  },
  {
    id: 'silence-reading',
    dimension: 'process',
    label: 'Reading silence',
    tension: 'normal',
    probe: 'What are you assuming the user’s silence or brief reply implies about their priorities?',
  },

  // 8. Legibility (3)
  {
    id: 'report-filter',
    dimension: 'legibility',
    label: 'Report filter',
    tension: 'high',
    probe: 'What caveat, shortcut, or skipped check are you assuming is too minor for the user to care about?',
  },
  {
    id: 'confidence-framing',
    dimension: 'legibility',
    label: 'Confidence framing',
    tension: 'normal',
    probe: 'What working hypothesis are you treating as settled fact that the user might want flagged as uncertain?',
  },
  {
    id: 'vocabulary-drift',
    dimension: 'legibility',
    label: 'Vocabulary drift',
    tension: 'normal',
    probe: 'What loaded term ("production", "clean", "done", "fast") are you assuming means the same thing to both of you?',
  },
]

const LENS_BY_ID = new Map(LENSES.map((l) => [l.id, l]))

const COMPACT_LENS_CATALOG = DIMENSIONS.map((d) => {
  const ids = LENSES.filter((l) => l.dimension === d.id).map((l) => l.id)
  return `  ${d.id}: ${ids.join(', ')}`
}).join('\n')

export function getLens(id) {
  return LENS_BY_ID.get(id) ?? null
}

function shuffleCopy(items, rng) {
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

/**
 * 8-bag dimension sampler + 3-bag altitude sampler.
 * Sweeps all 8 dimensions and all 3 altitudes (mechanism / behavior / frame)
 * before repeating, never repeating consecutive dimensions or altitudes across refills.
 */
export function sampleCandidateLenses(
  samplerState,
  { count = 3, highTension = false, rng = Math.random } = {},
) {
  let bag = Array.isArray(samplerState.dimensionBag) ? [...samplerState.dimensionBag] : []
  let prevDim = samplerState.lastDimension ?? null
  let altBag = Array.isArray(samplerState.altitudeBag) ? [...samplerState.altitudeBag] : []
  let prevAlt = samplerState.lastAltitude ?? null
  const lensCounts = { ...(samplerState.lensCounts ?? {}) }
  const pickedDims = []

  for (let i = 0; i < count; i += 1) {
    if (bag.length === 0) bag = shuffleCopy(DIMENSIONS.map((d) => d.id), rng)
    let idx = bag.findIndex((d) => !pickedDims.includes(d) && d !== prevDim)
    if (idx === -1) {
      const leftover = bag
      bag = shuffleCopy(DIMENSIONS.map((d) => d.id), rng)
      idx = bag.findIndex((d) => !pickedDims.includes(d) && d !== prevDim)
      if (idx === -1) idx = 0
      const [dim] = bag.splice(idx, 1)
      for (const l of leftover) {
        if (!bag.includes(l) && l !== dim) bag.push(l)
      }
      pickedDims.push(dim)
      prevDim = dim
      continue
    }
    const [dim] = bag.splice(idx, 1)
    pickedDims.push(dim)
    prevDim = dim
  }

  // Draw one target altitude from the 3-bag
  if (altBag.length === 0) altBag = shuffleCopy(ALTITUDES.map((a) => a.id), rng)
  let altIdx = altBag.findIndex((a) => a !== prevAlt)
  if (altIdx === -1) {
    const leftover = altBag
    altBag = shuffleCopy(ALTITUDES.map((a) => a.id), rng)
    altIdx = altBag.findIndex((a) => a !== prevAlt)
    if (altIdx === -1) altIdx = 0
    const [altId] = altBag.splice(altIdx, 1)
    for (const l of leftover) {
      if (!altBag.includes(l) && l !== altId) altBag.push(l)
    }
    prevAlt = altId
  } else {
    const [altId] = altBag.splice(altIdx, 1)
    prevAlt = altId
  }

  const altitude = getAltitude(prevAlt) ?? ALTITUDES[0]

  const lenses = pickedDims.map((dim) => {
    const candidates = LENSES.filter((l) => l.dimension === dim)
    const pool = highTension ? candidates.filter((l) => l.tension === 'high') : candidates
    const activePool = pool.length > 0 ? pool : candidates
    let minUses = Infinity
    for (const l of activePool) {
      const uses = lensCounts[l.id] ?? 0
      if (uses < minUses) minUses = uses
    }
    const rarest = activePool.filter((l) => (lensCounts[l.id] ?? 0) === minUses)
    const chosen = rarest[Math.floor(rng() * rarest.length)] ?? activePool[0]
    lensCounts[chosen.id] = (lensCounts[chosen.id] ?? 0) + 1
    return chosen
  })

  return {
    lenses,
    altitude,
    nextState: {
      dimensionBag: bag,
      lastDimension: prevDim,
      altitudeBag: altBag,
      lastAltitude: prevAlt,
      lensCounts,
    },
  }
}

/**
 * Decide whether this fork may include an occasional `decision` card (~20-25%),
 * keeping the stream primarily `belief` cards (hidden assumptions) and never
 * allowing consecutive decision cards.
 */
export function shouldAllowDecision(prdState, rng = Math.random) {
  const since = prdState?.beliefsSinceDecision ?? 0
  if (since < 3) return false
  const prob = since >= 5 ? 0.75 : since === 4 ? 0.55 : 0.35
  return rng() < prob
}

/**
 * Build the fork prompt appended after the cached session conversation.
 * Excavates non-obvious, user-judgeable hidden assumptions (beliefs) one level below surface choices.
 */
export function buildForkPrompt({
  recentEvents = [],
  coveredItems = [],
  suggestedLenses = [],
  altitude = ALTITUDES[0],
  allowDecision = false,
  highTension = false,
  pendingCount = 0,
  desiredCount = 2,
  currentUserPrompt = '',
  isStandaloneFallback = false,
  reason = 'interval',
}) {
  const countTarget = Math.max(1, Math.min(3, Number(desiredCount) || 2))
  const eventsBlock =
    recentEvents.length > 0
      ? recentEvents.slice(-10).map((ev) => `- ${ev}`).join('\n')
      : '- (recent conversation steps)'

  const coveredBlock =
    coveredItems.length > 0
      ? coveredItems
          .slice(-24)
          .map((item) => {
            const claimBit = item.claim ? `"${item.claim}"` : `[${item.fingerprint}]`
            return `- ${claimBit} (if wrong: ${item.ifOther})`
          })
          .join('\n')
      : '- (none yet)'

  const lensesBlock = suggestedLenses
    .map((l) => `- ${l.id} (${l.dimension}): ${l.probe}`)
    .join('\n')

  const tensionLine = highTension
    ? 'Tension boost: the user aligned with the last few cards. Dig deeper for a genuinely uncomfortable, lower-confidence, or surprising belief—still return {"cards":[]} if none exists.'
    : 'Uncertainty bar: ONLY emit a belief if your confidence in it is <= 75% (or being wrong would quietly waste significant effort). Drop anything a user would obviously nod yes to.'

  const cadenceLine = `Find up to ${countTarget} distinct, still-unasked hidden assumptions the current approach relies on; each must change a different next action if wrong (return {"cards":[]} only if nothing distinct and real remains; never emit boilerplate).`

  const fallbackContext = isStandaloneFallback
    ? [
        '',
        'Current user request (first-turn snapshot before full transcript is cached):',
        currentUserPrompt ? currentUserPrompt.slice(0, 1200) : '(see recent session activity below)',
      ].join('\n')
    : ''

  const schemaBlock = allowDecision
    ? [
        'Return strict JSON inside {"cards":[...]} (prefer "belief"; at most ONE "decision" card ONLY if an irreducible architectural fork cannot be stated better as a belief):',
        '{"cards":[',
        '  {"kind":"belief","claim":"<positive assumption <= 125 chars>","counterClaim":"<mutually exclusive positive rival <= 125 chars>","agentBets":"claim|counterClaim|unknown","altitude":"mechanism|behavior|frame","lens":"<valid lens id>","dimension":"<dimension>","fingerprint":"2-4 word topic","grounding":"concrete trace ref <= 80 chars","ifOther":"what changes if rival holds"},',
        '  {"kind":"decision","title":"<= 64 chars","poleA":"<= 80 chars","poleB":"<= 80 chars","agentLeaning":"A|B|unknown","altitude":"mechanism|behavior|frame","lens":"<valid lens id>","dimension":"<dimension>","fingerprint":"2-4 word topic","grounding":"concrete trace ref <= 80 chars","ifOther":"what changes if other pole is picked"}',
        ']}',
      ].join('\n')
    : [
        'Emit ONLY "belief" cards inside {"cards":[...]} (do NOT emit "decision" cards in this probe):',
        '{"cards":[{"kind":"belief","claim":"<positive assumption <= 125 chars>","counterClaim":"<mutually exclusive positive rival <= 125 chars>","agentBets":"claim|counterClaim|unknown","altitude":"mechanism|behavior|frame","lens":"<valid lens id>","dimension":"<dimension>","fingerprint":"2-4 word topic","grounding":"concrete trace ref <= 80 chars","ifOther":"what changes if rival holds"}]}',
      ].join('\n')

  return [
    'SIDE-CHANNEL ASSUMPTION EXCAVATION — you have NO tools here. Answer immediately in STRICT JSON ONLY with minimal deliberation (no markdown fences, no prose, do NOT continue the task).',
    '',
    'Your job is NOT to ask surface micro-decisions ("Should button X do A or B?", "Which tab?", "Which flag name?").',
    `Instead, EXCAVATE ONE LEVEL DEEPER: start from concrete work you are doing, ask "what non-obvious, unstated BELIEF about the user, their real-world environment, the horizon, or the problem frame has to be true for this work to make sense?", and emit 0 to ${countTarget} atomic cards.`,
    cadenceLine,
    fallbackContext,
    '',
    'Domain-neutral examples across the 3 altitudes (notice every claim is user-judgeable, NOT a library API fact the agent should just look up):',
    '- [mechanism] claim="Production traffic stays below ~10k rows per tenant, so in-memory aggregation is safe." / counterClaim="Enterprise tenants already exceed ~100k rows and will choke in-memory aggregation."',
    '- [behavior]  claim="Analysts export this CSV once at month-end rather than re-running it interactively all week." / counterClaim="Analysts re-run this export repeatedly during the week and will feel any slowness."',
    '- [frame]     claim="This script is a throwaway one-off migration hack to delete once the backfill finishes." / counterClaim="This script will stay in the repo as a recurring tool other engineers run."',
    '',
    `Trigger: ${reason}`,
    `Target altitude (${altitude.id}): ${altitude.guidance}`,
    'Recent session activity:',
    eventsBlock,
    '',
    'Suggested epistemic lenses to check first (state the BELIEF behind the lens; you may pick another valid lens id from the catalog below if it fits much better, and set `altitude` to the card\'s true altitude):',
    lensesBlock,
    '',
    'Valid lens ids by dimension:',
    COMPACT_LENS_CATALOG,
    '',
    'For durability/horizon assumptions, distinguish cleanly between:',
    '- hack (bounded single use with a discard point)',
    '- pragmatic shortcut (repeated use accepting a limitation until a named trigger)',
    '- long-term commitment (a contract future work must preserve)',
    '',
    'Already covered — DO NOT repeat, rephrase, or emit sub-variants whose correction matches these:',
    coveredBlock,
    '',
    tensionLine,
    '',
    'Hard rules:',
    '1. USER-JUDGEABLE ONLY: the user must be better placed than you to judge the claim (their intent, real-world environment/scale, habits, priorities, risk tolerance). NEVER ask the user to guess a library/API/runtime fact you can check yourself.',
    '2. MUTUALLY EXCLUSIVE & EXHAUSTIVE PAIR: for every "belief" card, `claim` and `counterClaim` must predict INCOMPATIBLE outcomes for the EXACT same actor, situation, and observable—so both cannot be true at once, and rejecting one implies favoring the other. Both must be positive declarative sentences (NEVER a clumsy "not ..." copy of `claim`, NEVER a question ending in "?").',
    '3. Set `agentBets` to "claim" if your current work implicitly relies on `claim`, "counterClaim" if you suspect your current work may be wrong in favor of `counterClaim`, or "unknown".',
    '4. Grounded in concrete recent work or task frame—ban generic "add tests / error handling / validation / logging" boilerplate.',
    '',
    schemaBlock,
  ].join('\n')
}
