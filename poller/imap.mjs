import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import crypto from 'node:crypto';
import { log, sleep, maskEmail } from './logger.mjs';
import { extractFirefoxCode } from './firefox.mjs';
import { sendTelegramCode } from './telegram.mjs';

const sha1 = (value) => crypto.createHash('sha1').update(String(value)).digest('hex');

export class ImapWorker {
  constructor({ account, state, telegram, intervalMs = 10000, staggerMs = 0 }) {
    this.account = account;
    this.id = account.id;
    this.email = account.email;
    this.password = account.password;
    this.host = account.host || 'imap.gmail.com';
    this.port = Number(account.port) || 993;
    this.state = state;
    this.telegram = telegram;
    this.intervalMs = intervalMs;
    this.staggerMs = staggerMs;
    this.label = `imap:${maskEmail(this.email)}`;
    this.client = null;
    this.running = false;
    this.loopPromise = null;
    this.failCount = 0;
  }

  start() {
    this.running = true;
    this.loopPromise = this.loop();
    return this;
  }

  async stop() {
    this.running = false;
    try {
      this.client?.close();
    } catch {}
    if (this.loopPromise) await this.loopPromise.catch(() => {});
  }

  async wait(ms) {
    const until = Date.now() + ms;
    while (this.running && Date.now() < until) {
      await sleep(Math.min(500, Math.max(1, until - Date.now())));
    }
  }

  async connect() {
    if (this.client) {
      try {
        this.client.close();
      } catch {}
    }
    this.client = new ImapFlow({
      host: this.host,
      port: this.port,
      secure: true,
      auth: { user: this.email, pass: this.password },
      logger: false,
      socketTimeout: 60000,
      greetingTimeout: 20000,
    });
    this.client.on('error', (e) => log(`[${this.label}] imap error: ${String(e.message).slice(0, 120)}`));
    await this.client.connect();
    log(`[${this.label}] connected`);
  }

  async loop() {
    if (this.staggerMs) await this.wait(this.staggerMs);
    while (this.running) {
      const started = Date.now();
      try {
        if (!this.client || !this.client.usable) await this.connect();
        await this.pollOnce();
        this.failCount = 0;
      } catch (e) {
        log(`[${this.label}] error: ${String(e.message || e).slice(0, 200)}`);
        try {
          this.client?.close();
        } catch {}
        this.client = null;
        await this.wait(Math.min(5 * 60 * 1000, 15000 * 2 ** Math.min(this.failCount++, 5)));
        continue;
      }
      await this.wait(Math.max(2000, this.intervalMs - (Date.now() - started)));
    }
    try {
      this.client?.close();
    } catch {}
  }

  async pollOnce() {
    const client = this.client;
    const lock = await client.getMailboxLock('INBOX');
    try {
      const acct = this.state.account(this.id);
      const mailbox = client.mailbox;
      const uidValidity = String(mailbox.uidValidity);
      const uidNext = Number(mailbox.uidNext);
      let stateImap = acct.imap;
      if (!stateImap || stateImap.uidValidity !== uidValidity || typeof stateImap.lastUid !== 'number') {
        stateImap = { uidValidity, lastUid: uidNext - 1 };
        acct.imap = stateImap;
        this.state.dirty = true;
        log(`[${this.label}] mailbox initialized at uid ${stateImap.lastUid}`);
        await this.state.save();
        return;
      }
      const fromUid = stateImap.lastUid + 1;
      let maxUid = stateImap.lastUid;
      for await (const msg of client.fetch(`${fromUid}:*`, { uid: true, source: true, envelope: true })) {
        if (!msg || !msg.uid || msg.uid < fromUid) continue;
        maxUid = Math.max(maxUid, msg.uid);
        let parsed = null;
        try {
          parsed = await simpleParser(msg.source);
        } catch (e) {
          log(`[${this.label}] parse failed: ${String(e.message).slice(0, 120)}`);
          continue;
        }
        const from = parsed.from?.text || '';
        const subject = parsed.subject || '';
        const text = parsed.text || (parsed.html ? String(parsed.html).replace(/<[^>]+>/g, ' ') : '');
        const code = extractFirefoxCode({ from, subject, text });
        if (!code) continue;
        const hash = sha1(`imap:${this.id}:${msg.uid}`);
        if (this.state.isSeen(this.id, hash)) continue;
        try {
          await sendTelegramCode({ token: this.telegram.token, chatId: this.telegram.chatId, code });
          this.state.markSeen(this.id, hash);
          log(`[${this.label}] firefox code sent to telegram`);
        } catch (e) {
          log(`[${this.label}] telegram send failed: ${String(e.message).slice(0, 160)}`);
          maxUid = Math.min(maxUid, msg.uid - 1);
          break;
        }
      }
      if (maxUid !== stateImap.lastUid) {
        stateImap.lastUid = maxUid;
        this.state.dirty = true;
      }
      await this.state.save();
    } finally {
      lock.release();
    }
  }
}
