import { ProxyAgent, fetch as undiciFetch } from 'undici';

const proxyUrl = process.env.PROXY_URL || '';
const proxyAgent = proxyUrl ? new ProxyAgent(proxyUrl) : null;

export function httpFetch(url, options = {}) {
  if (proxyAgent) return undiciFetch(url, { ...options, dispatcher: proxyAgent });
  return fetch(url, options);
}
