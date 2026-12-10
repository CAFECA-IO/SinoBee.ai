/** One storage-keeper pass (or `--loop`): store pending objects on Boltchain, renew, cancel, close; while paused, bring objects home. */
import "dotenv/config";
import { config } from "../src/lib/config";
import { keeperTick, storageStatus } from "../src/lib/boltchain/keeper";

async function main() {
  if (!config.boltchain.enabled && !config.boltchain.reachable) {
    console.error("Boltchain storage is paused and no node is configured: nothing to do");
    process.exit(1);
  }
  do {
    await keeperTick();
    if (!process.argv.includes("--loop")) break;
    await new Promise((r) => setTimeout(r, 30_000));
  } while (true);
  console.log(JSON.stringify(await storageStatus(), (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  process.exit(0);
}
main();
