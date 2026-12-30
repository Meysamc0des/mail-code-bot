export function maskEmail(email) {
  const s = String(email || '');
  const at = s.indexOf('@');
  if (at <= 0) return '***';
  return s.slice(0, 1) + '***' + s.slice(at);
}

export function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
