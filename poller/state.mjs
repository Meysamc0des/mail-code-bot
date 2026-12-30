import { log } from './logger.mjs';

export class StateStore {
  constructor(dataRepo) {
    this.repo = dataRepo;
    this.state = { accounts: {} };
    this.dirty = false;
    this.saving = null;
  }

  async load() {
    const loaded = await this.repo.getJson('state.json', { accounts: {} });
    this.state = loaded && typeof loaded === 'object' ? loaded : { accounts: {} };
    if (!this.state.accounts || typeof this.state.accounts !== 'object') this.state.accounts = {};
  }

  account(id) {
    if (!this.state.accounts[id]) this.state.accounts[id] = {};
    const acct = this.state.accounts[id];
    if (!acct.conversations) acct.conversations = {};
    if (!Array.isArray(acct.seen)) acct.seen = [];
    if (!acct.imap) acct.imap = {};
    return acct;
  }

  isSeen(id, msgHash) {
    return this.account(id).seen.includes(msgHash);
  }

  markSeen(id, msgHash) {
    const acct = this.account(id);
    if (!acct.seen.includes(msgHash)) {
      acct.seen.push(msgHash);
      if (acct.seen.length > 1500) acct.seen = acct.seen.slice(-1500);
      this.dirty = true;
    }
  }

  setConversation(id, convId, sig, order) {
    const acct = this.account(id);
    acct.conversations[convId] = { sig, order };
    this.dirty = true;
  }

  setInitialized(id) {
    const acct = this.account(id);
    acct.initialized = true;
    this.dirty = true;
  }

  async save() {
    if (!this.dirty) return;
    if (this.saving) {
      await this.saving;
      return this.save();
    }
    this.dirty = false;
    const payload = JSON.stringify(this.state, null, 2) + '\n';
    this.saving = (async () => {
      try {
        await this.repo.putFile('state.json', payload, 'update state');
        log('state saved');
      } catch (e) {
        this.dirty = true;
        log('state save failed:', e.message);
      }
    })();
    await this.saving;
    this.saving = null;
    if (this.dirty) return this.save();
  }
}
