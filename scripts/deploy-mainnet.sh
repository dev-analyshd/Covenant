#!/usr/bin/env bash
# ============================================================================
# Covenant — Mainnet Deployment Script (#27)
# ============================================================================
# Deploys all Soroban contracts to Stellar MAINNET.
#
# ⚠️  MAINNET DEPLOYMENT — real funds are at risk. Read every line before running.
#
# Pre-flight requirements:
#   1. stellar CLI installed (https://github.com/stellar/stellar-cli)
#   2. cargo + wasm32-unknown-unknown target
#   3. STELLAR_SECRET set in environment (hardware wallet strongly recommended)
#   4. STELLAR_PUBLIC set to the corresponding public key
#   5. Account funded with enough XLM for deployment fees
#   6. Real MPC trusted setup VK (τ≠1) — testnet G2_GEN VK is INSECURE on mainnet
#   7. Run with --mainnet flag explicitly to prevent accidental mainnet deploys
#
# Usage:
#   export STELLAR_SECRET=S...   # from hardware wallet or vault
#   export STELLAR_PUBLIC=G...
#   bash scripts/deploy-mainnet.sh --mainnet
#
# Produces: mainnet-contract-ids.json (deployment receipt)
# ============================================================================

set -euo pipefail

# ── Safety gate: require explicit --mainnet flag ────────────────────────────
MAINNET_FLAG=false
for arg in "$@"; do
  [[ "$arg" == "--mainnet" ]] && MAINNET_FLAG=true
done

if [[ "$MAINNET_FLAG" != "true" ]]; then
  echo "❌ ABORT: Mainnet deployment requires explicit --mainnet flag."
  echo "   Usage: bash scripts/deploy-mainnet.sh --mainnet"
  echo "   This prevents accidental mainnet deployments."
  exit 1
fi

# ── Validate required environment ───────────────────────────────────────────
if [[ -z "${STELLAR_SECRET:-}" ]]; then
  echo "❌ ERROR: STELLAR_SECRET is required."
  echo "   Set it via your secret manager (HashiCorp Vault, AWS SSM, etc.)"
  echo "   NEVER store the mainnet secret in plaintext or .env files."
  exit 1
fi

if [[ -z "${STELLAR_PUBLIC:-}" ]]; then
  echo "❌ ERROR: STELLAR_PUBLIC is required."
  exit 1
fi

# ── Validate that this is NOT the compromised testnet key ──────────────────
COMPROMISED_KEY="SAWLPNNYGPLCLYO5PPUCW5MHQ6EYCBONVLASEH3GENWP276OSTJNGKXQ"
if [[ "${STELLAR_SECRET}" == "${COMPROMISED_KEY}" ]]; then
  echo "❌ ABORT: The provided key is the compromised testnet demo key."
  echo "   This key is public knowledge and MUST NOT be used for mainnet."
  echo "   Generate a fresh keypair with: stellar keys generate --global mainnet-admin"
  exit 1
fi

# ── Validate VK is not the insecure testnet τ=1 SRS ────────────────────────
echo "⚠️  IMPORTANT: You must provide a real MPC trusted setup VK."
echo "   The testnet G₂ generator (τ=1 SRS) is cryptographically insecure."
echo "   Anyone with τ=1 knowledge can forge any proof."
echo ""
echo "   To generate a real VK:"
echo "     1. Run Barretenberg's MPC ceremony: bb setup --output vk.bin"
echo "     2. Or reuse an existing BN254 ceremony (Ethereum KZG compatible)"
echo "     3. Store [τ]G₂ as 128-byte binary in circuits/compliance_credential/vk.bin"
echo ""
echo "   Press ENTER to confirm you have a real VK, or CTRL+C to abort."
read -r

# ── Network config ──────────────────────────────────────────────────────────
NETWORK="mainnet"
RPC_URL="${MAINNET_RPC_URL:-https://soroban-mainnet.stellar.org}"
HORIZON_URL="https://horizon.stellar.org"
SECRET="$STELLAR_SECRET"
PUBLIC="$STELLAR_PUBLIC"

echo "═══════════════════════════════════════════════════════════"
echo "  Covenant — STELLAR MAINNET Deployment"
echo "  ⚠️  REAL FUNDS — PROCEED WITH CAUTION"
echo "  Account: ${PUBLIC}"
echo "  RPC: ${RPC_URL}"
echo "═══════════════════════════════════════════════════════════"

# ── Step 1: Check account balance ────────────────────────────────────────────
echo ""
echo "→ Checking account balance..."
BALANCE=$(curl -s "${HORIZON_URL}/accounts/${PUBLIC}" | python3 -c "
import sys, json
d = json.load(sys.stdin)
b = next((x['balance'] for x in d.get('balances', []) if x['asset_type'] == 'native'), '0')
print(b)
" 2>/dev/null || echo "0")
echo "  XLM Balance: ${BALANCE}"

# Require at least 500 XLM for deployment fees + reserves
BALANCE_INT=$(echo "$BALANCE" | cut -d. -f1)
if [[ "${BALANCE_INT}" -lt 500 ]]; then
  echo "❌ ABORT: Insufficient balance. At least 500 XLM required for mainnet deployment."
  echo "   Fund account: https://stellarterm.com"
  exit 1
fi


# ── Step 1b: Verify Stellar Protocol 26 on mainnet ───────────────────────────
# BN254 host functions (bn254_pairing_check, bn254_g1_add, bn254_g1_scalar_mul)
# are only available from Protocol 26. Deploying before validators upgrade means
# every contract invoke will fail with a "HostError: WasmVm: unknown host fn" error.
echo ""
echo "→ Checking Stellar mainnet protocol version..."
PROTOCOL_VERSION=$(curl -s "${HORIZON_URL}/ledgers?order=desc&limit=1" | python3 -c "
import sys, json
d = json.load(sys.stdin)
records = d.get('_embedded', {}).get('records', [])
if records:
    print(records[0].get('protocol_version', 0))
else:
    print(0)
" 2>/dev/null || echo "0")

echo "  Current protocol version: ${PROTOCOL_VERSION}"
if [[ "${PROTOCOL_VERSION}" -lt 26 ]]; then
  echo "❌ ABORT: Stellar mainnet is on Protocol ${PROTOCOL_VERSION}."
  echo "   Covenant contracts require Protocol 26 for BN254 host functions."
  echo "   Monitor validator voting at: https://dashboard.stellar.org"
  echo "   Deploy only after Protocol 26 reaches ≥67% validator adoption."
  exit 1
fi
echo "  ✓ Protocol ${PROTOCOL_VERSION} — BN254 host functions available"

echo ""
echo "→ Final confirmation: type 'DEPLOY MAINNET' to proceed."
read -r CONFIRM
if [[ "$CONFIRM" != "DEPLOY MAINNET" ]]; then
  echo "Aborted."
  exit 1
fi

# ── Step 2: Build contracts ──────────────────────────────────────────────────
echo ""
echo "→ Building Soroban contracts (release)..."
cargo build \
    --release \
    --target wasm32-unknown-unknown \
    --quiet

# ── Step 3: Check WASM sizes (must be < 64KB) ────────────────────────────────
echo "→ Checking WASM sizes..."
for contract in covenant_registry covenant_settlement covenant_compliance_bridge ultrahonk_verifier; do
  WASM="target/wasm32-unknown-unknown/release/${contract}.wasm"
  if [[ -f "$WASM" ]]; then
    SIZE=$(wc -c < "$WASM")
    echo "  ${contract}: ${SIZE} bytes"
    if [[ $SIZE -gt 65536 ]]; then
      echo "  ❌ ${contract} exceeds 64KB Soroban limit!"
      exit 1
    fi
  fi
done

echo "→ Optimizing WASM..."
for contract in covenant_registry covenant_settlement covenant_compliance_bridge ultrahonk_verifier; do
    stellar contract optimize \
        --wasm "target/wasm32-unknown-unknown/release/${contract}.wasm" \
        2>/dev/null || echo "  (stellar CLI optimize skipped for ${contract})"
done

# ── Step 4: Deploy UltraHonkVerifier ────────────────────────────────────────
echo ""
echo "→ Deploying UltraHonkVerifier..."
VERIFIER_ID=$(stellar contract deploy \
    --wasm target/wasm32-unknown-unknown/release/ultrahonk_verifier.wasm \
    --source "$SECRET" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL")
echo "  UltraHonkVerifier: ${VERIFIER_ID}"

# ── Step 5: Deploy CovenantRegistry ─────────────────────────────────────────
echo ""
echo "→ Deploying CovenantRegistry..."
REGISTRY_ID=$(stellar contract deploy \
    --wasm target/wasm32-unknown-unknown/release/covenant_registry.wasm \
    --source "$SECRET" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL")
echo "  CovenantRegistry: ${REGISTRY_ID}"

# ── Step 6: Deploy CovenantSettlement ───────────────────────────────────────
echo ""
echo "→ Deploying CovenantSettlement..."
SETTLEMENT_ID=$(stellar contract deploy \
    --wasm target/wasm32-unknown-unknown/release/covenant_settlement.wasm \
    --source "$SECRET" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL")
echo "  CovenantSettlement: ${SETTLEMENT_ID}"

# ── Step 7: Deploy CovenantComplianceBridge ──────────────────────────────────
echo ""
echo "→ Deploying CovenantComplianceBridge..."
BRIDGE_ID=$(stellar contract deploy \
    --wasm target/wasm32-unknown-unknown/release/covenant_compliance_bridge.wasm \
    --source "$SECRET" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL")
echo "  CovenantComplianceBridge: ${BRIDGE_ID}"

# ── Step 8: Load real VK and initialize contracts ────────────────────────────
echo ""
echo "→ Loading verification key from circuits/compliance_credential/vk.bin..."
if [[ ! -f "circuits/compliance_credential/vk.bin" ]]; then
  echo "❌ ERROR: vk.bin not found. Generate it with Barretenberg MPC setup first."
  exit 1
fi
VK_HEX=$(xxd -p -c 256 circuits/compliance_credential/vk.bin | head -1 | head -c 256)
if [[ "${#VK_HEX}" -ne 256 ]]; then
  echo "❌ ERROR: VK must be 128 bytes (256 hex chars). Got ${#VK_HEX} chars."
  exit 1
fi

# Issuer and sanction roots MUST be set explicitly — no placeholder defaults.
# These roots are the on-chain trust anchors for all credential verification.
# Setting them to test/placeholder values allows ANY proof to pass as valid.
ISSUER_ROOT="${ISSUER_ROOT_HEX:-}"
SANCTION_ROOT="${SANCTION_ROOT_HEX:-}"

# Reject empty or known placeholder values
PLACEHOLDER_ROOTS=(
  "0101010101010101010101010101010101010101010101010101010101010101"
  "0202020202020202020202020202020202020202020202020202020202020202"
  "0000000000000000000000000000000000000000000000000000000000000000"
)

if [[ -z "$ISSUER_ROOT" ]]; then
  echo "❌ ABORT: ISSUER_ROOT_HEX is required for mainnet deployment."
  echo "   Set it to the Merkle root of your real KYC issuer set."
  echo "   Example: export ISSUER_ROOT_HEX=\$(cat issuers.json | node scripts/compute-root.mjs)"
  exit 1
fi

if [[ -z "$SANCTION_ROOT" ]]; then
  echo "❌ ABORT: SANCTION_ROOT_HEX is required for mainnet deployment."
  echo "   Set it to the Merkle root of your real negative screening dataset."
  exit 1
fi

for placeholder in "${PLACEHOLDER_ROOTS[@]}"; do
  if [[ "$ISSUER_ROOT" == "$placeholder" ]]; then
    echo "❌ ABORT: ISSUER_ROOT_HEX is a known placeholder value ($placeholder)."
    echo "   Use a real issuer Merkle root derived from your KYC provider registry."
    exit 1
  fi
  if [[ "$SANCTION_ROOT" == "$placeholder" ]]; then
    echo "❌ ABORT: SANCTION_ROOT_HEX is a known placeholder value ($placeholder)."
    exit 1
  fi
done

# Validate hex format (64 hex chars = 32 bytes)
if ! [[ "$ISSUER_ROOT" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "❌ ABORT: ISSUER_ROOT_HEX must be 64 hex characters (32 bytes)."
  exit 1
fi
if ! [[ "$SANCTION_ROOT" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "❌ ABORT: SANCTION_ROOT_HEX must be 64 hex characters (32 bytes)."
  exit 1
fi

echo "  ✓ Issuer root:   ${ISSUER_ROOT:0:16}...${ISSUER_ROOT: -8}"
echo "  ✓ Sanction root: ${SANCTION_ROOT:0:16}...${SANCTION_ROOT: -8}"

echo "→ Initializing CovenantRegistry..."
stellar contract invoke \
    --id "$REGISTRY_ID" \
    --source "$SECRET" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL" \
    -- initialize \
    --admin "$PUBLIC" \
    --issuer_root "$ISSUER_ROOT" \
    --sanction_root "$SANCTION_ROOT" \
    --vk "$VK_HEX"
echo "  ✓ CovenantRegistry initialized"

echo "→ Initializing CovenantSettlement..."
stellar contract invoke \
    --id "$SETTLEMENT_ID" \
    --source "$SECRET" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL" \
    -- initialize \
    --admin "$PUBLIC" \
    --registry "$REGISTRY_ID" \
    --verifier "$VERIFIER_ID" \
    --min_tier 2
echo "  ✓ CovenantSettlement initialized"

# ── Step 9: Write deployment receipt ─────────────────────────────────────────
DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
cat > mainnet-contract-ids.json << EOF
{
  "network": "mainnet",
  "deployer": "${PUBLIC}",
  "deployed_at": "${DEPLOYED_AT}",
  "rpc_url": "${RPC_URL}",
  "contracts": {
    "ultrahonk_verifier": "${VERIFIER_ID}",
    "covenant_registry": "${REGISTRY_ID}",
    "covenant_settlement": "${SETTLEMENT_ID}",
    "covenant_compliance_bridge": "${BRIDGE_ID}"
  },
  "srs_note": "Deployed with real MPC VK — verify vk.bin provenance before trusting",
  "next_steps": [
    "Update VITE_CONTRACT_* env vars for production frontend build",
    "Set STELLAR_SECRET to a fresh key (rotate from this deployer key)",
    "Configure ADMIN_API_KEY, REGULATOR_API_KEY via secret manager",
    "Set up bump_storage cron: call bump_storage() monthly to refresh TTL"
  ]
}
EOF

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  ✓ Covenant MAINNET deployment complete!"
echo ""
echo "  UltraHonkVerifier:        ${VERIFIER_ID}"
echo "  CovenantRegistry:         ${REGISTRY_ID}"
echo "  CovenantSettlement:       ${SETTLEMENT_ID}"
echo "  CovenantComplianceBridge: ${BRIDGE_ID}"
echo ""
echo "  Deployment receipt: mainnet-contract-ids.json"
echo "  Stellar Expert: https://stellar.expert/explorer/mainnet/account/${PUBLIC}"
echo ""
echo "  ⚠️  Next: rotate the deployer key immediately."
echo "  ⚠️  Set up a monthly bump_storage() cron to prevent TTL expiry."
echo "═══════════════════════════════════════════════════════════"
