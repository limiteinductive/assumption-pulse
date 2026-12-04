// Pure card parsing, symmetric deduplication, PRD slot/polarity balancing,
// Option D divergence whispers, and agent ledger formatting for `belief` and `decision` cards.

import { ALTITUDES, LENSES, getAltitude, getLens } from './ontology.js'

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

// Require a concrete path, file extension, backticked symbol, or function call
const CONCRETE_GROUNDING_RE =
  /([a-z0-9_-]+\/[a-z0-9_.-]+|\b[a-z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|py|go|rs|json|md|sql|sh|yaml|yml|toml)\b|`[^`]+`|\b[a-zA-Z_]\w*\(\))/i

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

/**
 * Defensively parse strict JSON from $.model.fork reply.
 * Supports primary `belief` cards (claim + positive rival counterClaim) and at most 1
 * `decision` card per fork when `allowDecision` is true.
 */
export function parseForkResponse(
  text,
  { fallbackLens = LENSES[0], fallbackAltitude = ALTITUDES[0], allowDecision = true, maxCards = 3 } = {},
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
  const valid = []
  let decisionCount = 0

  for (const item of list) {
    if (!item || typeof item !== 'object') continue

    const grounding = clamp(item.grounding, 84)
    const ifOther = clamp(item.ifOther, 96)
    if (!grounding || !ifOther) continue

    const knownLens = typeof item.lens === 'string' ? getLens(item.lens) : null
    const resolvedLens = knownLens ?? fallbackLens
    const knownAlt = typeof item.altitude === 'string' ? getAltitude(item.altitude) : null
    const resolvedAltitude = (knownAlt ?? fallbackAltitude).id

    const inferredKind =
      item.kind === 'belief' || (item.kind !== 'decision' && typeof item.claim === 'string')
        ? 'belief'
        : 'decision'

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

      // Strict agentBets validation: only literal 'claim' or 'counterClaim' establishes a bet
      const agentLeaning =
        item.agentBets === 'claim'
          ? 'A'
          : item.agentBets === 'counterClaim'
            ? 'B'
            : 'unknown'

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
        altitude: resolvedAltitude,
        lens: resolvedLens.id,
        dimension: resolvedLens.dimension,
        fingerprint,
        grounding,
        ifOther,
      })
    } else {
      // At most 1 decision card per fork even when decisions are enabled
      if (!allowDecision || decisionCount >= 1) continue
      const title = clamp(item.title, 64)
      const poleA = clamp(item.poleA, 80)
      const poleB = clamp(item.poleB, 80)
      const fingerprint = clamp(item.fingerprint || title, 40)
      if (!title || !poleA || !poleB) continue
      if (poleA.toLowerCase() === poleB.toLowerCase()) continue
      if (GENERIC_BOILERPLATE_RE.test(title) && !CONCRETE_GROUNDING_RE.test(grounding)) continue

      const leaning =
        item.agentLeaning === 'A' || item.agentLeaning === 'B'
          ? item.agentLeaning
          : 'unknown'

      decisionCount += 1
      valid.push({
        kind: 'decision',
        title,
        poleA,
        poleB,
        agentLeaning: leaning,
        altitude: resolvedAltitude,
        lens: resolvedLens.id,
        dimension: resolvedLens.dimension,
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
 * Symmetric deduplication by implied correction (ifOther), fingerprint, and
 * BOTH claim & counterClaim text (independent of which side was displayed).
 */
export function isDuplicateCard(candidate, existingCards) {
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
  if (isDivergent(card)) return true
  if (card.answer === 'depends' || card.answer === 'unclear' || card.answer === 'idk') return true
  if (typeof card.note === 'string' && card.note.trim().length > 0) return true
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

export function choiceLabel(card) {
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
 * For belief cards, always normalized around the agent's actual assumption (no double negatives).
 */
export function buildWhisper(answeredCards) {
  const notable = answeredCards.filter((c) => !c.whisperConsumed && isNotableReaction(c))
  if (notable.length === 0) return null

  if (notable.length === 1) {
    const c = notable[0]
    const noteSuffix = c.note ? ` [note: "${clamp(c.note, 48)}"]` : ''
    if (isBeliefCard(c)) {
      if (isDivergent(c)) {
        const { agentAssumed, rival } = beliefSides(c)
        if (agentAssumed && rival) {
          return {
            ids: [c.id],
            text: `[Side pane: user REJECTED your assumption "${agentAssumed}" (favors: "${rival}")${noteSuffix}. Optional: call check_assumptions for details.]`,
          }
        }
        return {
          ids: [c.id],
          text: `[Side pane: user diverged on assumption "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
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
        text: `[Side pane: user marked "${c.title}" as "${tag}"${noteSuffix}. Optional: call check_assumptions for details.]`,
      }
    }

    if (isDivergent(c)) {
      return {
        ids: [c.id],
        text: `[Side pane: user leaned ${c.answer} (you leaned ${c.agentLeaning}) on "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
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
      text: `[Side pane: user marked "${c.title}" as ${tag}${noteSuffix}. Optional: call check_assumptions for details.]`,
    }
  }

  let diverged = 0
  let depends = 0
  let idk = 0
  let unclear = 0
  let noted = 0
  for (const c of notable) {
    if (isDivergent(c)) diverged += 1
    else if (c.answer === 'depends') depends += 1
    else if (c.answer === 'idk') idk += 1
    else if (c.answer === 'unclear') unclear += 1
    else if (c.note) noted += 1
  }
  const parts = []
  if (diverged) parts.push(`${diverged} diverged`)
  if (depends) parts.push(`${depends} mixed`)
  if (idk) parts.push(`${idk} don't know`)
  if (unclear) parts.push(`${unclear} unclear`)
  if (noted) parts.push(`${noted} noted`)

  return {
    ids: notable.map((c) => c.id),
    text: `[Side pane: user reacted on ${notable.length} assumptions (${parts.join(', ')}). Optional: call check_assumptions for details.]`,
  }
}

/**
 * Format ledger for the passive pull tool `check_assumptions`.
 * Accurately distinguishes aligned answers from skipped/archived/delegated cards.
 */
export function formatLedgerForAgent(answeredCards, { scope = 'notable', limit = 10 } = {}) {
  if (!Array.isArray(answeredCards) || answeredCards.length === 0) {
    return {
      text: 'No user reactions recorded in the assumption side pane yet.',
      returnedIds: [],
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
    const summaryBits = []
    if (alignedCount) summaryBits.push(`${alignedCount} aligned`)
    if (delegatedCount) summaryBits.push(`${delegatedCount} delegated/don't care`)
    if (skippedCount) summaryBits.push(`${skippedCount} skipped/archived`)
    const suffix = summaryBits.length > 0 ? ` (${summaryBits.join(', ')})` : ''
    return {
      text: `No notable/divergent reactions${suffix}.`,
      returnedIds: [],
    }
  }

  const lines = [
    `Passive side-pane assumption reactions (${slice.length} shown of ${answeredCards.length} total; FYI only, use if relevant to your work):`,
  ]
  for (const c of slice) {
    const altTag = c.altitude ? `${c.altitude}:` : ''
    const noteLine = c.note ? ` | note: "${c.note}"` : ''

    if (isBeliefCard(c)) {
      const { agentAssumed, rival } = beliefSides(c)
      if (isDivergent(c) && agentAssumed && rival) {
        lines.push(
          `- [${altTag}${c.dimension}/${c.lens}] DIVERGED\n  your assumption: "${agentAssumed}" | user favors: "${rival}" | ref: ${c.grounding}${noteLine}`,
        )
      } else {
        const agentNote = agentAssumed ? `your assumption: "${agentAssumed}"` : 'agent bet: unknown'
        lines.push(
          `- [${altTag}${c.dimension}/${c.lens}] "${c.title}"\n  user: ${choiceLabel(c)} (${agentNote}) | ref: ${c.grounding}${noteLine}`,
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
        `- [${altTag}${c.dimension}/${c.lens}] ${c.title}\n  user: ${choiceLabel(c)} (${rel}) | other: ${other} | ref: ${c.grounding}${noteLine}`,
      )
    }
  }
  return {
    text: lines.join('\n'),
    returnedIds: slice.map((c) => c.id),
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
