import {
  buildForkPrompt,
  sampleCandidateLenses,
  shouldAllowDecision,
} from './ontology.js'
import {
  MAX_QUEUE_SIZE,
  buildWhisper,
  enqueueCards,
  formatLedgerForAgent,
  isBeliefCard,
  isDivergent,
  isDuplicateCard,
  parseForkResponse,
  placeCardSlots,
  rotateJsonl,
} from './cards.js'

const PANE_ID = 'assumption-pulse'
const TOOL_NAME_FALLBACK = 'mcp__assumption-pulse__check_assumptions'
const TOOL_FORK_INTERVAL = 3
const MIN_FORK_COOLDOWN_MS = 15_000
const REFILL_COOLDOWN_MS = 8_000
const TURN_COMPLETE_COOLDOWN_MS = 10_000
const HEARTBEAT_INTERVAL_MS = 15_000
const HEARTBEAT_TARGET_PENDING = 3
const ACTIVE_TURN_IDLE_LIMIT_MS = 180_000
const FORK_TIMEOUT_MS = 45_000
const ANSWER_LOCK_MS = 300
const MAX_RECENT_EVENTS = 16
const MAX_COVERED_HISTORY = 40
const MAX_ANSWERED_HISTORY = 100

// Skipped / pushed-out cards are an archive: kept until restored or cleared.
// Only regular answers fall off the history cap.
function trimAnswered(list) {
  const answers = list.filter((c) => c.answer !== 'skip')
  const drop = Math.max(0, answers.length - MAX_ANSWERED_HISTORY)
  if (drop === 0) return list
  const dropIds = new Set(answers.slice(0, drop).map((c) => c.id))
  return list.filter((c) => !dropIds.has(c.id))
}
const MAX_STORED_SESSIONS = 20
const MAX_EVAL_BYTES = 1_500_000
const LEDGER_INDEX_KEY = 'ledger:__index__'

// Config (populated from register(on, options))
let evalLogEnabled = false

// Session runtime state (persisted to $.store under ledger:<sessionId>)
let registeredToolName = TOOL_NAME_FALLBACK
let sessionId = null
let sessionGeneration = 0
let storeWritable = false
let storeDegraded = false

let pending = []
let answered = []
let covered = []
let recentEvents = []
let turnIndex = 0
let toolStepCount = 0
let toolsThisTurn = 0
let turnActive = false
let lastActivityAt = -Infinity
let lastForkAt = -Infinity
let lastForkStep = 0
let forkInFlight = false
let heartbeatTimer = null
let paneOpen = false
let userDismissedPane = false
let activeTab = 'queue' // 'queue' | 'log'
let cursor = 0 // index into pending of the card on screen
let viewedId = null // id of the card on screen, so it stays put when the queue shifts
const REVEAL_LABELS = { delegate: 'you choose', skip: 'skipped' }
let noteMode = false
let noteTargetId = null
let noteDraft = ''
let lastAnswerAt = -Infinity
let lastReveal = null
let lastUndo = null
let cardSeq = 0

let samplerState = {
  dimensionBag: [],
  lastDimension: null,
  altitudeBag: [],
  lastAltitude: null,
  lensCounts: {},
}

let prdState = {
  lastAgentSlot: null,
  sameSlotStreak: 0,
  alignedStreak: 0,
  beliefsSinceDecision: 0,
}

let stats = {
  forksRun: 0,
  forksEmpty: 0,
  cardsShown: 0,
  cardsAnswered: 0,
  cardsDiverged: 0,
  cardsExpired: 0,
  totalAnswerMs: 0,
  cacheReadTokens: 0,
  cacheCreateTokens: 0,
}

// Promise chains to serialize store and eval-log writes
let persistChain = Promise.resolve()
let evalLogChain = Promise.resolve()

function resetSessionState() {
  sessionGeneration += 1
  pending = []
  answered = []
  covered = []
  recentEvents = []
  turnIndex = 0
  toolStepCount = 0
  toolsThisTurn = 0
  turnActive = false
  lastActivityAt = -Infinity
  lastForkAt = -Infinity
  lastForkStep = 0
  forkInFlight = false
  userDismissedPane = false
  activeTab = 'queue'
  cursor = 0
  viewedId = null
  noteMode = false
  noteTargetId = null
  noteDraft = ''
  lastAnswerAt = -Infinity
  lastReveal = null
  lastUndo = null
  cardSeq = 0
  samplerState = {
    dimensionBag: [],
    lastDimension: null,
    altitudeBag: [],
    lastAltitude: null,
    lensCounts: {},
  }
  prdState = {
    lastAgentSlot: null,
    sameSlotStreak: 0,
    alignedStreak: 0,
    beliefsSinceDecision: 0,
  }
  stats = {
    forksRun: 0,
    forksEmpty: 0,
    cardsShown: 0,
    cardsAnswered: 0,
    cardsDiverged: 0,
    cardsExpired: 0,
    totalAnswerMs: 0,
    cacheReadTokens: 0,
    cacheCreateTokens: 0,
  }
}

function summarizeToolEvent(e) {
  const tool = e.tool || 'tool'
  if (typeof e.file_path === 'string') return `${tool} ${e.file_path}`
  if (typeof e.path === 'string') return `${tool} ${e.path}`
  if (typeof e.pattern === 'string') return `${tool} "${e.pattern.slice(0, 36)}"`
  if (typeof e.command === 'string') return `${tool}: ${e.command.replace(/\s+/g, ' ').slice(0, 48)}`
  return tool
}

function recordEvent(summary) {
  recentEvents = [...recentEvents.slice(-(MAX_RECENT_EVENTS - 1)), summary]
}

async function resolveSessionId($) {
  try {
    const id = await $.session.id()
    if (typeof id === 'string' && id.trim()) return id.trim()
  } catch {
    // Session id unavailable; leave null so we don't collide on a shared key
  }
  return null
}

async function syncPaneOpenFromHost($) {
  try {
    const openPanes = await $.ui.panes()
    if (Array.isArray(openPanes)) {
      paneOpen = openPanes.some((p) => p && (p.id === PANE_ID || p === PANE_ID))
    }
  } catch {
    // Host/test doesn't implement $.ui.panes; keep local paneOpen
  }
}

async function writeLedgerNow($, targetSessionId, snapshot) {
  if (!targetSessionId || !storeWritable) return
  try {
    await $.store.set('ledger:' + targetSessionId, snapshot)
    storeDegraded = false

    // Maintain a bounded index of stored sessions to stay well below the 4 MiB $.store cap
    try {
      const rawIndex = await $.store.get(LEDGER_INDEX_KEY)
      const list = Array.isArray(rawIndex) ? rawIndex.filter((x) => typeof x === 'string') : []
      const next = [...list.filter((x) => x !== targetSessionId), targetSessionId]
      if (next.length > MAX_STORED_SESSIONS) {
        const toEvict = next.slice(0, next.length - MAX_STORED_SESSIONS)
        const kept = next.slice(next.length - MAX_STORED_SESSIONS)
        for (const oldId of toEvict) {
          try {
            await $.store.delete('ledger:' + oldId)
          } catch {
            // Best-effort eviction
          }
        }
        await $.store.set(LEDGER_INDEX_KEY, kept)
      } else if (list[list.length - 1] !== targetSessionId) {
        await $.store.set(LEDGER_INDEX_KEY, next)
      }
    } catch {
      // Index update is best-effort
    }
  } catch {
    storeDegraded = true
  }
}

function persistLedger($) {
  if (!sessionId || !storeWritable) return Promise.resolve()
  const targetSessionId = sessionId
  const snapshot = {
    pending,
    answered: trimAnswered(answered),
    covered: covered.slice(-MAX_COVERED_HISTORY),
    samplerState,
    prdState,
    stats,
    cardSeq,
    turnIndex,
    toolStepCount,
    userDismissedPane,
  }
  persistChain = persistChain.then(
    () => writeLedgerNow($, targetSessionId, snapshot),
    () => writeLedgerNow($, targetSessionId, snapshot),
  )
  return persistChain
}

async function loadLedger($) {
  resetSessionState()
  const gen = sessionGeneration
  storeWritable = false
  storeDegraded = false

  const resolvedId = await resolveSessionId($)
  if (gen !== sessionGeneration) return
  sessionId = resolvedId

  if (!sessionId) {
    // No session id available -> keep in-memory only, never overwrite a shared key
    storeWritable = false
    return
  }

  let saved
  try {
    saved = await $.store.get('ledger:' + sessionId)
  } catch {
    // Read failed: disable writes so we cannot clobber an unread valid ledger
    storeWritable = false
    storeDegraded = true
    return
  }

  if (gen !== sessionGeneration) return
  storeWritable = true

  if (saved && typeof saved === 'object') {
    pending = Array.isArray(saved.pending) ? saved.pending : []
    answered = Array.isArray(saved.answered)
      ? trimAnswered(saved.answered)
      : []
    covered = Array.isArray(saved.covered)
      ? saved.covered.slice(-MAX_COVERED_HISTORY)
      : []
    if (saved.samplerState) samplerState = { ...samplerState, ...saved.samplerState }
    if (saved.prdState) prdState = { ...prdState, ...saved.prdState }
    if (saved.stats) stats = { ...stats, ...saved.stats }
    if (typeof saved.cardSeq === 'number') cardSeq = saved.cardSeq
    if (typeof saved.turnIndex === 'number') turnIndex = saved.turnIndex
    if (typeof saved.toolStepCount === 'number') toolStepCount = saved.toolStepCount
    if (typeof saved.userDismissedPane === 'boolean') userDismissedPane = saved.userDismissedPane
  }
}

async function writeEvalLineNow($, targetSessionId, entry) {
  try {
    const home = await $.env.get('HOME')
    if (typeof home !== 'string' || !home.trim()) return
    const safeId = (targetSessionId || 'ephemeral').replace(/[^a-zA-Z0-9._-]/g, '_')
    const logPath = home.replace(/\/$/, '') + `/.claude/assumption-pulse-eval-${safeId}.jsonl`
    const line = JSON.stringify({ ...entry, sessionId: targetSessionId }) + '\n'

    let existing = ''
    let exists = false
    try {
      exists = Boolean(await $.fs.exists(logPath))
    } catch {
      return
    }
    if (exists) {
      try {
        existing = await $.fs.read(logPath)
      } catch {
        // Never overwrite an existing log file after a failed read
        return
      }
    }

    const combined = existing + line
    const rotated = rotateJsonl(combined, MAX_EVAL_BYTES)
    await $.fs.write(logPath, rotated)
  } catch {
    // Eval logging is strictly best-effort
  }
}

function appendEvalLog($, entry) {
  if (!evalLogEnabled) return Promise.resolve()
  const targetSessionId = sessionId
  evalLogChain = evalLogChain.then(
    () => writeEvalLineNow($, targetSessionId, entry),
    () => writeEvalLineNow($, targetSessionId, entry),
  )
  return evalLogChain
}

async function markWhisperConsumed($, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return
  const idSet = new Set(ids)
  let changed = false
  answered = answered.map((c) => {
    if (!idSet.has(c.id) || c.whisperConsumed) return c
    changed = true
    return { ...c, whisperConsumed: true }
  })
  if (changed) {
    await persistLedger($)
  }
}

async function openPaneSafe($, { focus = false } = {}) {
  const opts = focus
    ? { id: PANE_ID, title: 'Assumptions', focus: true, closeOnEscape: true }
    : { id: PANE_ID, title: 'Assumptions', closeOnEscape: true }
  try {
    const placed = await $.ui.open(opts)
    if (placed && placed.isPlaced !== false) {
      paneOpen = true
    }
    return placed
  } catch {
    return { isPlaced: false }
  }
}

async function touchActivity($) {
  try {
    lastActivityAt = await $.clock.now()
  } catch {
    lastActivityAt = Date.now()
  }
}

function startHeartbeat($) {
  if (heartbeatTimer) {
    try {
      heartbeatTimer.cancel()
    } catch {
      // Ignore cancel errors
    }
    heartbeatTimer = null
  }
  try {
    heartbeatTimer = $.clock.every(HEARTBEAT_INTERVAL_MS, async () => {
      try {
        if (!turnActive || userDismissedPane || forkInFlight) return
        if (pending.length >= HEARTBEAT_TARGET_PENDING) return
        let now = 0
        try {
          now = await $.clock.now()
        } catch {
          now = Date.now()
        }
        // Safety guard: stop pulsing if no session activity for 3+ minutes
        if (lastActivityAt !== -Infinity && now - lastActivityAt > ACTIVE_TURN_IDLE_LIMIT_MS) {
          turnActive = false
          return
        }
        await runFork($, 'heartbeat')
      } catch {
        // Never break session from heartbeat
      }
    })
  } catch {
    // Heartbeat optional if clock unavailable
  }
}

async function runFork($, reason, { force = false } = {}) {
  // Reserve synchronously BEFORE any await so overlapping probes cannot both run
  if (forkInFlight) return
  const gen = sessionGeneration

  // Cards never expire on a timer. A full queue keeps probing on explicit/step triggers;
  // the oldest card is pushed into the Log archive (restorable) to make room.
  forkInFlight = true
  let now = 0
  let abortTimer = null
  try {
    try {
      now = await $.clock.now()
    } catch {
      now = Date.now()
    }

    if (gen !== sessionGeneration) return

    const minCooldown =
      reason === 'refill'
        ? REFILL_COOLDOWN_MS
        : reason === 'turn-complete'
          ? TURN_COMPLETE_COOLDOWN_MS
          : MIN_FORK_COOLDOWN_MS
    if (!force && now - lastForkAt < minCooldown) return

    lastForkAt = now
    lastForkStep = toolStepCount
    $.ui.invalidate('ui.render')

    const highTension = (prdState.alignedStreak ?? 0) >= 2
    const sampled = sampleCandidateLenses(samplerState, { count: 3, highTension })
    const nextSamplerState = sampled.nextState
    const allowDecision = shouldAllowDecision(prdState)

    const prompt = buildForkPrompt({
      recentEvents,
      coveredItems: covered,
      suggestedLenses: sampled.lenses,
      altitude: sampled.altitude,
      allowDecision,
      highTension,
      pendingCount: pending.length,
      reason,
    })

    // Guard against hung API calls jamming forkInFlight forever
    const ac = new AbortController()
    try {
      abortTimer = $.clock.after(FORK_TIMEOUT_MS, () => {
        try {
          ac.abort()
        } catch {
          // Ignore abort errors
        }
      })
    } catch {
      abortTimer = null
    }

    const reply = await $.model.fork({ prompt }, { signal: ac.signal })
    if (abortTimer) {
      try {
        abortTimer.cancel()
      } catch {
        // Ignore cancel errors
      }
      abortTimer = null
    }

    // Discard completely if the session switched (/clear, /resume, /branch) while in flight
    if (gen !== sessionGeneration) return

    if (reply && reply.reason === 'nothing-to-fork') {
      return
    }

    samplerState = nextSamplerState
    stats.forksRun += 1

    if (reply && reply.usage) {
      stats.cacheReadTokens += Number(reply.usage.cache_read_input_tokens ?? 0)
      stats.cacheCreateTokens += Number(reply.usage.cache_creation_input_tokens ?? 0)
    }

    const rawText = reply && reply.isAnswered ? reply.text : ''
    const parsed = parseForkResponse(rawText, {
      fallbackLens: sampled.lenses[0],
      fallbackAltitude: sampled.altitude,
      allowDecision,
    })

    const existingForDedupe = [...covered, ...pending]
    const fresh = []
    let nextPrd = prdState

    let stampedAt = now
    try {
      stampedAt = await $.clock.now()
    } catch {
      stampedAt = Date.now()
    }

    if (gen !== sessionGeneration) return

    for (const cand of parsed) {
      if (isDuplicateCard(cand, [...existingForDedupe, ...fresh])) continue
      const placed = placeCardSlots(cand, nextPrd)
      nextPrd = placed.nextPrdState
      cardSeq += 1
      fresh.push({
        ...placed.card,
        id: `c-${cardSeq}`,
        createdTurn: turnIndex,
        createdStep: toolStepCount,
        createdAt: stampedAt,
      })
    }

    prdState = nextPrd

    if (fresh.length === 0) {
      stats.forksEmpty += 1
    } else {
      const enqueued = enqueueCards(pending, fresh, MAX_QUEUE_SIZE)
      archiveCards(enqueued.dropped, stampedAt)
      stats.cardsShown += fresh.length

      pending = enqueued.kept
      covered = [
        ...covered,
        ...fresh.map((c) => ({
          fingerprint: c.fingerprint,
          ifOther: c.ifOther,
          title: c.title,
          claim: c.claim ?? null,
          counterClaim: c.counterClaim ?? null,
        })),
      ].slice(-MAX_COVERED_HISTORY)

      if (!paneOpen && !userDismissedPane && pending.length > 0) {
        await openPaneSafe($, { focus: false })
      }
    }

    await persistLedger($)
    await appendEvalLog($, {
      kind: 'fork',
      at: stampedAt,
      reason,
      highTension,
      lenses: sampled.lenses.map((l) => l.id),
      isAnswered: Boolean(reply?.isAnswered),
      failReason: reply?.reason ?? null,
      parsedCount: parsed.length,
      acceptedCount: fresh.length,
      usage: reply?.usage ?? null,
      rawPreview: rawText.slice(0, 600),
      cards: fresh.map((c) => ({
        id: c.id,
        kind: c.kind ?? 'decision',
        altitude: c.altitude ?? null,
        title: c.title,
        lens: c.lens,
        dimension: c.dimension,
        agentLeaning: c.agentLeaning,
      })),
    })
  } catch {
    // Never break the main session on fork errors
  } finally {
    if (abortTimer) {
      try {
        abortTimer.cancel()
      } catch {
        // Ignore cancel errors
      }
    }
    if (gen === sessionGeneration) {
      forkInFlight = false
      $.ui.invalidate('ui.render')
    }
  }
}

function scheduleFork($, reason, opts) {
  try {
    $.clock.after(0, async () => {
      try {
        await runFork($, reason, opts)
      } catch {
        // Swallow background timer rejections
      }
    })
  } catch {
    // Fallback if clock unavailable
  }
}

async function recordAnswer($, cardId, choice, noteText = '') {
  const gen = sessionGeneration
  const idxPre = pending.findIndex((c) => c.id === cardId)
  if (idxPre === -1) return false

  let now = 0
  try {
    now = await $.clock.now()
  } catch {
    now = Date.now()
  }

  if (gen !== sessionGeneration) return false
  if (now - lastAnswerAt < ANSWER_LOCK_MS) return false

  // Re-verify the exact card id is still in pending after the await
  const idx = pending.findIndex((c) => c.id === cardId)
  if (idx === -1) return false

  lastAnswerAt = now
  const card = pending[idx]
  pending = [...pending.slice(0, idx), ...pending.slice(idx + 1)]

  const answerMs = Math.max(0, now - (card.createdAt ?? now))
  const cleanNote = typeof noteText === 'string' ? noteText.trim() : ''
  const answeredCard = {
    ...card,
    answer: choice,
    answeredAt: now,
    answerMs,
    note: cleanNote,
    whisperConsumed: false,
  }

  const prevAlignedStreak = prdState.alignedStreak ?? 0
  answered = trimAnswered([...answered, answeredCard])

  const diverged = isDivergent(answeredCard)
  stats.cardsAnswered += 1
  stats.totalAnswerMs += answerMs
  if (diverged) stats.cardsDiverged += 1

  if (
    (choice === 'A' || choice === 'B') &&
    card.agentLeaning !== 'unknown' &&
    choice === card.agentLeaning &&
    !cleanNote
  ) {
    prdState = { ...prdState, alignedStreak: prevAlignedStreak + 1 }
  } else if (choice === 'delegate' || choice === 'skip') {
    // Neither agreement nor divergence: leave the streak alone.
  } else {
    prdState = { ...prdState, alignedStreak: 0 }
  }

  lastUndo = {
    card,
    prevAlignedStreak,
    answerMs,
    diverged,
  }
  lastReveal = {
    kind: card.kind ?? 'decision',
    choice,
    agentLeaning: card.agentLeaning,
    title: card.title,
  }

  noteMode = false
  noteTargetId = null
  noteDraft = ''
  $.ui.invalidate('ui.render')

  await persistLedger($)
  await appendEvalLog($, {
    kind: 'reaction',
    at: now,
    cardId: card.id,
    lens: card.lens,
    dimension: card.dimension,
    choice,
    agentLeaning: card.agentLeaning,
    diverged,
    answerMs,
    hasNote: cleanNote.length > 0,
  })

  // Keep flow alive when user answers down to <= 1 pending card during an active turn
  if (turnActive && !userDismissedPane && pending.length <= 1) {
    scheduleFork($, 'refill')
  }
  return true
}

async function handleUndo($) {
  if (!lastUndo || !lastUndo.card) return
  const snapshot = lastUndo
  lastUndo = null

  const idx = answered.findIndex((c) => c.id === snapshot.card.id)
  if (idx !== -1) {
    answered = [...answered.slice(0, idx), ...answered.slice(idx + 1)]
    stats.cardsAnswered = Math.max(0, stats.cardsAnswered - 1)
    stats.totalAnswerMs = Math.max(0, stats.totalAnswerMs - (snapshot.answerMs ?? 0))
    if (snapshot.diverged) {
      stats.cardsDiverged = Math.max(0, stats.cardsDiverged - 1)
    }
  }

  prdState = { ...prdState, alignedStreak: snapshot.prevAlignedStreak ?? 0 }

  putBackInQueue(snapshot.card, snapshot.card.createdAt ?? 0)

  lastReveal = null
  noteMode = false
  noteTargetId = null
  noteDraft = ''
  $.ui.invalidate('ui.render')
  await persistLedger($)
}

// Cards pushed out of a full queue land in the Log as auto-skipped, restorable.
function archiveCards(cards, at) {
  if (!cards || cards.length === 0) return
  stats.cardsExpired += cards.length
  answered = [
    ...answered,
    ...cards.map((c) => ({
      ...c,
      answer: 'skip',
      autoArchived: true,
      answeredAt: at,
      answerMs: 0,
      note: '',
      whisperConsumed: true,
    })),
  ]
}

// Put a card at the front of the queue and show it; overflow goes to the archive.
function putBackInQueue(card, at) {
  const { answer, answeredAt, answerMs, note, whisperConsumed, autoArchived, ...clean } = card
  const combined = [clean, ...pending.filter((c) => c.id !== clean.id)]
  pending = combined.slice(0, MAX_QUEUE_SIZE)
  archiveCards(combined.slice(MAX_QUEUE_SIZE), at)
  cursor = 0
  viewedId = clean.id
}

async function handleRestore($, cardId) {
  const idx = answered.findIndex((c) => c.id === cardId && c.answer === 'skip')
  if (idx === -1) return false
  const card = answered[idx]
  answered = [...answered.slice(0, idx), ...answered.slice(idx + 1)]
  if (card.autoArchived) {
    stats.cardsExpired = Math.max(0, stats.cardsExpired - 1)
  } else {
    stats.cardsAnswered = Math.max(0, stats.cardsAnswered - 1)
    stats.totalAnswerMs = Math.max(0, stats.totalAnswerMs - (card.answerMs ?? 0))
  }
  if (lastUndo?.card?.id === cardId) lastUndo = null
  let now = 0
  try {
    now = await $.clock.now()
  } catch {
    now = Date.now()
  }
  putBackInQueue(card, now)
  activeTab = 'queue'
  noteMode = false
  noteTargetId = null
  noteDraft = ''
  $.ui.invalidate('ui.render')
  await persistLedger($)
  return true
}

async function handleNoteSubmit($, value) {
  const clean = typeof value === 'string' ? value.trim() : ''
  const targetId = noteTargetId
  noteMode = false
  noteTargetId = null
  noteDraft = ''

  if (!clean) {
    $.ui.invalidate('ui.render')
    return
  }

  // 1. If targeting a pending card, record it via the unified answer transition
  if (targetId && pending.some((c) => c.id === targetId)) {
    // Allow immediate note submission right after opening without hitting the 300ms answer lock
    lastAnswerAt = -Infinity
    await recordAnswer($, targetId, 'depends', clean)
    return
  }

  // 2. If targeting an already-answered card (e.g. when queue was empty), attach note to it
  if (targetId) {
    let updated = false
    answered = answered.map((c) => {
      if (c.id !== targetId) return c
      updated = true
      return { ...c, note: clean, whisperConsumed: false }
    })
    if (updated) {
      $.ui.invalidate('ui.render')
      await persistLedger($)
      return
    }
  }

  $.ui.invalidate('ui.render')
}

function formatStatsSummary() {
  const divRate =
    stats.cardsAnswered > 0
      ? Math.round((stats.cardsDiverged / stats.cardsAnswered) * 100)
      : 0
  const avgSec =
    stats.cardsAnswered > 0
      ? (stats.totalAnswerMs / stats.cardsAnswered / 1000).toFixed(1)
      : '0.0'
  const storeNote = storeDegraded
    ? ' | store: degraded (read/write failed)'
    : !storeWritable
      ? ' | store: memory-only'
      : ''
  return [
    `Assumption Pulse stats (${sessionId ?? 'ephemeral'}${storeNote}):`,
    `- Forks: ${stats.forksRun} (${stats.forksEmpty} empty) | Cache read: ${stats.cacheReadTokens} tok, created: ${stats.cacheCreateTokens} tok`,
    `- Cards: ${stats.cardsShown} shown, ${stats.cardsAnswered} answered, ${stats.cardsExpired} pushed out, ${pending.length} queued`,
    `- Divergence rate: ${divRate}% (${stats.cardsDiverged}/${stats.cardsAnswered}) | Avg answer: ${avgSec}s`,
  ].join('\n')
}

export function register(on, options = {}) {
  evalLogEnabled = Boolean(options?.evalLog)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'assumptions',
      description: 'Open the live assumption cards pane (args: probe | stats | clear)',
      argumentHint: '[probe|stats|clear]',
      immediate: true,
    })

    // Register once at session start and never toggle (preserves prompt cache)
    const reg = await $.tool.register({
      name: 'check_assumptions',
      description:
        "Read the user's passive side-pane reactions to assumptions surfaced during this session. Optional—call when weighing tradeoffs or when a side-pane whisper notes a divergence.",
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          scope: {
            type: 'string',
            enum: ['notable', 'all', 'recent'],
            description:
              'Which reactions to return (default: notable — divergences, depends, unclear, or noted).',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of recent reactions to return (default: 10).',
          },
        },
      },
    })
    if (reg && typeof reg.tool === 'string' && reg.tool) {
      registeredToolName = reg.tool
    }

    await loadLedger($)
    await syncPaneOpenFromHost($)
    startHeartbeat($)
    return next(e)
  })

  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    await loadLedger($)
    await syncPaneOpenFromHost($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      turnIndex += 1
      toolsThisTurn = 0
      turnActive = true
      await touchActivity($)
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    // Handle our own passive pull tool and mark returned notable cards consumed
    if (e.tool === registeredToolName || e.tool === TOOL_NAME_FALLBACK) {
      const formatted = formatLedgerForAgent(answered, {
        scope: e.scope ?? 'notable',
        limit: e.limit ?? 10,
      })
      if (formatted.returnedIds.length > 0) {
        await markWhisperConsumed($, formatted.returnedIds)
      }
      return { result: formatted.text }
    }

    // Subagent tool calls don't inflate main counts or steal whispers,
    // but DO keep lastActivityAt fresh so active-turn heartbeat keeps flowing while subagents run.
    if (e.agentId !== undefined) {
      const subResult = await next(e)
      await touchActivity($)
      return subResult
    }

    // Capture per-call step synchronously BEFORE awaiting next(e)
    const step = ++toolStepCount
    toolsThisTurn += 1
    turnActive = true
    recordEvent(summarizeToolEvent(e))

    const result = await next(e)
    await touchActivity($)

    // Step-delta trigger (never misses a beat if an earlier step hit cooldown)
    if (step - lastForkStep >= TOOL_FORK_INTERVAL) {
      scheduleFork($, 'tool-interval')
    }

    // Option D: Deliver consumed-once divergence whisper at next main-agent tool boundary
    if (result && !result.deny) {
      const whisper = buildWhisper(answered)
      if (whisper) {
        await markWhisperConsumed($, whisper.ids)
        return {
          ...result,
          context: [...(result.context ?? []), whisper.text],
        }
      }
    }

    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      turnActive = false
      if (!e.isAborted) {
        if (typeof e.answer === 'string' && e.answer.trim()) {
          recordEvent('Assistant: ' + e.answer.replace(/\s+/g, ' ').slice(0, 72))
        }
        if (toolsThisTurn > 0 || (typeof e.answer === 'string' && e.answer.length > 160)) {
          scheduleFork($, 'turn-complete')
        }
      }
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // Never consume whispers on slash commands or meta prompts
    if (e.command || e.isMeta) {
      return next(e)
    }

    if (typeof e.text === 'string' && e.text.trim()) {
      recordEvent('User: ' + e.text.replace(/\s+/g, ' ').slice(0, 72))
    }

    // Peek whisper before next(), commit consumption ONLY if prompt is not dropped
    const whisper = buildWhisper(answered)
    if (!whisper) return next(e)

    const res = await next({
      ...e,
      context: [...(e.context ?? []), whisper.text],
    })
    if (!res?.drop) {
      await markWhisperConsumed($, whisper.ids)
    }
    return res
  })

  on('command.run', { command: 'assumptions' }, async ($, e) => {
    const arg = (e.args || '').trim().toLowerCase()
    if (arg === 'stats') {
      return { text: formatStatsSummary(), isTextDisplayOnly: true }
    }
    if (arg === 'clear') {
      stats.cardsExpired += pending.length
      pending = []
      lastUndo = null
      lastReveal = null
      noteMode = false
      noteTargetId = null
      noteDraft = ''
      $.ui.invalidate('ui.render')
      await persistLedger($)
      return { text: 'Cleared pending assumption queue.', isTextDisplayOnly: true }
    }
    if (arg === 'clear archive') {
      const before = answered.length
      answered = answered.filter((c) => c.answer !== 'skip')
      if (lastUndo?.card && !answered.some((c) => c.id === lastUndo.card.id)) lastUndo = null
      $.ui.invalidate('ui.render')
      await persistLedger($)
      return { text: `Cleared ${before - answered.length} archived card(s) from the Log.`, isTextDisplayOnly: true }
    }
    if (arg === 'probe') {
      userDismissedPane = false
      await openPaneSafe($, { focus: true })
      scheduleFork($, 'manual-probe', { force: true })
      return {}
    }

    userDismissedPane = false
    await openPaneSafe($, { focus: true })
    return {}
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE_ID) {
      paneOpen = false
      if (e.origin?.kind === 'person') {
        userDismissedPane = true
        await persistLedger($)
      }
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  // Minimal bare-count strip above prompt ONLY when pane is closed and cards are waiting
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    await syncPaneOpenFromHost($)
    if (paneOpen || pending.length === 0) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const label = pending.length === 1 ? '1 assumption' : `${pending.length} assumptions`
    return Box({
      flexDirection: 'row',
      columnGap: 2,
      children: [
        Text({ dimColor: true, children: ['● ' + label] }),
        Button({
          key: 'open-assumptions',
          label: 'Open',
          plain: true,
          onPress: async () => {
            userDismissedPane = false
            await openPaneSafe($, { focus: true })
            $.ui.invalidate('ui.render')
          },
        }),
      ],
    })
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e)
    paneOpen = true
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const redraw = () => $.ui.invalidate('ui.render')

    const headerChildren = [
      Button({
        key: 'tab-queue',
        label: `Queue (${pending.length})`,
        hotkey: '1',
        plain: true,
        dimColor: activeTab !== 'queue',
        onPress: () => {
          activeTab = 'queue'
          redraw()
        },
      }),
      Button({
        key: 'tab-log',
        label: `Log (${answered.length})`,
        hotkey: '2',
        plain: true,
        dimColor: activeTab !== 'log',
        onPress: () => {
          activeTab = 'log'
          noteMode = false
          noteTargetId = null
          noteDraft = ''
          redraw()
        },
      }),
    ]

    if (forkInFlight) {
      headerChildren.push(Text({ dimColor: true, children: ['· probing…'] }))
    }

    const headerRow = Box({
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: 2,
      children: headerChildren,
    })

    let body = []

    if (activeTab === 'log') {
      if (answered.length === 0) {
        body = [Text({ dimColor: true, children: ['No answered assumptions yet.'] })]
      } else {
        body = [...answered]
          .reverse()
          .filter((c, i, arr) => c.answer === 'skip' || arr.slice(0, i).filter((x) => x.answer !== 'skip').length < 12)
          .map((c) => {
            const belief = isBeliefCard(c)
            const lean = belief
              ? c.agentLeaning === 'A'
                ? 'Agree'
                : c.agentLeaning === 'B'
                  ? 'Disagree'
                  : '?'
              : c.agentLeaning === 'unknown'
                ? '?'
                : c.agentLeaning
            const leanPrefix = belief ? 'agent assumed' : 'agent leaning'
            const tag = belief
              ? c.answer === 'A'
                ? '✓'
                : c.answer === 'B'
                  ? '✗'
                  : c.answer === 'depends'
                    ? '~'
                    : c.answer === 'unclear'
                      ? '?'
                      : c.answer === 'delegate'
                        ? 'DC'
                        : '—'
              : c.answer === 'depends'
                ? 'Dep'
                : c.answer === 'unclear'
                  ? ' ? '
                  : c.answer === 'delegate'
                    ? 'You'
                    : c.answer === 'skip'
                      ? '—'
                      : ` ${c.answer} `
            const noteStr = c.note ? ` · "${c.note}"` : ''
            const altStr = c.altitude ? `${c.altitude} · ` : ''
            const titleRow =
              c.answer === 'skip'
                ? Box({
                    flexDirection: 'row',
                    columnGap: 2,
                    children: [
                      Text({ dimColor: true, children: [`[${tag}] ${c.title}${c.autoArchived ? ' (pushed out)' : ''}`] }),
                      Button({
                        key: `restore-${c.id}`,
                        label: 'Restore',
                        plain: true,
                        onPress: async () => {
                          await handleRestore($, c.id)
                        },
                      }),
                    ],
                  })
                : Text({ children: [`[${tag}] ${c.title}`] })
            return Box({
              key: `log-${c.id}`,
              flexDirection: 'column',
              children: [
                titleRow,
                Text({
                  dimColor: true,
                  children: [`  ${leanPrefix}: ${lean} · ${altStr}${c.dimension}/${c.lens}${noteStr}`],
                }),
              ],
            })
          })
      }
    } else if (pending.length === 0) {
      const emptyControls = [
        Button({
          key: 'probe-now',
          label: 'Probe now',
          hotkey: 'p',
          onPress: () => {
            scheduleFork($, 'manual-probe', { force: true })
          },
        }),
      ]
      if (lastUndo) {
        emptyControls.push(
          Button({
            key: 'undo-last',
            label: 'Undo',
            hotkey: 'u',
            plain: true,
            onPress: async () => {
              await handleUndo($)
            },
          }),
        )
      }
      body = [
        Text({
          dimColor: true,
          children: [
            forkInFlight
              ? 'Scanning recent decisions for assumptions…'
              : 'No pending cards. Cards appear automatically as Claude works.',
          ],
        }),
        Box({ flexDirection: 'row', flexWrap: 'wrap', columnGap: 2, children: emptyControls }),
      ]
    } else {
      const viewedIdx = viewedId ? pending.findIndex((c) => c.id === viewedId) : -1
      if (viewedIdx !== -1) cursor = viewedIdx
      if (cursor >= pending.length) cursor = pending.length - 1
      if (cursor < 0) cursor = 0
      const card = pending[cursor]
      viewedId = card.id
      const cardId = card.id
      const belief = isBeliefCard(card)
      const ageTurns = turnIndex - (card.createdTurn ?? 0)

      const poleButton = (key, hotkey, choice, text) =>
        Box({
          key: `${key}-row`,
          flexDirection: 'column',
          width: '100%',
          children: [
            Button({
              key,
              hotkey,
              children: [text],
              onPress: async () => {
                await recordAnswer($, cardId, choice)
              },
            }),
          ],
        })

      const primaryControls = belief
        ? Box({
            flexDirection: 'row',
            flexWrap: 'wrap',
            columnGap: 2,
            children: [
              Button({
                key: 'pick-a',
                label: 'Agree',
                hotkey: 'a',
                onPress: async () => {
                  await recordAnswer($, cardId, 'A')
                },
              }),
              Button({
                key: 'pick-b',
                label: 'Disagree',
                hotkey: 'b',
                onPress: async () => {
                  await recordAnswer($, cardId, 'B')
                },
              }),
            ],
          })
        : Box({
            flexDirection: 'column',
            rowGap: 1,
            children: [poleButton('pick-a', 'a', 'A', card.poleA), poleButton('pick-b', 'b', 'B', card.poleB)],
          })

      const secondaryButtons = [
        Button({
          key: 'pick-depends',
          label: belief ? 'Mixed' : 'Depends',
          hotkey: 'd',
          plain: true,
          dimColor: true,
          onPress: async () => {
            await recordAnswer($, cardId, 'depends')
          },
        }),
        Button({
          key: 'pick-unclear',
          label: 'Unclear',
          hotkey: 'q',
          plain: true,
          dimColor: true,
          onPress: async () => {
            await recordAnswer($, cardId, 'unclear')
          },
        }),
        Button({
          key: 'pick-delegate',
          label: belief ? "Don't care" : 'You choose',
          hotkey: 'y',
          plain: true,
          dimColor: true,
          onPress: async () => {
            await recordAnswer($, cardId, 'delegate')
          },
        }),
        Button({
          key: 'add-note',
          label: 'Note',
          hotkey: 'n',
          plain: true,
          dimColor: true,
          onPress: () => {
            noteMode = !noteMode
            noteTargetId = noteMode ? cardId : null
            if (!noteMode) noteDraft = ''
            redraw()
          },
        }),
      ]

      if (lastUndo) {
        secondaryButtons.push(
          Button({
            key: 'undo-last',
            label: 'Undo',
            hotkey: 'u',
            plain: true,
            dimColor: true,
            onPress: async () => {
              await handleUndo($)
            },
          }),
        )
      }

      secondaryButtons.push(
        Button({
          key: 'pick-skip',
          label: 'Skip',
          hotkey: 's',
          plain: true,
          dimColor: true,
          onPress: async () => {
            await recordAnswer($, cardId, 'skip')
          },
        }),
      )

      const headerBits = [
        pending.length > 1 && `${cursor + 1} of ${pending.length}`,
        card.altitude || null,
        card.lens || null,
        ageTurns >= 1 && 'earlier turn',
      ]
        .filter(Boolean)
        .join(' · ')

      const navTo = (delta) => () => {
        const target = cursor + delta
        if (target < 0 || target >= pending.length) return
        cursor = target
        viewedId = pending[target].id
        noteMode = false
        noteTargetId = null
        noteDraft = ''
        redraw()
      }
      const headerChildren = []
      if (pending.length > 1) {
        headerChildren.push(
          Button({ key: 'nav-prev', label: '‹', hotkey: '<', plain: true, dimColor: cursor === 0, onPress: navTo(-1) }),
        )
      }
      if (headerBits) headerChildren.push(Text({ dimColor: true, children: [headerBits] }))
      if (pending.length > 1) {
        headerChildren.push(
          Button({
            key: 'nav-next',
            label: '›',
            hotkey: '>',
            plain: true,
            dimColor: cursor === pending.length - 1,
            onPress: navTo(1),
          }),
        )
      }

      body = [
        Box({
          flexDirection: 'column',
          rowGap: 0,
          children: [
            ...(headerChildren.length
              ? [Box({ flexDirection: 'row', columnGap: 1, children: headerChildren })]
              : []),
            Text({ bold: true, children: [card.title] }),
            ...(card.grounding ? [Text({ dimColor: true, children: [card.grounding] })] : []),
          ],
        }),
        primaryControls,
        Box({
          flexDirection: 'row',
          flexWrap: 'wrap',
          columnGap: 2,
          children: secondaryButtons,
        }),
      ]

      if (noteMode) {
        body.push(
          Box({
            flexDirection: 'row',
            flexWrap: 'wrap',
            columnGap: 1,
            children: [
              Input({
                key: 'note-input',
                label: 'Note',
                placeholder: 'Short nuance (Enter to save)',
                value: noteDraft,
                submitLabel: 'save',
                autoFocus: true,
                onInput: (value) => {
                  noteDraft = value
                },
                onSubmit: async (value) => {
                  await handleNoteSubmit($, value)
                },
              }),
              Button({
                key: 'cancel-note',
                label: 'Cancel',
                plain: true,
                onPress: () => {
                  noteMode = false
                  noteTargetId = null
                  noteDraft = ''
                  redraw()
                },
              }),
            ],
          }),
        )
      }
    }

    // Calm reveal line (never a score)
    if (lastReveal && activeTab === 'queue') {
      const isBelief = lastReveal.kind === 'belief'
      const choiceText = isBelief
        ? lastReveal.choice === 'A'
          ? 'Agreed'
          : lastReveal.choice === 'B'
            ? 'Disagreed'
            : lastReveal.choice === 'depends'
              ? 'Mixed'
              : lastReveal.choice === 'unclear'
                ? 'Unclear'
                : lastReveal.choice === 'delegate'
                  ? "Don't care"
                  : 'Skipped'
        : REVEAL_LABELS[lastReveal.choice] ?? lastReveal.choice
      const leanTxt =
        lastReveal.agentLeaning === 'unknown'
          ? ''
          : isBelief
            ? ` · agent assumed: ${lastReveal.agentLeaning === 'A' ? 'Agree' : 'Disagree'}`
            : ` · agent leaning: ${lastReveal.agentLeaning}`
      body.push(
        Text({
          dimColor: true,
          children: [`Last: ${choiceText}${leanTxt} (${lastReveal.title})`],
        }),
      )
    }

    return Box({
      flexDirection: 'column',
      rowGap: 1,
      children: [headerRow, ...body],
    })
  })
}
