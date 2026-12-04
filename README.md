# Assumption Pulse

A Claude Code Mod for **Claude Desktop (Code tab)**, **Claude Code CLI**, and **VS Code** that keeps you in sync while Claude works—surfacing the **hidden assumptions** underneath what the agent is doing as quick side-pane cards, without blocking or micromanaging the run.

![Assumption Pulse side pane docked beside an active Claude Code session](assets/screen-workspace.png)

- **Zero friction:** Answering is optional. Claude never pauses waiting for you.
- **Passive feedback:** Silent agreements stay out of Claude's way. Only divergences, `Mixed`, `Don't know`, `Unclear`, notes, or edits send a brief one-time whisper to Claude at the next tool boundary.
- **Active while working, silent when idle:** Cards stream in continuously during active turns (including first turns, long builds, and subagent runs) and stop immediately once Claude finishes—or if you close the pane.

---

## Quick Start

> **Requires:** Claude Code / Claude Desktop with Mods support (tested on `v2.1.334`).

### Option 1: One-line install (recommended)

Run in your terminal (installs for Claude Desktop Code tab, CLI, and VS Code):

```bash
claude plugin install assumption-pulse --marketplace limiteinductive/assumption-pulse
```

If you already have a Claude Desktop or CLI session open, run `/reload-plugins` to load it immediately.

### Option 2: Install from inside a Claude session

```text
/plugin marketplace add limiteinductive/assumption-pulse
/plugin install assumption-pulse@assumption-pulse
/reload-plugins
```

### Option 3: Try locally without installing

```bash
git clone https://github.com/limiteinductive/assumption-pulse.git
claude --plugin-dir ./assumption-pulse
```

---

## Your First 60 Seconds

1. **Give Claude a normal task.** As soon as Claude starts working, the **Assumptions** side pane opens with short, falsifiable claims about what the current approach is assuming (or open it manually anytime with `/assumptions`).
2. **React with one click or key.** Pick **Agree**, **Disagree**, **Mixed**, or **Don't know**—or add a **Note** for nuance.
3. **Stay in flow.**
   - Changed your mind? Click **Undo** right beside the confirmation, or switch to the **Log** tab and hit **Edit** on any past card.
   - Don't care about a card? Hit **Skip** (it moves to **Log**, where you can **Restore** it later).
   - Want quiet? Close the pane—it won't reopen automatically until you run `/assumptions`.

---

## Controls & What Each Answer Does

| Control | Key | Meaning | Tells Claude? |
| --- | --- | --- | --- |
| **Agree** / **Disagree** *(or **Option A** / **Option B**)* | `a` / `b` | Confirm or reject the premise, or pick between full wrapping `A.` / `B.` options on decision cards | If you diverge from Claude's bet, or on open-ended taste/direction cards |
| **Mixed** / **Depends** | `d` | True in some situations, nuanced | Yes (once) |
| **Don't know** | `k` | Undecided or unsure—don't silently assume | Yes (once) |
| **Don't care** / **You choose** | `y` | Silently delegate this call back to Claude (`Don't care` on belief cards, `You choose` on decision cards) | No |
| **Unclear** | `q` | Wording needs clarification | Yes (once) |
| **Skip** | `s` | Moves the card to **Log** (can be **Restore**d later) | No |
| **👎** *(Downvote)* | `x` | Dislike the question itself—silently archives to **Log** (restorable), dampens that territory/angle, and steers future probes away from it | No |
| **Note** *(always open)* | `Enter` / **Send** | Multi-line note box right on the card. Press `Enter` or click **Send** to submit the note as its own response—or type/dictate and click any stance to attach the note to it | Yes (once) |
| **Dictate** *(macOS)* | — | Streams live on-device voice transcription (`SFSpeechRecognizer`) straight into the Note box; click again, press **Send**, or pick a stance to stop | Yes (via Note) |
| **Undo** | — | Reverts the last answer (restoring any sent note) and puts the card back on screen | — |
| **Log → Edit** | — | Change your stance or note on any answered card | Yes (re-arms whisper if changed) |

*Note on macOS Dictation: The first click on **Dictate** compiles the bundled native Swift helper once (~2s) and requests macOS Microphone & Speech Recognition permission. Everything runs on-device with zero external installs or API keys.*

### Reviewing & Editing Past Answers

Switch to the **Log** tab anytime to inspect what Claude assumed, **Edit** a previous stance or note (re-arming the whisper to Claude if changed), or **Restore** a skipped card back to the queue:

<p align="center">
  <img src="assets/screen-log-edit.png" alt="Assumption Pulse Log tab with inline editing and Restore" width="420" />
</p>

---

## Slash Commands

| Command | What it does |
| --- | --- |
| `/assumptions` | Open (or reopen) the side pane—works even mid-turn |
| `/assumptions probe` | Generate fresh assumption cards immediately |
| `/assumptions stats` | Show session stats (forks run, prompt-cache reuse, divergence rate, avg answer time) |
| `/assumptions clear` | Clear the pending queue |

---

## Updating & Uninstalling

```bash
# Update to the latest version (then run /reload-plugins or restart)
claude plugin update assumption-pulse@assumption-pulse

# Uninstall
claude plugin uninstall assumption-pulse@assumption-pulse
```

---

## Optional Configuration

Enable the offline per-session JSONL evaluation log (`~/.claude/assumption-pulse-eval-<session>.jsonl`) via `/config` or:

```bash
claude plugin configure assumption-pulse@assumption-pulse
```

---

## How It Works

- **Dual-channel excavation (Detached Clean-Room + Prompt-Cache Fork):** Pure taste, quality-bar, framing, human/time, and alternative-angle probes run through a detached clean-room `$.model.complete` channel fed only the user's high-level intent arc and live reaction signals (zero raw file diffs). Concrete real-world constraint checks (`reality-spec`) run as dedicated 1-slot `$.model.fork` probes on a strict cooldown so implementation trivia never takes over the stream.
- **Orthogonal Spark Engine (6 territories × 12 operators):** Weighted, recency-guarded rotation across 6 domain-general territories (*Taste & Experience*, *Quality Bar*, *Framing & Scope*, *People & Time*, *Alternative Angle*, *Real-World Constraints*) and 12 cognitive operators (*Good vs. passable*, *Anti-goal*, *Subtraction*, *Inversion*, *Tone & density*, *Pre-mortem*, *Rival approach*, *Taste trade-off*, *Collaboration style*, *Core unit*, *Second-order effect*, *Constraint test*), plus periodic dialectic follow-ups on your recent divergences, `Mixed` stances, and notes.
- **Closed-loop adaptation:** Downvoting (`👎` / `x`) silently dampens that territory and operator, puts the operator on cooldown, and passes the last 3 downvoted examples (with any optional note) so future probes avoid that angle. Skipping/delegating gently dampens a territory; divergences, `Mixed` answers, and notes boost it.
- **Anti-agree-spamming (PRD polarity balancing):** Every belief card has both a positive `claim` and positive rival `counterClaim` (no clumsy `"NOT"` negations). Pseudo-random balancing ensures aligning with Claude alternates between **Agree** and **Disagree** (never 3× in a row), keeping the card UI quiet and tucking `agent assumed` into the **Log**.
- **Passive affordance (`check_assumptions`):** Notable reactions (divergences, open-ended choices, `Mixed`, `Don't know`, `Unclear`, standalone notes, or edits) emit a single revision-bound consumed-once whisper at the next tool call or prompt, pointing Claude to the optional `check_assumptions` tool. Subagent pulls never consume the main agent's pending whispers.

---

## Development & Tests

```bash
claude plugin validate .
claude plugin test
```
