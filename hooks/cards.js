// Pure card parsing, strict slot enforcement, anti-monoculture filtering, symmetric deduplication,
// PRD slot/polarity balancing, fault-line & downvote extraction, Option D whispers, and ledger formatting.

import {
  OPERATORS,
  TERRITORIES,
  getOperator,
  getTerritory,
  mapLegacyTerritory,
} from './ontology.js'

export const MAX_QUEUE_SIZE = 5
export const STALE_TURNS = 2
export const STALE_TOOL_STEPS = 16

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'that',
  'this', 'is', 'are', 'be', 'as', 'at', 'by', 'from', 'it', 'if', 'not', 'no',
  'vs', 'user', 'agent', 'would', 'should', 'could', 'will', 'than', 'rather',
])

const GENERIC_BOILERPLATE_RE =
  /\b(add (unit )?tests|error handling|input validation|best practices|add logging)\b/i

// Concrete code reference check (used only to excuse boilerplate phrases when tied to real files)
const CONCRETE_GROUNDING_RE =
  /([a-z0-9_-]+\/[a-z0-9_.-]+|\b[a-z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|py|go|rs|json|md|sql|sh|yaml|yml|toml)\b|`[^`]+`|\b[a-zA-Z_]\w*\(\))/i

// Anti-monoculture guards for non-reality-spec slots:
// 1. Targets spec-rationalization requirement verbs without false positives on "so it can breathe" / "so it should whisper"
const IMPL_SPEC_CLICHE_RE =
  /\b(?:so|therefore|hence|which means)\s+(?:the\s+)?(?:app|code|codebase|system|backend|frontend|plugin|tool|service|script|we)\s+(?:needs?|only needs?|doesn't need|does not need|can skip|is (?:fine|enough|plenty))\b/i

// 2. Catches raw source paths/filenames while allowing framework names like Next.js, Node.js, Vue.js, React.js
const RAW_FILE_PATH_RE =
  /(?:[a-z0-9_-]+\/[a-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|py|go|rs|kt|java|swift|sql|json|yaml|yml)\b|\b(?!(?:next|node|vue|react|three|nuxt|express|nest|d3|p5|chart|alpine|htmx|solid|svelte)\.js\b)[a-z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|py|go|rs|kt|java|swift)\b)/i

// 3. Catches forced physical-object metaphor prefixes on decision options ("A Leica shutter: ...", "A ship's logbook: ...")
const METAPHOR_CLICHE_RE = /^(?:a|an)\s+[a-z]+(?:'s)?\s+[a-z]+:\s+/i

// Surface micro-decision question patterns rejected for `belief` cards (allows declarative "How X works matters...")
const SURFACE_QUESTION_START_RE = /^(should|would you|do we|do you|can we|which\b.*\bshould)\b/i

// Trivial negation words used to catch lazy "claim + not" counterClaims
const NEGATION_WORD_RE = /\b(not|never|no longer|isn't|aren't|doesn't|don't|won't|cannot|can't)\b/i

function clamp(str, max) {
  if (typeof str !== 'string') return ''
  const clean = str.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return clean.slice(0, max - 1).trimEnd() + '…'
}

export function tokenize(text) {
  if (typeof text !== 'string') return new Set()
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
  return new Set(tokens)
}

export function jaccard(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0
  let intersection = 0
  for (const t of setA) {
    if (setB.has(t)) intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

function isTrivialNegationPair(a, b) {
  const overlap = jaccard(tokenize(a), tokenize(b))
  if (overlap < 0.78) return false
  const aNeg = NEGATION_WORD_RE.test(a)
  const bNeg = NEGATION_WORD_RE.test(b)
  return aNeg !== bNeg
}

export function isBeliefCard(card) {
  return card?.kind === 'belief'
}

function isSpecDriftItem(item) {
  return (
    item.territory === 'reality-spec' ||
    item.altitude === 'mechanism' ||
    item.lens === 'magnitudes-env'
  )
}

function failsAntiBasinText(texts) {
  return texts.some((t) => typeof t === 'string' && (IMPL_SPEC_CLICHE_RE.test(t) || RAW_FILE_PATH_RE.test(t)))
}

function matchAssignedSlot(item, inferredKind, assignedSlots, usedSlotIndices) {
  const unused = assignedSlots.filter((s) => !usedSlotIndices.has(s.slotIndex))
  if (unused.length === 0) return null

  const itemTerritory = getTerritory(item.territory)
  const itemOperator = getOperator(item.operator)
  const hasExplicitTerritory = typeof item.territory === 'string' && item.territory.trim().length > 0
  const hasExplicitOperator = typeof item.operator === 'string' && item.operator.trim().length > 0

  // Block any attempt to sneak reality-spec into a probe that was not dealt one
  if (isSpecDriftItem(item)) {
    const specSlot = unused.find((s) => s.territory.id === 'reality-spec')
    if (!specSlot) return null
    if (itemOperator && itemOperator.id !== specSlot.operator.id) return null
    if (inferredKind === 'decision' && specSlot.preferredKind !== 'decision') return null
    return specSlot
  }

  const slotCompatible = (s) => {
    if (inferredKind === 'decision' && s.preferredKind !== 'decision') return false
    if (itemTerritory && s.territory.id !== itemTerritory.id) return false
    if (itemOperator && s.operator.id !== itemOperator.id) return false
    return true
  }

  // 1. Exact (slot, territory, operator, kind) match
  if (typeof item.slot === 'number') {
    const byIndex = unused.find((s) => s.slotIndex === item.slot)
    if (byIndex) {
      if (slotCompatible(byIndex)) return byIndex
      // If supplied territory/operator conflict with slot index, check if they cleanly match another unused slot
      if (itemTerritory || itemOperator) {
        const alt = unused.find(slotCompatible)
        return alt ?? null
      }
      return null
    }
  }

  // 2. Exact match on supplied territory/operator/kind among unused slots
  if (itemTerritory || itemOperator) {
    const match = unused.find(slotCompatible)
    return match ?? null
  }

  // 3. Reject unknown/invented territory or operator names if explicitly supplied
  if (hasExplicitTerritory || hasExplicitOperator) {
    return null
  }

  // 4. Fallback for minimal/omitted-metadata items (e.g. unit-test mocks): bind to first kind-compatible unused slot
  const byKind = unused.find((s) => inferredKind !== 'decision' || s.preferredKind === 'decision')
  return byKind ?? null
}

/**
 * Defensively parse strict JSON from $.model.fork / $.model.complete reply.
 * Enforces assigned (territory × operator × kind) slots, validates BOTH belief sides
 * and ALL decision fields against anti-basin & metaphor-cliché filters.
 */
export function parseForkResponse(
  text,
  { assignedSlots = [], allowDecision = true, maxCards = 3 } = {},
) {
  if (typeof text !== 'string' || !text.trim()) return []
  let raw = text.trim()

  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch) raw = fenceMatch[1].trim()

  const firstBrace = raw.indexOf('{')
  const lastBrace = raw.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return []

  let parsed
  try {
    parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1))
  } catch {
    return []
  }

  const list = Array.isArray(parsed?.cards) ? parsed.cards : []
  const hasAssignedSlots = Array.isArray(assignedSlots) && assignedSlots.length > 0
  const usedSlotIndices = new Set()

  const decisionSlotsDealt = hasAssignedSlots
    ? assignedSlots.filter((s) => s.preferredKind === 'decision').length
    : 0
  const maxDecisions = !allowDecision
    ? 0
    : hasAssignedSlots
      ? Math.min(2, decisionSlotsDealt)
      : 1

  const valid = []
  let decisionCount = 0

  for (const item of list) {
    if (!item || typeof item !== 'object') continue

    const grounding = clamp(item.grounding, 84)
    const ifOther = clamp(item.ifOther, 96)
    if (!grounding || !ifOther) continue

    const inferredKind =
      item.kind === 'belief' || (item.kind !== 'decision' && typeof item.claim === 'string')
        ? 'belief'
        : 'decision'

    let matchedSlot = null
    let resolvedTerritory
    let resolvedOperator
    let enforceAntiBasin = false

    if (hasAssignedSlots) {
      matchedSlot = matchAssignedSlot(item, inferredKind, assignedSlots, usedSlotIndices)
      if (!matchedSlot) continue
      resolvedTerritory = matchedSlot.territory
      resolvedOperator = matchedSlot.operator
      enforceAntiBasin = resolvedTerritory.id !== 'reality-spec'
    } else {
      const explicitTerritory = getTerritory(item.territory)
      resolvedTerritory =
        explicitTerritory ??
        getTerritory(mapLegacyTerritory(item.dimension, item.altitude)) ??
        TERRITORIES[2]
      resolvedOperator = getOperator(item.operator) ?? OPERATORS[9]
      enforceAntiBasin = Boolean(explicitTerritory) && explicitTerritory.id !== 'reality-spec'
    }

    if (inferredKind === 'belief') {
      const claim = clamp(item.claim, 160)
      const counterClaim = clamp(item.counterClaim, 160)
      const fingerprint = clamp(item.fingerprint || claim, 40)
      if (!claim || !counterClaim) continue
      if (claim.toLowerCase() === counterClaim.toLowerCase()) continue
      if (claim.endsWith('?') || SURFACE_QUESTION_START_RE.test(claim)) continue
      if (counterClaim.endsWith('?') || SURFACE_QUESTION_START_RE.test(counterClaim)) continue
      if (isTrivialNegationPair(claim, counterClaim)) continue
      if (GENERIC_BOILERPLATE_RE.test(claim) && !CONCRETE_GROUNDING_RE.test(grounding)) continue
      // Validate BOTH claim and counterClaim (either side can be displayed by polarity balancing!)
      if (enforceAntiBasin && failsAntiBasinText([claim, counterClaim])) continue

      // Strict agentBets validation: only literal 'claim' or 'counterClaim' establishes a bet
      const agentLeaning =
        item.agentBets === 'claim'
          ? 'A'
          : item.agentBets === 'counterClaim'
            ? 'B'
            : 'unknown'

      if (matchedSlot) usedSlotIndices.add(matchedSlot.slotIndex)
      valid.push({
        kind: 'belief',
        title: claim,
        claim,
        counterClaim,
        oppositeClaim: counterClaim,
        showingCounter: false,
        poleA: 'Agree',
        poleB: 'Disagree',
        agentLeaning,
        territory: resolvedTerritory.id,
        operator: resolvedOperator.id,
        fingerprint,
        grounding,
        ifOther,
      })
    } else {
      if (decisionCount >= maxDecisions) continue
      const title = clamp(item.title, 72)
      const poleA = clamp(item.poleA, 110)
      const poleB = clamp(item.poleB, 110)
      const fingerprint = clamp(item.fingerprint || title, 40)
      if (!title || !poleA || !poleB) continue
      if (poleA.toLowerCase() === poleB.toLowerCase()) continue
      if (GENERIC_BOILERPLATE_RE.test(title) && !CONCRETE_GROUNDING_RE.test(grounding)) continue
      // Validate title, poleA, AND poleB against anti-basin and forced object-metaphor clichés
      if (enforceAntiBasin && failsAntiBasinText([title, poleA, poleB])) continue
      if (METAPHOR_CLICHE_RE.test(poleA) || METAPHOR_CLICHE_RE.test(poleB)) continue

      const leaning =
        item.agentLeaning === 'A' || item.agentLeaning === 'B'
          ? item.agentLeaning
          : 'unknown'

      decisionCount += 1
      if (matchedSlot) usedSlotIndices.add(matchedSlot.slotIndex)
      valid.push({
        kind: 'decision',
        title,
        poleA,
        poleB,
        agentLeaning: leaning,
        territory: resolvedTerritory.id,
        operator: resolvedOperator.id,
        fingerprint,
        grounding,
        ifOther,
      })
    }

    if (valid.length >= maxCards) break
  }

  return valid
}

function cardClaimTexts(card) {
  const texts = []
  if (typeof card.title === 'string' && card.title) texts.push(card.title)
  if (typeof card.claim === 'string' && card.claim) texts.push(card.claim)
  if (typeof card.counterClaim === 'string' && card.counterClaim) texts.push(card.counterClaim)
  if (typeof card.oppositeClaim === 'string' && card.oppositeClaim) texts.push(card.oppositeClaim)
  return texts
}

/**
 * Symmetric deduplication by implied correction (ifOther), fingerprint,
 * BOTH claim & counterClaim text, PLUS chronological cluster-saturation cap
 * preventing back-to-back `reality-spec` cards.
 */
export function isDuplicateCard(candidate, existingCards, { chronologicalHistory = null } = {}) {
  const spacingList = Array.isArray(chronologicalHistory) ? chronologicalHistory : existingCards
  if (candidate?.territory === 'reality-spec' && Array.isArray(spacingList) && spacingList.length > 0) {
    const recentTail = spacingList.slice(-2)
    if (
      recentTail.some(
        (prev) => prev && (prev.territory === 'reality-spec' || prev.altitude === 'mechanism'),
      )
    ) {
      return true
    }
  }

  const candIfOther = tokenize(candidate.ifOther)
  const candFp = tokenize(candidate.fingerprint)
  const candClaimSets = cardClaimTexts(candidate).map((t) => tokenize(t))

  for (const prev of existingCards) {
    if (jaccard(candIfOther, tokenize(prev.ifOther)) >= 0.5) return true
    if (jaccard(candFp, tokenize(prev.fingerprint)) >= 0.55) return true
    const prevClaimSets = cardClaimTexts(prev).map((t) => tokenize(t))
    for (const cSet of candClaimSets) {
      for (const pSet of prevClaimSets) {
        if (jaccard(cSet, pSet) >= 0.55) return true
      }
    }
  }
  return false
}

/**
 * Pseudo-Random Distribution (video-game fake RNG) slot/polarity balancer.
 * - For `belief` cards: flips between displaying `claim` and `counterClaim` so
 *   aligning with the agent alternates between Agree ('A') and Disagree ('B')
 *   without clumsy "NOT" negations.
 * - For `decision` cards: swaps `poleA` / `poleB` so agentLeaning alternates cleanly.
 * Never lets the agent's leaning camp in the same button slot 3x in a row.
 */
export function placeCardSlots(candidate, prdState, rng = Math.random) {
  const lastSlot = prdState.lastAgentSlot ?? null
  const streak = prdState.sameSlotStreak ?? 0
  const beliefsSinceDecision = prdState.beliefsSinceDecision ?? 0

  let targetSlot = candidate.agentLeaning
  let shouldFlip = false

  if (candidate.agentLeaning === 'A' || candidate.agentLeaning === 'B') {
    if (lastSlot === null) {
      targetSlot = rng() < 0.5 ? 'A' : 'B'
    } else {
      const flipProb = streak >= 2 ? 1.0 : streak === 1 ? 0.85 : 0.6
      const opposite = lastSlot === 'A' ? 'B' : 'A'
      targetSlot = rng() < flipProb ? opposite : lastSlot
    }
    shouldFlip = targetSlot !== candidate.agentLeaning
  } else {
    shouldFlip = rng() < 0.5
  }

  let placed
  if (isBeliefCard(candidate)) {
    const showingCounter = shouldFlip && Boolean(candidate.counterClaim)
    const shownText = showingCounter ? candidate.counterClaim : candidate.claim
    const otherText = showingCounter ? candidate.claim : candidate.counterClaim
    const flippedLeaning =
      candidate.agentLeaning === 'A'
        ? showingCounter
          ? 'B'
          : 'A'
        : candidate.agentLeaning === 'B'
          ? showingCounter
            ? 'A'
            : 'B'
          : 'unknown'
    placed = {
      ...candidate,
      title: shownText,
      oppositeClaim: otherText,
      showingCounter,
      agentLeaning: flippedLeaning,
    }
  } else {
    placed = shouldFlip
      ? {
          ...candidate,
          poleA: candidate.poleB,
          poleB: candidate.poleA,
          agentLeaning:
            candidate.agentLeaning === 'A'
              ? 'B'
              : candidate.agentLeaning === 'B'
                ? 'A'
                : 'unknown',
        }
      : { ...candidate }
  }

  let nextLastSlot = lastSlot
  let nextStreak = streak
  if (placed.agentLeaning === 'A' || placed.agentLeaning === 'B') {
    if (placed.agentLeaning === lastSlot) {
      nextStreak = streak + 1
    } else {
      nextLastSlot = placed.agentLeaning
      nextStreak = 1
    }
  }

  const nextBeliefsSinceDecision = isBeliefCard(placed) ? beliefsSinceDecision + 1 : 0

  return {
    card: placed,
    nextPrdState: {
      ...prdState,
      lastAgentSlot: nextLastSlot,
      sameSlotStreak: nextStreak,
      beliefsSinceDecision: nextBeliefsSinceDecision,
    },
  }
}

/**
 * Expire pending cards that have fallen too far behind current turn/step.
 */
export function pruneStaleCards(pending, { currentTurn, currentStep }) {
  const kept = []
  const expired = []
  for (const card of pending) {
    const turnAge = currentTurn - (card.createdTurn ?? 0)
    const stepAge = currentStep - (card.createdStep ?? 0)
    if (turnAge > STALE_TURNS || stepAge > STALE_TOOL_STEPS) {
      expired.push(card)
    } else {
      kept.push(card)
    }
  }
  return { kept, expired }
}

/**
 * Enqueue new cards while respecting MAX_QUEUE_SIZE (oldest returned in `dropped`).
 */
export function enqueueCards(pending, incoming, maxSize = MAX_QUEUE_SIZE) {
  const combined = [...pending, ...incoming]
  if (combined.length <= maxSize) {
    return { kept: combined, dropped: [] }
  }
  const dropCount = combined.length - maxSize
  return {
    kept: combined.slice(dropCount),
    dropped: combined.slice(0, dropCount),
  }
}

export function isDivergent(card) {
  if (!card || !card.answer) return false
  if (card.answer === 'A' || card.answer === 'B') {
    return card.agentLeaning !== 'unknown' && card.answer !== card.agentLeaning
  }
  return false
}

export function isAlignedAnswer(card) {
  if (!card || (card.answer !== 'A' && card.answer !== 'B')) return false
  if (card.agentLeaning === 'unknown') return false
  return card.answer === card.agentLeaning
}

export function isNotableReaction(card) {
  if (!card || !card.answer) return false
  // Downvoted cards are purely generator feedback — silent to the main agent
  if (card.answer === 'downvote' || card.answer === 'skip' || card.answer === 'delegate') {
    return false
  }
  const hasNote = typeof card.note === 'string' && card.note.trim().length > 0
  if (card.answer === 'note') return hasNote
  if (isDivergent(card)) return true
  if ((card.answer === 'A' || card.answer === 'B') && card.agentLeaning === 'unknown') return true
  if (card.answer === 'depends' || card.answer === 'unclear' || card.answer === 'idk') return true
  if (hasNote) return true
  return false
}

/**
 * Normalize a belief card back into (agentAssumedText, rivalText) so Claude never has
 * to untangle double negatives when a counterClaim was displayed.
 */
function beliefSides(card) {
  const shown = card.title
  const other = card.oppositeClaim || (card.showingCounter ? card.claim : card.counterClaim) || ''
  if (card.agentLeaning === 'A') {
    return { agentAssumed: shown, rival: other, userFavors: card.answer === 'A' ? shown : card.answer === 'B' ? other : null }
  }
  if (card.agentLeaning === 'B') {
    return { agentAssumed: other, rival: shown, userFavors: card.answer === 'A' ? shown : card.answer === 'B' ? other : null }
  }
  return { agentAssumed: null, rival: null, userFavors: card.answer === 'A' ? shown : card.answer === 'B' ? other : null }
}

/**
 * Extract recent live user fault lines & taste signals (divergences, Mixed stances,
 * open-ended taste choices where agentLeaning === 'unknown', or written/dictated notes)
 * so the Spark Engine builds a living model of user taste and spirals deeper.
 */
export function extractFaultLines(answeredCards, { limit = 4 } = {}) {
  if (!Array.isArray(answeredCards) || answeredCards.length === 0) return []
  const out = []
  for (let i = answeredCards.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const c = answeredCards[i]
    if (!c || !c.answer || c.answer === 'skip' || c.answer === 'delegate' || c.answer === 'downvote') {
      continue
    }
    const hasNote = typeof c.note === 'string' && c.note.trim().length > 0
    const diverged = isDivergent(c)
    const openChoice = (c.answer === 'A' || c.answer === 'B') && c.agentLeaning === 'unknown'
    const mixed = c.answer === 'depends'
    const standaloneNote = c.answer === 'note' && hasNote
    if (!diverged && !openChoice && !mixed && !standaloneNote && !hasNote) continue

    const territory = c.territory ?? mapLegacyTerritory(c.dimension, c.altitude)
    let summary = clamp(c.title, 120)
    let reaction = choiceLabel(c)

    if (standaloneNote) {
      reaction = 'user replied with free-text note'
    } else if (isBeliefCard(c) && diverged) {
      const { agentAssumed, rival } = beliefSides(c)
      if (agentAssumed && rival) {
        summary = clamp(rival, 120)
        reaction = `user rejected "${clamp(agentAssumed, 72)}" in favor of this`
      }
    } else if (isBeliefCard(c) && openChoice) {
      const { userFavors } = beliefSides(c)
      if (userFavors) summary = clamp(userFavors, 120)
      reaction = c.answer === 'A' ? 'user agreed with this stance' : 'user favored the rival stance'
    } else if (!isBeliefCard(c) && (c.answer === 'A' || c.answer === 'B')) {
      const picked = c.answer === 'A' ? c.poleA : c.poleB
      summary = `${clamp(c.title, 56)} -> ${clamp(picked, 64)}`
      reaction = diverged ? 'user diverged to this pole' : 'user chose this pole'
    }

    out.push({
      id: c.id,
      territory,
      dimension: c.dimension ?? null,
      altitude: c.altitude ?? null,
      summary,
      reaction,
      note: hasNote ? clamp(c.note, 96) : '',
    })
  }
  return out
}

/**
 * Extract the most recent downvoted (👎) cards so the generator avoids those styles/angles.
 */
export function extractDownvotedExamples(answeredCards, { limit = 3 } = {}) {
  if (!Array.isArray(answeredCards) || answeredCards.length === 0) return []
  const out = []
  for (let i = answeredCards.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const c = answeredCards[i]
    if (!c || c.answer !== 'downvote') continue
    out.push({
      id: c.id,
      title: clamp(c.title, 96),
      territory: c.territory ?? mapLegacyTerritory(c.dimension, c.altitude),
      operator: c.operator ?? c.lens ?? 'general',
      note: typeof c.note === 'string' && c.note.trim() ? clamp(c.note, 80) : '',
    })
  }
  return out
}

export function choiceLabel(card) {
  if (card.answer === 'note') return 'Note'
  if (card.answer === 'downvote') return 'Downvoted'

  if (isBeliefCard(card)) {
    if (card.answer === 'A') return 'Agreed'
    if (card.answer === 'B') return 'Disagreed'
    if (card.answer === 'depends') return 'Mixed'
    if (card.answer === 'idk') return "Don't know"
    if (card.answer === 'unclear') return 'Unclear'
    if (card.answer === 'delegate') return "Don't care (your call)"
    if (card.answer === 'skip' && card.autoArchived) return 'Not answered (pushed out of a full queue)'
    if (card.answer === 'skip') return 'Skipped'
    return String(card.answer ?? '')
  }

  if (card.answer === 'A') return `A (${card.poleA})`
  if (card.answer === 'B') return `B (${card.poleB})`
  if (card.answer === 'depends') return 'Depends / mixed'
  if (card.answer === 'idk') return "Don't know"
  if (card.answer === 'unclear') return 'Unclear (?)'
  if (card.answer === 'delegate') return 'You choose (delegated to agent)'
  if (card.answer === 'skip' && card.autoArchived) return 'Not answered (pushed out of a full queue)'
  if (card.answer === 'skip') return "Skipped (doesn't care)"
  return String(card.answer ?? '')
}

/**
 * Option D: Single calm, non-imperative whisper for unconsumed notable reactions.
 * Returns `{ ids, revisions, text }` so consumption can be bound strictly to reaction revisions.
 */
export function buildWhisper(answeredCards) {
  const notable = answeredCards.filter((c) => !c.whisperConsumed && isNotableReaction(c))
  if (notable.length === 0) return null

  const revisions = Object.fromEntries(notable.map((c) => [c.id, c.whisperRev ?? 0]))

  if (notable.length === 1) {
    const c = notable[0]
    if (c.answer === 'note' && c.note) {
      return {
        ids: [c.id],
        revisions,
        text: `[Side pane: user replied on "${c.title}": "${clamp(c.note, 96)}". Optional: call check_assumptions for details.]`,
      }
    }

    const noteSuffix = c.note ? ` [note: "${clamp(c.note, 48)}"]` : ''
    if (isBeliefCard(c)) {
      if (isDivergent(c)) {
        const { agentAssumed, rival } = beliefSides(c)
        if (agentAssumed && rival) {
          return {
            ids: [c.id],
            revisions,
            text: `[Side pane: user REJECTED your assumption "${agentAssumed}" (favors: "${rival}")${noteSuffix}. Optional: call check_assumptions for details.]`,
          }
        }
        return {
          ids: [c.id],
          revisions,
          text: `[Side pane: user diverged on assumption "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
        }
      }
      if ((c.answer === 'A' || c.answer === 'B') && c.agentLeaning === 'unknown') {
        const { userFavors } = beliefSides(c)
        if (c.answer === 'B' && userFavors && userFavors !== c.title) {
          return {
            ids: [c.id],
            revisions,
            text: `[Side pane: user rejected "${c.title}" (favors: "${userFavors}")${noteSuffix}. Optional: call check_assumptions for details.]`,
          }
        }
        return {
          ids: [c.id],
          revisions,
          text: `[Side pane: user ${c.answer === 'A' ? 'agreed with' : 'disagreed with'} "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
        }
      }
      const tag =
        c.answer === 'depends'
          ? 'Mixed feelings'
          : c.answer === 'idk'
            ? "Don't know"
            : c.answer === 'unclear'
              ? "Don't understand"
              : choiceLabel(c)
      return {
        ids: [c.id],
        revisions,
        text: `[Side pane: user marked "${c.title}" as "${tag}"${noteSuffix}. Optional: call check_assumptions for details.]`,
      }
    }

    if (isDivergent(c)) {
      return {
        ids: [c.id],
        revisions,
        text: `[Side pane: user leaned ${c.answer} (you leaned ${c.agentLeaning}) on "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
      }
    }
    if ((c.answer === 'A' || c.answer === 'B') && c.agentLeaning === 'unknown') {
      const picked = c.answer === 'A' ? c.poleA : c.poleB
      return {
        ids: [c.id],
        revisions,
        text: `[Side pane: user chose "${clamp(picked, 72)}" on "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
      }
    }
    const tag =
      c.answer === 'depends'
        ? 'Depends'
        : c.answer === 'idk'
          ? "Don't know"
          : c.answer === 'unclear'
            ? 'Unclear'
            : `picked ${c.answer}`
    return {
      ids: [c.id],
      revisions,
      text: `[Side pane: user marked "${c.title}" as ${tag}${noteSuffix}. Optional: call check_assumptions for details.]`,
    }
  }

  let diverged = 0
  let chosen = 0
  let depends = 0
  let idk = 0
  let unclear = 0
  let noted = 0
  for (const c of notable) {
    if (isDivergent(c)) diverged += 1
    else if (c.answer === 'note') noted += 1
    else if ((c.answer === 'A' || c.answer === 'B') && c.agentLeaning === 'unknown') chosen += 1
    else if (c.answer === 'depends') depends += 1
    else if (c.answer === 'idk') idk += 1
    else if (c.answer === 'unclear') unclear += 1
    else if (c.note) noted += 1
  }
  const parts = []
  if (diverged) parts.push(`${diverged} diverged`)
  if (chosen) parts.push(`${chosen} chosen`)
  if (depends) parts.push(`${depends} mixed`)
  if (idk) parts.push(`${idk} don't know`)
  if (unclear) parts.push(`${unclear} unclear`)
  if (noted) parts.push(`${noted} noted`)

  return {
    ids: notable.map((c) => c.id),
    revisions,
    text: `[Side pane: user reacted on ${notable.length} assumptions (${parts.join(', ')}). Optional: call check_assumptions for details.]`,
  }
}

function formatCardTag(c) {
  if (c.territory && c.operator) return `${c.territory}/${c.operator}`
  const altTag = c.altitude ? `${c.altitude}:` : ''
  const dim = c.dimension ?? c.territory ?? 'general'
  const lens = c.lens ?? c.operator ?? 'probe'
  return `${altTag}${dim}/${lens}`
}

/**
 * Format ledger for the passive pull tool `check_assumptions`.
 * Accurately distinguishes aligned answers from skipped/archived/delegated/downvoted cards.
 */
export function formatLedgerForAgent(answeredCards, { scope = 'notable', limit = 10 } = {}) {
  if (!Array.isArray(answeredCards) || answeredCards.length === 0) {
    return {
      text: 'No user reactions recorded in the assumption side pane yet.',
      returnedIds: [],
      returnedRevisions: {},
    }
  }

  const newestFirst = [...answeredCards].reverse()
  let ordered
  if (scope === 'recent') {
    ordered = newestFirst
  } else if (scope === 'all') {
    const notable = newestFirst.filter((c) => isNotableReaction(c))
    const rest = newestFirst.filter((c) => !isNotableReaction(c))
    ordered = [...notable, ...rest]
  } else {
    ordered = newestFirst.filter((c) => isNotableReaction(c))
  }

  const slice = ordered.slice(0, Math.max(1, Math.min(25, Number(limit) || 10)))
  if (slice.length === 0) {
    const alignedCount = answeredCards.filter((c) => isAlignedAnswer(c)).length
    const delegatedCount = answeredCards.filter((c) => c.answer === 'delegate').length
    const skippedCount = answeredCards.filter((c) => c.answer === 'skip').length
    const downvotedCount = answeredCards.filter((c) => c.answer === 'downvote').length
    const summaryBits = []
    if (alignedCount) summaryBits.push(`${alignedCount} aligned`)
    if (delegatedCount) summaryBits.push(`${delegatedCount} delegated/don't care`)
    if (skippedCount) summaryBits.push(`${skippedCount} skipped/archived`)
    if (downvotedCount) summaryBits.push(`${downvotedCount} downvoted`)
    const suffix = summaryBits.length > 0 ? ` (${summaryBits.join(', ')})` : ''
    return {
      text: `No notable/divergent reactions${suffix}.`,
      returnedIds: [],
      returnedRevisions: {},
    }
  }

  const lines = [
    `Passive side-pane assumption reactions (${slice.length} shown of ${answeredCards.length} total; FYI only, use if relevant to your work):`,
  ]
  for (const c of slice) {
    const tag = formatCardTag(c)
    const noteLine = c.note ? ` | note: "${c.note}"` : ''

    if (isBeliefCard(c)) {
      const { agentAssumed, rival } = beliefSides(c)
      if (isDivergent(c) && agentAssumed && rival) {
        lines.push(
          `- [${tag}] DIVERGED\n  your assumption: "${agentAssumed}" | user favors: "${rival}" | ref: ${c.grounding}${noteLine}`,
        )
      } else {
        const agentNote = agentAssumed ? `your assumption: "${agentAssumed}"` : 'agent bet: unknown'
        lines.push(
          `- [${tag}] "${c.title}"\n  user: ${choiceLabel(c)} (${agentNote}) | ref: ${c.grounding}${noteLine}`,
        )
      }
    } else {
      const rel =
        c.agentLeaning === 'unknown'
          ? 'agent leaning: unknown'
          : c.answer === c.agentLeaning
            ? `aligned (agent leaned ${c.agentLeaning})`
            : c.answer === 'A' || c.answer === 'B'
              ? `DIVERGED (agent leaned ${c.agentLeaning})`
              : `agent leaned ${c.agentLeaning}`
      const other =
        c.answer === 'A' ? c.poleB : c.answer === 'B' ? c.poleA : `${c.poleA} | ${c.poleB}`
      lines.push(
        `- [${tag}] ${c.title}\n  user: ${choiceLabel(c)} (${rel}) | other: ${other} | ref: ${c.grounding}${noteLine}`,
      )
    }
  }
  return {
    text: lines.join('\n'),
    returnedIds: slice.map((c) => c.id),
    returnedRevisions: Object.fromEntries(slice.map((c) => [c.id, c.whisperRev ?? 0])),
  }
}

/**
 * Rotate JSONL content cleanly on a newline boundary so the first line is never corrupt JSON.
 */
export function rotateJsonl(content, maxBytes) {
  if (content.length <= maxBytes) return content
  const targetStart = Math.floor(content.length - maxBytes / 2)
  const nextNewline = content.indexOf('\n', targetStart)
  if (nextNewline === -1 || nextNewline + 1 >= content.length) return ''
  return content.slice(nextNewline + 1)
}
