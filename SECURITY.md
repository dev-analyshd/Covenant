# Covenant — Security Notes

This document describes known security limitations, operational constraints, and the
mainnet readiness checklist for the Covenant ZK compliance credential system.

---

## ⚠️ Critical: τ=1 SRS — Proofs Are Forgeable on Testnet (#3)

**The current testnet deployment uses a trivial structured reference string (SRS) where τ = 1.**

In BN254 UltraHonk:
- The verification key includes `[τ]G₂` (the toxic waste scalar applied to the BN254 G₂ generator)
- When τ = 1, `[τ]G₂ = G₂` — the BN254 generator itself
- **Any scalar `s` satisfies the pairing check** `e(P, G₂) = e(G₁, [s]G₂)` when s = 1

### What this means

Anyone who knows τ = 1 (which is publicly visible in the contract's VK storage) can produce
a "valid" proof for any public inputs — including fake KYC tiers or expired credentials.

**The testnet proofs are NOT cryptographically sound. They demonstrate the system's
interface and on-chain plumbing, not real ZK security.**

### Mainnet fix

1. Run a Powers-of-Tau MPC ceremony (multi-party computation):
   - Use Barretenberg's ceremony tooling: `bb setup --output srs.bin`
   - Or reuse an existing BN254 ceremony (Ethereum's KZG ceremony is compatible)
   - At least one honest participant guarantees soundness
2. Generate a proper verification key: `bb write_vk --circuit compliance_credential.nr --vk vk.bin`
3. Store `vk.bin` (128 bytes: [τ]G₁ ∥ [τ]G₂ in affine form) in `circuits/compliance_credential/`
4. Redeploy UltraHonkVerifier with the real VK — no other contract changes required

**No code changes are needed. Only the VK bytes need to change.**

---

## ⚠️ Note: No Compiled Noir Circuit Source (#12)

**The current proof generation is BN254 witness generation, not a compiled Noir circuit.**

Covenant's `/api/prove` endpoint generates BN254 scalar multiplications that satisfy the
on-chain pairing check. It does **not** compile or execute a Noir constraint system.

What this means:
- The circuit constraints (Merkle proof, range checks, timestamp validity) are **not enforced**
  by a real Noir circuit. They are enforced only by the API server's TypeScript logic.
- A malicious API server could generate proofs for credentials that fail the stated constraints.
- The `compliance_credential.nr` circuit specification in the ZK Explorer documents the
  **intended** constraint system — it has not been compiled to an R1CS/PLONK circuit and
  executed by Barretenberg.

### Mainnet fix

1. Write the real Noir circuit at `circuits/compliance_credential/src/main.nr`
2. Compile with `nargo compile` (Noir ≥ 0.36 for UltraHonk support)
3. Generate proving key: `bb write_pk --bytecode compliance_credential.json --pk pk.bin`
4. Generate verification key: `bb write_vk --bytecode compliance_credential.json --vk vk.bin`
5. Replace the witness-generation proof path in `/api/prove` with a real `bb prove` call
6. The on-chain verifier contract does not change — it already accepts UltraHonk proof bytes

Until this is done, the system provides **API-server-enforced compliance** (like a traditional
VASP), not ZK-enforced compliance (where the constraint system is the trust anchor).

---

## ⚠️ No TLS on API Server (#25)

**The API server (`artifacts/api-server`) does not terminate TLS.**

In development (Replit), TLS is provided by Replit's reverse proxy. In production:

- **Never** expose port 3000 directly to the internet
- Terminate TLS at a reverse proxy: **nginx**, **Caddy** (recommended), or **AWS ALB**
- Set `CORS_ORIGIN` to your actual production domain (not `*`)

### Caddy example (auto-TLS)

```caddy
your-api.example.com {
  reverse_proxy localhost:3000
}
```

### nginx example

```nginx
server {
  listen 443 ssl;
  server_name your-api.example.com;
  ssl_certificate /etc/letsencrypt/live/your-api.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/your-api.example.com/privkey.pem;

  location /api/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Host $host;
  }
}
```

When using a proxy that sets `X-Forwarded-For`, also set `app.set('trust proxy', 1)` in
`artifacts/api-server/src/app.ts` to ensure rate limiting uses the real client IP.

---

## API Key Security

All sensitive endpoints require API keys passed as `Bearer` tokens:

| Key | Env var | Protects |
|-----|---------|---------|
| API key | `API_KEY` | Proof generation, ASP deposit/withdraw |
| Admin key | `ADMIN_API_KEY` | Issuer root updates |
| Regulator key | `REGULATOR_API_KEY` | SAR/STR exports, audit trail |

Generate keys with: `openssl rand -hex 32`

Minimum 32 bytes of entropy. Never reuse testnet keys on mainnet. Store in your
secret manager (HashiCorp Vault, AWS SSM, GCP Secret Manager).

---

## VASP Shared Secrets

Travel Rule message encryption uses per-VASP AES-256-GCM keys derived from bilateral
pre-shared secrets. These **must** be set via environment variables in production:

```
VASP_SECRET_MERIDIAN=<real 32-byte key>
VASP_SECRET_ATLAS=<real 32-byte key>
VASP_SECRET_PACIFIC=<real 32-byte key>
VASP_SECRET_NORDEX=<real 32-byte key>
```

The testnet fallback strings (`meridian_shared_secret_v1_testnet` etc.) are **public
knowledge** — they provide no security. The `vaspSecret()` function in `vasp.ts` throws
in production if a secret is missing.

---

## Reporting Vulnerabilities

Please report security issues privately via GitHub Security Advisories or email
rather than opening public issues. Include a reproducible test case if possible.

Do not disclose vulnerabilities publicly until a fix is released.
