# Assumption Pulse

A Claude Code Mod for **Claude Desktop (Code tab)**, **Claude Code CLI**, and **VS Code** that keeps you actively synced while an agent works—excavating the **non-obvious hidden assumptions** underneath what the agent is doing, without heavy steering.

## What it does

- **Continuous assumption excavation (`$.model.fork` + first-turn fallback)**: Keeps cards flowing continuously while Claude is actively working—on turn start (falling back to `$.model.complete` before the first fork snapshot exists), every 2 tool calls, every 4s heartbeat (including during 5+ minute builds, silent thinking, and subagent runs), and refilling immediately as you answer—with zero background burn once Claude goes idle or if you dismiss the pane.
- **Belief-first, one level deeper**: ~75–80% of cards are **Belief cards**—declarative, falsifiable assumptions excavated one level below surface micro-decisions (e.g. hidden runtime bets, unspoken user mental models, durability horizon premises)—with occasional **Decision cards** (`A` vs `B`) only for irreducible branch points.
- **8-dimension, 40-lens ontology + 3-altitude rotation**: Sweeps across `mechanism` (runtime/API/codebase bets), `behavior` (user/workflow bets), and `frame` (goal/bottleneck/hack-vs-shortcut-vs-long-term bets) using an 8-bag dimension sampler + counterfactual (`ifOther`) deduplication.
- **Anti-agree-spamming via PRD polarity balancing**: Every belief card carries both a positive `claim` and a positive rival `counterClaim` (never clumsy `"NOT"` negations). Video-game pseudo-random distribution (PRD) alternates whether aligning with the agent means clicking **Agree** or **Disagree** (never 3× in a row), keeping `agent assumed` tucked calmly in the Log.
- **Clean, low-guilt side pane**: Up to 5 pending cards (auto-refills target 4 without evicting the card you're reading or annotating). Four equal-weight belief answers (**Agree**, **Disagree**, **Mixed**, **Don't know**), non-destructive multi-line **Note** (auto-focused), **Unclear**, **Skip**, 300ms anti-double-tap lock, 1-step **Undo**, and inline **Edit** (or **Restore**) on past cards in the paginated **Log**.
- **Passive affordance (Option D)**: Silent agreements and `You choose` stay quietly in the ledger. Only divergences, `Mixed`/`Depends`, `Don't know`, `Unclear`, noted cards, or edited answers emit a single consumed-once whisper at the next tool boundary (or `prompt.submit`), pointing Claude to the optional `check_assumptions` pull tool.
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

### Pane controls & hotkeys (when pane is focused)
- `a` / `b` — **Agree** / **Disagree** (on belief cards) or pick pole **A** / **B** (on decision cards)
- `d` — **Mixed** (belief) / **Depends** (decision)
- `k` — **Don't know** (haven't decided or unsure — tells Claude not to assume silently)
- **Unclear** — wording needs clarification
- **Note** — opens a full-width multi-line note box (auto-focused); saves onto the pending card and carries through whichever stance you pick next
- **Skip** — moves to Log archive (**Restore** brings it back to the front of the queue)
- **Undo** — reverts the last answer right beside the confirmation receipt
- **Log → Edit** — change your stance or note on any previously answered card (re-arms the passive whisper to Claude if changed)

## Development & Tests

Tested on Claude Code v2.1.334.

```bash
claude plugin validate ./assumption-pulse
cd ./assumption-pulse && claude plugin test
```
