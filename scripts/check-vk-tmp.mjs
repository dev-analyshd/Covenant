import {
  Keypair, Networks, TransactionBuilder, BASE_FEE, Contract, scValToNative,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;
const REGISTRY = "CDFXMJBKA6BWKV7ID2AEHBWGCLFO3IQE3KKKV4GGUAKFXFMT47JQJA3S";
const soroban = new StellarRpc.Server(RPC_URL);
const SECRET = process.env.STELLAR_SECRET;
const kp = Keypair.fromSecret(SECRET);

async function main() {
  const account = await soroban.getAccount(kp.publicKey());
  const contract = new Contract(REGISTRY);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call("srs_is_testnet"))
    .setTimeout(30)
    .build();
  const sim = await soroban.simulateTransaction(tx);
  if (StellarRpc.Api.isSimulationError(sim)) {
    console.error("SIM ERROR:", sim.error);
    process.exit(1);
  }
  console.log("srs_is_testnet result:", scValToNative(sim.result.retval));
}
main().catch(e => { console.error(e); process.exit(1); });
