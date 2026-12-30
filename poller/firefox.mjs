const FIREFOX_DOMAINS = /(firefox\.com|mozilla\.com|mozilla\.org|firefox\.app|accounts\.firefox)/i;
const SUBJECT_HINT = /firefox|mozilla/i;
const CODE_KEYWORDS = /(code|authorization|verify|verification|confirm|sign-in|signin|login|کد|تایید|تأیید|تاییدیه|مجوز|ورود)/i;

function normalizeDigits(input) {
  return String(input || '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export function extractFirefoxCode({ from, subject, text }) {
  const fromStr = String(from || '');
  const subjectStr = String(subject || '');
  const bodyStr = String(text || '');

  const fromFirefox = FIREFOX_DOMAINS.test(fromStr);
  const subjectFirefox = SUBJECT_HINT.test(subjectStr);
  if (!fromFirefox && !subjectFirefox) return null;

  const cleaned = normalizeDigits(`${subjectStr}\n${bodyStr}`)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ');

  const candidates = [];
  const re = /(^|[^\d])(\d{6})(?!\d)/g;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    candidates.push({ code: match[2], index: match.index });
  }
  if (!candidates.length) return null;

  const nearKeyword = candidates.find((c) => {
    const around = cleaned.slice(Math.max(0, c.index - 140), c.index + 140);
    return CODE_KEYWORDS.test(around);
  });
  return (nearKeyword || candidates[0]).code;
}
