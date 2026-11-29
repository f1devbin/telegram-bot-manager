import { t } from '../i18n.js';
import { $, el, toast, showError, withBusy, setValue, showCurl } from '../ui.js';

let app;
let original = {};

// Boolean settings readable from getMe (BotFullInfo). Labels reuse the sidebar `me.*` keys.
const INLINE_BOOLS = ['supports_inline_queries', 'needs_inline_query_location'];
const PRIVACY_BOOLS = ['can_join_groups', 'can_read_all_group_messages', 'can_connect_to_business', 'can_manage_bots', 'supports_guest_queries', 'supports_join_request_queries'];
const TOPIC_BOOLS = ['has_topics_enabled', 'allows_users_to_create_topics', 'has_topic_sidebar'];
const BOOLEANS = [...INLINE_BOOLS, ...PRIVACY_BOOLS, ...TOPIC_BOOLS];

function checkbox(key) {
  return el('label', { class: 'check-card', title: key },
    el('input', { type: 'checkbox', id: `set-${key}`, name: key }),
    el('span', {}, t(`me.${key}`), el('small', {}, el('code', {}, key))));
}

function select(id, options) {
  return el('select', { id }, options.map((o) => el('option', { value: o.value }, o.label)));
}

function field(id, labelKey, control, hintKey) {
  const children = [el('label', { for: id }, t(labelKey)), control];
  if (hintKey) children.push(el('p', { class: 'hint' }, t(hintKey)));
  return el('div', { class: 'field' }, ...children);
}

function renderFields() {
  $('#settings-fields').replaceChildren(
    el('h3', {}, t('settings.inline')),
    el('div', { class: 'check-grid' }, INLINE_BOOLS.map(checkbox)),
    field('set-inline_query_placeholder', 'settings.inlinePlaceholder',
      el('input', { id: 'set-inline_query_placeholder', type: 'text', spellcheck: 'false' }),
      'settings.inlinePlaceholderHint'),
    field('set-inline_feedback_share_denominator', 'settings.feedbackDenominator',
      select('set-inline_feedback_share_denominator', [
        { value: '', label: t('settings.keepCurrent') },
        { value: '0', label: '0' },
        { value: '1', label: '1' },
        { value: '10', label: '10' },
        { value: '100', label: '100' },
        { value: '1000', label: '1000' },
      ]),
      'settings.feedbackDenominatorHint'),

    el('h3', {}, t('settings.privacy')),
    el('div', { class: 'check-grid' }, PRIVACY_BOOLS.map(checkbox)),
    field('set-can_communicate_with_bots', 'settings.commWithBots',
      select('set-can_communicate_with_bots', [
        { value: '', label: t('settings.keepCurrent') },
        { value: 'true', label: t('settings.enable') },
        { value: 'false', label: t('settings.disable') },
      ])),

    el('h3', {}, t('settings.topics')),
    el('div', { class: 'check-grid' }, TOPIC_BOOLS.map(checkbox)),

    el('h3', {}, t('settings.callback')),
    field('set-callback_query_mode', 'settings.callbackMode',
      select('set-callback_query_mode', [
        { value: '', label: t('settings.keepCurrent') },
        { value: 'default', label: 'default' },
        { value: 'auto', label: 'auto' },
        { value: 'inline', label: 'inline' },
      ]),
      'settings.callbackModeHint'),
  );
}

async function load() {
  original = {
    placeholder: app.me.inline_query_placeholder ?? '',
    ...Object.fromEntries(BOOLEANS.map((key) => [key, Boolean(app.me[key])])),
  };
  for (const key of BOOLEANS) $(`#set-${key}`).checked = original[key];
  setValue($('#set-inline_query_placeholder'), original.placeholder);
  for (const id of ['inline_feedback_share_denominator', 'can_communicate_with_bots', 'callback_query_mode']) {
    $(`#set-${id}`).value = '';
  }
}

function collect() {
  const params = {};
  for (const key of BOOLEANS) {
    const value = $(`#set-${key}`).checked;
    if (value !== original[key]) params[key] = value;
  }
  const placeholder = $('#set-inline_query_placeholder').value;
  if (placeholder !== original.placeholder) params.inline_query_placeholder = placeholder;

  const denominator = $('#set-inline_feedback_share_denominator').value;
  if (denominator !== '') params.inline_feedback_share_denominator = Number(denominator);
  const communicate = $('#set-can_communicate_with_bots').value;
  if (communicate !== '') params.can_communicate_with_bots = communicate === 'true';
  const mode = $('#set-callback_query_mode').value;
  if (mode !== '') params.callback_query_mode = mode;
  return params;
}

export default {
  id: 'settings',
  init(appState) {
    app = appState;
    renderFields();
    const form = $('#settings-form');

    $('[data-curl]', form).addEventListener('click', () => {
      const params = collect();
      if (Object.keys(params).length === 0) toast(t('settings.noChanges'), 'info');
      showCurl(form, Object.keys(params).length ? { method: 'setMySettings', params } : null, app.api.baseUrl);
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const params = collect();
      if (Object.keys(params).length === 0) {
        toast(t('settings.noChanges'), 'info');
        return;
      }
      await withBusy(event.submitter, async () => {
        try {
          await app.api.call('setMySettings', params);
          toast(t('settings.saved'));
          if (app.refreshMe) await app.refreshMe();
          await load();
        } catch (error) {
          showError(error);
        }
      });
    });
  },
  load,
};
