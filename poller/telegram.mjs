import { sleep } from './logger.mjs';
import { httpFetch } from './http.mjs';

export function formatCodeMessage(code) {
  return `کد تایید ورود به اپ : ${code}\nانقضا : ۵ دقیقه`;
}

export async function sendTelegramCode({ token, chatId, code }) {
  const text = formatCodeMessage(code);
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await httpFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      });
      const json = await res.json().catch(() => null);
      if (json && json.ok) return json.result;
      lastError = new Error('telegram rejected: ' + JSON.stringify(json).slice(0, 200));
    } catch (e) {
      lastError = e;
    }
    await sleep(1500 * (attempt + 1));
  }
  throw lastError || new Error('telegram send failed');
}
