---
name: Synthesizing external research into a project
description: Approach for extracting novel, portable ideas from a large foreign spec/protocol document and adding them honestly to an existing product.
---

When asked to read a large external spec (a different project's whitepaper,
protocol doc, etc.) and synthesize genuinely new features for the current
product, the failure mode is either (a) restating the source material's
framing/vocabulary verbatim, or (b) building something that only make sense
inside the source's own architecture (its token, its consensus layer, its
cosmology).

**What works instead:**
1. Read the whole source first, then explicitly separate each idea into
   *mechanism* (the underlying, reusable logic) vs. *framing* (the source's
   own vocabulary, metaphors, unbuilt/aspirational scope). Only the mechanism
   is portable.
2. Pick 1-2 mechanisms that map cleanly onto the target product's *existing*
   primitives (same trust model, same data stores, same auth patterns) —
   don't introduce a new architecture just because the source had one.
3. Build the smallest honest version first, and write a companion doc that
   labels every claim as IMPLEMENTED / buildable-next-step / or long-range
   speculation. Mirror the source's own diligence about labeling conjecture
   vs. proven, if it has any — but apply that same rigor to your own new
   material, not just theirs.
4. Explicitly write down what was deliberately NOT adopted and why. This
   protects against scope creep back toward the source's full design and
   gives the user a clear record of the judgment call.

**Why:** without this discipline, "synthesize novel ideas from doc X" tasks
tend to either produce a reskin of the source or an over-scoped feature that
doesn't fit the target codebase's trust/data model.
