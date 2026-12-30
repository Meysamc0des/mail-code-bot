(() => {
  const CFG = window.APP_CONFIG || {};
  const LS_TOKEN = 'mail_code_bot_gh_token';
  const $ = (sel) => document.querySelector(sel);

  const PROVIDERS = {
    proton: { label: 'Proton Mail', chip: 'Proton', needsHost: false, hint: 'ورود خودکار با مرورگر انجام می‌شود؛ نیازی به IMAP نیست.' },
    gmail: { label: 'Gmail', chip: 'Gmail', host: 'imap.gmail.com', port: 993, needsHost: false, hint: 'برای Gmail باید App Password ساخته و همین‌جا وارد کنی.' },
    outlook: { label: 'Outlook', chip: 'Outlook', host: 'outlook.office365.com', port: 993, needsHost: false, hint: 'IMAP با رمز اپلیکیشن یا رمز حساب.' },
    yahoo: { label: 'Yahoo', chip: 'Yahoo', host: 'imap.mail.yahoo.com', port: 993, needsHost: false, hint: 'برای Yahoo باید App Password ساخته و همین‌جا وارد کنی.' },
    imap: { label: 'IMAP دلخواه', chip: 'IMAP', needsHost: true, hint: 'آدرس هاست و پورت IMAP (معمولاً 993) را وارد کن.' },
  };

  const state = {
    token: localStorage.getItem(LS_TOKEN) || '',
    user: null,
    accounts: [],
    sha: null,
    editingId: null,
    busy: false,
    lastRun: null,
    status: null,
    showPasswords: {},
  };

  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function decodeBase64Utf8(b64) {
    const bin = atob((b64 || '').replace(/\s/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function toast(message, type = 'ok') {
    const wrap = $('#toast-wrap');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .25s';
      setTimeout(() => el.remove(), 300);
    }, 3600);
  }

  async function gh(path, options = {}) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };
    return fetch(`https://api.github.com${path}`, { ...options, headers });
  }

  function dataPath(file) {
    return `/repos/${CFG.owner}/${CFG.dataRepo}/contents/${file}`;
  }

  async function loadAccounts() {
    const res = await gh(dataPath('accounts.json'));
    if (res.status === 404) {
      state.accounts = [];
      state.sha = null;
      return;
    }
    if (!res.ok) throw new Error(`دسترسی به مخزن داده‌ها ممکن نیست (${res.status})`);
    const json = await res.json();
    state.sha = json.sha;
    let parsed = {};
    try {
      parsed = JSON.parse(decodeBase64Utf8(json.content) || '{}');
    } catch {
      parsed = {};
    }
    state.accounts = Array.isArray(parsed.accounts) ? parsed.accounts.filter((a) => a && a.id) : [];
  }

  async function saveAccounts(message) {
    const payload = JSON.stringify({ accounts: state.accounts }, null, 2) + '\n';
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = {
        message: message || 'update accounts',
        content: encodeBase64Utf8(payload),
        branch: 'main',
      };
      if (state.sha) body.sha = state.sha;
      const res = await gh(dataPath('accounts.json'), { method: 'PUT', body: JSON.stringify(body) });
      if (res.ok) {
        const json = await res.json();
        state.sha = json.content.sha;
        return;
      }
      if (res.status === 409 || res.status === 422) {
        await loadAccounts();
        continue;
      }
      const text = await res.text().catch(() => '');
      throw new Error(`ذخیره ناموفق بود (${res.status}) ${text.slice(0, 120)}`);
    }
    throw new Error('ذخیره ناموفق بود؛ دوباره تلاش کن');
  }

  function renderConnect() {
    const connected = !!state.user;
    $('#connect-form').classList.toggle('hidden', connected);
    $('#connected-box').classList.toggle('hidden', !connected);
    if (connected) $('#connected-user').textContent = '@' + state.user.login;
  }

  function renderStats() {
    const enabled = state.accounts.filter((a) => a.enabled !== false).length;
    $('#stat-accounts').textContent = state.user ? String(enabled) : '—';
  }

  function renderList() {
    const list = $('#accounts-list');
    const empty = $('#accounts-empty');
    const locked = $('#locked-note');
    const addBtn = $('#add-btn');
    addBtn.disabled = !state.user;

    if (!state.user) {
      list.innerHTML = '';
      empty.classList.add('hidden');
      locked.classList.remove('hidden');
      return;
    }
    locked.classList.add('hidden');
    if (!state.accounts.length) {
      list.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    list.innerHTML = state.accounts
      .map((acc) => {
        const provider = PROVIDERS[acc.provider] || PROVIDERS.proton;
        const enabled = acc.enabled !== false;
        const shown = !!state.showPasswords[acc.id];
        const pass = shown ? esc(acc.password) : '•'.repeat(Math.min(14, Math.max(6, String(acc.password || '').length)));
        const initial = (acc.email || '?').trim().charAt(0);
        return `
        <div class="acc-row ${enabled ? '' : 'disabled'}" data-id="${esc(acc.id)}">
          <div class="avatar">${esc(initial)}</div>
          <div class="acc-main">
            <div class="acc-email">${esc(acc.email)}</div>
            <div class="acc-meta">
              <span class="chip">${esc(provider.label)}</span>
              <span class="acc-pass">
                <span data-pass>${pass}</span>
                <button class="icon-btn" data-action="reveal" title="${shown ? 'مخفی کردن رمز' : 'نمایش رمز'}">${shown ? '🙈' : '👁'}</button>
              </span>
            </div>
          </div>
          <div class="acc-actions">
            <label class="switch" title="${enabled ? 'فعال' : 'غیرفعال'}">
              <input type="checkbox" data-action="toggle" ${enabled ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
            <button class="icon-btn" data-action="edit" title="ویرایش">✏️</button>
            <button class="icon-btn" data-action="delete" title="حذف">🗑️</button>
          </div>
        </div>`;
      })
      .join('');
  }

  function showForm(account) {
    const form = $('#account-form');
    form.classList.remove('hidden');
    $('#form-title').textContent = account ? 'ویرایش اکانت' : 'افزودن اکانت جدید';
    $('#form-submit').textContent = account ? 'ذخیره تغییرات' : 'ذخیره اکانت';
    $('#form-cancel').classList.toggle('hidden', !account);
    $('#f-provider').value = account ? account.provider || 'proton' : 'proton';
    $('#f-email').value = account ? account.email || '' : '';
    $('#f-password').value = account ? account.password || '' : '';
    $('#f-password').type = 'password';
    $('#f-host').value = account ? account.host || '' : '';
    $('#f-port').value = account ? account.port || 993 : 993;
    state.editingId = account ? account.id : null;
    updateProviderFields();
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => (account ? $('#f-email') : $('#f-email')).focus(), 250);
  }

  function hideForm() {
    $('#account-form').classList.add('hidden');
    state.editingId = null;
    $('#account-form').reset();
    $('#f-port').value = 993;
    updateProviderFields();
  }

  function updateProviderFields() {
    const provider = PROVIDERS[$('#f-provider').value] || PROVIDERS.proton;
    $('#host-row').classList.toggle('hidden', !provider.needsHost);
    $('#port-row').classList.toggle('hidden', !provider.needsHost);
    $('#provider-hint').textContent = provider.hint;
  }

  function renderRun() {
    const dot = $('#run-dot');
    const text = $('#run-status-text');
    const time = $('#run-time');
    const link = $('#run-link');
    if (!state.user) {
      dot.className = 'dot';
      text.textContent = 'برای مشاهده وضعیت، توکن گیت‌هاب را متصل کن';
      time.textContent = '';
      link.classList.add('hidden');
      $('#stat-run').textContent = '—';
      return;
    }
    const status = state.status;
    if (!status || !status.lastPollAt) {
      dot.className = 'dot';
      text.textContent = 'هنوز وضعیتی ثبت نشده است';
      time.textContent = '';
      link.classList.add('hidden');
      $('#stat-run').textContent = '—';
      return;
    }
    const age = Date.now() - new Date(status.lastPollAt).getTime();
    const active = age < 3 * 60 * 1000;
    dot.className = 'dot ' + (active ? 'ok' : 'err');
    text.textContent = active ? 'ربات فعال است ✓' : 'ربات غیرفعال یا قطع است';
    time.textContent = 'آخرین بررسی صندوق‌ها: ' + new Date(status.lastPollAt).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' });
    link.classList.add('hidden');
    $('#stat-run').textContent = active ? 'فعال' : 'غیرفعال';
  }

  async function loadRun() {
    if (!state.user) {
      state.status = null;
      renderRun();
      return;
    }
    try {
      const res = await gh(dataPath('status.json'));
      if (!res.ok) {
        state.status = null;
        renderRun();
        return;
      }
      const json = await res.json();
      let data = {};
      try {
        data = JSON.parse(decodeBase64Utf8(json.content) || '{}');
      } catch {}
      state.status = data;
      renderRun();
    } catch {
      state.status = null;
      renderRun();
    }
  }

  async function connect(silent = false) {
    if (!state.token) {
      if (!silent) toast('ابتدا توکن گیت‌هاب را وارد کن', 'err');
      return;
    }
    try {
      const res = await gh('/user');
      if (!res.ok) throw new Error('توکن نامعتبر است یا منقضی شده');
      state.user = await res.json();
      await loadAccounts();
      renderConnect();
      renderStats();
      renderList();
      loadRun();
      if (!silent) toast('با موفقیت متصل شد ✓');
    } catch (e) {
      state.user = null;
      state.accounts = [];
      renderConnect();
      renderStats();
      renderList();
      if (!silent) toast(e.message || 'اتصال ناموفق بود', 'err');
      else console.warn('silent connect failed:', e);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (state.busy) return;
    const providerKey = $('#f-provider').value;
    const provider = PROVIDERS[providerKey] || PROVIDERS.proton;
    const email = $('#f-email').value.trim();
    const password = $('#f-password').value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast('آدرس ایمیل معتبر نیست', 'err');
      return;
    }
    if (!password) {
      toast('رمز عبور را وارد کن', 'err');
      return;
    }
    const account = {
      id: state.editingId || (crypto.randomUUID ? crypto.randomUUID() : 'a' + Date.now()),
      provider: providerKey,
      email,
      password,
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    if (provider.needsHost) {
      const host = $('#f-host').value.trim();
      const port = Number($('#f-port').value) || 993;
      if (!host) {
        toast('هاست IMAP را وارد کن', 'err');
        return;
      }
      account.host = host;
      account.port = port;
    } else if (provider.host) {
      account.host = provider.host;
      account.port = provider.port;
    }
    if (state.editingId) {
      const index = state.accounts.findIndex((a) => a.id === state.editingId);
      if (index >= 0) {
        account.enabled = state.accounts[index].enabled !== false;
        account.createdAt = state.accounts[index].createdAt || account.createdAt;
        state.accounts[index] = account;
      }
    } else {
      state.accounts.push(account);
    }
    state.busy = true;
    $('#form-submit').disabled = true;
    try {
      await saveAccounts(state.editingId ? 'update account' : 'add account');
      toast(state.editingId ? 'تغییرات ذخیره شد ✓' : 'اکانت اضافه شد ✓');
      hideForm();
      renderList();
      renderStats();
    } catch (e) {
      toast(e.message || 'ذخیره ناموفق بود', 'err');
    } finally {
      state.busy = false;
      $('#form-submit').disabled = false;
    }
  }

  async function handleListClick(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const row = btn.closest('.acc-row');
    if (!row) return;
    const id = row.getAttribute('data-id');
    const account = state.accounts.find((a) => a.id === id);
    if (!account) return;
    const action = btn.getAttribute('data-action');
    if (action === 'reveal') {
      state.showPasswords[id] = !state.showPasswords[id];
      renderList();
      return;
    }
    if (action === 'edit') {
      showForm(account);
      return;
    }
    if (action === 'delete') {
      if (!confirm(`اکانت ${account.email} حذف شود؟`)) return;
      state.accounts = state.accounts.filter((a) => a.id !== id);
      renderList();
      renderStats();
      try {
        await saveAccounts('delete account');
        toast('اکانت حذف شد');
      } catch (e) {
        toast(e.message || 'حذف ناموفق بود', 'err');
        await loadAccounts().catch(() => {});
        renderList();
        renderStats();
      }
      return;
    }
  }

  async function handleListChange(event) {
    const input = event.target.closest('input[data-action="toggle"]');
    if (!input) return;
    const row = input.closest('.acc-row');
    const id = row && row.getAttribute('data-id');
    const account = state.accounts.find((a) => a.id === id);
    if (!account) return;
    account.enabled = input.checked;
    renderList();
    renderStats();
    try {
      await saveAccounts(account.enabled ? 'enable account' : 'disable account');
      toast(account.enabled ? 'اکانت فعال شد' : 'اکانت غیرفعال شد');
    } catch (e) {
      toast(e.message || 'ذخیره ناموفق بود', 'err');
      await loadAccounts().catch(() => {});
      renderList();
      renderStats();
    }
  }

  function init() {
    $('#repo-link').href = `https://github.com/${CFG.owner}/${CFG.repo}`;
    $('#actions-link').href = `https://github.com/${CFG.owner}/${CFG.repo}/actions`;
    $('#data-repo-name').textContent = `${CFG.owner}/${CFG.dataRepo}`;

    $('#connect-btn').addEventListener('click', async () => {
      const value = $('#token-input').value.trim();
      if (!value) {
        toast('توکن را وارد کن', 'err');
        return;
      }
      state.token = value;
      localStorage.setItem(LS_TOKEN, value);
      await connect();
      if (state.user) $('#token-input').value = '';
    });
    $('#token-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('#connect-btn').click();
    });
    $('#disconnect-btn').addEventListener('click', () => {
      state.token = '';
      state.user = null;
      state.accounts = [];
      state.sha = null;
      localStorage.removeItem(LS_TOKEN);
      renderConnect();
      renderStats();
      renderList();
      toast('قطع شد');
    });
    $('#add-btn').addEventListener('click', () => showForm(null));
    $('#form-cancel').addEventListener('click', hideForm);
    $('#f-provider').addEventListener('change', updateProviderFields);
    $('#account-form').addEventListener('submit', handleSubmit);
    $('#accounts-list').addEventListener('click', handleListClick);
    $('#accounts-list').addEventListener('change', handleListChange);
    $('#f-toggle-pass').addEventListener('click', () => {
      const input = $('#f-password');
      input.type = input.type === 'password' ? 'text' : 'password';
    });
    $('#refresh-run').addEventListener('click', loadRun);

    renderConnect();
    renderStats();
    renderList();
    updateProviderFields();
    loadRun();
    if (state.token) connect(true);
    setInterval(loadRun, 45000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
