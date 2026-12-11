// Selective ladder rider for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Thesis (from the dev window's own data): 28 of 35 completers finish in the
// same slot they are created -- untradable. The 7 slow completers all show the
// same early tape by trade ~7-15: >= ~10 SOL bought, >= 5 distinct buyers,
// price >= 1.5x create, real SOL >= ~10. Buying every coin and laddering into
// it loses ~22% per coin (the ladder buys heaviest into pumps that then dump).
// So: enter ONLY coins whose early tape already looks like a slow completer,
// buy a capped stake in a few batches, take half off at +100%, and let the
// rest ride to completion (the harness closes it) under a trailing stop, a
// stop-loss, a stale exit and a max hold. A pure function of the batches it
// is fed: no clock, no randomness, no I/O.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Trades seen before a first buy may be decided. */
  minTrades: number;
  /** Lamports bought by others before entry (creator excluded from buyers, not from bought). */
  minBoughtLamports: number;
  /** Distinct non-creator buyers seen before entry. */
  minBuyers: number;
  /** Price now over the create price, as bps, at least. */
  minRunupBps: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator buy seen before entry, at least (lamports). 0 disables. */
  minMaxBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Lamports to aim for per coin in total. */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Batches over which adds may be sent after the trigger batch. */
  addBatches: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** Lamports per add (each still capped at 1% of real SOL). 0 = fill the remaining stake. */
  addLamports: number;
  /** An add needs the price at most this far (bps) over the create price. */
  maxAddRunupBps: number;
  /** Slippage allowed on buys (bps): a buy whose price jumps more than this in the latency is refused. */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Exit when the position is worth this much over its cost (bps). 0 disables. */
  tp2Bps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Dead-money exit: exit when the position is not up at least deadMoneyBps after deadMoneySlots. 0 disables. */
  deadMoneySlots: number;
  deadMoneyBps: number;
  /** Breakeven stop: once the position's best value is up at least beArmBps, exit if it falls back to cost. 0 disables. */
  beArmBps: number;
  /** Whale-sell exit: exit when a single non-creator sell of at least this many lamports arrives while held. 0 disables. */
  bigSellLamports: number;
}

export const DEFAULT_PARAMS: Params = {
  // Swept on the dev window (9 stages, 7 fail keys): best config +2.46 SOL
  // (fail key 11; +2.01..+2.46 across keys, +1.99 on the phase default key).
  // Neighbors form a plateau (tp1 32500: +2.09, tp1 35000: +2.46, tp1 37500: +0.55),
  // and the result stays positive (+1.00) even without the single best trip.
  minTrades: 10,
  minBoughtLamports: 15_000_000_000,
  minBuyers: 8,
  minRunupBps: 20_000,
  maxSellRatioBps: 5_000,
  minMaxBuyLamports: 4_000_000_000,
  minRealSol: 1_000_000_000,
  maxRealSol: 60_000_000_000,
  skipDevSold: true,
  stakeLamports: 400_000_000,
  minBuyLamports: 10_000_000,
  addBatches: 3,
  addStepBps: 2_000,
  addDelay: 2,
  addLamports: 0,
  maxAddRunupBps: 35_000,
  buySlippageBps: 1_000,
  tp1Bps: 35_000,
  tp1PartBps: 7_000,
  tp2Bps: 0,
  slBps: 1_500,
  trailArmBps: 100_000,
  trailBps: 4_000,
  maxHold: 30_000,
  exitOnDevSell: true,
  staleSlots: 3_000,
  deadMoneySlots: 150,
  deadMoneyBps: 2_000,
  beArmBps: 0,
  bigSellLamports: 0,
};

const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  /** Largest single non-creator buy seen (lamports). */
  maxBuy: bigint;
  /** A whale sell (>= bigSellLamports) arrived in the latest batch and has not been acted on. */
  bigSell: boolean;
  devSold: boolean;
  lastTradeSlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
  buysSent: number;
  spentSent: bigint;
  /** Batches since the trigger batch in which an add may still be sent. */
  addsLeft: number;
  triggered: boolean;
  /** Decision price (vq, vt) of the last buy sent, and its slot. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (coins.has(e.mint)) continue;
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          maxBuy: 0n,
          bigSell: false,
          devSold: false,
          lastTradeSlot: e.slot,
          done: false,
          complete: false,
          buysSent: 0,
          spentSent: 0n,
          addsLeft: 0,
          triggered: false,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (!isDev) {
            c.buyers.add(e.user);
            if (sol > c.maxBuy) c.maxBuy = sol;
          }
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          if (P.bigSellLamports > 0 && sol >= BigInt(P.bigSellLamports)) c.bigSell = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  /** Price now over the create price, in bps (10000 = 1.0x). */
  function runupBps(c: Coin, vq: bigint, vt: bigint): bigint {
    if (vt <= 0n || c.vq0 <= 0n) return 0n;
    return (vq * c.vt0 * BPS) / (vt * c.vq0);
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status === 'filled' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
            tookTp1: false,
          });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false };
          held.set(mint, h);
        }
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        const value = sellValue(pos.token_amount, cv.virtual_quote_reserves, cv.virtual_token_reserves) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) {
            const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = value;
              if (c !== undefined) c.done = true;
              continue;
            }
          }
          if (P.tp2Bps > 0 && value * BPS >= basis * (BPS + BigInt(P.tp2Bps))) exit = true;
          const sl = P.beArmBps > 0 && h.best * BPS >= basis * (BPS + BigInt(P.beArmBps)) ? 0n : BigInt(P.slBps);
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (P.deadMoneySlots > 0 && state.slot - h.openedSlot >= P.deadMoneySlots && value * BPS < basis * (BPS + BigInt(P.deadMoneyBps))) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
          if (c.bigSell) {
            exit = true;
            c.bigSell = false;
          }
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries and adds.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      // Keep a small reserve so exits can always pay their tx fee.
      const reserve = 10_000_000n;
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && P.skipDevSold) {
          c.done = true;
          continue;
        }
        const runup = runupBps(c, curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const isAdd = c.buysSent > 0;
        if (!isAdd) {
          // Trigger: the slow-completer early tape.
          if (c.trades < P.minTrades) continue;
          if (c.bought < BigInt(P.minBoughtLamports)) continue;
          if (c.buyers.size < P.minBuyers) continue;
          if (c.maxBuy < BigInt(P.minMaxBuyLamports)) continue;
          if (runup < BigInt(P.minRunupBps)) continue;
          if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
          const rq = curve.real_quote_reserves;
          if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
          if (open >= state.hello.caps.max_open_positions) continue;
          c.triggered = true;
          c.addsLeft = P.addBatches;
        } else {
          if (c.addsLeft <= 0) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
          if (state.slot - c.lastBuySlot < P.addDelay) continue;
          if (runup > BigInt(P.maxAddRunupBps)) continue;
          // Momentum confirmation: the price must have risen since the last buy.
          if (P.addStepBps > 0 && curve.virtual_quote_reserves * c.lastBuyVt * BPS < c.lastBuyVq * curve.virtual_token_reserves * BigInt(10_000 + P.addStepBps)) continue;
          if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
          c.addsLeft -= 1;
        }
        const room = stake - c.spentSent;
        if (room < minBuy) {
          if (!isAdd) c.done = true;
          continue;
        }
        const maxBuy = state.maxBuyLamports(c.mint);
        let amount = room < maxBuy ? room : maxBuy;
        if (isAdd && P.addLamports > 0 && BigInt(P.addLamports) < amount) amount = BigInt(P.addLamports);
        if (amount < minBuy) continue;
        if (free - reserve < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        c.lastBuySlot = state.slot;
        if (!isAdd) open += 1;
      }
      return orders;
    },
  };
}
