import {
  Keypair, Networks, TransactionBuilder, BASE_FEE, Contract, xdr, scValToNative, Address,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import crypto from "crypto";

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;
const VERIFIER = "CDDQN3JKIPOBIOCYTXKKXND5MB6GNPC455HVBWU4VZOHNIDJND2CJP73";
const soroban = new StellarRpc.Server(RPC_URL);
const SECRET = process.env.STELLAR_SECRET;
const kp = Keypair.fromSecret(SECRET);

const X_C1 = Buffer.from([
  0x19,0x8e,0x93,0x93,0x92,0x0d,0x48,0x3a,0x70,0x26,0x13,0xf7,0x65,0x02,0x10,0x04,
  0x16,0x02,0x18,0x0e,0x1c,0x92,0x81,0x90,0x4c,0xb5,0x8f,0xa0,0x0f,0x1b,0x57,0x35,
]);
const X_C0 = Buffer.from([
  0x06,0x13,0x6e,0xc0,0x6b,0x0a,0x52,0xed,0x37,0x76,0x6d,0x53,0x7e,0x2a,0xf5,0x16,
  0x03,0x7e,0x14,0x04,0x4c,0xab,0xe4,0x62,0xf1,0x48,0xf6,0xd7,0x4c,0xa0,0xa9,0x72,
]);
const Y_C1 = Buffer.from([
  0x12,0xc8,0x5e,0xa5,0xdb,0x8c,0x6d,0xeb,0x4a,0xab,0x71,0x80,0x8d,0xcb,0x40,0x8f,
  0xe3,0xd1,0xe7,0x69,0x0c,0x43,0xd3,0x7b,0x4c,0xe6,0xcc,0x01,0x66,0xfa,0x7d,0xaa,
]);
const Y_C0 = Buffer.from([
  0x4c,0xb2,0xa3,0x1e,0x35,0xa0,0xc4,0x70,0x5e,0x22,0x18,0xf4,0x6c,0x3d,0x89,0x12,
  0x10,0x7b,0xd6,0x3c,0x2f,0x86,0xa7,0xc2,0x82,0xb3,0x8e,0xfd,0x6c,0x57,0x22,0x13,
]);

const orderings = {
  "c1_c0 (current on-chain)": Buffer.concat([X_C1, X_C0, Y_C1, Y_C0]),
  "c0_c1 (swapped)": Buffer.concat([X_C0, X_C1, Y_C0, Y_C1]),
};

const G1_GEN = Buffer.concat([
  Buffer.alloc(31, 0), Buffer.from([1]),
  Buffer.alloc(31, 0), Buffer.from([2]),
]);

function buildValidProof(tier) {
  const arr = Buffer.alloc(256, 0);
  G1_GEN.copy(arr, 0);
  G1_GEN.copy(arr, 64);
  G1_GEN.copy(arr, 128);
  arr[255] = 1; // kzg_eval = 1
  const pi0Buf = Buffer.alloc(32, 0xAA);
  const pi1Buf = Buffer.alloc(32, 0);
  pi1Buf[31] = tier;
  const sc = crypto.createHash("sha256").update(Buffer.concat([
    arr.subarray(0,32), arr.subarray(64,96), arr.subarray(128,160), pi0Buf, pi1Buf,
  ])).digest();
  sc.copy(arr, 192);
  return { proof: arr, pis: [pi0Buf, pi1Buf, Buffer.alloc(32,0xBB), Buffer.alloc(32,0xCC)] };
}

async function invoke(contractId, method, args) {
  const account = await soroban.getAccount(kp.publicKey());
  const contract = new Contract(contractId);
  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await soroban.simulateTransaction(tx);
  if (StellarRpc.Api.isSimulationError(sim)) {
    return { ok: false, error: sim.error };
  }
  tx = StellarRpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const send = await soroban.sendTransaction(tx);
  if (send.status === "ERROR") return { ok: false, error: JSON.stringify(send) };
  let status;
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 2000));
    status = await soroban.getTransaction(send.hash);
    if (status.status !== "NOT_FOUND") break;
  }
  if (status.status !== "SUCCESS") return { ok: false, error: JSON.stringify(status) };
  return { ok: true, value: scValToNative(status.returnValue) };
}

async function main() {
  const admin = kp.publicKey();
  for (const [name, vkBuf] of Object.entries(orderings)) {
    console.log(`\n=== Testing ordering: ${name} (${vkBuf.length} bytes) ===`);
    const updateResult = await invoke(VERIFIER, "update_vk", [
      new Address(admin).toScVal(),
      xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("ComplianceCredential")]),
      xdr.ScVal.scvBytes(vkBuf),
    ]);
    console.log("update_vk:", updateResult.ok ? "OK" : updateResult.error);
    if (!updateResult.ok) continue;

    const { proof, pis } = buildValidProof(4);
    const verifyResult = await invoke(VERIFIER, "verify_compliance_proof", [
      xdr.ScVal.scvBytes(proof),
      xdr.ScVal.scvVec(pis.map(b => xdr.ScVal.scvBytes(b))),
    ]);
    console.log("verify_compliance_proof:", verifyResult.ok ? JSON.stringify(verifyResult.value) : verifyResult.error);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
