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
| **Agree** / **Disagree** | `a` / `b` | Confirm or reject the claim (or pick pole A / B on decision cards) | Only if you disagree with what Claude assumed |
| **Mixed** / **Depends** | `d` | True in some situations, nuanced | Yes (once) |
| **Don't know** | `k` | Undecided or unsure—don't silently assume | Yes (once) |
| **Unclear** | — | Wording needs clarification | Yes (once) |
| **Note** *(always open)* | — | Multi-line note box right on the card; anything typed or dictated here is sent automatically with whichever answer you click | Yes (once) |
| **Dictate** *(macOS)* | — | Streams live on-device voice transcription (`SFSpeechRecognizer`) straight into the Note box; click again or press an answer to stop | Yes (via Note) |
| **Skip** | — | Moves the card to **Log** (can be **Restore**d later) | No |
| **Undo** | — | Reverts the last answer and puts the card back on screen | — |
| **Log → Edit** | — | Change your stance or note on any answered card | Yes (re-arms whisper if changed) |
| **You choose** *(decision cards)* | — | Delegate a branch choice back to Claude | No |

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

- **Prompt-cache-friendly excavation (`$.model.fork` + first-turn fallback):** Periodically forks the active session model (reusing the main prompt cache) every 2 tool starts, on a 4s heartbeat during active turns / long tool calls / subagents, and on answer refills—falling back to `$.model.complete` on turn 1 before a fork snapshot exists.
- **Belief-first, one level deeper:** ~75–80% of cards are **Belief cards**—declarative, user-judgeable assumptions beneath surface code choices (runtime bets, user mental models, durability horizon)—with occasional **Decision cards** (`A` vs `B`) for irreducible branch points.
- **8-dimension, 40-lens ontology + 3-altitude rotation:** Rotates across `mechanism`, `behavior`, and `frame` altitudes and 8 assumption dimensions with counterfactual (`ifOther`) deduplication so cards stay diverse and non-repetitive.
- **Anti-agree-spamming (PRD polarity balancing):** Every belief card has both a positive `claim` and positive rival `counterClaim` (no clumsy `"NOT"` negations). Pseudo-random balancing ensures aligning with Claude alternates between **Agree** and **Disagree** (never 3× in a row), keeping `agent assumed` tucked in the **Log**.
- **Passive affordance (`check_assumptions`):** Notable reactions emit a single consumed-once whisper at the next tool call or prompt, pointing Claude to the optional `check_assumptions` tool if it wants full details.

---

## Development & Tests

```bash
claude plugin validate .
claude plugin test
```
