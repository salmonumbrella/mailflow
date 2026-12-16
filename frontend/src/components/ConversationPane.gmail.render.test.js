// Render test for how a long conversation reads in the Gmail layout (#781): older messages fold,
// the newest and unread ones open, Expand all and Collapse all, and the reply row. Each behavior is
// checked to be absent in the other layouts too.
//
// Same loader hooks as ConversationPane.render.test.js. Synthetic accounts and mail only.

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { transform } from 'sucrase';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('react-i18next/dist/es/index.js') || url.endsWith('/react-i18next')) {
      return { format: 'module', shortCircuit: true, source: [
        'export const useTranslation = () => ({ t: (k, o) => (o && "count" in o ? `${k}:${o.count}` : k), i18n: { language: "en", changeLanguage: () => {} } });',
        'export const initReactI18next = { type: "3rdParty", init: () => {} };',
        'export const Trans = ({ children }) => children ?? null;',
        'export const I18nextProvider = ({ children }) => children ?? null;',
        'export default { useTranslation, initReactI18next };',
      ].join('\n') };
    }
    if (url.endsWith('.json')) {
      return { format: 'module', shortCircuit: true, source: `export default ${readFileSync(new URL(url), 'utf8')}` };
    }
    const shimViteEnv = (code) => code.replaceAll('import.meta.env', 'globalThis.__VITE_ENV__');
    if (url.endsWith('.jsx')) {
      const out = transform(readFileSync(new URL(url), 'utf8'), { transforms: ['jsx'], jsxRuntime: 'automatic', filePath: url });
      return { format: 'module', shortCircuit: true, source: shimViteEnv(out.code) };
    }
    if (url.startsWith('file:') && url.endsWith('.js')) {
      const code = readFileSync(new URL(url), 'utf8');
      if (code.includes('import.meta.env')) return { format: 'module', shortCircuit: true, source: shimViteEnv(code) };
    }
    return nextLoad(url, context);
  },
});

const dom = new JSDOM('<div id="root"></div>', { url: 'https://mail.example.invalid', pretendToBeVisual: true });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
  CustomEvent: dom.window.CustomEvent, Node: dom.window.Node, Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement, getComputedStyle: dom.window.getComputedStyle,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  IS_REACT_ACT_ENVIRONMENT: true,
});
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.requestAnimationFrame ??= cb => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame ??= id => clearTimeout(id);
globalThis.__VITE_ENV__ = { MODE: 'test', DEV: false, PROD: true };

const ACCOUNTS = [
  { id: 'acct', email_address: 'me@x.z', aliases: [] },
  { id: 'other', email_address: 'me@other.z', aliases: [] },
];
const ME = { email: 'me@x.z', name: 'Me' };
const ANA = { email: 'a@x.z', name: 'Ana' };
const BO = { email: 'bo@x.z', name: 'Bo' };
const message = (n, extra = {}) => ({
  id: `m${n}`, account_id: 'acct', folder: 'INBOX', message_id: `<${n}@x>`, subject: n === 1 ? 'Plans' : 'Re: Plans',
  from_email: ANA.email, from_name: ANA.name, to_addresses: JSON.stringify([ME]), cc_addresses: '[]',
  date: `2026-01-0${n}T10:00:00Z`, is_read: true, snippet: `snippet ${n}`, ...extra,
});
const threadOf = (count, extra = {}) => Array.from({ length: count }, (_, i) => message(i + 1, extra[i + 1]));

let thread = threadOf(7);
// What a body request serves, by message id; the rest get a short HTML body.
let bodies = {};
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/mail/thread?')) return { ok: true, status: 200, json: async () => ({ messages: thread }) };
  const id = /\/messages\/([^/]+)\/body/.exec(u)?.[1];
  if (id) return { ok: true, status: 200, json: async () => (bodies[id] ?? { html: `<p>body of ${id}</p>`, text: `body of ${id}`, attachments: [] }) };
  return { ok: true, status: 200, json: async () => ({}) };
};

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const ConversationPane = (await import('./ConversationPane.jsx')).default;
const { useStore } = await import('../store/index.js');
const { bodyCache } = await import('../utils/bodyCache.js');

let root;
let mounts = 0;
before(() => {
  root = createRoot(document.getElementById('root'));
  useStore.setState({ darkEmailBodies: false, accounts: ACCOUNTS, folders: {} });
});
after(async () => { await React.act(async () => root.unmount()); });
beforeEach(() => {
  bodyCache.clear();
  bodies = {};
  thread = threadOf(7);
  // setState picks the layout directly: setLayout would also save the preference and reconcile the
  // navigation, which these tests are not about.
  useStore.setState({ layout: 'gmail', messages: [], searchQuery: '', composing: false, composeData: null });
});

const settle = () => React.act(async () => { await new Promise(r => setTimeout(r, 50)); });
async function open(props = {}) {
  await React.act(async () => {
    root.render(React.createElement(ConversationPane, { key: `pane-${++mounts}`, threadId: '<1@x>', folder: 'INBOX', ...props }));
  });
  await settle();
}
const click = async (el) => { await React.act(async () => { el.click(); }); await settle(); };

const shownIds = () => [...document.querySelectorAll('[data-message-id]')].map(card => card.dataset.messageId);
const openIds = () => [...document.querySelectorAll('[data-message-id] > button[aria-expanded="true"]')]
  .map(button => button.closest('[data-message-id]').dataset.messageId);
const folds = () => [...document.querySelectorAll('button[title^="message.olderMessages"]')];
const foldCounts = () => folds().map(f => /:(\d+)$/.exec(f.title)[1]);
const toolbarButton = label => document.querySelector(`[role="group"] button[aria-label="${label}"]`);
const replyButtons = () => [...document.querySelectorAll('button.btn-press')]
  .filter(button => ['message.reply', 'message.replyAll', 'message.forward'].includes(button.textContent));
const cardHeader = id => document.querySelector(`[data-message-id="${id}"] > button`);

describe('older messages fold', () => {
  test('with 5 or more, the closed ones between the first and the last are one row', async () => {
    await open();
    assert.deepEqual(shownIds(), ['m1', 'm7']);
    assert.deepEqual(foldCounts(), ['5']);
    assert.match(folds()[0].textContent, /message\.olderMessages:5/);
  });

  test('opening the row shows them as the usual closed cards', async () => {
    await open();
    await click(folds()[0]);
    assert.equal(folds().length, 0);
    assert.deepEqual(shownIds(), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    assert.deepEqual(openIds(), ['m7']);
  });

  test('fewer than 5 fold nothing', async () => {
    thread = threadOf(4);
    await open();
    assert.equal(folds().length, 0);
    assert.deepEqual(shownIds(), ['m1', 'm2', 'm3', 'm4']);
  });

  test('other layouts show every message and open the newest only', async () => {
    thread = threadOf(7, { 2: { is_read: false } });
    useStore.setState({ layout: 'comfortable' });
    await open();
    assert.equal(folds().length, 0);
    assert.equal(shownIds().length, 7);
    assert.deepEqual(openIds(), ['m7']);
    assert.equal(toolbarButton('message.expandAll'), null);
    assert.equal(replyButtons().length, 0);
  });
});

describe('which messages open', () => {
  test('the newest and every unread message open, of the row\'s account only', async () => {
    thread = threadOf(5, { 2: { is_read: false }, 3: { is_read: false, account_id: 'other' } });
    await open({ accountId: 'acct' });
    assert.deepEqual(openIds(), ['m2', 'm5']);
  });
});

describe('switching layouts with the conversation open', () => {
  // List first and the Gmail layout keep the same reader mounted (MailApp), so the switch has to
  // apply the new layout's presentation to the conversation already on screen.
  const switchTo = async layout => { await React.act(async () => { useStore.setState({ layout }); }); await settle(); };

  test('List first to Gmail folds the older messages and opens the unread ones', async () => {
    thread = threadOf(7, { 2: { is_read: false } });
    useStore.setState({ layout: 'list' });
    await open();
    assert.equal(folds().length, 0);
    assert.deepEqual(openIds(), ['m7']);
    await switchTo('gmail');
    assert.deepEqual(foldCounts(), ['4']);
    assert.deepEqual(shownIds(), ['m1', 'm2', 'm7']);
    assert.deepEqual(openIds(), ['m2', 'm7']);
  });

  test('Gmail back to List first shows every message again', async () => {
    await open();
    assert.deepEqual(foldCounts(), ['5']);
    await switchTo('list');
    assert.equal(folds().length, 0);
    assert.equal(shownIds().length, 7);
    assert.deepEqual(openIds(), ['m7']);
  });
});

describe('Expand all and Collapse all', () => {
  test('Expand all opens every message, folded ones too; Collapse all closes every one and folds again', async () => {
    await open();
    assert.ok(toolbarButton('message.collapseAll'), 'Collapse all is offered with only the newest open, beside Expand all');
    assert.ok(toolbarButton('message.expandAll'));
    await click(toolbarButton('message.expandAll'));
    assert.equal(folds().length, 0);
    assert.deepEqual(openIds(), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    assert.equal(toolbarButton('message.expandAll'), null);
    await click(toolbarButton('message.collapseAll'));
    assert.deepEqual(openIds(), [], 'the newest closes too');
    assert.deepEqual(shownIds(), ['m1', 'm7']);
    assert.deepEqual(foldCounts(), ['5']);
    assert.ok(toolbarButton('message.expandAll'));
  });

  test('Expand all opens only the row\'s account\'s copies, which marking read follows', async () => {
    thread = threadOf(5, { 3: { account_id: 'other' } });
    await open({ accountId: 'acct' });
    await click(toolbarButton('message.expandAll'));
    assert.deepEqual(openIds(), ['m1', 'm2', 'm4', 'm5']);
  });

  test('the picked card stays closed after Collapse all, when a reply then arrives', async () => {
    const row = { id: 'm7', thread_id: '<1@x>', account_id: 'acct', folder: 'INBOX', message_count: 7, date: '2026-01-07T10:00:00Z' };
    useStore.setState({ messages: [row] });
    await open({ accountId: 'acct', selectedMessageId: 'm7', openedFromRow: true });
    assert.deepEqual(openIds(), ['m7']);
    await click(toolbarButton('message.expandAll'));
    await click(toolbarButton('message.collapseAll'));
    assert.deepEqual(openIds(), []);
    // A reply landing while the conversation is open: its list row changes, and the pane reads the
    // thread again in place.
    thread = [...thread, message(8)];
    await React.act(async () => {
      useStore.setState({ messages: [{ ...row, id: 'm8', message_count: 8, date: thread.at(-1).date }] });
    });
    await settle();
    assert.deepEqual(openIds(), [], 'the picked card is not reopened');
    assert.ok(shownIds().includes('m8'));
  });
});

describe('a reply that arrives while the conversation is open', () => {
  const ROW = { id: 'm7', thread_id: '<1@x>', account_id: 'acct', folder: 'INBOX', message_count: 7, date: '2026-01-07T10:00:00Z' };
  const arrives = async (n, extra = {}) => {
    thread = [...thread, message(n, extra)];
    await React.act(async () => {
      useStore.setState({ messages: [{ ...ROW, id: `m${n}`, message_count: n, date: thread.at(-1).date }] });
    });
    await settle();
  };
  const pane = () => open({ accountId: 'acct', selectedMessageId: 'm7', openedFromRow: true });
  beforeEach(() => useStore.setState({ messages: [ROW] }));

  test('an unread one opens, a read one stays closed', async () => {
    await pane();
    await arrives(8, { is_read: false });
    assert.deepEqual(openIds(), ['m7', 'm8']);
    await arrives(9);
    assert.ok(shownIds().includes('m9'));
    assert.equal(openIds().includes('m9'), false);
  });

  test('a card the reader closed stays closed, and another account\'s copy is not opened', async () => {
    await pane();
    await click(cardHeader('m7'));
    assert.deepEqual(openIds(), []);
    await arrives(8, { is_read: false, account_id: 'other' });
    assert.deepEqual(openIds(), []);
  });
});

describe('other layouts keep the focus effect', () => {
  test('a picked card the reader closed opens again when a reply arrives, as on the base', async () => {
    useStore.setState({ layout: 'comfortable' });
    const row = { id: 'm7', thread_id: '<1@x>', account_id: 'acct', folder: 'INBOX', message_count: 7, date: '2026-01-07T10:00:00Z' };
    useStore.setState({ messages: [row] });
    await open({ accountId: 'acct', selectedMessageId: 'm7', openedFromRow: true });
    await click(cardHeader('m7'));
    assert.deepEqual(openIds(), []);
    thread = [...thread, message(8)];
    await React.act(async () => {
      useStore.setState({ messages: [{ ...row, id: 'm8', message_count: 8, date: thread.at(-1).date }] });
    });
    await settle();
    assert.deepEqual(openIds(), ['m7']);
  });
});

describe('the reply row', () => {
  const labels = () => replyButtons().map(button => button.textContent);

  test('Reply, Reply all and Forward sit under the last message, Reply all only with someone else to answer', async () => {
    thread = threadOf(3, { 3: { cc_addresses: JSON.stringify([BO]) } });
    await open();
    assert.deepEqual(labels(), ['message.reply', 'message.replyAll', 'message.forward']);
    thread = threadOf(3);
    await open();
    assert.deepEqual(labels(), ['message.reply', 'message.forward']);
  });

  test('Reply answers the last received message, not a draft after it', async () => {
    thread = threadOf(3, { 3: { is_draft: true } });
    await open();
    await click(replyButtons()[0]);
    assert.equal(useStore.getState().composeData?.inReplyTo, '<2@x>');
  });

  test('it answers the row\'s account, not another account\'s newer copy', async () => {
    thread = threadOf(3, { 3: { account_id: 'other' } });
    await open({ accountId: 'acct' });
    await click(replyButtons()[0]);
    const { composeData } = useStore.getState();
    assert.equal(composeData?.inReplyTo, '<2@x>');
    assert.equal(composeData?.accountId, 'acct');
  });
});

describe('quoted history in a conversation', () => {
  test('a plain-text reply\'s trailing quote sits behind a ••• toggle, and the whole text is still there', async () => {
    thread = threadOf(2);
    bodies = { m2: { html: null, text: 'Sounds good.\n\nOn Mon, 5 Jan 2026, Ana <a@x.z> wrote:\n> Shall we meet?\n> At noon?\n', attachments: [] } };
    await open();
    const details = document.querySelector('[data-message-id="m2"] details.mail-trimmed-text');
    assert.ok(details, 'the quote is folded');
    assert.equal(details.open, false);
    assert.match(details.textContent, /Shall we meet\?/);
    assert.doesNotMatch(document.querySelector('[data-message-id="m2"]').textContent.replace(details.textContent, ''), /Shall we meet/);
  });

  test('other layouts leave the text whole', async () => {
    useStore.setState({ layout: 'comfortable' });
    thread = threadOf(2);
    bodies = { m2: { html: null, text: 'Sounds good.\n\nOn Mon, 5 Jan 2026, Ana <a@x.z> wrote:\n> Shall we meet?\n> At noon?\n', attachments: [] } };
    await open();
    assert.equal(document.querySelector('details.mail-trimmed-text'), null);
  });
});
