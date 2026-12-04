// Pure card parsing, correction-based deduplication, PRD slot balancing,
// staleness expiry, Option D divergence whispers, and agent ledger formatting.

import { LENSES, getLens } from './ontology.js'

export const MAX_QUEUE_SIZE = 4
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

/**
 * Defensively parse strict JSON from $.model.fork reply.
 * Validates lens ids strictly against the ontology (falling back to fallbackLens if invented).
 */
export function parseForkResponse(text, { fallbackLens = LENSES[0] } = {}) {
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

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const title = clamp(item.title, 64)
    const poleA = clamp(item.poleA, 80)
    const poleB = clamp(item.poleB, 80)
    const grounding = clamp(item.grounding, 76)
    const ifOther = clamp(item.ifOther, 96)
    const fingerprint = clamp(item.fingerprint || title, 40)

    if (!title || !poleA || !poleB || !grounding || !ifOther) continue
    if (poleA.toLowerCase() === poleB.toLowerCase()) continue
    if (GENERIC_BOILERPLATE_RE.test(title) && !CONCRETE_GROUNDING_RE.test(grounding)) continue

    const leaning =
      item.agentLeaning === 'A' || item.agentLeaning === 'B'
        ? item.agentLeaning
        : 'unknown'

    const knownLens = typeof item.lens === 'string' ? getLens(item.lens) : null
    const resolvedLens = knownLens ?? fallbackLens

    valid.push({
      title,
      poleA,
      poleB,
      agentLeaning: leaning,
      lens: resolvedLens.id,
      dimension: resolvedLens.dimension,
      fingerprint,
      grounding,
      ifOther,
    })

    if (valid.length >= 2) break
  }

  return valid
}

/**
 * Deduplicate by implied correction (ifOther), fingerprint, and title overlap.
 */
export function isDuplicateCard(candidate, existingCards) {
  const candIfOther = tokenize(candidate.ifOther)
  const candFp = tokenize(candidate.fingerprint)
  const candTitle = tokenize(candidate.title)

  for (const prev of existingCards) {
    if (jaccard(candIfOther, tokenize(prev.ifOther)) >= 0.5) return true
    if (jaccard(candFp, tokenize(prev.fingerprint)) >= 0.55) return true
    if (jaccard(candTitle, tokenize(prev.title)) >= 0.55) return true
  }
  return false
}

/**
 * Pseudo-Random Distribution (video-game fake RNG) slot balancer.
 * Ensures the agent's leaning alternates naturally across displayed slots A and B
 * instead of camping in slot A (which causes user autopilot).
 */
export function placeCardSlots(candidate, prdState, rng = Math.random) {
  const lastSlot = prdState.lastAgentSlot ?? null
  const streak = prdState.sameSlotStreak ?? 0

  let targetSlot = candidate.agentLeaning
  let shouldSwap = false

  if (candidate.agentLeaning === 'A' || candidate.agentLeaning === 'B') {
    if (lastSlot === null) {
      targetSlot = rng() < 0.5 ? 'A' : 'B'
    } else {
      const flipProb = streak >= 2 ? 1.0 : streak === 1 ? 0.85 : 0.6
      const opposite = lastSlot === 'A' ? 'B' : 'A'
      targetSlot = rng() < flipProb ? opposite : lastSlot
    }
    shouldSwap = targetSlot !== candidate.agentLeaning
  } else {
    shouldSwap = rng() < 0.5
  }

  const placed = shouldSwap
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

  return {
    card: placed,
    nextPrdState: {
      ...prdState,
      lastAgentSlot: nextLastSlot,
      sameSlotStreak: nextStreak,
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
 * Enqueue new cards while respecting MAX_QUEUE_SIZE (silently dropping oldest).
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

export function isNotableReaction(card) {
  if (!card || !card.answer) return false
  if (isDivergent(card)) return true
  if (card.answer === 'depends' || card.answer === 'unclear') return true
  if (typeof card.note === 'string' && card.note.trim().length > 0) return true
  return false
}

export function choiceLabel(card) {
  if (card.answer === 'A') return `A (${card.poleA})`
  if (card.answer === 'B') return `B (${card.poleB})`
  if (card.answer === 'depends') return 'Depends / mixed'
  if (card.answer === 'unclear') return 'Unclear (?)'
  if (card.answer === 'delegate') return 'You choose (delegated to agent)'
  if (card.answer === 'skip' && card.autoArchived) return 'Not answered (pushed out of a full queue)'
  if (card.answer === 'skip') return "Skipped (doesn't care)"
  return String(card.answer ?? '')
}

/**
 * Option D: Single calm, non-imperative whisper for unconsumed notable reactions.
 * Returns null if there are no notable unconsumed reactions (pure agreements stay quiet).
 */
export function buildWhisper(answeredCards) {
  const notable = answeredCards.filter((c) => !c.whisperConsumed && isNotableReaction(c))
  if (notable.length === 0) return null

  if (notable.length === 1) {
    const c = notable[0]
    const noteSuffix = c.note ? ` [note: "${clamp(c.note, 48)}"]` : ''
    if (isDivergent(c)) {
      return {
        ids: [c.id],
        text: `[Side pane: user leaned ${c.answer} (you leaned ${c.agentLeaning}) on "${c.title}"${noteSuffix}. Optional: call check_assumptions for details.]`,
      }
    }
    const tag =
      c.answer === 'depends'
        ? 'Depends'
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
  let unclear = 0
  let noted = 0
  for (const c of notable) {
    if (isDivergent(c)) diverged += 1
    else if (c.answer === 'depends') depends += 1
    else if (c.answer === 'unclear') unclear += 1
    else if (c.note) noted += 1
  }
  const parts = []
  if (diverged) parts.push(`${diverged} diverged`)
  if (depends) parts.push(`${depends} depends`)
  if (unclear) parts.push(`${unclear} unclear`)
  if (noted) parts.push(`${noted} noted`)

  return {
    ids: notable.map((c) => c.id),
    text: `[Side pane: user reacted on ${notable.length} assumptions (${parts.join(', ')}). Optional: call check_assumptions for details.]`,
  }
}

/**
 * Format ledger for the passive pull tool `check_assumptions`.
 * - notable (default): only divergences, depends, unclear, or noted cards (newest first)
 * - recent: newest N cards regardless of alignment
 * - all: notable cards prioritized first, then agreements, up to limit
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
    const agreed = newestFirst.filter((c) => !isNotableReaction(c))
    ordered = [...notable, ...agreed]
  } else {
    ordered = newestFirst.filter((c) => isNotableReaction(c))
  }

  const slice = ordered.slice(0, Math.max(1, Math.min(25, Number(limit) || 10)))
  if (slice.length === 0) {
    return {
      text: `No notable/divergent reactions (${answeredCards.length} silent agreement(s) logged).`,
      returnedIds: [],
    }
  }

  const lines = [
    `Passive side-pane assumption reactions (${slice.length} shown of ${answeredCards.length} total; FYI only, use if relevant to your work):`,
  ]
  for (const c of slice) {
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
    const noteLine = c.note ? ` | note: "${c.note}"` : ''
    lines.push(
      `- [${c.dimension}/${c.lens}] ${c.title}\n  user: ${choiceLabel(c)} (${rel}) | other: ${other} | ref: ${c.grounding}${noteLine}`,
    )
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
