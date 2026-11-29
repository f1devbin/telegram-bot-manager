import { initI18n, t } from './i18n.js';
import { createApi } from './api.js';
import { DEFAULT_API_BASE, LANGUAGE_CODES, ME_FLAGS } from './data.js';
import { validateToken, validateApiBase, normalizeApiBase } from './validators.js';
import * as storage from './storage.js';
import { $, $$, el, describeError, withBusy, copyText, bindCounters, badge, showError, applyValidation } from './ui.js';
// Tab controllers are imported on first activation: the landing page only needs the
// connection form, so the editor code is not part of its initial module graph.
const TABS = [
  { id: 'webhook', loader: () => import('./tabs/webhook.js') },
  { id: 'profile', loader: () => import('./tabs/profile.js') },
  { id: 'commands', loader: () => import('./tabs/commands.js') },
  { id: 'menu', loader: () => import('./tabs/menu.js') },
  { id: 'rights', loader: () => import('./tabs/rights.js') },
  { id: 'settings', loader: () => import('./tabs/settings.js') },
  { id: 'dev', loader: () => import('./tabs/dev.js'), alwaysReload: true },
];
const LOG_LIMIT = 100;
const LANGUAGE_SUGGESTIONS = [
  { code: 'ru', prefix: 'ru/', name: 'Русский' },
  { code: 'es', prefix: 'es/', name: 'Español' },
  { code: 'pt', prefix: 'pt/', name: 'Português' },
  { code: 'zh', prefix: 'zh/', name: '简体中文' },
];

const bus = new EventTarget();

// Shared state passed to every tab controller.
const app = {
  api: null,
  me: null,
  webhook: null,
  raw: new Map(),
  log: [],
  on: (type, fn) => bus.addEventListener(type, fn),
  emit: (type) => bus.dispatchEvent(new Event(type)),
  setWebhook(info) {
    app.webhook = info;
    renderWebhookBadge();
    app.emit('webhook');
  },
  loadAvatar: () => loadAvatar(),
  refreshMe: async () => {
    app.me = await app.api.call('getMe');
    renderBot();
  },
};

const loadedTabs = new Set();
const tabControllers = new Map();
const tabLoads = new Map();
let avatarUrl = null;
let activeTab = null;

function onLog(entry) {
  app.log.unshift(entry);
  if (app.log.length > LOG_LIMIT) app.log.length = LOG_LIMIT;
  if (entry.ok && entry.method.startsWith('get')) app.raw.set(entry.method, entry.response.result);
  app.emit('log');
}

// ---------- Connect / disconnect ----------

async function connect({ token, remember, apiBase }) {
  const api = createApi({ token, baseUrl: apiBase || DEFAULT_API_BASE, onLog });
  const me = await api.call('getMe');
  app.api = api;
  app.me = me;
  storage.saveToken(token, remember);
  if (apiBase) storage.set('apiBase', apiBase);
  else storage.remove('apiBase');

  document.body.classList.add('is-connected');
  $('#connect-section').hidden = true;
  $('#landing').hidden = true;
  $('#app').hidden = false;
  $('#bot-caps').open = matchMedia('(min-width: 961px)').matches;
  renderBot();
  loadAvatar();
  loadStars();
  activateTab(tabFromHash() ?? 'webhook', { focus: true });
  window.scrollTo(0, 0);
}

function disconnect() {
  storage.clearToken();
  if (avatarUrl) URL.revokeObjectURL(avatarUrl);
  history.replaceState(null, '', location.pathname + location.search);
  location.reload();
}

function initConnectForm() {
  const form = $('#connect-form');
  const tokenInput = $('#token');
  const apiInput = $('#api-base');
  const errorBox = $('#connect-error');
  const savedBase = storage.get('apiBase');
  if (savedBase) {
    apiInput.value = savedBase;
    $('.advanced', form).open = true;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const token = tokenInput.value.trim();
    const apiBase = apiInput.value.trim() ? normalizeApiBase(apiInput.value) : '';
    const valid = applyValidation([
      [tokenInput, validateToken(token)],
      [apiInput, apiBase ? validateApiBase(apiBase) : null],
    ]);
    if (!valid) return;

    await withBusy(form.querySelector('[type="submit"]'), async () => {
      try {
        await connect({ token, remember: $('#remember').checked, apiBase });
      } catch (error) {
        errorBox.textContent = describeError(error);
        errorBox.hidden = false;
        if (error.network) $('.advanced', form).open = true;
      }
    });
  });

  const saved = storage.loadToken();
  if (saved) {
    tokenInput.value = saved.token;
    $('#remember').checked = saved.remember;
    form.requestSubmit();
  }
}

// ---------- Sidebar ----------

function renderBot() {
  const { me } = app;
  $('#bot-name').textContent = [me.first_name, me.last_name].filter(Boolean).join(' ');
  $('#bot-avatar-fallback').textContent = (me.first_name || '?').trim().charAt(0).toUpperCase();
  const username = $('#bot-username');
  username.textContent = me.username ? `@${me.username}` : '';
  username.href = me.username ? `https://t.me/${encodeURIComponent(me.username)}` : '#';
  $('#bot-id').textContent = String(me.id);

  $('#bot-flags').replaceChildren(...ME_FLAGS.map((flag) => {
    const on = Boolean(me[flag]);
    return el('li', { class: on ? 'on' : 'off', title: flag },
      el('span', { class: 'flag-icon', 'aria-hidden': 'true' }, on ? '✓' : '–'),
      el('span', {}, t(`me.${flag}`)),
      el('span', { class: 'visually-hidden' }, on ? t('common.yes') : t('common.no')));
  }));
  renderWebhookBadge();
}

function renderWebhookBadge() {
  const node = $('#bot-webhook-status');
  const info = app.webhook;
  if (!info) {
    node.replaceChildren('…');
    return;
  }
  if (!info.url) node.replaceChildren(badge(t('webhook.statusPolling'), 'neutral'));
  else if (info.last_error_date) node.replaceChildren(badge(t('webhook.statusError'), 'danger'));
  else node.replaceChildren(badge(t('webhook.statusActive'), 'success'));
}

async function loadAvatar() {
  const container = $('#bot-avatar');
  container.querySelector('img')?.remove();
  try {
    const photos = await app.api.call('getUserProfilePhotos', { user_id: app.me.id, limit: 1 });
    const sizes = photos.photos?.[0];
    if (!sizes?.length) return;
    const size = sizes.find((s) => s.width >= 160) ?? sizes[sizes.length - 1];
    const file = await app.api.call('getFile', { file_id: size.file_id });
    let src;
    try {
      // Works through a CORS proxy; keeps the token out of the DOM.
      const blob = await app.api.fetchFile(file.file_path);
      if (avatarUrl) URL.revokeObjectURL(avatarUrl);
      avatarUrl = URL.createObjectURL(blob);
      src = avatarUrl;
    } catch {
      // api.telegram.org serves files without CORS headers: fall back to a plain <img>.
      // The URL contains the token but is used only by this browser (no referrer is sent).
      src = app.api.fileUrl(file.file_path);
    }
    container.append(el('img', { src, alt: '', width: 112, height: 112, referrerpolicy: 'no-referrer' }));
  } catch {
    // The letter fallback stays visible.
  }
}

async function loadStars() {
  try {
    const balance = await app.api.call('getMyStarBalance');
    $('#bot-stars').textContent = `⭐ ${balance.amount}`;
  } catch {
    $('#bot-stars').textContent = '—';
  }
}

// ---------- Tabs ----------

function tabFromHash() {
  const id = location.hash.slice(1);
  return TABS.some((tab) => tab.id === id) ? id : null;
}

function activateTab(id, { focus = false } = {}) {
  activeTab = id;
  for (const button of $$('[role="tab"]')) {
    const selected = button.dataset.tab === id;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  }
  for (const tab of TABS) $(`#panel-${tab.id}`).hidden = tab.id !== id;
  if (location.hash.slice(1) !== id) history.replaceState(null, '', `#${id}`);
  loadTab(id);
}

async function ensureTab(tab) {
  if (tabControllers.has(tab.id)) return tabControllers.get(tab.id);
  if (!tabLoads.has(tab.id)) {
    tabLoads.set(tab.id, tab.loader().then((module) => {
      const controller = module.default;
      controller.init(app);
      tabControllers.set(tab.id, controller);
      return controller;
    }).finally(() => tabLoads.delete(tab.id)));
  }
  return tabLoads.get(tab.id);
}

async function loadTab(id, force = false) {
  const tab = TABS.find((x) => x.id === id);
  if (!app.api || (loadedTabs.has(id) && !force && !tab.alwaysReload)) return;
  loadedTabs.add(id);
  const panel = $(`#panel-${id}`);
  panel.classList.add('is-loading');
  try {
    const controller = await ensureTab(tab);
    await controller.load(app);
  } catch (error) {
    loadedTabs.delete(id);
    showError(error);
  } finally {
    panel.classList.remove('is-loading');
  }
}

function initTabs() {
  const buttons = $$('[role="tab"]');
  for (const button of buttons) {
    button.addEventListener('click', () => activateTab(button.dataset.tab));
    button.addEventListener('keydown', (event) => {
      const index = buttons.indexOf(button);
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      activateTab(buttons[(next + buttons.length) % buttons.length].dataset.tab, { focus: true });
    });
  }
  window.addEventListener('hashchange', () => {
    const id = tabFromHash();
    if (id && app.api && id !== activeTab) activateTab(id);
  });
  // Controllers are imported and initialised on the first tab activation.
}

// ---------- Misc UI ----------

function initLanguageSelects() {
  for (const select of $$('[data-language-select]')) {
    select.replaceChildren(
      el('option', { value: '' }, t('common.allLanguages')),
      ...LANGUAGE_CODES.map(([code, name]) => el('option', { value: code }, `${code} — ${name}`)),
    );
  }
}

// The root page is English. Suggest a localized version instead of redirecting,
// so search engines still see one canonical page per language.
function initLanguageSuggestion() {
  const box = $('#lang-suggest');
  if (!box || document.documentElement.lang !== 'en') return;
  if (storage.get('langSuggestionDismissed')) return;
  const preferred = (navigator.languages?.length ? navigator.languages : [navigator.language])
    .map((code) => String(code).toLowerCase().split('-')[0]);
  const suggestion = LANGUAGE_SUGGESTIONS.find((lang) => preferred.includes(lang.code));
  if (!suggestion) return;

  $('#lang-suggest-text').textContent = t('langSuggest.text');
  const link = $('#lang-suggest-link');
  link.textContent = suggestion.name;
  link.href = suggestion.prefix;
  link.hreflang = suggestion.code;
  link.lang = suggestion.code;
  link.setAttribute('aria-label', t('langSuggest.open', { language: suggestion.name }));

  const dismiss = $('#lang-suggest-dismiss');
  dismiss.textContent = t('langSuggest.dismiss');
  dismiss.addEventListener('click', () => {
    box.hidden = true;
    storage.set('langSuggestionDismissed', '1');
  });
  link.addEventListener('click', () => storage.set('langSuggestionDismissed', '1'));
  box.hidden = false;
}

function initHeader() {
  // Close header dropdowns when clicking elsewhere.
  document.addEventListener('click', (event) => {
    for (const details of $$('.dropdown[open]')) {
      if (!details.contains(event.target)) details.open = false;
    }
  });
  initThemeToggle();
}

function initThemeToggle() {
  const button = $('#theme-toggle');
  const currentTheme = () => document.documentElement.dataset.theme
    ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const sync = () => button.setAttribute('aria-pressed', String(currentTheme() === 'dark'));
  sync();
  button.addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    storage.set('theme', next);
    sync();
  });
}

function initGlobalButtons() {
  for (const button of $$('[data-reveal]')) {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.reveal);
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(reveal));
      button.textContent = t(reveal ? 'common.hide' : 'common.show');
    });
  }
  for (const button of $$('[data-copy-from]')) {
    button.addEventListener('click', () => copyText(document.getElementById(button.dataset.copyFrom).textContent));
  }
  $('#disconnect').addEventListener('click', disconnect);
  $('#refresh-all').addEventListener('click', (event) => withBusy(event.currentTarget, async () => {
    try {
      app.me = await app.api.call('getMe');
      renderBot();
      loadAvatar();
      loadStars();
      loadedTabs.clear();
      await loadTab(activeTab);
    } catch (error) {
      showError(error);
    }
  }));
}

function init() {
  initI18n();
  initHeader();
  if (!$('#app')) return; // Guide pages have no app.
  initGlobalButtons();
  initLanguageSelects();
  initLanguageSuggestion();
  bindCounters();
  initTabs();
  initConnectForm();
}

init();
