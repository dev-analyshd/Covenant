---
name: Covenant Noir toolchain quirks
description: Non-obvious Noir 1.0.0-beta.9 compiler requirements discovered when actually running nargo (not just writing .nr source) in this project.
---

- **`poseidon2::hash([...])` does not compile on Noir 1.0.0-beta.9.** `std::hash::poseidon2` is a private module in this stdlib version, despite being the syntax used informally throughout `circuits/compliance_credential` and `circuits/private_settlement`. The only public entry point is the raw sponge permutation: `std::hash::poseidon2_permutation(state: [Field; 4], out_len: u32) -> [Field; N]`. Wrap it in a local helper (pad inputs into a 4-element state, permute, take limb 0) to get a 2-to-1 / 3-to-1 hash.
  **Why:** discovered while writing `circuits/rwa_reserve_coherence` — `nargo test`/`nargo compile` failed until switched to `poseidon2_permutation`. The two older circuits (`compliance_credential`, `private_settlement`) use the same broken `poseidon2::hash` syntax and have never actually been run through `nargo test`/`nargo compile` in this environment — they exist as specs that `wasm-prover.ts`/`prove.ts` reimplement in TypeScript, not as compiled artifacts (no `target/*.json` exists for them).
  **How to apply:** before assuming any `.nr` circuit file in this repo actually compiles, run `nargo test`/`nargo compile` yourself first — don't trust that existing circuit source is toolchain-valid just because it's already in the repo.

- **Noir source files must be pure ASCII** in this compiler version — em dashes (—), arrows (→/←), box-drawing characters (─│┌└), and checkmarks (✓) in comments all cause `error: Non-ASCII character in comment` and abort compilation. Strip them (e.g. `content.replace(/[^\x00-\x7F]/g, '')` in Node, since `python3` is not installed in this environment) before writing/editing `.nr` files with fancy comment formatting.

- **Noir toolchain install**: `curl -fsSL https://raw.githubusercontent.com/noir-lang/noirup/refs/heads/main/install | bash` then `noirup --version 1.0.0-beta.9` (must match project's pinned version). Binary lands at `~/.nargo/bin` — export `PATH="$HOME/.nargo/bin:$PATH"` in every bash call since it isn't persisted automatically.
