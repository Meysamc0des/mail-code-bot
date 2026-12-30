import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { log, sleep, maskEmail } from './logger.mjs';
import { extractFirefoxCode } from './firefox.mjs';
import { sendTelegramCode } from './telegram.mjs';

const INBOX_URL = 'https://mail.proton.me/u/0/inbox';
const CATEGORIES = ['primary', 'social', 'promotions', 'newsletters'];
const INBOX_SELECTOR = '[data-testid="navigation-link:inbox"], [data-testid^="message-item:"], [data-testid="mailbox"]';
const LOGIN_SELECTOR = 'input#username, input#password, input[type="password"]';

const sha1 = (value) => crypto.createHash('sha1').update(String(value)).digest('hex');
const sigOf = (item) => sha1(`${item.order}|${item.text}`).slice(0, 12);

function cleanBody(text) {
  if (!text) return '';
  return String(text)
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line && line !== 'Loading')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^Loading\s+/, '')
    .trim();
}

function cleanSender(sender) {
  return String(sender || '')
    .replace(/Stored with zero-access encryption/gi, '')
    .replace(/Sent by you with end-to-end encryption to verified recipient/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class ProtonWorker {
  constructor({ account, state, telegram, intervalMs = 10000, staggerMs = 0 }) {
    this.account = account;
    this.id = account.id;
    this.email = account.email;
    this.password = account.password;
    this.state = state;
    this.telegram = telegram;
    this.intervalMs = intervalMs;
    this.staggerMs = staggerMs;
    this.label = `proton:${maskEmail(this.email)}`;
    this.profileDir = path.join(os.tmpdir(), 'mail-code-bot-profiles', this.id);
    this.ctx = null;
    this.page = null;
    this.running = false;
    this.loopPromise = null;
    this.cycle = 0;
    this.failCount = 0;
  }

  start() {
    this.running = true;
    this.loopPromise = this.loop();
    return this;
  }

  async stop() {
    this.running = false;
    if (this.loopPromise) await this.loopPromise.catch(() => {});
  }

  async wait(ms) {
    const until = Date.now() + ms;
    while (this.running && Date.now() < until) {
      await sleep(Math.min(500, Math.max(1, until - Date.now())));
    }
  }

  async cleanup() {
    try {
      if (this.ctx) await this.ctx.close();
    } catch {}
    this.ctx = null;
    this.page = null;
  }

  async loop() {
    if (this.staggerMs) await this.wait(this.staggerMs);
    while (this.running) {
      const started = Date.now();
      try {
        if (!this.ctx || !this.page || this.page.isClosed()) await this.launch();
        await this.pollOnce();
        this.failCount = 0;
      } catch (e) {
        const code = e.code || '';
        log(`[${this.label}] error${code ? ' (' + code + ')' : ''}: ${String(e.message || e).slice(0, 260)}`);
        await this.cleanup();
        let backoff = Math.min(5 * 60 * 1000, 15000 * 2 ** Math.min(this.failCount++, 5));
        if (code === 'CHALLENGE') backoff = 10 * 60 * 1000;
        if (code === 'BAD_CREDS') backoff = 30 * 60 * 1000;
        await this.wait(backoff);
        continue;
      }
      await this.wait(Math.max(2000, this.intervalMs - (Date.now() - started)));
    }
    await this.cleanup();
  }

  async launch() {
    fs.mkdirSync(this.profileDir, { recursive: true });
    const args = [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-sandbox',
    ];
    const options = { headless: true, viewport: { width: 1366, height: 850 }, args, locale: 'en-US' };
    try {
      this.ctx = await chromium.launchPersistentContext(this.profileDir, { ...options, channel: 'chrome' });
    } catch (e) {
      log(`[${this.label}] system chrome unavailable (${String(e.message).slice(0, 80)}), using bundled chromium`);
      this.ctx = await chromium.launchPersistentContext(this.profileDir, options);
    }
    this.page = this.ctx.pages()[0] ?? (await this.ctx.newPage());
    this.page.setDefaultTimeout(15000);
    log(`[${this.label}] browser launched`);
  }

  async ensureInbox() {
    const page = this.page;
    if (!page.url().includes('mail.proton.me')) {
      await page.goto(INBOX_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    }
    for (let i = 0; i < 60 && this.running; i++) {
      const ready = await page.locator(INBOX_SELECTOR).count().catch(() => 0);
      const loginVisible = await page.locator(LOGIN_SELECTOR).count().catch(() => 0);
      if (ready && page.url().includes('/u/')) return;
      if (loginVisible) {
        await this.login();
        return;
      }
      await page.waitForTimeout(1000);
    }
    throw new Error('inbox not reachable; url=' + page.url());
  }

  async login() {
    const page = this.page;
    log(`[${this.label}] logging in...`);
    const username = page.locator('input#username, input[name="username"], input[autocomplete="username"]').first();
    const password = page.locator('input#password, input[name="password"], input[type="password"]').first();
    for (let i = 0; i < 15 && this.running; i++) {
      if ((await password.isVisible().catch(() => false)) || (await username.isVisible().catch(() => false))) break;
      await page.waitForTimeout(1000);
    }
    if (await username.isVisible().catch(() => false)) {
      await username.fill(this.email).catch(() => {});
      await page.getByRole('button', { name: /continue|sign in|next/i }).first().click().catch(() => {});
      await page.waitForTimeout(2500);
    }
    if (await password.isVisible().catch(() => false)) {
      await password.fill(this.password).catch(() => {});
      await page.getByRole('button', { name: /sign in|continue|unlock|log in/i }).first().click().catch(() => {});
      log(`[${this.label}] login submitted`);
    } else {
      const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      log(`[${this.label}] login fields not found: ${text}`);
    }
    for (let i = 0; i < 45 && this.running; i++) {
      await page.waitForTimeout(2000);
      const ready = await page.locator(INBOX_SELECTOR).count().catch(() => 0);
      if (ready && page.url().includes('/u/')) {
        log(`[${this.label}] logged in`);
        return;
      }
      const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);
      if (/captcha|verify|verification|two-factor|authenticator|recovery|human/i.test(text)) {
        const err = new Error('login challenge required');
        err.code = 'CHALLENGE';
        throw err;
      }
      if (/incorrect|wrong password|invalid password|try again/i.test(text)) {
        const err = new Error('bad credentials');
        err.code = 'BAD_CREDS';
        throw err;
      }
    }
    throw new Error('login timed out; url=' + page.url());
  }

  async selectTab(cat) {
    const tab = this.page.locator(`a[data-testid^="category-tab-"][href$="#category=${cat}"]`).first();
    if (await tab.count()) {
      const selected = await tab.getAttribute('aria-selected').catch(() => null);
      if (selected !== 'true') {
        await tab.click({ timeout: 5000 }).catch(() => {});
        await this.page.waitForTimeout(1300);
      }
    }
  }

  async scrapeCategory(cat) {
    const page = this.page;
    await this.selectTab(cat);
    for (let i = 0; i < 10; i++) {
      const loading = await page.locator('[data-testid="message-list-loading"], [data-testid="skeleton-loader"]').count().catch(() => 0);
      if (!loading) break;
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(350);
    const items = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="message-item:"]')).map((el) => ({
        id: el.getAttribute('data-element-id'),
        order: el.getAttribute('data-testorder') || '',
        testid: el.getAttribute('data-testid') || '',
        unread: el.classList.contains('unread'),
        text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
      })),
    );
    return items.filter((item) => item.id && item.id !== 'undefined');
  }

  async backToInbox() {
    const page = this.page;
    await page.goto(INBOX_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await page.waitForSelector(INBOX_SELECTOR, { timeout: 40000 }).catch(() => {});
    await page.waitForTimeout(1200);
  }

  async pollOnce() {
    await this.ensureInbox();
    const acct = this.state.account(this.id);
    this.cycle++;
    const cats = !acct.initialized || this.cycle % 6 === 0 ? CATEGORIES : ['primary'];
    const changed = [];
    for (const cat of cats) {
      const items = await this.scrapeCategory(cat);
      for (const item of items) {
        const sig = sigOf(item);
        const prev = acct.conversations[item.id];
        if (!acct.initialized) changed.push({ cat, item, sig, seed: true });
        else if (!prev || prev.sig !== sig) changed.push({ cat, item, sig, seed: false });
      }
    }
    if (!changed.length) {
      if (!acct.initialized) {
        this.state.setInitialized(this.id);
        await this.state.save();
        log(`[${this.label}] seeded (empty inbox)`);
      }
      return;
    }
    for (const ch of changed) {
      if (!this.running) break;
      await this.processConversation(ch);
    }
    if (!this.state.account(this.id).initialized) {
      this.state.setInitialized(this.id);
      await this.state.save();
      log(`[${this.label}] seeding complete`);
    }
  }

  async processConversation(ch) {
    const page = this.page;
    if (!page.url().includes('/u/')) await this.backToInbox();
    await this.selectTab(ch.cat);
    let item = page.locator(`[data-element-id="${ch.item.id}"]`).first();
    if (!(await item.count())) {
      await this.backToInbox();
      await this.selectTab(ch.cat);
      item = page.locator(`[data-element-id="${ch.item.id}"]`).first();
      if (!(await item.count())) {
        log(`[${this.label}] conversation vanished, skipping`);
        this.state.setConversation(this.id, ch.item.id, ch.sig, ch.item.order);
        await this.state.save();
        return;
      }
    }
    await item.click();
    await page.waitForSelector('[data-testid="conversation-header:subject"]', { timeout: 25000 });
    await page.waitForTimeout(1800);
    const subject = (await page.locator('[data-testid="conversation-header:subject"]').innerText().catch(() => '')).trim();
    const views = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="message-view-"]')).map((el) => {
        const senderEl = el.querySelector('[data-testid="recipients:sender"]');
        const aria = (senderEl?.getAttribute('aria-label') || '').replace(/^More details about\s+/i, '').trim();
        return {
          msgId: el.getAttribute('data-message-id'),
          sender: aria || (senderEl?.innerText || '').replace(/\s+/g, ' ').trim(),
          hasAttachments: !!el.querySelector('[data-testid="message-attachments"]'),
        };
      }),
    );
    let allOk = true;
    for (const view of views) {
      if (!view.msgId) continue;
      const hash = sha1(view.msgId);
      if (this.state.isSeen(this.id, hash)) continue;
      if (ch.seed) {
        this.state.markSeen(this.id, hash);
        continue;
      }
      let bodyText = '';
      try {
        const frame = page.frameLocator(`[data-message-id="${view.msgId}"] iframe[data-testid="content-iframe"]`);
        bodyText = await frame.locator('body').innerText({ timeout: 8000 });
      } catch (e) {
        log(`[${this.label}] body extract failed: ${String(e.message).slice(0, 120)}`);
        allOk = false;
        continue;
      }
      const code = extractFirefoxCode({ from: cleanSender(view.sender), subject, text: cleanBody(bodyText) });
      if (!code) {
        this.state.markSeen(this.id, hash);
        continue;
      }
      try {
        await sendTelegramCode({ token: this.telegram.token, chatId: this.telegram.chatId, code });
        this.state.markSeen(this.id, hash);
        log(`[${this.label}] firefox code sent to telegram`);
      } catch (e) {
        allOk = false;
        log(`[${this.label}] telegram send failed: ${String(e.message).slice(0, 160)}`);
      }
    }
    if (ch.item.unread) {
      try {
        const btn = page.getByRole('button', { name: /mark as unread/i }).first();
        if (await btn.count()) {
          await btn.click({ timeout: 3000 });
          await page.waitForTimeout(600);
        }
      } catch {}
    }
    if (allOk) this.state.setConversation(this.id, ch.item.id, ch.sig, ch.item.order);
    await this.state.save();
    await this.backToInbox();
  }
}
