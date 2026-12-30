import { sleep } from './logger.mjs';
import { httpFetch } from './http.mjs';

export class DataRepo {
  constructor({ repo, token, branch = 'main' }) {
    this.repo = repo;
    this.token = token;
    this.branch = branch;
  }

  async request(path, options = {}) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${this.token}`,
      'User-Agent': 'mail-code-bot',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };
    return httpFetch(`https://api.github.com${path}`, { ...options, headers });
  }

  async getFile(filePath) {
    const res = await this.request(`/repos/${this.repo}/contents/${filePath}?ref=${this.branch}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET ${filePath} failed: ${res.status}`);
    const json = await res.json();
    const content = Buffer.from(json.content || '', 'base64').toString('utf8');
    return { content, sha: json.sha };
  }

  async getJson(filePath, fallback) {
    const file = await this.getFile(filePath);
    if (!file) return fallback;
    try {
      return JSON.parse(file.content);
    } catch {
      return fallback;
    }
  }

  async putFile(filePath, text, message) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await this.getFile(filePath);
      const body = {
        message,
        content: Buffer.from(text, 'utf8').toString('base64'),
        branch: this.branch,
      };
      if (current) body.sha = current.sha;
      const res = await this.request(`/repos/${this.repo}/contents/${filePath}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (res.ok) return res.json();
      if (res.status === 409 || res.status === 422) {
        await sleep(1000 + attempt * 1000);
        continue;
      }
      const textErr = await res.text().catch(() => '');
      throw new Error(`PUT ${filePath} failed: ${res.status} ${textErr.slice(0, 160)}`);
    }
    throw new Error(`PUT ${filePath} failed after retries`);
  }

  async putJson(filePath, value, message) {
    return this.putFile(filePath, JSON.stringify(value, null, 2) + '\n', message);
  }
}
