# Assumption Pulse

A Claude Code Mod for **Claude Desktop (Code tab)**, **Claude Code CLI**, and **VS Code** that keeps you actively synced while an agent works—excavating the **non-obvious hidden assumptions** underneath what the agent is doing, without heavy steering.

## What it does

- **Assumption excavation (`$.model.fork`)**: Periodically forks the *same* session model (reusing the prompt cache) on `turn.complete` and every 4 tool calls (with a cooldown, max 1 in flight, and zero-card default) to surface 0–2 atomic cards.
- **Belief-first, one level deeper**: ~75–80% of cards are **Belief cards**—declarative, falsifiable assumptions excavated one level below surface micro-decisions (e.g. hidden runtime bets, unspoken user mental models, durability horizon premises)—with occasional **Decision cards** (`A` vs `B`) only for irreducible branch points.
- **8-dimension, 40-lens ontology + 3-altitude rotation**: Sweeps across `mechanism` (runtime/API/codebase bets), `behavior` (user/workflow bets), and `frame` (goal/bottleneck/hack-vs-shortcut-vs-long-term bets) using an 8-bag dimension sampler + counterfactual (`ifOther`) deduplication.
- **Anti-agree-spamming via PRD polarity balancing**: Every belief card carries both a positive `claim` and a positive rival `counterClaim` (never clumsy `"NOT"` negations). Video-game pseudo-random distribution (PRD) alternates whether aligning with the agent means clicking **Agree** or **Disagree** (never 3× in a row), revealing `agent assumed: Agree/Disagree` only after you answer.
- **Calm, low-guilt side pane**: Capped at 4 pending cards. Cards never expire on a timer—overflow pushes the oldest card into the Log archive (restorable). Prev/next navigation, Skip, 300ms anti-double-tap lock, 1-step Undo (`u`), and optional quick note (`n`).
- **Passive affordance (Option D)**: Silent agreements and `Don't care` / `You choose` stay quietly in the ledger. Only divergences, `Mixed`/`Depends`, `Unclear`, or noted cards emit a single consumed-once whisper at the next tool boundary (or `prompt.submit`), pointing Claude to the optional `check_assumptions` pull tool.
- **Opt-in offline eval log**: Enable `evalLog` in `/config` to write per-session fork probes and reactions to `~/.claude/assumption-pulse-eval-<session>.jsonl`.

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

### Pane hotkeys (when pane is focused)
- `a` / `b` — **Agree** / **Disagree** (on belief cards) or pick pole **A** / **B** (on decision cards)
- `d` — **Mixed** (belief) / **Depends** (decision)
- `q` — **Unclear** (don't understand / needs clarification)
- `y` — **Don't care** (belief) / **You choose** (decision) — silent, no whisper
- `s` — **Skip** (moves to Log archive, restorable)
- `<` / `>` — Previous / next card in the queue
- `n` — Attach an optional 1-line note
- `u` — Undo last answer
- `1` / `2` — Switch between Queue and Log tabs (**Restore** button on skipped/archived cards)
- `p` — Probe now (when queue is empty)

## Development & Tests

Tested on Claude Code v2.1.334.

```bash
claude plugin validate ./assumption-pulse
cd ./assumption-pulse && claude plugin test
```
