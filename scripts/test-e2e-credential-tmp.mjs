import {
  Keypair,
  Networks,
  TransactionBuilder,
  Operation,
  Address,
  Contract,
  xdr,
  nativeToScVal,
  scValToNative,
  BASE_FEE,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import crypto from "crypto";

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;
const REGISTRY = "CDL6P4DNXZRHZGGCEONCAXV3ASDOJM3OVRVEAQLCJDYZCOQVPA7H3H6Z";
const soroban = new StellarRpc.Server(RPC_URL);
const SECRET = process.env.STELLAR_SECRET;
const kp = Keypair.fromSecret(SECRET);

async function main() {
  console.log("Calling /api/prove/credential...");
  const credentialSecret = "0x" + crypto.randomBytes(32).toString("hex");
  const resp = await fetch("http://localhost:3000/api/prove/credential", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kycProvider: "coinbase",
      riskScore: 20,
      sourceOfFunds: "salary",
      country: "US",
      credentialSecret,
    }),
  });
  const data = await resp.json();
  if (!data.success) {
    console.error("Proof generation failed:", data);
    process.exit(1);
  }
  console.log("Proof generated. Submitting register_credential on-chain...");

  const proofBuf = Buffer.from(data.proof, "hex");
  const publicInputs = data.publicInputs.map(h => Buffer.from(h, "hex"));

  const account = await soroban.getAccount(kp.publicKey());
  const contract = new Contract(REGISTRY);

  const proofScVal = xdr.ScVal.scvBytes(proofBuf);
  const pisScVal = xdr.ScVal.scvVec(publicInputs.map(b => xdr.ScVal.scvBytes(b)));
  const callerScVal = new Address(kp.publicKey()).toScVal();

  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call("register_credential", callerScVal, proofScVal, pisScVal))
    .setTimeout(30)
    .build();

  const sim = await soroban.simulateTransaction(tx);
  if (StellarRpc.Api.isSimulationError(sim)) {
    console.error("SIMULATION FAILED:", sim.error);
    process.exit(1);
  }
  console.log("Simulation succeeded. Preparing + signing...");
  tx = StellarRpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);

  const send = await soroban.sendTransaction(tx);
  console.log("Submitted:", send.hash, send.status);
  if (send.status === "ERROR") {
    console.error(JSON.stringify(send, null, 2));
    process.exit(1);
  }

  let status;
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 2000));
    status = await soroban.getTransaction(send.hash);
    if (status.status !== "NOT_FOUND") break;
  }
  console.log("Final status:", status.status);
  if (status.status === "SUCCESS") {
    console.log("Return value:", scValToNative(status.returnValue));
    console.log("\n✅ END-TO-END CREDENTIAL REGISTRATION SUCCEEDED");
  } else {
    console.error("FAILED:", JSON.stringify(status, null, 2));
    process.exit(1);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
