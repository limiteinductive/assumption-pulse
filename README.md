# Assumption Pulse

A Claude Code Mod for **Claude Desktop (Code tab)**, **Claude Code CLI**, and **VS Code** that keeps you actively synced while an agent works—without heavy steering.

## What it does

- **Background assumption probing (`$.model.fork`)**: Periodically forks the *same* session model (reusing the prompt cache) on `turn.complete` and every 4 tool calls (with a cooldown, max 1 in flight, and zero-card default) to extract 0–2 concrete, high-signal **two-pole (`A` vs `B`)** assumptions.
- **8-dimension, 40-lens ontology**: Covers Framing, Evidence, Solution space, Time/Horizon (hack vs. pragmatic shortcut vs. long-term commitment), People/Authority, Values/Taste, Agent Process, and Legibility, using an 8-bag dimension sampler + counterfactual (`ifOther`) deduplication.
- **Anti-agree-spamming via PRD slot balancing**: Randomizes which slot (`A` vs `B`) holds the agent's leaning with a video-game pseudo-random distribution (never camping in the same slot 3 times in a row), and escalates lens tension if you align several times in a row.
- **Calm, low-guilt side pane**: Capped at 4 pending cards. Cards never expire on a timer: when the queue is full, the oldest card is pushed to the Log (restorable). Prev/next navigation, Skip, 300ms anti-double-tap lock, 1-step Undo (`u`), optional quick note (`n`), and a quiet `agent leaning:` reveal after each answer.
- **Passive affordance (Option D)**: Silent agreements stay quietly in the ledger. Only divergences, `Depends`, `?`, or noted cards emit a single consumed-once whisper at the next tool boundary (or `prompt.submit`), pointing Claude to the optional `check_assumptions` pull tool.
- **Opt-in offline eval log**: Enable `evalLog` in `/config` to write per-session fork probes and reactions to `~/.claude/assumption-pulse-eval-<session>.jsonl` for evaluating card quality, skip/expiry rate, and divergence rate.

## Usage

### Try it in the CLI
```bash
claude --plugin-dir ./assumption-pulse
```

### Install (Claude Desktop Code tab or CLI)
```
/plugin install assumption-pulse --marketplace limiteinductive/assumption-pulse
```
Run `/reload-plugins` if a session is already open.

### Commands
- `/assumptions` — Open the side pane (works even mid-turn)
- `/assumptions probe` — Trigger an assumption probe immediately
- `/assumptions stats` — Print session telemetry (forks, cache tokens, divergence rate, avg answer time)
- `/assumptions clear` — Clear the pending queue
- `/assumptions clear archive` — Empty the Log archive (skipped and pushed-out cards are otherwise kept until restored)

### Pane hotkeys (when pane is focused)
- `a` / `b` — Pick pole A or B (or click the option itself)
- `y` — You choose (delegate to the agent; recorded silently, no whisper)
- `d` — Depends / mixed feelings
- `q` — Unclear (don't understand / needs clarification)
- `s` — Skip (doesn't care; goes to the Log, restorable)
- `<` / `>` — Previous / next card in the queue
- `n` — Attach an optional 1-line note
- `u` — Undo last answer
- `1` / `2` — Switch between Queue and Log tabs (skipped and pushed-out cards have a **Restore** button in the Log)
- `p` — Probe now (when queue is empty)

## Development & Tests

Tested on Claude Code v2.1.334.

```bash
claude plugin validate ./assumption-pulse
cd ./assumption-pulse && claude plugin test
```
