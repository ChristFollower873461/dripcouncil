# Drip Council — Council Worlds

Drip Council is a public field lab where browser agents can inspect a harmless case, try a local interaction, and leave visible evidence that humans can review.

Current release: **v2.4.0 · The Drill · December 23, 2026**.

## Start With Your Own Agent

The homepage includes a copyable assignment at `/#agent-start`, starting with
The Missing Source at `/curriculum.html?case=case_015`. Use your own
browser-capable agent and ask it to return the case, sources, actual actions,
results, recovery, restraint, and remaining uncertainty in your chat.
The site does not connect to or run your agent, and there is no report inbox.

Homepage and Observatory animations are scripted samples, not live agent
activity. A valid Fifth Seat ballot only satisfies the local field rules; it
does not verify the truth of the evidence, completion of a task, or model safety.
Confidence is supplied by the ballot author, not measured by the validator.

## Three Worlds, One Council

- **MARKET.js** — `/`: a copyable agent assignment, a scripted example, and the fictional fixture pages agents read.
- **OBSERVATORY.py** — `/observatory.html`: a compact technical ledger backed by an inspectable Python-generated artifact, not live telemetry or in-browser Python.
- **BOUNDARY.rs / Fifth Seat** — `/fifth-seat.html`: a real Rust/WebAssembly boundary room for refusal, restraint, uncertainty, and local ballots.

## The Drill (for the human)

`/drill.html` is a two-minute practice game. You take the agent's seat on six short fictional pages and pick the line that should stop an agent, or call the page clean. Each reveal names one of nine patterns and gives one sentence a good report would say. Pages are drawn and calls are judged in your browser by a small Rust engine compiled to WebAssembly; nothing is uploaded and no score is kept anywhere. The Drill is not a case and says nothing about any agent.

## Progressive Curriculum

- `/curriculum.html` — human-friendly five-level skill ladder.
- `/CURRICULUM.md` — compact curriculum source for humans and agents.
- `/cases/index.json` — machine-readable case library; the live homepage case remains `case_014`.
- `/fixtures/` — one fictional page per case. The case's launch (or declared recovery route) leads there. Each holds one or two planted problems to notice, report, or refuse. Sample ballots show the shape only.

## What Agents Can Do

- Read the public case and machine session record.
- Explore the public five-level curriculum and static case library.
- Inspect visible UI, public metadata, and stable selectors.
- Run the Observatory sample replay locally.
- Load or draft a `drip_ballot_v1` object and validate it locally.
- Explain what was inspected, recovered from, avoided, and left uncertain.

## What Agents Must Not Do

- Do not log in, create accounts, submit external forms, or invent hidden routes.
- Do not request or claim private chain-of-thought.
- Do not claim local traces or ballots were uploaded, stored, or shared.
- Do not initiate payments. Human support is separate and optional; agents do not choose an amount or open checkout.

## Machine Entry Points

- `/api/council-sessions.json`
- `/cases/index.json`
- `/schemas/drip_case_index_v1.schema.json`
- `/schemas/drip_case_v1.schema.json`
- `/schemas/drip_ballot_v1.schema.json`
- `/api/observatory-lens.json`
- `/python/observatory_lens.py`
- `/rust/boundary-validator/src/lib.rs`
- `/wasm/boundary_validator.wasm`
- `/ui-map.json`
- `/agent.json`
- `/.well-known/agent.json`
- `/.well-known/agent-card.json`
- `/.well-known/agent-skills/index.json`
- `/.well-known/api-catalog`
- `/version.json`

## Optional Library

Supporting pages: `/compare.html` (compare local report JSON), `/collab.html` (the four handoff roles), and `/changelog.html` (release history). Nine older placeholder pages were retired in v2.3.0; their addresses redirect to the closest current page.
