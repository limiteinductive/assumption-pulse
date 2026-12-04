// Unified 8-dimension, 40-lens epistemic ontology (Opus 5.5 + Astra + Horizon)
// Plus 8-bag dimension shuffle and tension escalation for $.model.fork prompts.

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

export const LENSES = [
  // 1. Framing (5)
  {
    id: 'literal-vs-spirit',
    dimension: 'framing',
    label: 'Literal vs. spirit',
    tension: 'high',
    probe: 'Which part of the request are you reading literally vs. as broader intent?',
  },
  {
    id: 'problem-substitution',
    dimension: 'framing',
    label: 'Problem substitution',
    tension: 'high',
    probe: 'Are you solving a narrower/easier neighboring problem instead of the root one?',
  },
  {
    id: 'success-criterion',
    dimension: 'framing',
    label: 'Success criterion',
    tension: 'normal',
    probe: 'What observable outcome are you treating as "done" without it being explicitly chosen?',
  },
  {
    id: 'priority-weights',
    dimension: 'framing',
    label: 'Priority weights',
    tension: 'normal',
    probe: 'Where two goals conflict right now, which one are you letting win?',
  },
  {
    id: 'scope-omission',
    dimension: 'framing',
    label: 'Scope / omission',
    tension: 'high',
    probe: 'What adjacent case or cleanup are you quietly pulling in-scope or leaving out-of-scope?',
  },

  // 2. Evidence & Epistemics (7)
  {
    id: 'provenance',
    dimension: 'evidence',
    label: 'Unverified recall',
    tension: 'high',
    probe: 'Which fact or API detail are you relying on from memory/inference instead of checking?',
  },
  {
    id: 'source-authority',
    dimension: 'evidence',
    label: 'Source authority',
    tension: 'normal',
    probe: 'When two files, docs, or signals disagree, which one are you treating as authoritative?',
  },
  {
    id: 'selection-bias',
    dimension: 'evidence',
    label: 'Visibility bias',
    tension: 'normal',
    probe: 'What had to be visible in the files/logs you inspected to enter your evidence?',
  },
  {
    id: 'unit-of-analysis',
    dimension: 'evidence',
    label: 'Unit of analysis',
    tension: 'normal',
    probe: 'What are you grouping or counting as one unit when another grouping changes the design?',
  },
  {
    id: 'magnitudes-env',
    dimension: 'evidence',
    label: 'Scale & environment',
    tension: 'normal',
    probe: 'What scale, rate, latency, OS, or runtime version is this choice silently sized for?',
  },
  {
    id: 'causal-attribution',
    dimension: 'evidence',
    label: 'Causal story',
    tension: 'high',
    probe: 'Which explanation of why something happens have you committed to without ruling out rivals?',
  },
  {
    id: 'chestertons-fence',
    dimension: 'evidence',
    label: "Chesterton's fence",
    tension: 'high',
    probe: 'What existing oddity are you removing or bypassing under the premise that it has no real purpose?',
  },

  // 3. Solution Space (5)
  {
    id: 'necessity-inversion',
    dimension: 'solution',
    label: 'Necessity / inversion',
    tension: 'high',
    probe: 'Which apparent requirement or abstraction could disappear entirely while preserving the goal?',
  },
  {
    id: 'rejected-alternative',
    dimension: 'solution',
    label: 'Passed-over path',
    tension: 'normal',
    probe: 'Which credible alternative way to meet the same need does the current choice pass over?',
  },
  {
    id: 'implicit-analogy',
    dimension: 'solution',
    label: 'Implicit analogy',
    tension: 'normal',
    probe: 'Which familiar pattern are you borrowing whose premises may not hold here?',
  },
  {
    id: 'altitude-placement',
    dimension: 'solution',
    label: 'Altitude & placement',
    tension: 'normal',
    probe: 'Why intervene at this layer/call-site rather than one level higher or lower?',
  },
  {
    id: 'build-vs-borrow',
    dimension: 'solution',
    label: 'Build vs. borrow',
    tension: 'normal',
    probe: 'Where are you choosing to hand-roll logic vs. pull in an existing utility or dependency?',
  },

  // 4. Time, Horizon & Commitment (4)
  {
    id: 'durability-intent',
    dimension: 'horizon',
    label: 'Hack vs. durable',
    tension: 'high',
    probe:
      'What lifespan tier is this investment pitched at: a single-use hack (discard point), a pragmatic shortcut (revisit trigger), or a long-term contract?',
  },
  {
    id: 'debt-ledger',
    dimension: 'horizon',
    label: 'Debt ledger',
    tension: 'high',
    probe: 'If this takes a shortcut, what concrete trigger or person will have to pay it back later?',
  },
  {
    id: 'reversibility',
    dimension: 'horizon',
    label: 'Reversibility',
    tension: 'high',
    probe: 'Which dependency, schema, or public name created right now will be expensive to undo later?',
  },
  {
    id: 'next-mutation',
    dimension: 'horizon',
    label: 'Next mutation',
    tension: 'normal',
    probe: 'What likely next change does this choice make easy vs. awkward, or what order does it assume?',
  },

  // 5. People, Interests & Authority (5)
  {
    id: 'human-mental-model',
    dimension: 'people',
    label: 'User mental model',
    tension: 'normal',
    probe: 'What does this choice assume the user already knows, expects, or will remember unprompted?',
  },
  {
    id: 'unnamed-stakeholders',
    dimension: 'people',
    label: 'Other readers / users',
    tension: 'normal',
    probe: 'Who outside this chat (future reader, teammate, on-call, end user) is affected by this tradeoff?',
  },
  {
    id: 'ownership-boundary',
    dimension: 'people',
    label: 'Ownership boundary',
    tension: 'normal',
    probe: 'Where are you drawing the line between what this code owns vs. the caller, OS, or human?',
  },
  {
    id: 'delegation-contract',
    dimension: 'people',
    label: 'Delegation contract',
    tension: 'high',
    probe: 'Which product, naming, or workflow decision are you making yourself that the user might want to own?',
  },
  {
    id: 'signal-authority',
    dimension: 'people',
    label: 'Authority / scope',
    tension: 'high',
    probe: 'What file, config, dependency, or action are you treating existing instructions as authorizing?',
  },

  // 6. Values, Risk & Taste (6)
  {
    id: 'taste-ergonomics',
    dimension: 'values',
    label: 'Taste & ergonomics',
    tension: 'normal',
    probe: 'Which stylistic or ergonomic preference are you settling where either option works?',
  },
  {
    id: 'convention-vs-correctness',
    dimension: 'values',
    label: 'Convention vs. ideal',
    tension: 'normal',
    probe: 'Where are you choosing to match local repo style vs. introducing a cleaner pattern (or vice versa)?',
  },
  {
    id: 'failure-experience',
    dimension: 'values',
    label: 'Failure experience',
    tension: 'high',
    probe: 'When this fails in real life, what user-facing failure mode are you treating as tolerable?',
  },
  {
    id: 'error-asymmetry',
    dimension: 'values',
    label: 'Error asymmetry',
    tension: 'normal',
    probe: 'Are you treating false positives or false negatives as the cheaper mistake here?',
  },
  {
    id: 'cost-externalities',
    dimension: 'values',
    label: 'Cost & externalities',
    tension: 'normal',
    probe: 'What runtime, token, money, privacy, or security cost are you assuming is acceptable?',
  },
  {
    id: 'behavioral-adaptation',
    dimension: 'values',
    label: 'Human adaptation',
    tension: 'normal',
    probe: 'How does this choice assume people will behave once they see or work around it?',
  },

  // 7. Agent Process (5)
  {
    id: 'attention-map',
    dimension: 'process',
    label: 'Skimmed / unread',
    tension: 'high',
    probe: 'What file, section, or caller did you skim or skip that your current plan relies on?',
  },
  {
    id: 'sunk-cost-momentum',
    dimension: 'process',
    label: 'Sunk-cost momentum',
    tension: 'high',
    probe: 'Are you sticking with an earlier approach mainly because you already invested steps in it?',
  },
  {
    id: 'tool-trust',
    dimension: 'process',
    label: 'Tool / test trust',
    tension: 'normal',
    probe: 'Which tool or test result are you treating as ground truth even though it may be mocked or partial?',
  },
  {
    id: 'stopping-rule',
    dimension: 'process',
    label: 'Stopping rule',
    tension: 'normal',
    probe: 'What made you stop investigating, or what single check could still falsify your current path?',
  },
  {
    id: 'silence-reading',
    dimension: 'process',
    label: 'Reading silence',
    tension: 'normal',
    probe: 'What are you reading into the user not objecting or not specifying a detail?',
  },

  // 8. Legibility (3)
  {
    id: 'report-filter',
    dimension: 'legibility',
    label: 'Report filter',
    tension: 'high',
    probe: 'What minor hack, caveat, or skipped check might stay unmentioned unless surfaced?',
  },
  {
    id: 'confidence-framing',
    dimension: 'legibility',
    label: 'Confidence framing',
    tension: 'normal',
    probe: 'Where is a working hypothesis being treated as a settled fact?',
  },
  {
    id: 'vocabulary-drift',
    dimension: 'legibility',
    label: 'Vocabulary drift',
    tension: 'normal',
    probe: 'Which loaded word ("clean", "done", "deploy", "safe") might you be using differently from the user?',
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

/**
 * 8-bag dimension sampler (accepts optional rng for deterministic tests).
 * Sweeps all 8 dimensions before repeating, never drawing the immediately prior
 * dimension first on the next batch across bag refills.
 */
export function sampleCandidateLenses(samplerState, { count = 3, highTension = false, rng = Math.random } = {}) {
  let bag = Array.isArray(samplerState.dimensionBag) ? [...samplerState.dimensionBag] : []
  let prevDim = samplerState.lastDimension ?? null
  const lensCounts = { ...(samplerState.lensCounts ?? {}) }
  const pickedDims = []

  const refillBag = () => {
    const dims = DIMENSIONS.map((d) => d.id)
    for (let i = dims.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1))
      const tmp = dims[i]
      dims[i] = dims[j]
      dims[j] = tmp
    }
    return dims
  }

  for (let i = 0; i < count; i += 1) {
    if (bag.length === 0) bag = refillBag()
    let idx = bag.findIndex((d) => !pickedDims.includes(d) && d !== prevDim)
    if (idx === -1) {
      // If the remaining bag only contains blocked dims, refill a fresh bag and try again
      const leftover = bag
      bag = refillBag()
      idx = bag.findIndex((d) => !pickedDims.includes(d) && d !== prevDim)
      if (idx === -1) idx = 0
      const [dim] = bag.splice(idx, 1)
      // Re-append leftover entries that aren't already in bag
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
    nextState: {
      dimensionBag: bag,
      lastDimension: prevDim,
      lensCounts,
    },
  }
}

/**
 * Build the fork prompt appended after the cached session conversation.
 * Strict JSON output, zero-card default, two-pole A vs B format, grounded + counterfactual.
 */
export function buildForkPrompt({
  recentEvents = [],
  coveredItems = [],
  suggestedLenses = [],
  highTension = false,
  reason = 'interval',
}) {
  const eventsBlock =
    recentEvents.length > 0
      ? recentEvents.slice(-8).map((ev) => `- ${ev}`).join('\n')
      : '- (recent conversation steps)'

  const coveredBlock =
    coveredItems.length > 0
      ? coveredItems
          .slice(-18)
          .map((item) => `- [${item.fingerprint}] -> if flipped: ${item.ifOther}`)
          .join('\n')
      : '- (none yet)'

  const lensesBlock = suggestedLenses
    .map((l) => `- ${l.id} (${l.dimension}): ${l.probe}`)
    .join('\n')

  const tensionLine = highTension
    ? 'Tension boost: the user agreed with the last few cards. Look harder for a genuinely split-opinion, uncomfortable, or surprising assumption—still return {"cards":[]} if none exists.'
    : 'Quality bar: only surface assumptions where a thoughtful human could plausibly choose either pole and a different choice would change code, scope, or plan.'

  return [
    'SIDE-CHANNEL ASSUMPTION PROBE — you have NO tools here. Answer immediately in STRICT JSON ONLY with minimal deliberation (no markdown fences, no prose, do NOT continue the task).',
    '',
    'Inspect the concrete choices you just made in this session and surface 0 to 2 atomic, high-signal two-pole assumption cards for the human to react to at their own pace.',
    'Returning {"cards":[]} is the DEFAULT whenever nothing genuinely consequential and new emerged.',
    '',
    `Trigger: ${reason}`,
    'Recent session activity:',
    eventsBlock,
    '',
    'Suggested lenses to check first (or pick another valid lens id from the catalog below if it fits much better; never invent filler or new lens ids):',
    lensesBlock,
    '',
    'Valid lens ids by dimension:',
    COMPACT_LENS_CATALOG,
    '',
    'For durability/horizon choices, distinguish cleanly between:',
    '- hack (bounded single use with a discard point)',
    '- pragmatic shortcut (repeated use accepting a limitation until a named trigger)',
    '- long-term commitment (a contract future work must preserve)',
    '',
    'Already covered — DO NOT repeat, rephrase, or emit sub-variants whose correction matches these:',
    coveredBlock,
    '',
    tensionLine,
    '',
    'Hard rules for every card:',
    '1. Two real poles (poleA vs poleB), NEVER a weak negation ("do X" vs "do not do X"). Even for Process/Evidence lenses, frame two concrete actions/stances (e.g. "Keep going with first 200 lines" vs "Read rest of config.ts first").',
    '2. Grounded in a specific recent file, tool call, symbol, or decision (no generic "add tests / error handling / validation / logging" boilerplate).',
    '3. Keep text tight for a narrow side pane: title <= 64 chars, poleA <= 80 chars, poleB <= 80 chars, grounding <= 72 chars.',
    '4. Report agentLeaning honestly: "A" if your current work leans toward poleA, "B" if poleB, or "unknown".',
    '',
    'Output ONLY valid JSON matching this exact shape:',
    '{"cards":[{"title":"...","poleA":"...","poleB":"...","agentLeaning":"A","lens":"durability-intent","dimension":"horizon","fingerprint":"2-4 word topic","grounding":"concrete file/tool/decision","ifOther":"what would change if user picks the other pole"}]}',
  ].join('\n')
}
