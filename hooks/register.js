import {
  DOWNVOTE_OP_COOLDOWN,
  buildForkPrompt,
  commitSamplerResults,
  mapLegacyTerritory,
  sampleCardSlots,
  sanitizeSamplerState,
  updateOperatorWeight,
  updateTerritoryWeight,
} from './ontology.js'
import {
  MAX_QUEUE_SIZE,
  buildWhisper,
  choiceLabel,
  enqueueCards,
  extractDownvotedExamples,
  extractFaultLines,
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

// Aggressive continuous-flow tuning (<= 5s cadence while active, zero burn when idle)
const TOOL_FORK_INTERVAL = 2
const HEARTBEAT_INTERVAL_MS = 2_500
const MIN_FORK_COOLDOWN_MS = 5_000
const REFILL_COOLDOWN_MS = 1_500
const HEARTBEAT_TARGET_PENDING = 4
const MAX_CARDS_PER_FORK = 3
const EMPTY_BACKOFF_MS = [8_000, 15_000, 25_000]
const CLEAN_ROOM_TIMEOUT_MS = 12_000
const FORK_WAIT_LIMIT_MS = 45_000
const ANSWER_LOCK_MS = 300
const LOG_PAGE_SIZE = 12
const MAX_RECENT_EVENTS = 18
const MAX_INTENT_ARC = 10
const MAX_COVERED_HISTORY = 60
const MAX_ANSWERED_HISTORY = 100
const MAX_STORED_SESSIONS = 20
const MAX_EVAL_BYTES = 1_500_000
const LEDGER_INDEX_KEY = 'ledger:__index__'

// Skipped / pushed-out / downvoted cards stay archived until restored or cleared.
// Only regular answers fall off the history cap.
function trimAnswered(list) {
  const answers = list.filter((c) => c.answer !== 'skip' && c.answer !== 'downvote')
  const drop = Math.max(0, answers.length - MAX_ANSWERED_HISTORY)
  if (drop === 0) return list
  const dropIds = new Set(answers.slice(0, drop).map((c) => c.id))
  return list.filter((c) => !dropIds.has(c.id))
}

// Config (populated from register(on, options))
let evalLogEnabled = false

// Session runtime state (persisted to $.store under ledger:<sessionId>)
let registeredToolName = TOOL_NAME_FALLBACK
let sessionId = null
let sessionGeneration = 0
let clearGeneration = 0
let probeSeq = 0
let whisperRevSeq = 0
let storeWritable = false
let storeDegraded = false

let pending = []
let answered = []
let covered = []
let recentEvents = []
let userIntentArc = []
let currentUserPrompt = ''
let turnIndex = 0
let toolStepCount = 0
let toolsThisTurn = 0
let turnActive = false
let sessionBusy = false
let activeSubagentTurns = 0
let activeToolCalls = 0
let useForkEffort = true
let attachedForksRun = 0
let lastForkAt = -Infinity
let lastForkStep = 0
let forkInFlight = false
let activeForkController = null
let activeForkWasAuto = false
let refillWanted = false
let refillReason = 'heartbeat'
let nextEligibleTimer = null
let consecutiveEmptyForks = 0
let heartbeatTimer = null

let paneOpen = false
let userDismissedPane = false
let activeTab = 'queue' // 'queue' | 'log'
let logLimit = LOG_PAGE_SIZE
let cursor = 0 // index into pending of the card on screen
let viewedId = null // id of the card on screen, so it stays put when the queue shifts
let noteDrafts = {} // cardId -> live note draft for the always-open Note input
let dictationAvailable = false
let dictatingCardId = null
let dictateStarting = false
let dictateError = null
let activeDictateStream = null
let dictateSessionSeq = 0
let dictateBaseText = ''
let lastDictatedValue = ''
let editingLogId = null
let editingLogNote = ''
let lastAnswerAt = -Infinity
let lastReceipt = null // { label, cardId }
let lastUndo = null
let cardSeq = 0

let samplerState = sanitizeSamplerState()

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

function cancelNextEligibleTimer() {
  if (nextEligibleTimer) {
    try {
      nextEligibleTimer.cancel()
    } catch {
      // Ignore cancel errors
    }
    nextEligibleTimer = null
  }
}

function abortActiveAutoFork() {
  if (activeForkController && activeForkWasAuto) {
    try {
      activeForkController.abort()
    } catch {
      // Ignore abort errors
    }
  }
  refillWanted = false
  cancelNextEligibleTimer()
}

function isAgentWorking() {
  return sessionBusy || turnActive || activeToolCalls > 0 || activeSubagentTurns > 0
}

function resetSessionState() {
  sessionGeneration += 1
  clearGeneration += 1
  abortActiveAutoFork()
  stopDictation()
  activeForkController = null
  activeForkWasAuto = false
  pending = []
  answered = []
  covered = []
  recentEvents = []
  userIntentArc = []
  currentUserPrompt = ''
  turnIndex = 0
  toolStepCount = 0
  toolsThisTurn = 0
  turnActive = false
  sessionBusy = false
  activeSubagentTurns = 0
  activeToolCalls = 0
  useForkEffort = true
  attachedForksRun = 0
  lastForkAt = -Infinity
  lastForkStep = 0
  forkInFlight = false
  refillWanted = false
  consecutiveEmptyForks = 0
  userDismissedPane = false
  activeTab = 'queue'
  logLimit = LOG_PAGE_SIZE
  cursor = 0
  viewedId = null
  noteDrafts = {}
  dictateBaseText = ''
  lastDictatedValue = ''
  editingLogId = null
  editingLogNote = ''
  lastAnswerAt = -Infinity
  lastReceipt = null
  lastUndo = null
  cardSeq = 0
  samplerState = sanitizeSamplerState()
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
  const prefix = e.agentId !== undefined ? '[subagent] ' : ''
  if (typeof e.file_path === 'string') return `${prefix}${tool} ${e.file_path}`
  if (typeof e.path === 'string') return `${prefix}${tool} ${e.path}`
  if (typeof e.pattern === 'string') return `${prefix}${tool} "${e.pattern.slice(0, 36)}"`
  if (typeof e.command === 'string') return `${prefix}${tool}: ${e.command.replace(/\s+/g, ' ').slice(0, 56)}`
  if (typeof e.description === 'string') return `${prefix}${tool}: ${e.description.slice(0, 56)}`
  return `${prefix}${tool}`
}

function recordEvent(summary) {
  recentEvents = [...recentEvents.slice(-(MAX_RECENT_EVENTS - 1)), summary]
  // New session evidence resets empty-batch backoff immediately
  consecutiveEmptyForks = 0
}

function recordIntent(entry) {
  if (typeof entry !== 'string' || !entry.trim()) return
  userIntentArc = [...userIntentArc.slice(-(MAX_INTENT_ARC - 1)), entry.trim()]
}

function sanitizeAssistantSummaryForIntent(text) {
  if (typeof text !== 'string') return ''
  // Strip fenced code blocks and inline backticked file/command paths before clean-room storage
  const noBlocks = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]+`/g, ' ')
  const cleanLines = noBlocks
    .split('\n')
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !/^(?:[+-]{3}|@@|\$\s|diff --git)/.test(l) &&
        !/[a-z0-9_-]+\/[a-z0-9_.-]+\.(?:ts|tsx|js|jsx|py|go|rs|kt|java|swift|json|sql)\b/i.test(l),
    )
  return cleanLines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 180)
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

async function resolveSessionModel($) {
  try {
    const m = await $.session.model()
    if (typeof m === 'string' && m.trim()) return m.trim()
  } catch {
    // Fallback to sonnet when session.model isn't available
  }
  return 'sonnet'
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
    userIntentArc: userIntentArc.slice(-MAX_INTENT_ARC),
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
    storeWritable = false
    return
  }

  let saved
  try {
    saved = await $.store.get('ledger:' + sessionId)
  } catch {
    storeWritable = false
    storeDegraded = true
    return
  }

  if (gen !== sessionGeneration) return
  storeWritable = true

  if (saved && typeof saved === 'object') {
    pending = Array.isArray(saved.pending) ? saved.pending : []
    answered = Array.isArray(saved.answered) ? trimAnswered(saved.answered) : []
    covered = Array.isArray(saved.covered) ? saved.covered.slice(-MAX_COVERED_HISTORY) : []
    userIntentArc = Array.isArray(saved.userIntentArc)
      ? saved.userIntentArc.filter((s) => typeof s === 'string').slice(-MAX_INTENT_ARC)
      : []
    if (saved.samplerState) samplerState = sanitizeSamplerState(saved.samplerState)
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

async function markWhisperConsumed($, ids, { expectedGen = sessionGeneration, expectedRevs = null } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) return
  if (expectedGen !== sessionGeneration) return
  const idSet = new Set(ids)
  let changed = false
  answered = answered.map((c) => {
    if (!idSet.has(c.id) || c.whisperConsumed) return c
    if (expectedRevs && Object.prototype.hasOwnProperty.call(expectedRevs, c.id)) {
      if ((c.whisperRev ?? 0) !== expectedRevs[c.id]) return c
    }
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

function stopDictation() {
  dictateSessionSeq += 1
  const stream = activeDictateStream
  activeDictateStream = null
  dictatingCardId = null
  dictateStarting = false
  if (stream) {
    try {
      void stream.return?.()
    } catch {
      // Ignore stream cleanup errors
    }
  }
}

async function detectDictationSupport($) {
  try {
    dictationAvailable = Boolean(await $.fs.exists('/usr/bin/swiftc'))
  } catch {
    dictationAvailable = false
  }
}

async function startDictation($, cardId) {
  if (dictatingCardId === cardId) {
    stopDictation()
    $.ui.invalidate('ui.render')
    return
  }

  stopDictation()
  const gen = sessionGeneration
  const mySeq = ++dictateSessionSeq
  const card = pending.find((c) => c.id === cardId)
  dictateBaseText = (
    Object.prototype.hasOwnProperty.call(noteDrafts, cardId)
      ? noteDrafts[cardId]
      : (card?.pendingNote ?? '')
  ).trim()
  lastDictatedValue = dictateBaseText

  dictatingCardId = cardId
  dictateStarting = true
  dictateError = null
  $.ui.invalidate('ui.render')

  try {
    const env = await $.process.hookEnv()
    if (mySeq !== dictateSessionSeq || gen !== sessionGeneration) return

    const pluginRoot = env?.CLAUDE_PLUGIN_ROOT
    const pluginData = env?.CLAUDE_PLUGIN_DATA
    if (!pluginRoot || !pluginData) {
      dictateError = 'Dictation unavailable: plugin environment paths missing.'
      dictatingCardId = null
      dictateStarting = false
      $.ui.invalidate('ui.render')
      return
    }

    const srcPath = `${pluginRoot}/scripts/dictate.swift`
    const binPath = `${pluginData}/dictate-macos-v1`

    let hasBin = false
    try {
      hasBin = Boolean(await $.fs.exists(binPath))
    } catch {
      hasBin = false
    }

    if (!hasBin) {
      const compiled = await $.process.run(['/usr/bin/swiftc', '-O', srcPath, '-o', binPath], {
        timeoutMs: 30_000,
      })
      if (mySeq !== dictateSessionSeq || gen !== sessionGeneration) return
      if (!compiled || compiled.exitCode !== 0) {
        dictateError = 'Could not compile macOS dictation helper (check Xcode Command Line Tools).'
        dictatingCardId = null
        dictateStarting = false
        $.ui.invalidate('ui.render')
        return
      }
    }

    const stream = $.process.spawn({ argv: [binPath] })
    if (mySeq !== dictateSessionSeq || gen !== sessionGeneration) {
      try {
        void stream.return?.()
      } catch {
        // Ignore
      }
      return
    }
    activeDictateStream = stream

    void (async () => {
      let stdoutBuf = ''
      let stderrBuf = ''
      try {
        for await (const chunk of stream) {
          if (mySeq !== dictateSessionSeq || gen !== sessionGeneration) break
          if (chunk.stream === 'stdout') {
            stdoutBuf += chunk.text
            const lines = stdoutBuf.split('\n')
            stdoutBuf = lines.pop() ?? ''
            for (const line of lines) {
              const trimmed = line.trim()
              if (!trimmed) continue
              try {
                const parsed = JSON.parse(trimmed)
                if (typeof parsed?.text === 'string') {
                  dictateStarting = false
                  const spoken = parsed.text.trim()
                  const nextVal =
                    dictateBaseText && spoken
                      ? `${dictateBaseText} ${spoken}`
                      : spoken || dictateBaseText
                  lastDictatedValue = nextVal
                  noteDrafts[cardId] = nextVal
                  $.ui.invalidate('ui.render')
                }
              } catch {
                // Ignore non-JSON stdout noise
              }
            }
          } else if (chunk.stream === 'stderr') {
            stderrBuf += chunk.text
            const lines = stderrBuf.split('\n')
            stderrBuf = lines.pop() ?? ''
            for (const line of lines) {
              const trimmed = line.trim()
              if (trimmed === 'READY') {
                dictateStarting = false
                $.ui.invalidate('ui.render')
              } else if (trimmed.startsWith('ERR: ')) {
                dictateError = trimmed.slice(5).trim()
                $.ui.invalidate('ui.render')
              }
            }
          }
        }
      } catch {
        if (mySeq === dictateSessionSeq && !dictateError) {
          dictateError = 'Dictation stopped unexpectedly.'
        }
      } finally {
        if (mySeq === dictateSessionSeq) {
          activeDictateStream = null
          dictatingCardId = null
          dictateStarting = false
          try {
            $.ui.invalidate('ui.render')
          } catch {
            // Ignore
          }
        }
      }
    })()
  } catch {
    if (mySeq === dictateSessionSeq) {
      dictateError = 'Could not start macOS dictation.'
      dictatingCardId = null
      dictateStarting = false
      $.ui.invalidate('ui.render')
    }
  }
}

function effectiveCooldownMs(reason) {
  const base = reason === 'refill' ? REFILL_COOLDOWN_MS : MIN_FORK_COOLDOWN_MS
  // Never back off past 5s when the queue is completely empty and Claude is active
  if (pending.length === 0) return base
  if (consecutiveEmptyForks <= 0) return base
  const idx = Math.min(EMPTY_BACKOFF_MS.length - 1, consecutiveEmptyForks - 1)
  return Math.max(base, EMPTY_BACKOFF_MS[idx])
}

function scheduleNextEligible($, delayMs, reason) {
  cancelNextEligibleTimer()
  const gen = sessionGeneration
  try {
    nextEligibleTimer = $.clock.after(Math.max(0, delayMs), async () => {
      nextEligibleTimer = null
      if (gen !== sessionGeneration) return
      if (!refillWanted) return
      if (!isAgentWorking() || userDismissedPane) {
        refillWanted = false
        return
      }
      if (pending.length >= HEARTBEAT_TARGET_PENDING) {
        refillWanted = false
        return
      }
      const nextReason = refillReason || reason
      refillWanted = false
      await runFork($, nextReason)
    })
  } catch {
    // Fallback if clock unavailable
  }
}

function requestAutoFill($, reason) {
  if (!isAgentWorking() || userDismissedPane) return
  if (pending.length >= HEARTBEAT_TARGET_PENDING) return
  refillWanted = true
  refillReason = reason
  if (forkInFlight) return
  scheduleFork($, reason)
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
        if (!isAgentWorking() || userDismissedPane || forkInFlight) return
        if (pending.length >= HEARTBEAT_TARGET_PENDING) return
        const reason = activeToolCalls > 0 ? 'long-tool-heartbeat' : 'heartbeat'
        await runFork($, reason)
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
  if (forkInFlight) {
    if (!force && isAgentWorking() && !userDismissedPane && pending.length < HEARTBEAT_TARGET_PENDING) {
      refillWanted = true
      refillReason = reason
    }
    return
  }
  const gen = sessionGeneration
  const myClearGen = clearGeneration
  const myProbeId = ++probeSeq

  if (!force && (userDismissedPane || !isAgentWorking() || pending.length >= HEARTBEAT_TARGET_PENDING)) {
    return
  }

  forkInFlight = true
  activeForkWasAuto = !force
  let now = 0
  let ac = null
  const raceWithDeadline = (promise, ms) => {
    let timer = null
    const deadlinePromise = new Promise((resolve) => {
      try {
        timer = $.clock.after(ms, () => resolve({ __timedOut: true }))
      } catch {
        // Fallback when clock unavailable
      }
    })
    return Promise.race([
      Promise.resolve(promise).then((value) => ({ __timedOut: false, value })),
      deadlinePromise,
    ]).finally(() => {
      if (timer) {
        try {
          timer.cancel()
        } catch {
          // Ignore cancel errors
        }
      }
    })
  }
  const isProbeStillValid = () =>
    gen === sessionGeneration &&
    myClearGen === clearGeneration &&
    (force || (!userDismissedPane && (!ac || !ac.signal.aborted)))

  try {
    try {
      now = await $.clock.now()
    } catch {
      now = Date.now()
    }

    if (!isProbeStillValid()) return

    const minCooldown = effectiveCooldownMs(reason)
    if (!force && now - lastForkAt < minCooldown) {
      const waitMs = minCooldown - (now - lastForkAt)
      refillWanted = true
      refillReason = reason
      scheduleNextEligible($, waitMs, reason)
      return
    }

    cancelNextEligibleTimer()
    refillWanted = false
    lastForkAt = now
    lastForkStep = toolStepCount
    $.ui.invalidate('ui.render')

    const highTension = (prdState.alignedStreak ?? 0) >= 2
    const faultLines = extractFaultLines(answered, { limit: 4 })
    const downvotedExamples = extractDownvotedExamples(answered, { limit: 3 })
    const desiredCount = force
      ? MAX_CARDS_PER_FORK
      : Math.max(1, Math.min(MAX_CARDS_PER_FORK, HEARTBEAT_TARGET_PENDING - pending.length))

    const sampled = sampleCardSlots(samplerState, {
      count: desiredCount,
      highTension,
      faultLines,
      allowSpec: !force && pending.length > 0,
    })
    const hasSpecSlot = sampled.slots.some((s) => s.territory.id === 'reality-spec')

    ac = new AbortController()
    activeForkController = ac

    let reply = null
    let usedCleanRoom = false
    let usedFallbackComplete = false
    let cleanRoomTimedOut = false
    let forkTimedOut = false

    // Detached Clean-Room channel: for pure non-spec probes when we have the user's
    // high-level intent arc, call $.model.complete WITHOUT the raw execution transcript.
    if (!hasSpecSlot && (userIntentArc.length > 0 || currentUserPrompt)) {
      try {
        const model = await resolveSessionModel($)
        const cleanRoomPrompt = buildForkPrompt({
          slots: sampled.slots,
          userIntentArc,
          coveredItems: covered,
          faultLines,
          downvotedExamples,
          highTension,
          currentUserPrompt,
          isCleanRoom: true,
          reason,
        })
        const raced = await raceWithDeadline(
          $.model.complete({
            model,
            prompt: cleanRoomPrompt,
            effort: 'medium',
            maxTokens: 900,
            timeoutMs: CLEAN_ROOM_TIMEOUT_MS,
          }),
          CLEAN_ROOM_TIMEOUT_MS,
        )
        if (raced.__timedOut) {
          cleanRoomTimedOut = true
        } else {
          const cleanReply = raced.value
          if (cleanReply && cleanReply.isAnswered && typeof cleanReply.text === 'string' && cleanReply.text.trim()) {
            reply = cleanReply
            usedCleanRoom = true
          }
        }
      } catch {
        // $.model.complete unavailable or not stubbed — fall through cleanly to $.model.fork
      }
    }

    if (!usedCleanRoom && isProbeStillValid()) {
      const prompt = buildForkPrompt({
        slots: sampled.slots,
        recentEvents,
        userIntentArc,
        coveredItems: covered,
        faultLines,
        downvotedExamples,
        highTension,
        currentUserPrompt,
        reason,
      })
      const forkReq = useForkEffort ? { prompt, effort: 'medium' } : { prompt }
      const racedFork = await raceWithDeadline($.model.fork(forkReq), FORK_WAIT_LIMIT_MS)
      if (racedFork.__timedOut) {
        forkTimedOut = true
      } else {
        reply = racedFork.value
      }

      if (!forkTimedOut && reply && reply.isAnswered) {
        attachedForksRun += 1
        // If medium effort caused a full-transcript cache rewrite on a model without per-message effort,
        // drop effort for subsequent attached forks so prompt cache hits stay near 100%.
        // Skip attachedForksRun === 1 since the very first attached fork can naturally see a cold write.
        if (
          useForkEffort &&
          reply.usage &&
          attachedForksRun > 1 &&
          Number(reply.usage.cache_creation_input_tokens ?? 0) > 4_000 &&
          Number(reply.usage.cache_creation_input_tokens ?? 0) >
            Number(reply.usage.cache_read_input_tokens ?? 0) * 2
        ) {
          useForkEffort = false
        }
      }

      // First-turn fallback: $.model.fork returns 'nothing-to-fork' before turn 1 completes.
      if (
        !forkTimedOut &&
        reply &&
        reply.reason === 'nothing-to-fork' &&
        isProbeStillValid() &&
        (currentUserPrompt || recentEvents.length > 0)
      ) {
        try {
          const model = await resolveSessionModel($)
          const fallbackPrompt = buildForkPrompt({
            slots: sampled.slots,
            recentEvents,
            userIntentArc,
            coveredItems: covered,
            faultLines,
            downvotedExamples,
            highTension,
            currentUserPrompt,
            isStandaloneFallback: true,
            reason,
          })
          const racedFallback = await raceWithDeadline(
            $.model.complete({
              model,
              prompt: fallbackPrompt,
              effort: 'medium',
              maxTokens: 900,
              timeoutMs: CLEAN_ROOM_TIMEOUT_MS,
            }),
            CLEAN_ROOM_TIMEOUT_MS,
          )
          if (!racedFallback.__timedOut && racedFallback.value) {
            reply = racedFallback.value
            usedFallbackComplete = true
          }
        } catch {
          // If $.model.complete is unavailable/stubbed-off, keep original nothing-to-fork
        }
      }
    }

    // Discard late results if session switched, /assumptions clear ran, pane dismissed, or wait timed out
    if (forkTimedOut) {
      if (!force) consecutiveEmptyForks += 1
      return
    }
    if (!isProbeStillValid()) return

    if (reply && reply.reason === 'nothing-to-fork') {
      if (cleanRoomTimedOut && !force) consecutiveEmptyForks += 1
      return
    }

    stats.forksRun += 1

    // Only attribute prompt-cache stats from attached forks (not clean-room completions)
    if (!usedCleanRoom && !usedFallbackComplete && reply && reply.usage) {
      stats.cacheReadTokens += Number(reply.usage.cache_read_input_tokens ?? 0)
      stats.cacheCreateTokens += Number(reply.usage.cache_creation_input_tokens ?? 0)
    }

    const rawText = reply && reply.isAnswered ? reply.text : ''
    const parsed = parseForkResponse(rawText, {
      assignedSlots: sampled.slots,
      allowDecision: true,
      maxCards: desiredCount,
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

    if (!isProbeStillValid()) return

    // On automatic fills, only commit into available queue slots so we NEVER evict the card
    // the user is currently reading or annotating.
    const availableSlots = force
      ? MAX_CARDS_PER_FORK
      : Math.max(0, MAX_QUEUE_SIZE - pending.length)

    for (const cand of parsed) {
      if (fresh.length >= availableSlots) break
      if (
        isDuplicateCard(cand, [...existingForDedupe, ...fresh], {
          chronologicalHistory: [...covered, ...fresh],
        })
      ) {
        continue
      }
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
    // Advance sampler state ONLY for accepted cards (and retire stubborn follow-ups after 2 misses)
    samplerState = commitSamplerResults(samplerState, sampled, fresh)

    if (fresh.length === 0) {
      stats.forksEmpty += 1
      if (!force) consecutiveEmptyForks += 1
    } else {
      consecutiveEmptyForks = 0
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
          territory: c.territory ?? null,
        })),
      ].slice(-MAX_COVERED_HISTORY)

      if (!paneOpen && !userDismissedPane && pending.length > 0) {
        await openPaneSafe($, { focus: false })
      }
    }

    await persistLedger($)
    await appendEvalLog($, {
      kind: 'fork',
      probeId: myProbeId,
      at: stampedAt,
      reason,
      channel: usedCleanRoom ? 'clean-room' : usedFallbackComplete ? 'fallback-complete' : 'fork',
      usedCleanRoom,
      usedFallbackComplete,
      cleanRoomTimedOut,
      highTension,
      slots: sampled.slots.map((s) => `${s.territory.id}/${s.operator.id}`),
      isAnswered: Boolean(reply?.isAnswered),
      failReason: reply?.reason ?? null,
      parsedCount: parsed.length,
      acceptedCount: fresh.length,
      usage: reply?.usage ?? null,
      rawPreview: rawText.slice(0, 600),
      cards: fresh.map((c) => ({
        id: c.id,
        kind: c.kind ?? 'decision',
        territory: c.territory ?? null,
        operator: c.operator ?? null,
        title: c.title,
        agentLeaning: c.agentLeaning,
      })),
    })
  } catch {
    // Never break the main session on fork errors
  } finally {
    if (activeForkController === ac) {
      activeForkController = null
      activeForkWasAuto = false
    }
    if (gen === sessionGeneration) {
      forkInFlight = false
      $.ui.invalidate('ui.render')

      // Coalesced recheck: if demand remains while working, schedule next eligible fill
      if (refillWanted && isAgentWorking() && !userDismissedPane && pending.length < HEARTBEAT_TARGET_PENDING) {
        const nextReason = refillReason || 'refill'
        scheduleNextEligible($, effectiveCooldownMs(nextReason), nextReason)
      }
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

  const idx = pending.findIndex((c) => c.id === cardId)
  if (idx === -1) return false

  lastAnswerAt = now
  const card = pending[idx]
  pending = [...pending.slice(0, idx), ...pending.slice(idx + 1)]

  const answerMs = Math.max(0, now - (card.createdAt ?? now))
  // Distinguish an intentionally cleared draft ('') from an untouched pendingNote
  const hasExplicitDraft = Object.prototype.hasOwnProperty.call(noteDrafts, cardId)
  const draftForCard = hasExplicitDraft ? String(noteDrafts[cardId] ?? '') : null
  const cleanNote = (
    typeof noteText === 'string' && noteText.trim()
      ? noteText
      : draftForCard !== null
        ? draftForCard
        : typeof card.pendingNote === 'string'
          ? card.pendingNote
          : ''
  ).trim()

  const { pendingNote: _discardPendingNote, ...baseCard } = card
  const whisperRev = ++whisperRevSeq
  const answeredCard = {
    ...baseCard,
    answer: choice,
    answeredAt: now,
    answerMs,
    note: cleanNote,
    whisperRev,
    whisperConsumed: choice === 'downvote' || choice === 'skip',
  }

  const prevAlignedStreak = prdState.alignedStreak ?? 0
  const prevSamplerSnapshot = {
    territoryWeights: { ...(samplerState.territoryWeights ?? {}) },
    operatorWeights: { ...(samplerState.operatorWeights ?? {}) },
    operatorCooldowns: { ...(samplerState.operatorCooldowns ?? {}) },
  }
  answered = trimAnswered([...answered, answeredCard])

  const diverged = isDivergent(answeredCard)
  stats.cardsAnswered += 1
  stats.totalAnswerMs += answerMs
  if (diverged) stats.cardsDiverged += 1

  const cardTerritory = card.territory ?? mapLegacyTerritory(card.dimension, card.altitude)
  const cardOperator = card.operator ?? null
  if (choice === 'downvote') {
    const nextOpCooldowns = { ...(samplerState.operatorCooldowns ?? {}) }
    if (cardOperator) nextOpCooldowns[cardOperator] = DOWNVOTE_OP_COOLDOWN
    samplerState = {
      ...samplerState,
      territoryWeights: updateTerritoryWeight(samplerState.territoryWeights, cardTerritory, 'downvote'),
      operatorWeights: updateOperatorWeight(samplerState.operatorWeights, cardOperator, 'downvote'),
      operatorCooldowns: nextOpCooldowns,
    }
  } else if (choice === 'skip' || choice === 'delegate') {
    samplerState = {
      ...samplerState,
      territoryWeights: updateTerritoryWeight(samplerState.territoryWeights, cardTerritory, 'dampen'),
    }
  } else if (diverged || choice === 'depends' || choice === 'note' || cleanNote.length > 0) {
    samplerState = {
      ...samplerState,
      territoryWeights: updateTerritoryWeight(samplerState.territoryWeights, cardTerritory, 'boost'),
      operatorWeights: updateOperatorWeight(samplerState.operatorWeights, cardOperator, 'boost'),
    }
  }

  if (
    (choice === 'A' || choice === 'B') &&
    card.agentLeaning !== 'unknown' &&
    choice === card.agentLeaning &&
    !cleanNote
  ) {
    prdState = { ...prdState, alignedStreak: prevAlignedStreak + 1 }
  } else if (choice === 'delegate' || choice === 'skip' || choice === 'downvote') {
    // Neutral: leave streak unchanged
  } else {
    prdState = { ...prdState, alignedStreak: 0 }
  }

  lastUndo = {
    card,
    sentNote: cleanNote,
    prevAlignedStreak,
    prevSamplerSnapshot,
    answerMs,
    diverged,
  }
  lastReceipt = {
    label: choiceLabel(answeredCard),
    cardId: card.id,
  }

  if (dictatingCardId === cardId) {
    stopDictation()
  }
  delete noteDrafts[cardId]
  dictateError = null
  // User activity resets backoff and requests immediate refill if queue <= 3
  consecutiveEmptyForks = 0
  $.ui.invalidate('ui.render')

  await persistLedger($)
  await appendEvalLog($, {
    kind: 'reaction',
    at: now,
    cardId: card.id,
    territory: card.territory ?? null,
    operator: card.operator ?? null,
    choice,
    agentLeaning: card.agentLeaning,
    diverged,
    answerMs,
    hasNote: cleanNote.length > 0,
  })

  if (isAgentWorking() && !userDismissedPane && pending.length < HEARTBEAT_TARGET_PENDING) {
    requestAutoFill($, 'refill')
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
  if (snapshot.prevSamplerSnapshot) {
    samplerState = {
      ...samplerState,
      territoryWeights: { ...snapshot.prevSamplerSnapshot.territoryWeights },
      operatorWeights: { ...snapshot.prevSamplerSnapshot.operatorWeights },
      operatorCooldowns: { ...snapshot.prevSamplerSnapshot.operatorCooldowns },
    }
  }

  const cardToRestore = snapshot.sentNote
    ? { ...snapshot.card, note: snapshot.sentNote }
    : snapshot.card
  putBackInQueue(cardToRestore, snapshot.card.createdAt ?? 0)
  if (snapshot.sentNote) {
    noteDrafts[snapshot.card.id] = snapshot.sentNote
  }

  lastReceipt = null
  $.ui.invalidate('ui.render')
  await persistLedger($)
}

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
      note: c.pendingNote ?? '',
      whisperRev: ++whisperRevSeq,
      whisperConsumed: true,
    })),
  ]
}

function putBackInQueue(card, at) {
  const { answer, answeredAt, answerMs, note, whisperConsumed, whisperRev, autoArchived, ...clean } = card
  const restored = note ? { ...clean, pendingNote: note } : clean
  const combined = [restored, ...pending.filter((c) => c.id !== restored.id)]
  pending = combined.slice(0, MAX_QUEUE_SIZE)
  archiveCards(combined.slice(MAX_QUEUE_SIZE), at)
  cursor = 0
  viewedId = restored.id
}

async function handleRestore($, cardId) {
  const idx = answered.findIndex(
    (c) => c.id === cardId && (c.answer === 'skip' || c.answer === 'downvote'),
  )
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
  $.ui.invalidate('ui.render')
  await persistLedger($)
  return true
}

/**
 * Pressing Enter or clicking Send on the Queue Note box sends the note directly as
 * a standalone response (`answer: 'note'`) when non-empty.
 * Typing/dictating without pressing Enter still carries the draft along when clicking any stance.
 */
async function handleNoteSubmit($, targetId, value) {
  const clean = typeof value === 'string' ? value.trim() : ''
  if (!targetId) {
    $.ui.invalidate('ui.render')
    return
  }

  // 1. Pending card: submit non-empty note directly as a standalone free-text response
  const pIdx = pending.findIndex((c) => c.id === targetId)
  if (pIdx !== -1) {
    if (!clean) {
      $.ui.invalidate('ui.render')
      return
    }
    await recordAnswer($, targetId, 'note', clean)
    return
  }

  // 2. Answered card (ignore archived skip/downvote cards so a late Enter never mutates them)
  if (clean) {
    let updated = false
    answered = answered.map((c) => {
      if (c.id !== targetId) return c
      if (c.answer === 'skip' || c.answer === 'downvote' || c.autoArchived) return c
      updated = true
      return { ...c, note: clean, whisperRev: ++whisperRevSeq, whisperConsumed: false }
    })
    if (updated) {
      delete noteDrafts[targetId]
      $.ui.invalidate('ui.render')
      await persistLedger($)
      return
    }
  }

  $.ui.invalidate('ui.render')
}

async function handleEditAnswer($, cardId, newChoice, newNote) {
  const gen = sessionGeneration
  const idxPre = answered.findIndex(
    (c) => c.id === cardId && c.answer !== 'skip' && c.answer !== 'downvote',
  )
  if (idxPre === -1) return false

  let now = 0
  try {
    now = await $.clock.now()
  } catch {
    now = Date.now()
  }

  if (gen !== sessionGeneration) return false
  const idx = answered.findIndex(
    (c) => c.id === cardId && c.answer !== 'skip' && c.answer !== 'downvote',
  )
  if (idx === -1) return false

  const prev = answered[idx]
  const nextChoice = typeof newChoice === 'string' && newChoice ? newChoice : prev.answer
  const nextNote = typeof newNote === 'string' ? newNote.trim() : (prev.note ?? '')
  // Refuse blank saves on standalone Note cards so we never create a contentless whisper
  if (nextChoice === 'note' && !nextNote) {
    return false
  }
  const changed = nextChoice !== prev.answer || nextNote !== (prev.note ?? '')

  const updatedCard = {
    ...prev,
    answer: nextChoice,
    note: nextNote,
    editedAt: now,
    whisperRev: changed ? ++whisperRevSeq : (prev.whisperRev ?? 0),
    whisperConsumed: changed ? false : prev.whisperConsumed,
  }

  const wasDivergent = isDivergent(prev)
  const nowDivergent = isDivergent(updatedCard)
  if (nowDivergent !== wasDivergent) {
    stats.cardsDiverged = Math.max(0, stats.cardsDiverged + (nowDivergent ? 1 : -1))
  }

  answered = [...answered.slice(0, idx), updatedCard, ...answered.slice(idx + 1)]
  if (lastUndo?.card?.id === cardId) {
    lastUndo = null
  }
  if (lastReceipt?.cardId === cardId) {
    lastReceipt = { label: choiceLabel(updatedCard), cardId }
  }

  $.ui.invalidate('ui.render')
  await persistLedger($)
  await appendEvalLog($, {
    kind: 'edit',
    at: now,
    cardId: prev.id,
    prevChoice: prev.answer,
    choice: nextChoice,
    agentLeaning: prev.agentLeaning,
    diverged: nowDivergent,
    hasNote: nextNote.length > 0,
  })
  return true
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
              'Which reactions to return (default: notable — divergences, mixed, don\'t know, unclear, or noted).',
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
    await detectDictationSupport($)
    startHeartbeat($)
    return next(e)
  })

  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    await loadLedger($)
    await syncPaneOpenFromHost($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    if (e.status === 'busy') {
      sessionBusy = true
      if (!userDismissedPane && pending.length < HEARTBEAT_TARGET_PENDING) {
        requestAutoFill($, 'session-busy')
      }
    } else if (e.status === 'idle') {
      sessionBusy = false
      if (!isAgentWorking()) {
        refillWanted = false
        cancelNextEligibleTimer()
      }
    } else if (e.status === 'waiting') {
      sessionBusy = false
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      activeSubagentTurns += 1
      return next(e)
    }
    turnIndex += 1
    toolsThisTurn = 0
    turnActive = true
    consecutiveEmptyForks = 0
    // Immediate fill request on turn start so first-turn cards arrive fast
    requestAutoFill($, 'turn-start')
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool === registeredToolName || e.tool === TOOL_NAME_FALLBACK) {
      const pullGen = sessionGeneration
      const formatted = formatLedgerForAgent(answered, {
        scope: e.scope ?? 'notable',
        limit: e.limit ?? 10,
      })
      // Subagent pulls are read-only so they never consume the main agent's pending whispers
      if (e.agentId === undefined && formatted.returnedIds.length > 0) {
        await markWhisperConsumed($, formatted.returnedIds, {
          expectedGen: pullGen,
          expectedRevs: formatted.returnedRevisions,
        })
      }
      return { result: formatted.text }
    }

    // Subagent tool calls don't inflate main counts or steal whispers,
    // but DO track activeToolCalls and feed subagent context so long subagent work stays alive.
    if (e.agentId !== undefined) {
      activeToolCalls += 1
      recordEvent(summarizeToolEvent(e))
      try {
        return await next(e)
      } finally {
        activeToolCalls = Math.max(0, activeToolCalls - 1)
      }
    }

    // Capture per-call step synchronously BEFORE awaiting next(e)
    const step = ++toolStepCount
    toolsThisTurn += 1
    turnActive = true
    activeToolCalls += 1
    recordEvent(summarizeToolEvent(e))

    // Trigger on tool START (every TOOL_FORK_INTERVAL steps) so even a slow tool starts probing immediately
    if (step - lastForkStep >= TOOL_FORK_INTERVAL) {
      requestAutoFill($, 'tool-interval')
    }

    let result
    try {
      result = await next(e)
    } finally {
      activeToolCalls = Math.max(0, activeToolCalls - 1)
    }

    if (step - lastForkStep >= TOOL_FORK_INTERVAL && pending.length < HEARTBEAT_TARGET_PENDING) {
      requestAutoFill($, 'tool-interval')
    }

    // Option D: Deliver consumed-once divergence whisper at next main-agent tool boundary
    if (result && !result.deny) {
      const deliverGen = sessionGeneration
      const whisper = buildWhisper(answered)
      if (whisper) {
        await markWhisperConsumed($, whisper.ids, {
          expectedGen: deliverGen,
          expectedRevs: whisper.revisions,
        })
        return {
          ...result,
          context: [...(result.context ?? []), whisper.text],
        }
      }
    }

    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      activeSubagentTurns = Math.max(0, activeSubagentTurns - 1)
      return next(e)
    }
    turnActive = false
    if (!e.isAborted && typeof e.answer === 'string' && e.answer.trim()) {
      const compactAnswer = e.answer.replace(/\s+/g, ' ').trim()
      recordEvent('Assistant: ' + compactAnswer.slice(0, 72))
      const cleanIntent = sanitizeAssistantSummaryForIntent(e.answer)
      if (cleanIntent) recordIntent('Assistant direction: ' + cleanIntent)
    }
    // Idle means stop: cancel pending automatic refills once all work finishes
    if (!isAgentWorking()) {
      refillWanted = false
      cancelNextEligibleTimer()
      if (e.isAborted) abortActiveAutoFork()
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta) {
      return next(e)
    }

    const submitGen = sessionGeneration
    const whisper = buildWhisper(answered)
    const nextEvent = whisper
      ? {
          ...e,
          context: [...(e.context ?? []), whisper.text],
        }
      : e

    const res = await next(nextEvent)
    // Only commit whisper consumption and clean-room intent AFTER downstream hooks accept the prompt
    if (!res?.drop && submitGen === sessionGeneration) {
      if (whisper) {
        await markWhisperConsumed($, whisper.ids, {
          expectedGen: submitGen,
          expectedRevs: whisper.revisions,
        })
      }
      if (typeof e.text === 'string' && e.text.trim()) {
        currentUserPrompt = e.text.trim()
        const compactPrompt = e.text.replace(/\s+/g, ' ').trim()
        recordEvent('User: ' + compactPrompt.slice(0, 96))
        recordIntent('User: ' + compactPrompt.slice(0, 260))
        consecutiveEmptyForks = 0
        if (isAgentWorking() && !userDismissedPane && pending.length < HEARTBEAT_TARGET_PENDING) {
          requestAutoFill($, 'prompt-submit')
        }
      }
    }
    return res
  })

  on('command.run', { command: 'assumptions' }, async ($, e) => {
    const arg = (e.args || '').trim().toLowerCase()
    if (arg === 'stats') {
      return { text: formatStatsSummary(), isTextDisplayOnly: true }
    }
    if (arg === 'clear') {
      clearGeneration += 1
      abortActiveAutoFork()
      stopDictation()
      stats.cardsExpired += pending.length
      pending = []
      lastUndo = null
      lastReceipt = null
      noteDrafts = {}
      dictateError = null
      editingLogId = null
      editingLogNote = ''
      $.ui.invalidate('ui.render')
      await persistLedger($)
      return { text: 'Cleared pending assumption queue.', isTextDisplayOnly: true }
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
      stopDictation()
      if (e.origin?.kind === 'person') {
        userDismissedPane = true
        abortActiveAutoFork()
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

    // Sync cursor before building header so nav (‹ 1 of 3 ›) sits cleanly on the top bar
    if (activeTab === 'queue' && pending.length > 0) {
      const viewedIdx = viewedId ? pending.findIndex((c) => c.id === viewedId) : -1
      if (viewedIdx !== -1) cursor = viewedIdx
      if (cursor >= pending.length) cursor = pending.length - 1
      if (cursor < 0) cursor = 0
      viewedId = pending[cursor].id
    }

    const navTo = (delta) => () => {
      const target = cursor + delta
      if (target < 0 || target >= pending.length) return
      stopDictation()
      dictateError = null
      cursor = target
      viewedId = pending[target].id
      redraw()
    }

    const headerRight =
      activeTab === 'queue' && pending.length > 1
        ? [
            Box({
              flexDirection: 'row',
              alignItems: 'center',
              columnGap: 'sm',
              children: [
                Button({
                  key: 'nav-prev',
                  label: '‹',
                  plain: true,
                  dimColor: cursor === 0,
                  onPress: navTo(-1),
                }),
                Text({
                  size: 'caption',
                  dimColor: true,
                  children: [`${cursor + 1} of ${pending.length}`],
                }),
                Button({
                  key: 'nav-next',
                  label: '›',
                  plain: true,
                  dimColor: cursor === pending.length - 1,
                  onPress: navTo(1),
                }),
              ],
            }),
          ]
        : forkInFlight && pending.length === 0
          ? [Text({ size: 'caption', dimColor: true, children: ['probing…'] })]
          : []

    // Clean balanced top bar: tabs on left, pagination or status on right
    const headerRow = Box({
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      width: '100%',
      children: [
        Box({
          flexDirection: 'row',
          columnGap: 'md',
          children: [
            Button({
              key: 'tab-queue',
              label: pending.length > 0 ? `Queue (${pending.length})` : 'Queue',
              plain: true,
              dimColor: activeTab !== 'queue',
              onPress: () => {
                activeTab = 'queue'
                editingLogId = null
                editingLogNote = ''
                redraw()
              },
            }),
            Button({
              key: 'tab-log',
              label: answered.length > 0 ? `Log (${answered.length})` : 'Log',
              plain: true,
              dimColor: activeTab !== 'log',
              onPress: () => {
                stopDictation()
                activeTab = 'log'
                logLimit = LOG_PAGE_SIZE
                editingLogId = null
                editingLogNote = ''
                redraw()
              },
            }),
          ],
        }),
        ...headerRight,
      ],
    })

    let body = []

    if (activeTab === 'log') {
      if (answered.length === 0) {
        body = [Text({ size: 'footnote', dimColor: true, children: ['No answered assumptions yet.'] })]
      } else {
        const reversed = [...answered].reverse()
        const visible = reversed.slice(0, logLimit)
        const rows = visible.map((c) => {
          const belief = isBeliefCard(c)
          const stanceText = choiceLabel(c)
          const leanText =
            c.agentLeaning === 'unknown'
              ? null
              : belief
                ? `agent assumed ${c.agentLeaning === 'A' ? 'Agree' : 'Disagree'}`
                : `agent leaned ${c.agentLeaning}`
          const metaLine = [
            c.answer === 'skip' && c.autoArchived ? 'Pushed out' : stanceText,
            leanText,
          ]
            .filter(Boolean)
            .join(' · ')

          const isArchivedRow = c.answer === 'skip' || c.answer === 'downvote'
          const isEditing = editingLogId === c.id
          const titleRow = isArchivedRow
            ? Box({
                flexDirection: 'row',
                justifyContent: 'space-between',
                columnGap: 'sm',
                children: [
                  Text({ size: 'body', dimColor: true, children: [c.title] }),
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
            : Box({
                flexDirection: 'row',
                justifyContent: 'space-between',
                columnGap: 'sm',
                children: [
                  Text({ size: 'body', weight: 'semibold', children: [c.title] }),
                  Button({
                    key: `edit-${c.id}`,
                    label: isEditing ? 'Close' : 'Edit',
                    plain: true,
                    dimColor: !isEditing,
                    onPress: () => {
                      if (isEditing) {
                        editingLogId = null
                        editingLogNote = ''
                      } else {
                        editingLogId = c.id
                        editingLogNote = c.note ?? ''
                      }
                      redraw()
                    },
                  }),
                ],
              })

          const logChildren = [
            titleRow,
            Text({ size: 'footnote', dimColor: true, children: [metaLine] }),
          ]
          if (c.note && !isEditing) {
            logChildren.push(Text({ size: 'footnote', children: [`Note: ${c.note}`] }))
          }

          if (isEditing && !isArchivedRow) {
            const pickEditedStance = (choice) => async () => {
              const saved = await handleEditAnswer($, c.id, choice, editingLogNote)
              if (!saved) return
              editingLogId = null
              editingLogNote = ''
              redraw()
            }
            const stanceLabel = (choice, text) => (c.answer === choice ? `✓ ${text}` : text)
            const delegateText = belief ? "Don't care" : 'You choose'
            const editStanceControls = belief
              ? Box({
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  columnGap: 'sm',
                  rowGap: 'sm',
                  children: [
                    Button({
                      key: `edit-a-${c.id}`,
                      label: stanceLabel('A', 'Agree'),
                      onPress: pickEditedStance('A'),
                    }),
                    Button({
                      key: `edit-b-${c.id}`,
                      label: stanceLabel('B', 'Disagree'),
                      onPress: pickEditedStance('B'),
                    }),
                    Button({
                      key: `edit-depends-${c.id}`,
                      label: stanceLabel('depends', 'Mixed'),
                      onPress: pickEditedStance('depends'),
                    }),
                    Button({
                      key: `edit-idk-${c.id}`,
                      label: stanceLabel('idk', "Don't know"),
                      onPress: pickEditedStance('idk'),
                    }),
                    Button({
                      key: `edit-delegate-${c.id}`,
                      label: stanceLabel('delegate', delegateText),
                      plain: true,
                      dimColor: c.answer !== 'delegate',
                      onPress: pickEditedStance('delegate'),
                    }),
                    Button({
                      key: `edit-unclear-${c.id}`,
                      label: stanceLabel('unclear', 'Unclear'),
                      plain: true,
                      dimColor: c.answer !== 'unclear',
                      onPress: pickEditedStance('unclear'),
                    }),
                  ],
                })
              : Box({
                  flexDirection: 'column',
                  rowGap: 'sm',
                  children: [
                    Text({ size: 'footnote', children: [`A. ${c.poleA}`] }),
                    Text({ size: 'footnote', children: [`B. ${c.poleB}`] }),
                    Box({
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      columnGap: 'sm',
                      rowGap: 'sm',
                      children: [
                        Button({
                          key: `edit-a-${c.id}`,
                          label: stanceLabel('A', 'Option A'),
                          onPress: pickEditedStance('A'),
                        }),
                        Button({
                          key: `edit-b-${c.id}`,
                          label: stanceLabel('B', 'Option B'),
                          onPress: pickEditedStance('B'),
                        }),
                        Button({
                          key: `edit-depends-${c.id}`,
                          label: stanceLabel('depends', 'Depends'),
                          onPress: pickEditedStance('depends'),
                        }),
                        Button({
                          key: `edit-idk-${c.id}`,
                          label: stanceLabel('idk', "Don't know"),
                          onPress: pickEditedStance('idk'),
                        }),
                        Button({
                          key: `edit-delegate-${c.id}`,
                          label: stanceLabel('delegate', delegateText),
                          plain: true,
                          dimColor: c.answer !== 'delegate',
                          onPress: pickEditedStance('delegate'),
                        }),
                        Button({
                          key: `edit-unclear-${c.id}`,
                          label: stanceLabel('unclear', 'Unclear'),
                          plain: true,
                          dimColor: c.answer !== 'unclear',
                          onPress: pickEditedStance('unclear'),
                        }),
                      ],
                    }),
                  ],
                })

            logChildren.push(
              Box({
                flexDirection: 'column',
                rowGap: 'sm',
                width: '100%',
                borderStyle: 'round',
                borderDimColor: true,
                paddingX: 'md',
                paddingY: 'sm',
                children: [
                  editStanceControls,
                  Box({
                    flexDirection: 'column',
                    rowGap: 'xs',
                    width: '100%',
                    children: [
                      Text({ size: 'caption', dimColor: true, children: ['Note'] }),
                      Input({
                        key: `edit-note-${c.id}`,
                        placeholder: 'Add or edit note…',
                        value: editingLogNote,
                        rows: 2,
                        submitLabel: 'Save',
                        onInput: (value) => {
                          editingLogNote = value
                        },
                        onSubmit: async (value) => {
                          const saved = await handleEditAnswer($, c.id, c.answer, value)
                          if (!saved) return
                          editingLogId = null
                          editingLogNote = ''
                          redraw()
                        },
                      }),
                    ],
                  }),
                  Button({
                    key: `edit-cancel-${c.id}`,
                    label: 'Done',
                    plain: true,
                    dimColor: true,
                    onPress: () => {
                      editingLogId = null
                      editingLogNote = ''
                      redraw()
                    },
                  }),
                ],
              }),
            )
          }

          return Box({
            key: `log-${c.id}`,
            flexDirection: 'column',
            rowGap: isEditing ? 'sm' : 0,
            children: logChildren,
          })
        })

        if (reversed.length > logLimit) {
          rows.push(
            Button({
              key: 'log-show-older',
              label: `Show older (${reversed.length - logLimit} more)`,
              plain: true,
              dimColor: true,
              onPress: () => {
                logLimit += LOG_PAGE_SIZE
                redraw()
              },
            }),
          )
        }
        body = rows
      }
    } else if (pending.length === 0) {
      const emptyControls = [
        Button({
          key: 'probe-now',
          label: 'Probe now',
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
            plain: true,
            dimColor: true,
            onPress: async () => {
              await handleUndo($)
            },
          }),
        )
      }
      body = [
        Text({
          size: 'footnote',
          dimColor: true,
          children: [
            forkInFlight
              ? 'Excavating hidden assumptions from the current work…'
              : 'All caught up. Assumptions appear automatically while Claude works.',
          ],
        }),
        Box({ flexDirection: 'row', flexWrap: 'wrap', columnGap: 'md', children: emptyControls }),
      ]
    } else {
      const card = pending[cursor]
      const cardId = card.id
      const belief = isBeliefCard(card)

      // Symmetrical 2x2 primary stance grid for BOTH belief and decision cards
      // (Decision poles render as full wrapping Text above so buttons never ellipsize)
      const answerControls = Box({
        flexDirection: 'column',
        rowGap: 'sm',
        children: [
          Box({
            flexDirection: 'row',
            columnGap: 'sm',
            children: [
              Button({
                key: 'pick-a',
                label: belief ? 'Agree' : 'Option A',
                hotkey: 'a',
                onPress: async () => {
                  await recordAnswer($, cardId, 'A')
                },
              }),
              Button({
                key: 'pick-b',
                label: belief ? 'Disagree' : 'Option B',
                hotkey: 'b',
                onPress: async () => {
                  await recordAnswer($, cardId, 'B')
                },
              }),
            ],
          }),
          Box({
            flexDirection: 'row',
            columnGap: 'sm',
            children: [
              Button({
                key: 'pick-depends',
                label: belief ? 'Mixed' : 'Depends',
                hotkey: 'd',
                onPress: async () => {
                  await recordAnswer($, cardId, 'depends')
                },
              }),
              Button({
                key: 'pick-idk',
                label: "Don't know",
                hotkey: 'k',
                onPress: async () => {
                  await recordAnswer($, cardId, 'idk')
                },
              }),
            ],
          }),
        ],
      })

      const isDictatingHere = dictatingCardId === cardId

      const claimChildren = [Text({ size: 'body', weight: 'semibold', children: [card.title] })]
      if (card.grounding) {
        claimChildren.push(Text({ size: 'footnote', dimColor: true, children: [card.grounding] }))
      }
      if (!belief) {
        claimChildren.push(
          Box({
            flexDirection: 'column',
            rowGap: 'xs',
            paddingTop: 'xs',
            children: [
              Text({ size: 'body', children: [`A. ${card.poleA}`] }),
              Text({ size: 'body', children: [`B. ${card.poleB}`] }),
            ],
          }),
        )
      }

      // Focal card framing claim/poles + grounding + symmetrical 2x2 stance controls (quiet UI)
      const cardContainer = Box({
        flexDirection: 'column',
        rowGap: 'md',
        width: '100%',
        borderStyle: 'round',
        borderDimColor: true,
        paddingX: 'md',
        paddingY: 'md',
        children: [
          Box({
            flexDirection: 'column',
            rowGap: 'xs',
            children: claimChildren,
          }),
          answerControls,
        ],
      })

      // Flush-left Note section: caption + Dictate on header row, label-less 2-row Input underneath
      const noteHeaderChildren = [
        Text({
          size: 'caption',
          dimColor: true,
          children: [isDictatingHere && !dictateStarting ? 'Note · listening…' : 'Note'],
        }),
      ]
      if (dictationAvailable) {
        noteHeaderChildren.push(
          Button({
            key: 'dictate-note',
            label: isDictatingHere
              ? dictateStarting
                ? 'Starting mic…'
                : '● Stop'
              : 'Dictate',
            plain: true,
            dimColor: !isDictatingHere,
            onPress: async () => {
              await startDictation($, cardId)
            },
          }),
        )
      }

      const currentNoteValue = Object.prototype.hasOwnProperty.call(noteDrafts, cardId)
        ? noteDrafts[cardId]
        : (card.pendingNote ?? '')

      const noteBoxChildren = [
        Box({
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          width: '100%',
          children: noteHeaderChildren,
        }),
        Input({
          key: `note-input-${cardId}`,
          placeholder: 'Optional note — Enter to send, or pick a stance',
          value: currentNoteValue,
          rows: 2,
          submitLabel: 'Send',
          onInput: (value) => {
            noteDrafts[cardId] = value
            if (isDictatingHere && value !== lastDictatedValue) {
              dictateBaseText = value.trim()
            }
          },
          onSubmit: async (value) => {
            await handleNoteSubmit($, cardId, value)
          },
        }),
      ]
      if (dictateError) {
        noteBoxChildren.push(Text({ size: 'caption', dimColor: true, children: [dictateError] }))
      }

      const noteBox = Box({
        flexDirection: 'column',
        rowGap: 'xs',
        width: '100%',
        children: noteBoxChildren,
      })

      // Quiet utility row: Don't care / You choose (y) · Unclear (q) · Skip (s) · 👎 (x)
      const utilityRow = Box({
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: 'md',
        children: [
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
            key: 'pick-skip',
            label: 'Skip',
            hotkey: 's',
            plain: true,
            dimColor: true,
            onPress: async () => {
              await recordAnswer($, cardId, 'skip')
            },
          }),
          Button({
            key: 'pick-downvote',
            label: '👎',
            hotkey: 'x',
            plain: true,
            dimColor: true,
            onPress: async () => {
              await recordAnswer($, cardId, 'downvote')
            },
          }),
        ],
      })

      body = [cardContainer, noteBox, utilityRow]
    }

    // Concise receipt + Undo beside it (previous claim & agent leaning stay calmly in the Log)
    if (lastReceipt && activeTab === 'queue') {
      const receiptChildren = [
        Text({ size: 'caption', dimColor: true, children: [`Answered "${lastReceipt.label}"`] }),
      ]
      if (lastUndo && pending.length > 0) {
        receiptChildren.push(
          Button({
            key: 'undo-last',
            label: 'Undo',
            plain: true,
            dimColor: true,
            onPress: async () => {
              await handleUndo($)
            },
          }),
        )
      }
      body.push(
        Box({
          flexDirection: 'row',
          columnGap: 'md',
          children: receiptChildren,
        }),
      )
    }

    return Box({
      flexDirection: 'column',
      rowGap: 'md',
      children: [headerRow, ...body],
    })
  })
}
