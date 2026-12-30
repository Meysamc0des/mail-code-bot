import { httpFetch } from './http.mjs';

const token = process.env.GH_TOKEN;
const repo = process.env.GH_REPO;
if (!token || !repo) {
  console.log('heartbeat skipped: missing GH_TOKEN/GH_REPO');
  process.exit(0);
}
const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'mail-code-bot',
  'Content-Type': 'application/json',
};
const file = 'heartbeat.json';
let sha = null;
try {
  const res = await httpFetch(`https://api.github.com/repos/${repo}/contents/${file}`, { headers });
  if (res.ok) sha = (await res.json()).sha;
} catch {}
const body = {
  message: 'heartbeat',
  content: Buffer.from(JSON.stringify({ at: new Date().toISOString() }) + '\n').toString('base64'),
  branch: 'main',
};
if (sha) body.sha = sha;
const put = await httpFetch(`https://api.github.com/repos/${repo}/contents/${file}`, {
  method: 'PUT',
  headers,
  body: JSON.stringify(body),
});
console.log('heartbeat:', put.status);
