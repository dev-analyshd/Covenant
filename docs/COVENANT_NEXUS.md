# Covenant Nexus — Behavioral Compliance Continuum

Synthesis of transferable ideas from the TRION Protocol / BTCP research
documents (`attached_assets/`), adapted for Covenant's actual mission: private,
regulator-auditable compliance for institutional payments on Stellar.

TRION/BTCP is a separate, much larger, largely-unbuilt oracle/routing protocol
with its own token, validator set, and consensus layer. Covenant does not
adopt TRION's architecture, token, or claims. What follows extracts the
handful of *underlying ideas* from those documents that are genuinely useful
for a ZK compliance/settlement product, restates them in Covenant's own terms,
and is explicit — TRION-document style — about what is **implemented today**,
what is a **near-term buildable extension**, and what is **honest long-range
speculation**.

---

## The core insight worth stealing

Every compliance system today (Covenant included, as originally built) treats
compliance as a **point-in-time credential**: an institution proves KYC/tier
once, and that proof is reused for every subsequent settlement until it
expires. TRION's core contribution — independent of whether its cosmology
metaphors hold up — is the idea that **trust is a continuously observed
trajectory, not a stamp**. Its "five-plane coherence," "manipulation
fingerprints," and "Genomic Key evolution" are all different mechanisms for
the same underlying claim: *what an entity does over time is a richer, more
falsifiable compliance signal than what it proved once.*

The second reusable insight, from BTCP's "Water Principle" chapters, is
narrower and much more mundane, but immediately actionable: **most
cross-currency transfers are not unique — an inverse counter-intent usually
exists somewhere in the system, and matching it beats bridging.** This is
just netting, a concept clearing houses have used for a century, applied to
programmable settlement. BTCP dresses it up in metaphor; the mechanism itself
is simple and directly useful for Covenant's Bridge/DEX flow, which is
otherwise Covenant's single largest attack-surface component (bridge/DEX
contracts, not ZK proofs, cause the overwhelming majority of real-world
crypto losses).

Everything below is organized around these two insights, plus three smaller
ones that map cleanly onto Covenant's existing ZK credential and audit
infrastructure.

---

## 1. Behavioral Netting Pool — IMPLEMENTED

**Status: built.** `artifacts/api-server/src/routes/netting.ts`,
`src/lib/netting.ts`, wired into the Bridge page ("Check Netting Pool First").

Before routing a cross-currency settlement through the DEX/bridge path, an
entity can submit its intent to a netting pool. If an opposite-direction
intent already exists within a tolerance band, both settlements execute as
ordinary native-asset payments — no DEX hop, no bridge contract touched by
either side. Amounts are represented internally as exact values (needed to
match) but only ever exposed externally as bands (`0–1K`, `1K–10K`, …),
matching the privacy posture already used by `/api/asp/stats`.

**What this is not:** a ZK-complementarity proof. BTCP's own spec admits its
`zk_complementarity_proof/` circuit is "MISSING — requires Groth16 or PLONK,
4-8 weeks of ZK engineering." This implementation is honest about the same
limitation: it is server-mediated, with the same trust model Covenant already
uses for `/api/prove` and `/api/demo/sign`. That constraint is stated in the
API response itself (`limitation` field), not hidden.

**Why it matters for real institutions:** eliminating a bridge/DEX hop for a
matched trade removes counterparty risk, DEX slippage, and — most
importantly — the single most exploited component in cross-chain finance.
For a compliance-focused product, "we don't touch a bridge contract when we
don't have to" is a genuine risk-reduction pitch, not a cosmetic feature.

**Buildable next step (not implemented):** a ZK circuit proving
`asset_in_A == asset_out_B AND asset_out_A == asset_in_B AND |amount_A -
amount_B| < ε` without either party or the server learning the other's exact
amount. This is the one piece of BTCP's design genuinely worth building in
Noir — it converts today's server-trust matcher into a trustless one.

---

## 2. Behavioral Compliance Trajectory — DESIGN, NOT YET BUILT

**Status: conceptual, circuit not written.** Documented here so a future
session can pick it up without re-deriving the reasoning.

Today, `compliance_credential` outputs a static `compliance_tier` at issuance
time, valid until `expiry`. Two real institutional problems this doesn't
solve:

1. **Structuring/smurfing over time.** An entity can pass every individual
   compliance check while its aggregate pattern (many settlements just under
   a reporting threshold, unusual counterparty concentration, velocity
   spikes) is a textbook AML red flag — and nothing in a point-in-time
   credential ever looks at the pattern.
2. **Credential rot.** An institution's risk profile can degrade after
   issuance (sanctions exposure, ownership change, license revocation) long
   before the credential's stated `expiry`.

**Proposed extension:** a second, optional circuit —
`behavioral_coherence_credential` — taking as private witnesses a rolling
window of the entity's own settlement history (velocity, counterparty
diversity, amount-distribution entropy — the same kind of features as
TRION's Physical Layer `Φ` score, but computed over an entity's own private
settlement log, not a public chain scan) and outputting a single public
`coherence_flag` (boolean) plus an updated `nullifier`. No settlement detail,
counterparty, or amount is ever revealed — only "this entity's own recent
pattern is or isn't internally consistent with structuring/anomaly
heuristics." This is the direct Covenant analogue of TRION's "Sensing
Oracle": the network learns a coherence signal, never the behavior behind it.

Gating: `CovenantSettlement` could require a fresh (< N days old)
`coherence_flag = true` above a configurable tier/amount threshold, exactly
the same pattern already used for `min_tier`.

**Honest limitation:** unlike the credential/settlement circuits Covenant
already has, this pushes real anomaly-detection logic (thresholds, feature
weights) into a ZK circuit, which is a nontrivial constraint-engineering
problem — TRION's own spec [CONJECTURE]-flags the closest analogue
(`zk_behavioral_credential/`) as unbuilt, 500k-2M constraints, "proof
aggregation likely required." This is a multi-week circuit project, not a
sprint task. It is the highest-value idea in this document and the right
next thing to scope seriously.

---

## 3. Sponsored Genesis for institutional onboarding — DESIGN, NOT YET BUILT

New institutions joining Covenant with zero settlement history face a
cold-start problem: nothing to base a `compliance_tier` on beyond the
one-time KYC provider check. TRION's "Sponsored Genesis" (an established
entity vouches for a new one, with a slashable bond, decaying influence, and
built-in Sybil resistance) maps cleanly onto Covenant's existing credential
issuance:

- An existing tier-4/5 institution stakes a bond (a real Soroban-held
  amount, not a synthetic score) to sponsor a new entity.
- The new entity receives a reduced starting tier (e.g., capped at tier 2)
  immediately, rather than waiting through weeks of transaction history.
- If the sponsored entity is later revoked for cause (Covenant already has
  `revoke_credential` with a `reason_code`), the sponsor's bond is partially
  slashed.
- Caps that prevent a single sponsor from mass-producing fake institutions:
  a logarithmic max-sponsored-count tied to the sponsor's own tenure, and a
  minimum time spacing between sponsorships — both taken directly from
  TRION's five-layer Sybil defense, because that part of the design is sound
  regardless of the rest of TRION's cosmology.

This is buildable with Covenant's existing primitives (a new admin-gated
contract entrypoint plus a bond-escrow pattern already similar to
`covenant_registry`'s admin functions) and does not require new ZK circuitry.

---

## 4. Tiered regulator disclosure ("coherence-only" view) — SMALL EXTENSION

Covenant's Auditor Portal already has the right shape: a view-key holder sees
full settlement detail, everyone else sees nothing. TRION's "Dark Field"
framing suggests a useful middle tier that Covenant doesn't have yet: a
**systemic-health signal with no view key at all** — e.g., "X% of
settlements in jurisdiction Y this week passed coherence checks," derived
only from aggregate, banded data already computed for `/api/asp/stats` and
(once built) the coherence flags from §2. This gives a central-bank-style
regulator a live systemic-risk dashboard without ever granting them
individual view-key access — the same privacy-preserving aggregation
Covenant already applies to ASP stats, just extended to a dedicated
regulator-facing summary endpoint.

**Status: not built.** Straightforward to add on top of existing
`/api/regulator/*` and `/api/asp/stats` once §2's coherence flag exists to
aggregate; low priority until §2 lands.

---

## What was deliberately not carried over

- TRION's cosmology framing (planes named "Spiritual"/"Conscious," biological
  capital indices tied to species population data, lunar/circadian gas-price
  correlations marked `[CONJECTURE]` in its own spec) — colorful, unrelated
  to payments compliance, and TRION's own documents flag much of it as
  unvalidated.
- A TRION-style native token, independent validator set, or consensus layer
  — Covenant settles on Stellar/Soroban and has no reason to run a second
  chain.
- BTCP's full cross-chain routing stack (BIBL, gas abstraction, hostile-chain
  shadow observation) — solves a different problem (arbitrary VM-to-VM
  routing) than Covenant's, which is Stellar-native settlement with
  regulator auditability.

The goal was to extract the two or three ideas that are genuinely portable —
netting instead of bridging, and continuous behavioral coherence instead of
point-in-time credentials — and be equally clear about what stays out.
