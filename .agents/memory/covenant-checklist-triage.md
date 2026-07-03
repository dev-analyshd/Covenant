---
name: Covenant production-readiness checklist triage
description: How generic external "production readiness" checklists compare against this codebase — most items already done, and the one real bug pattern found
---

When given a large generic external checklist (production-readiness, security, etc.) against this repo, expect most items to already be satisfied by earlier audit rounds — read the actual code before implementing, don't assume the checklist reflects current state.

**Real bug pattern worth checking for in this class of codebase:** a feature can have all its scaffolding (storage flag, admin setters, a dedicated error variant) present and still be a no-op if no code path ever reads the flag. Found this with contract `pause()`/`unpause()`/`is_paused()` in two Soroban contracts — fully wired for admin control, but zero call sites actually checked `is_paused` before executing state-changing logic. Grep for the error variant's *usages*, not just its definition, to catch this.

**Why:** an audit that only confirms a function exists (not that it's invoked) will miss dead safety mechanisms — exactly the kind of gap a checklist-style review is prone to rubber-stamp.

**How to apply:** when verifying any circuit-breaker / guard / validation feature during an audit, trace from the guard function to its call sites, not just confirm the guard function's own logic is correct.

Non-code checklist items (legal entity formation, KYC partnership agreements, MPC trusted-setup ceremonies, SOC2/ISO certification, hiring audit firms, government OAuth integration) should be reported as explicitly out of scope rather than stubbed — do not fake compliance artifacts.
