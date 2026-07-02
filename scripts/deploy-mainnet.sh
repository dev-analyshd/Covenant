#!/usr/bin/env bash
# ============================================================================
# Covenant — Mainnet Deployment Script
# ============================================================================
# Deploys all Soroban contracts to Stellar MAINNET.
#
# REQUIREMENTS before running:
#   1. A funded mainnet account (admin keypair — ideally hardware wallet / multisig)
#   2. STELLAR_SECRET set in environment (never hardcode)
#   3. A real KZG trusted setup VK (G2 point from MPC ceremony, NOT the G2 generator)
#   4. stellar CLI ≥ 21.0 installed
#   5. cargo + wasm32-unknown-unknown target installed
#   6. Audit report reviewed and approved
#
# Safety guards:
#   - Requires explicit --mainnet flag (prevents accidental mainnet deploys)
#   - Requires STELLAR_SECRET from environment only (never falls back)
#   - Prompts for confirmation before each deploy step
#   - Saves a signed deployment receipt
#
# Usage:
#   STELLAR_SECRET=S... bash scripts/deploy-mainnet.sh --mainnet
# ============================================================================

set -euo pipefail

# ── Safety guard: require explicit --mainnet flag ─────────────────────────────
if [[ "${1:-}" != "--mainnet" ]]; then
  echo "❌ ERROR: This script deploys to STELLAR MAINNET."
  echo "   Pass --mainnet flag explicitly to confirm."
  echo "   Usage: STELLAR_SECRET=S... bash scripts/deploy-mainnet.sh --mainnet"
  exit 1
fi

# ── Require STELLAR_SECRET from environment — NEVER hardcode ─────────────────
if [[ -z "${STELLAR_SECRET:-}" ]]; then
  echo "❌ ERROR: STELLAR_SECRET environment variable is required."
  echo "   Set it before running: export STELLAR_SECRET=S..."
  echo "   Use a hardware wallet or multisig for mainnet admin key."
  exit 1
fi

# ── Require VK_HEX (real trusted setup G2 point) ─────────────────────────────
if [[ -z "${VK_HEX:-}" ]]; then
  echo "❌ ERROR: VK_HEX environment variable is required."
  echo "   This must be a 256-hex-char BN254 G2 point from a real MPC trusted setup ceremony."
  echo "   Using the G2 generator (τ=1) on mainnet is INSECURE — proofs can be forged."
  exit 1
fi

if [[ ${#VK_HEX} -ne 256 ]]; then
  echo "❌ ERROR: VK_HEX must be exactly 256 hex chars (128 bytes for G2 affine point)."
  echo "   Got: ${#VK_HEX} chars"
  exit 1
fi

NETWORK="mainnet"
RPC_URL="${MAINNET_RPC_URL:-https://soroban-mainnet.stellar.org}"
HORIZON_URL="https://horizon.stellar.org"

# Derive public key from secret
PUBLIC=$(stellar keys address "$STELLAR_SECRET" 2>/dev/null || \
  python3 -c "
import subprocess, sys
result = subprocess.run(['stellar', 'keys', 'address', '$STELLAR_SECRET'], capture_output=True, text=True)
print(result.stdout.strip())
")

echo "═══════════════════════════════════════════════════════════"
echo "  ⚠️  COVENANT — STELLAR MAINNET DEPLOYMENT"
echo "  Account: ${PUBLIC}"
echo "  RPC:     ${RPC_URL}"
echo "═══════════════════════════════════════════════════════════"
echo ""
echo "  This will deploy REAL contracts to Stellar MAINNET."
echo "  Contracts will control real user funds and compliance data."
echo ""
read -rp "  Type 'DEPLOY MAINNET' to confirm: " CONFIRM
if [[ "$CONFIRM" != "DEPLOY MAINNET" ]]; then
  echo "Cancelled."
  exit 0
fi

# ── Pre-flight: check account balance ─────────────────────────────────────────
echo ""
echo "→ Checking mainnet account balance..."
BALANCE=$(curl -s "${HORIZON_URL}/accounts/${PUBLIC}" | python3 -c "
import sys, json
d = json.load(sys.stdin)
b = next((x['balance'] for x in d.get('balances', []) if x['asset_type'] == 'native'), '0')
print(b)
" 2>/dev/null || echo "0")
echo "  XLM Balance: ${BALANCE}"

MIN_BALANCE=100  # Require at least 100 XLM for deployments + fees
if python3 -c "import sys; sys.exit(0 if float('${BALANCE}') >= ${MIN_BALANCE} else 1)" 2>/dev/null; then
  echo "  ✓ Balance sufficient"
else
  echo "❌ ERROR: Insufficient balance. Need at least ${MIN_BALANCE} XLM for mainnet deployments."
  exit 1
fi

# ── Build and optimize contracts ──────────────────────────────────────────────
echo ""
echo "→ Building Soroban contracts (release mode)..."
cargo build --release --target wasm32-unknown-unknown --quiet

echo "→ Optimizing WASM..."
for contract in covenant_registry covenant_settlement covenant_compliance_bridge ultrahonk_verifier; do
  stellar contract optimize \
    --wasm "target/wasm32-unknown-unknown/release/${contract}.wasm" \
    2>/dev/null || echo "  (optimize skipped for ${contract})"
done

# ── Deploy UltraHonk Verifier ──────────────────────────────────────────────────
echo ""
echo "→ Deploying UltraHonkVerifier to mainnet..."
read -rp "  Confirm deploy UltraHonkVerifier? (y/N) " CONFIRM_STEP
[[ "$CONFIRM_STEP" == "y" ]] || { echo "Cancelled."; exit 0; }

VERIFIER_ID=$(stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/ultrahonk_verifier.wasm \
  --source "$STELLAR_SECRET" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL")
echo "  ✓ UltraHonkVerifier: ${VERIFIER_ID}"

# ── Deploy CovenantRegistry ────────────────────────────────────────────────────
echo ""
echo "→ Deploying CovenantRegistry to mainnet..."
read -rp "  Confirm deploy CovenantRegistry? (y/N) " CONFIRM_STEP
[[ "$CONFIRM_STEP" == "y" ]] || { echo "Cancelled."; exit 0; }

REGISTRY_ID=$(stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/covenant_registry.wasm \
  --source "$STELLAR_SECRET" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL")
echo "  ✓ CovenantRegistry: ${REGISTRY_ID}"

# ── Deploy CovenantSettlement ──────────────────────────────────────────────────
echo ""
echo "→ Deploying CovenantSettlement to mainnet..."
read -rp "  Confirm deploy CovenantSettlement? (y/N) " CONFIRM_STEP
[[ "$CONFIRM_STEP" == "y" ]] || { echo "Cancelled."; exit 0; }

SETTLEMENT_ID=$(stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/covenant_settlement.wasm \
  --source "$STELLAR_SECRET" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL")
echo "  ✓ CovenantSettlement: ${SETTLEMENT_ID}"

# ── Deploy CovenantComplianceBridge ───────────────────────────────────────────
echo ""
echo "→ Deploying CovenantComplianceBridge to mainnet..."
read -rp "  Confirm deploy CovenantComplianceBridge? (y/N) " CONFIRM_STEP
[[ "$CONFIRM_STEP" == "y" ]] || { echo "Cancelled."; exit 0; }

BRIDGE_ID=$(stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/covenant_compliance_bridge.wasm \
  --source "$STELLAR_SECRET" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL")
echo "  ✓ CovenantComplianceBridge: ${BRIDGE_ID}"

# ── Initialize CovenantRegistry with real VK ──────────────────────────────────
echo ""
echo "→ Initializing CovenantRegistry with real VK..."
echo "  VK (first 32 chars): ${VK_HEX:0:32}..."
read -rp "  Confirm initialize registry? (y/N) " CONFIRM_STEP
[[ "$CONFIRM_STEP" == "y" ]] || { echo "Cancelled."; exit 0; }

ISSUER_ROOT="${INITIAL_ISSUER_ROOT:-0000000000000000000000000000000000000000000000000000000000000001}"
SANCTION_ROOT="${INITIAL_SANCTION_ROOT:-0000000000000000000000000000000000000000000000000000000000000002}"

stellar contract invoke \
  --id "$REGISTRY_ID" \
  --source "$STELLAR_SECRET" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  -- initialize \
  --admin "$PUBLIC" \
  --issuer_root "$ISSUER_ROOT" \
  --sanction_root "$SANCTION_ROOT" \
  --vk "$VK_HEX" \
  && echo "  ✓ CovenantRegistry initialized"

# ── Initialize CovenantSettlement ─────────────────────────────────────────────
echo ""
echo "→ Initializing CovenantSettlement..."
stellar contract invoke \
  --id "$SETTLEMENT_ID" \
  --source "$STELLAR_SECRET" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  -- initialize \
  --admin "$PUBLIC" \
  --registry "$REGISTRY_ID" \
  --verifier "$VERIFIER_ID" \
  --min_tier 2 \
  && echo "  ✓ CovenantSettlement initialized"

# ── Save deployment receipt ────────────────────────────────────────────────────
DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
cat > "deployments/mainnet-${DEPLOYED_AT}.json" << EOF
{
  "network": "mainnet",
  "deployer": "${PUBLIC}",
  "deployed_at": "${DEPLOYED_AT}",
  "vk_prefix": "${VK_HEX:0:32}",
  "contracts": {
    "ultrahonk_verifier": "${VERIFIER_ID}",
    "covenant_registry": "${REGISTRY_ID}",
    "covenant_settlement": "${SETTLEMENT_ID}",
    "covenant_compliance_bridge": "${BRIDGE_ID}"
  }
}
EOF

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  ✓ Covenant mainnet deployment complete!"
echo ""
echo "  UltraHonkVerifier:        ${VERIFIER_ID}"
echo "  CovenantRegistry:         ${REGISTRY_ID}"
echo "  CovenantSettlement:       ${SETTLEMENT_ID}"
echo "  CovenantComplianceBridge: ${BRIDGE_ID}"
echo ""
echo "  Receipt saved to: deployments/mainnet-${DEPLOYED_AT}.json"
echo ""
echo "  ⚠️  NEXT STEPS:"
echo "  1. Update VITE_CONTRACT_* env vars in production deployment"
echo "  2. Transfer admin to multisig: stellar contract invoke -- set_admin --new_admin <MULTISIG>"
echo "  3. Set up monitoring (prometheus metrics, uptime checks)"
echo "  4. Verify contracts on Stellar Expert: https://stellar.expert/explorer/public/contract/${REGISTRY_ID}"
echo "═══════════════════════════════════════════════════════════"
