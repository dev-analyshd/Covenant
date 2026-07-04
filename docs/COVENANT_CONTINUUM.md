# Covenant Continuum — RWA, Cross-Reality Settlement, and What Comes After Nexus

This is the second synthesis pass over the TRION Protocol / BTCP / PRIMORDIUM
research documents (`attached_assets/`), done after a full line-by-line read
of all four documents (two BTCP/TRION specs, the TRION whitepaper, and the
PRIMORDIUM "Financial Truth Expression" and "Universal Living Intelligence"
manuscripts — roughly 7,500 lines of extracted text in total). It picks up
where `docs/COVENANT_NEXUS.md` left off and goes further into two areas Nexus
did not cover: **real-world assets (RWA)** and **settlement across legal
realities** — plus documents several smaller mechanisms worth knowing about
even though they were not adopted.

Same ground rules as Nexus: separate the *mechanism* (often genuinely
reusable) from the *cosmology* (five "planes of reality," a "Spiritual
Consensus Score," lunar/lifecycle metaphors — none of that is adopted, and
most of it is self-flagged `[CONJECTURE]` in the source documents anyway).
Everything below is labeled **IMPLEMENTED**, **NEXT STEP** (buildable now
with current primitives), or **SPECULATION / OUT OF SCOPE** (interesting but
not appropriate for a payments-compliance product). Read Nexus first — this
document does not repeat its two headline ideas (Behavioral Netting Pool,
Behavioral Compliance Trajectory), it extends past them.

---

## 1. RWA Reserve Coherence Registry — IMPLEMENTED (server-side attestation)

**Source idea:** PRIMORDIUM §51 "Use Cases" names **RWA Collateralization**
explicitly: *"ANIMA regulatory monitoring. Resurrection Inference for
intermittent activity. Cross-Reality Settlement Interface for
multi-jurisdiction obligations."* BTCP's Genesis Commitments chapter
separately establishes the pattern of gating a new class of value (there:
new assets/identities; here: RWA-backed instruments) behind a bonded,
tiered, re-provable commitment rather than a one-time check.

**What Covenant now has:** `artifacts/api-server/src/routes/rwa.ts`,
`src/lib/rwa.ts`, `src/pages/RWA.tsx` (nav: Operate → RWA).

- Institutions with compliance tier ≥ 3 can register a real-world-asset-backed
  instrument (invoice/receivable, warehouse receipt, T-bill basket, trade
  finance note, real estate) with a **face value** and **reserve ratio**.
  Both are immediately bucketed into bands (`10K–100K`, `110–125%`, etc.) —
  the exact figures are never persisted anywhere a public endpoint can read
  them, matching the privacy posture Covenant already uses for
  `/api/asp/stats` and the Netting Pool.
- A `coherent` boolean (ratio ≥ 100%) is derived and a Poseidon2
  `reserveCommitment` binds the private ratio + issuer nullifier, so the
  commitment can later be checked for consistency without ever storing the
  ratio in the clear.
- **Resurrection Inference, adapted:** PRIMORDIUM's Resurrection Inference
  formula (`Μ_resurrection(t) = Μ_base(t) · Δ_d(T_dormant, S_pre, S_react)`)
  distinguishes organic dormancy from a real problem. Covenant's version is
  much simpler and honest about being simpler: an instrument not re-attested
  within 30 days flips from `ACTIVE` to `DORMANT` — no confidence-decay
  curve, just a hard cutoff that forces re-proof of continued backing. This
  is deliberately conservative rather than trying to reproduce PRIMORDIUM's
  decay math, which depends on data Covenant has no way to source (offchain
  "context explaining dormancy").

**Honest limitation, stated in the API response itself:** `coherent` is a
server-computed boolean from a caller-supplied ratio — it is not a ZK proof
that the reserve actually exists. This is the same trust boundary Covenant
already has for `/api/prove` and `/api/demo/sign` (a trusted server
component), not a new or hidden one.

**UPDATE (July 4 2026) — circuit built, not yet wired:** `circuits/rwa_reserve_coherence/src/main.nr`
now exists — same shape as `compliance_credential`: the private witness is
the actual reserve balance/face value and a Merkle proof against a
custodian/auditor attestation root; the public output is `coherent`, a
banded `ratio_tier` (0-4, never the exact ratio), an `instrument_nullifier`,
and a `reserve_commitment`. It compiles and passes 7 unit tests (`nargo test`)
and produces a real witness against `Prover.toml` (`nargo execute`) — see
`docs/CIRCUITS.md` (Circuit 3) for the full spec, including a stdlib API
correction it surfaced (`poseidon2::hash` doesn't compile on Noir
1.0.0-beta.9; the circuit uses the real `poseidon2_permutation` entry point
instead). **What's still not done:** this circuit is not called from
`wasm-prover.ts`/`prove.ts`, the API server has no route that generates a
real proof for it, and `UltraHonkVerifier` has no verification key for it —
`coherent` in the live RWA registry is still the server-computed boolean
described above. Wiring it in is the exact upgrade path `compliance_credential`
already took for KYC, and remains a business
integration problem, not a circuit-complexity one.

---

## 2. Cross-Reality Settlement Certificates — IMPLEMENTED

**Source idea:** PRIMORDIUM §44, "Cross-Reality Settlement Interface" — the
observation that a derivatives/settlement signal recognized on-chain by one
counterparty may be legally meaningless to another counterparty who requires
traditional legal settlement recognition. PRIMORDIUM's answer is three
modes: **onchain-native** (both sides accept the chain as authoritative),
**hybrid** (chain execution plus a generated legal confirmation document
anchored to the on-chain transaction), and **traditional-reference** (the
chain is used purely as a timestamped, cryptographically verifiable
reference price/event — "the way a market data terminal price is used").

**What Covenant now has:** `POST /api/rwa/certificate` (same `rwa.ts`
module) takes any `settlementHash` — from a real Covenant settlement, an RWA
instrument, or an ASP withdrawal — plus a `jurisdiction` code, looks up the
jurisdiction's configured mode from a `JURISDICTION_MATRIX` (PRIMORDIUM
§44.3's "Jurisdictional Settlement Matrix," restated as a small static
table), and returns an HMAC-SHA256-signed certificate document with mode-
specific legal language. The frontend RWA page exposes this directly.

This is a genuinely new capability for Covenant, not just a rename of
something that existed: previously, a settlement produced an on-chain hash
and nothing else. Now an institution whose counterparty's compliance/legal
team needs a downloadable, cryptographically verifiable confirmation
document — the single most common real-world blocker for institutional
crypto settlement adoption — has one, generated automatically from the same
settlement hash that's already on Stellar testnet.

**Honest limitations, stated in the API response:**
- The `JURISDICTION_MATRIX` is an illustrative starting table for a demo,
  explicitly **not** verified legal research — real deployment requires
  jurisdiction-specific counsel review, exactly as stated for VASP Travel
  Rule simulation elsewhere in this codebase.
- The certificate is an HMAC-signed API record (same trust model as the
  regulator audit log's HMAC chain), not a court-recognized legal instrument
  by itself. For `hybrid` mode in particular, real production use likely
  needs a notarization or qualified e-signature integration layered on top.

**NEXT STEP:** wire certificate issuance directly into the Settlements page
(one click after a settlement completes, no need to copy/paste the hash
manually) and into the ASP withdrawal flow for Travel-Rule-completed
transfers ≥ $1,000.

---

## 3. What PRIMORDIUM's ZK privacy pattern confirms about Covenant's own design

**Source idea:** BTCP §7, "The Sensing Oracle — Privacy From TRION Itself"
(the "Dark Field" principle): an entity computes `behavioral_hash` privately,
publishes only `public_commitment = Hash(behavioral_hash)` (a hash of a
hash — no content), and a ZK proof lets the network learn a coherence
signal (`TRUE`/`FALSE` + score) while the network's own server never learns
the underlying behavior, amount, counterparty, or protocol.

This is not a new feature request — it is worth recording because it is an
independent confirmation, from unrelated source material, of the exact
architecture Covenant already ships: `view_key_hash = poseidon2(credential_secret,
1)` is precisely a "hash that reveals nothing until a specific key is
presented," and `compliance_credential`'s public outputs (`nullifier`,
`compliance_tier`, `address_commitment`) already follow the "commit to a
derived value, never the raw witness" discipline BTCP's Sensing Oracle is
describing in different words. No code change follows from this section —
it is here so a future reader doesn't waste time re-discovering that
Covenant already implements the sound part of this pattern, and so `docs/COVENANT_NEXUS.md`
§2's proposed `behavioral_coherence_credential` circuit can cite this as its
direct precedent (BTCP itself flags its own closest analogue,
`zk_behavioral_credential/`, as `[CONJECTURE]` and unbuilt — 500k-2M
constraints, proof aggregation likely required — which matches Nexus §2's
own effort estimate).

---

## 4. Sponsored Genesis, generalized to RWA issuers — SPECULATION / NEXT-NEXT STEP

Nexus §3 already scoped Sponsored Genesis for *institutional onboarding*
(an established tier-4/5 institution vouches for a new one). The same
mechanism generalizes cleanly to **RWA issuer onboarding**: a warehouse
operator, trade-finance originator, or property manager with no settlement
history could be sponsored into an initial capped tier by an existing
tier-4/5 institution, using the exact five-layer Sybil defense BTCP
specifies (logarithmic max-sponsored-count, sponsor-reputation-decay
scrutiny multiplier, behavioral-similarity sockpuppet detection, temporal
sponsorship spacing, sponsor-network graph analysis). This is not built —
it is a direct extension of Nexus §3 once that ships, so it's recorded here
rather than duplicated.

---

## 5. What was deliberately not carried over (this pass)

- **Emergent Behavior Monitoring, Adversarial AI Defense, Value Evolution
  Framework (PRIMORDIUM §45–48):** these are real, carefully argued
  governance frameworks for a system that runs its *own* validator network,
  its *own* AI-driven valuation models (ANIMA), and its *own* token economy
  over decades. Covenant has none of those things — it is a settlement and
  credential layer on top of Stellar/Soroban, with no native model to defend
  against adversarial inputs and no token whose "value consensus" could
  drift. Adopting this section's *mechanisms* (red-team bounty programs,
  anomaly-taxonomy classification) would be cargo-culting infrastructure
  Covenant's actual architecture doesn't have a use for. If Covenant ever
  operates its own off-chain scoring model (e.g., the §2-in-Nexus behavioral
  coherence circuit's feature engineering), *that* would be the moment to
  revisit adversarial-input screening — not before.
- **Succession and Knowledge Preservation Framework (§43):** a genuinely
  good governance idea (documentation standards, contributor-concentration
  limits, annual handoff simulations) — but it is an organizational
  commitment for the team running Covenant, not a software feature. Worth
  the team's attention outside of code; out of scope for this document.
- **Liquidity Ocean / BITP / OOA / IAP (BTCP §5–6):** already assessed in
  Nexus — BITP's "match instead of bridge" idea is what became the
  Behavioral Netting Pool; the rest (gas-pooling, non-integrated-chain
  observation, cross-chain state capsules) solves BTCP's actual problem —
  arbitrary VM-to-VM routing across dozens of chains — which is not
  Covenant's problem. Covenant settles on Stellar/Soroban by design.
- **Break-Rejoin / Shadow Observation, hostile-chain monitoring (BTCP §8):**
  solves adversarial-chain-network problems that don't apply to a
  single-chain compliance product.
- **The entire PRIMORDIUM cosmology** (Five-Plane Reality Architecture,
  ANIMA, the Akashic Index as "institutional memory," ANIMA-driven
  pre-manifestation prediction, ANIMA Trajectory Signals): colorful and
  internally consistent as a document, but it describes a universe-scale
  predictive intelligence layer with its own token, validator set, and
  multi-decade governance charter. None of it is a payments-compliance
  primitive Covenant can adopt piecemeal without adopting the whole
  cosmology it's embedded in.

---

## Summary of what changed in this pass

| Idea | Status | Where |
|---|---|---|
| RWA reserve-coherence registry (banded, tiered, dormancy-gated) | **Built** | `artifacts/api-server/src/routes/rwa.ts`, `src/pages/RWA.tsx` |
| Cross-Reality Settlement Certificates (3 modes, jurisdiction matrix) | **Built** | same module, `POST /api/rwa/certificate` |
| ZK circuit for real (not server-trusted) reserve coherence | **Circuit built, unwired** | `circuits/rwa_reserve_coherence/`, `docs/CIRCUITS.md` (Circuit 3) |
| Sponsored Genesis generalized to RWA issuers | Speculation, depends on Nexus §3 | not started |
| Emergent behavior / adversarial-AI / value-evolution governance frameworks | Out of scope | Covenant has no native model/validator/token for these to govern |
