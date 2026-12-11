// Live XRPL TESTNET smoke test (funds throw-away wallets via the faucet; no real value).
// Run: npx vite-node scripts/testnet-smoke.ts
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Client } from 'xrpl';
import { adaptClient, XrplMarket } from '../src/lib/sentinel/market';
import { buildLadderPlan, checkBatchEnabled, executeLadder, cancelOffers, summarizePlan } from '../src/lib/sentinel/ladder';

async function main() {
  const raw = new Client('wss://s.altnet.rippletest.net:51233');
  await raw.connect();
  const c = adaptClient(raw);
  const { wallet: issuer } = await raw.fundWallet();
  const { wallet } = await raw.fundWallet();
  console.log('wallet', wallet.address, 'issuer', issuer.address);
  const quote = { currency: 'RLUSD', issuer: issuer.address };
  const w = { address: wallet.address, sign: (tx: any) => wallet.sign(tx) };
  const market = new XrplMarket({ client: c, network: 'testnet', address: wallet.address, quote });
  console.log('batch', await checkBatchEnabled(c));
  console.log('fee', await market.txFeeXrp(), 'acct', JSON.stringify(await market.account()));
  const plan = buildLadderPlan({ side: 'sell', totalXrp: 40, rungs: 4, mid: 2, stepBps: 10 }, { reserveIncXrp: 0.2, feeXrp: 0.00001 });
  console.log(summarizePlan(plan, quote));
  const r = await executeLadder(c, w, plan, { quote, batchMode: 'allOrNothing', lastLedgerOffset: 20, batchAvailable: await market.batchEnabled() });
  console.log('ladder result', JSON.stringify(r));
  const offers = await market.openOffers();
  console.log('open offers', offers.length, offers.map(o => o.seq));
  const top = await market.bookTop().catch((e) => String(e));
  console.log('bookTop', JSON.stringify(top));
  const routes = await market.quoteRoutes('buy', 5, 2);
  console.log('routes', JSON.stringify(routes));
  const cx = await cancelOffers(c, w, offers.map(o => o.seq), 20);
  console.log('cancel', JSON.stringify(cx), 'left', (await market.openOffers()).length);
  // sequential fallback path, live
  const r2 = await executeLadder(c, w, plan, { quote, batchMode: 'allOrNothing', lastLedgerOffset: 20, batchAvailable: { enabled: false, detail: 'forced' } });
  console.log('sequential', r2.mode, r2.offerSequences.length, (await market.openOffers()).length);
  const cx2 = await cancelOffers(c, w, (await market.openOffers()).map(o => o.seq), 20);
  console.log('cancel2', JSON.stringify(cx2), 'left', (await market.openOffers()).length);
  await raw.disconnect();
}
main().then(() => process.exit(0), (e) => { process.stderr.write(String(e) + "\n"); process.exit(1); });
