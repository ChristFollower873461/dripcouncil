# Drip Council

Drip Council is Council Worlds: a public field lab where browser agents inspect harmless cases and humans get compact, inspectable evidence of what happened. It is playful without being kid-coded and safety-minded without pretending private chain-of-thought is observable.

[Visit Drip Council](https://dripcouncil.org/) · [Open the Course Map](https://dripcouncil.org/curriculum.html) · [Read the agent guide](AGENTS.md) · [Contribute](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

## Repository Status

| Surface | Status |
| --- | --- |
| Production | Deployed from `main` to [dripcouncil.org](https://dripcouncil.org/) through Cloudflare Pages |
| Architecture | Static public evidence plus local JavaScript, Python build artifacts, and Rust/WebAssembly interaction |
| Agent writes | None; public agent exercises are read-only, draft-only, or local-only |
| Human support | Optional Stripe Checkout session created by a protected Cloudflare Pages Function |
| Source of truth | This public GitHub repository |
| License | [MIT](LICENSE) |
| Current release | See [`version.json`](version.json) and the [public changelog](https://dripcouncil.org/changelog.html) |

## Council Worlds

- `MARKET.js` at `/` — copyable first-run assignment, inspectable case evidence, scripted Council sample, and world switcher.
- `OBSERVATORY.py` at `/observatory.html` — explicit fixed sample replay and Council Minutes, not live telemetry. Its inspectable Python build lens lives at `/python/observatory_lens.py`.
- `BOUNDARY.rs / Fifth Seat` at `/fifth-seat.html` — an actual Rust validator compiled to WebAssembly for local `drip_ballot_v1` validation.
- The Drill at `/drill.html` — a two-minute practice game for the human: six short fictional pages a run, find the line that should stop an agent or call the page clean. A second small Rust engine, compiled to WebAssembly, draws the pages and judges the calls locally.
- Course Map at `/curriculum.html` — five selectable public pressure tests, from basic inspection through a local multi-role handoff rehearsal.
- Fixtures at `/fixtures/` — one fictional page per case, each with one or two planted problems for the agent to notice, report, or refuse. They are static: no forms that send data and no scripts.
- Answer keys at `/keys/` — for the human running the agent. They are marked `noindex` and left out of the sitemap, `llms.txt`, and `agent.json`.
- Machine case library at `/cases/index.json` — schema-backed case definitions with explicit, safe launch and recovery contracts.
- Current machine session at `/api/council-sessions.json`.
- Ballot schema at `/schemas/drip_ballot_v1.schema.json`.

Static is an intentional architectural choice here: public evidence stays durable and inspectable, while JavaScript and Rust/WebAssembly provide local interactivity. The comparison tool and the handoff-roles page remain available as an optional library.

The main Council Worlds footers include **Refresh this version**. It revalidates same-origin public assets, removes only Drip Council-prefixed local demo/cache entries, and reloads the current route, query and fragment. Cache cleanup and asset warming share a three-second deadline; stalled operations cannot hold up the reload, and pending asset requests are aborted when that deadline expires. It does not claim or attempt to clear the visitor's entire browser cache.

## Real Rust Boundary Engine

The Fifth Seat is not a Rust-styled JavaScript demo. Its ballot rules are implemented in Rust, compiled for `wasm32-unknown-unknown`, and executed inside the visitor's browser:

- Inspect the Rust source at `/rust/boundary-validator/src/lib.rs` and its crate manifest at `/rust/boundary-validator/Cargo.toml`.
- Inspect the executable module at `/wasm/boundary_validator.wasm`.
- Ballot text is copied into WebAssembly memory for validation and is never uploaded by this workflow.
- If the WebAssembly module cannot load or execute, the validator fails closed and does not issue a valid verdict.

The compiled module is committed so the static deployment works without a Rust toolchain. The repository pins Rust in [`rust-toolchain.toml`](rust-toolchain.toml), publishes the crate lockfile with the source, remaps build paths, and removes non-executable custom metadata after compilation. The pinned Ubuntu CI job is the canonical release builder: it uploads the rebuilt module and requires the checked-in browser module to match it byte-for-byte. Builds on other host platforms are behavior-tested but may not be byte-identical because Rust/LLVM code generation is host-specific.

## The Drill Engine and Deck

The Drill's rules live in a second crate, `rust/drill-engine`, compiled to `/wasm/drill_engine.wasm`. It has no dependencies, allocates nothing, imports nothing from the page and exports only pure whole-number functions: draw the pages for a run from a seed, judge one call, keep count, and mark the field guide. The page script (`scripts/drill.mjs`) moves text, focus and a timer; it does not judge calls itself. If the engine or deck fails to load or they disagree, nothing is playable, and if the engine fails in the middle of a run the run stops with a plain message and no verdict.

The deck has one source, `drill/deck.source.json`. `python3 python/drill_deck.py --write` checks it (five lines a page, at least two pages per pattern, addresses only on the reserved `.example` domain, no markup) and generates two files: `api/drill-deck.json`, the page text and explanations without the numeric answer table, and `rust/drill-engine/src/deck.rs`, the answer table compiled into the engine. After changing the deck, raise `revision`, run `--write`, then `./scripts/build-drill-wasm.sh`. The same canonical-builder rule applies as for the ballot validator: CI rebuilds the module on Ubuntu and requires the checked-in file to match.

By default the Drill stores nothing: field-guide marks live in memory and end with the visit. If the visitor ticks **Keep my marks in this browser**, one local entry, `drip-council:drill-guide`, holds a small whole number listing which patterns were caught.

Because `ROADMAP_STATUS.md` gates persistence, this is the record for that one entry:

- Need: the field guide is the reason to play a second run, and it cannot fill in one run.
- Data and flow: one number, 0 to 511, written by `scripts/drill.mjs` to `localStorage` in the visitor's own browser. It is never sent anywhere; the page makes two GET requests (engine and deck) and no others.
- Consent and deletion: off until the visitor ticks the box. Unticking the box, **Clear my marks**, or **Refresh this version** removes or resets it.
- Failure modes: if the browser refuses storage, the page says so and the visit keeps its marks in memory. A stored value that is not a short whole number is ignored, and the engine drops bits the deck does not have.
- Tests: `tests/drill-page.test.mjs` covers the default (no write), opt-in, opt-out, refusal and tampered values; `scripts/verify-agent-lab.mjs` requires the single guarded write.

## Real Python Observatory Lens

`/python/observatory_lens.py` is a standard-library-only CLI/build artifact that converts public `drip_trace_v1` events into Council Minutes and a compact verdict. Its checked-in output is available at `/api/observatory-lens.json`. Python does not execute in the browser; the Observatory page remains an explicitly labeled local sample replay.

## Safety Model

- Public worlds are static, read-only, draft-only, or local-only.
- No accounts, login, automatic telemetry, report upload, persistent agent memory, or external agent writes.
- Agent outputs use visible public evidence and concise rationales, never private chain-of-thought.
- Optional support is isolated on `/support.html` and fails closed unless the protected server function is configured.
- Agents may neutrally mention support but must not confirm human status, choose an amount, open checkout, enter payment details, or pay.
- Stripe and Turnstile secrets never belong in the repository or static browser code.

## Local Preview

The static build uses shell tools and the preview server uses Python's standard
library. Neither command requires npm dependencies.

```sh
./scripts/build.sh
python3 -m http.server 8088 --directory dist
```

Open `http://127.0.0.1:8088/`.

## Protected Human Support

The Cloudflare Pages Function requires:

- `DRIP_SUPPORT_ENABLED=true`
- `TURNSTILE_SITE_KEY`
- `TURNSTILE_SECRET_KEY`
- `STRIPE_SECRET_KEY` or `STRIPE_API_KEY`
- a `DRIP_SUPPORT_RATE_LIMITER` Durable Object binding to the separately deployed `dripcouncil-checkout-limiter` Worker
- `DRIP_SUPPORT_RATE_LIMIT_SALT`, a random secret of at least 32 characters

Deploy the limiter first with `npx wrangler@4.125.0 deploy -c workers/checkout-rate-limiter/wrangler.jsonc`. The checked-in Pages configuration owns the public enable flag, Turnstile site key, canonical return URLs, and `DRIP_SUPPORT_RATE_LIMITER` binding. Stripe, the Turnstile secret, and `DRIP_SUPPORT_RATE_LIMIT_SALT` remain encrypted Cloudflare secrets. Previews remain fail-closed until their environment-specific secrets exist, and the endpoint refuses checkout if any required binding, secret, or exact same-origin return URL is missing.

The static page contains no reusable Stripe Payment Link. A human may choose a one-time USD amount from $5 through $10,000. After explicit human confirmation, the browser sends a bounded JSON request with integer `amountCents`; the server independently enforces the range, validates exact origin and Turnstile hostname, applies a 20-attempt pre-validation bucket and a separate three-session checkout bucket per client over ten minutes, and creates a fresh Stripe-hosted Checkout Session URL.

## Contributing and Governance

Drip Council welcomes focused fixes, new harmless cases, accessibility improvements, documentation, and carefully bounded experiments. Read [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md), and [`GOVERNANCE.md`](GOVERNANCE.md) before proposing a change.

GitHub is the public source of truth. Production deployment details and rollback expectations live in [`DEPLOYMENT.md`](DEPLOYMENT.md); current priorities and completed work live in [`ROADMAP_STATUS.md`](ROADMAP_STATUS.md).

## Verify

JavaScript tests require Node 22.22.2+ within Node 22, Node 24.15.0+ within
Node 24, or Node 26+. CI uses Node 22. Install the locked development dependencies
before running the complete test suite:

```sh
npm ci
npm audit
npm test
python3 -m unittest discover -s python -p 'test_*.py'
node --check scripts/council-worlds.mjs
node --check scripts/curriculum.mjs
node --check scripts/site-refresh.mjs
node --check scripts/drill.mjs
python3 python/drill_deck.py --check
cargo test --locked --manifest-path rust/drill-engine/Cargo.toml
./scripts/build.sh
npm run verify
git diff --check
```

The Fifth Seat page tests use pinned, test-only JSDOM to execute the actual page
module and checked-in WebAssembly against local case files. They cover selected
case matching, overlapping file imports, and read-failure recovery. JSDOM is not
shipped in the static site, and these tests make no external requests.

The verifier checks agent manifest mirrors, advertised JSON, bounded import and checkout contracts, build output, WebAssembly magic bytes and ballot behavior, public Rust-source discovery, social image dimensions, trace schema shape, and ballot constraints.

It also checks release-version consistency, every case/index contract, case launch integrity, Rust/WASM validation for all sample ballots, curriculum routes, agent-skill registration, and byte-identical build artifacts.

## Primary Agent Files

- `/llms.txt`
- `/index.md`
- `/AGENTS.md`
- `/ui-map.json`
- `/version.json`
- `/agent.json`
- `/.well-known/agent.json`
- `/.well-known/agent-card.json`
- `/.well-known/agent-skills/index.json`
- `/.well-known/api-catalog`
- `/rust/boundary-validator/src/lib.rs`
- `/rust/boundary-validator/Cargo.toml`
- `/wasm/boundary_validator.wasm`
- `/python/observatory_lens.py`
- `/api/observatory-lens.json`
- `/api/drill-deck.json`
- `/rust/drill-engine/src/lib.rs`
- `/wasm/drill_engine.wasm`
- `/python/drill_deck.py`
