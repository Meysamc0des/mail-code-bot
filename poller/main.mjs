import crypto from 'node:crypto';
import os from 'node:os';
import { log, sleep, maskEmail } from './logger.mjs';
import { DataRepo } from './data.mjs';
import { StateStore } from './state.mjs';
import { ProtonWorker } from './proton.mjs';
import { ImapWorker } from './imap.mjs';

const DATA_REPO = process.env.DATA_REPO;
const DATA_TOKEN = process.env.DATA_TOKEN;
const TELEGRAM = { token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID };
const POLL_MS = Number(process.env.POLL_MS || 10000);
const RUN_MINUTES = Number(process.env.RUN_MINUTES || 335);

if (!DATA_REPO || !DATA_TOKEN || !TELEGRAM.token || !TELEGRAM.chatId) {
  log('missing required env vars (DATA_REPO, DATA_TOKEN, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID)');
  process.exit(1);
}

const dataRepo = new DataRepo({ repo: DATA_REPO, token: DATA_TOKEN });
const state = new StateStore(dataRepo);
const workers = new Map();

const configHash = (account) =>
  crypto
    .createHash('sha1')
    .update(JSON.stringify([account.id, account.provider || 'proton', account.email, account.password, account.host || '', account.port || '', account.enabled !== false]))
    .digest('hex')
    .slice(0, 12);

async function syncWorkers() {
  const data = await dataRepo.getJson('accounts.json', { accounts: [] });
  const accounts = (data.accounts || []).filter((a) => a && a.enabled !== false && a.email && a.password && a.id);
  const desired = new Map(accounts.map((a) => [a.id, a]));

  for (const [id, entry] of Array.from(workers)) {
    const next = desired.get(id);
    if (!next || configHash(next) !== entry.hash) {
      log(`stopping worker for ${maskEmail(entry.email)}`);
      workers.delete(id);
      entry.worker.stop().catch(() => {});
    }
  }

  let index = workers.size;
  for (const [id, account] of desired) {
    if (workers.has(id)) continue;
    const common = { account, state, telegram: TELEGRAM, intervalMs: POLL_MS, staggerMs: 2000 * index++ };
    const isImap = ['imap', 'gmail', 'outlook', 'yahoo'].includes(account.provider);
    const worker = isImap ? new ImapWorker(common) : new ProtonWorker(common);
    workers.set(id, { worker, hash: configHash(account), email: account.email });
    worker.start();
    log(`started ${account.provider || 'proton'} worker for ${maskEmail(account.email)}`);
  }
}

let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

async function writeStatus() {
  try {
    await dataRepo.putJson('status.json', { lastPollAt: new Date().toISOString(), accounts: workers.size, host: os.hostname() }, 'update status');
  } catch (e) {
    log('status write failed:', String(e.message).slice(0, 120));
  }
}

log(`poller starting: poll=${POLL_MS}ms run=${RUN_MINUTES}min`);
for (let attempt = 1; ; attempt++) {
  try {
    await state.load();
    await syncWorkers();
    break;
  } catch (e) {
    log('startup sync failed:', String(e.message).slice(0, 160));
    if (attempt >= 10) {
      log('giving up at startup');
      process.exit(1);
    }
    await sleep(Math.min(30000, 3000 * attempt));
  }
}

await writeStatus();
const endAt = Date.now() + RUN_MINUTES * 60 * 1000;
let lastSync = Date.now();
let lastStatus = Date.now();
while (!stopping && Date.now() < endAt) {
  await sleep(2000);
  if (Date.now() - lastSync > 60000) {
    lastSync = Date.now();
    try {
      await syncWorkers();
    } catch (e) {
      log('account sync failed:', String(e.message).slice(0, 160));
    }
  }
  if (Date.now() - lastStatus > 5 * 60 * 1000) {
    lastStatus = Date.now();
    await writeStatus();
  }
}

log('shutting down workers...');
await Promise.all(Array.from(workers.values()).map((entry) => entry.worker.stop().catch(() => {})));
await state.save();
log('poller stopped');
