import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HTML, all, buttonNamed, lift, loadPage, makeNode } from '../test-support/fake-page.js';
import { lendingAttention, statusView } from '../core/attention.js';

/**
 * The one status sentence under the window's tab strip, and "Show", drawn from what core
 * answers (core/attention.js, statusView). The page functions are lifted out of index.html
 * and run against a small page; the answers are core's own, not hand-made copies.
 */

const signedOut = { id: 'cred-claude-work', level: 'warn', title: 'Claude Code Work is not signed in' };
const calm = statusView({ checks: [], watchMode: 'auto', lending: { on: true, needsYou: false } });
const busy = statusView({ checks: [signedOut], watchMode: 'auto', lending: lendingAttention({ settings: { gatewayKeys: { k: { id: 'k' } } }, running: false }) });

const DRAW = ['STATUS_TONES', 'statusTone', 'statusLineView', 'drawStatusLine', 'showAttention', 'revealPendingCheck', 'healthDotView', 'drawHealthDot', 'drawStatus'];

function page({ opened = [], sb = null, extra = [] } = {}) {
  const line = makeNode('div');
  line.id = 'statusLine';
  line.hidden = true;
  const tab = makeNode('button');
  tab.className = 'tab';
  const dot = makeNode('span');
  dot.id = 'healthDot';
  dot.hidden = true;
  tab.appendChild(dot);
  const p = loadPage([...DRAW, ...extra], [...DRAW.slice(2), ...extra], {
    roots: [tab, line],
    lets: { pendingCheck: null },
    globals: { openTab: (t) => opened.push(t), sb },
  });
  return { ...p, line, dot, tab, opened };
}

const words = (node) => all(node).filter((n) => n.tag !== 'button').map((n) => n.innerHTML).join('');

test('with nothing to do, the line under the strip is green and says so, with nothing to show', () => {
  const p = page();
  p.drawStatusLine(calm);
  assert.equal(p.line.hidden, false);
  assert.equal(p.line.className, 'status-line ok');
  assert.deepEqual(p.line.children.map((c) => c.tag + (c.className ? `.${c.className}` : '')), ['i', 'span.status-text'], 'a dot in the state colour, then the words');
  assert.equal(words(p.line), 'Nothing needs you. Switching: automatic. Lending: on.');
  assert.equal(buttonNamed(p.line, 'Show'), null);
});

test('with things to do, the line is amber, names them as core does, and Show opens the first and brings it into view', async () => {
  const p = page();
  p.drawStatusLine(busy);
  assert.equal(p.line.className, 'status-line warn');
  assert.equal(words(p.line), '2 things need you: Claude Code Work is not signed in. Lending is off. ');
  const show = buttonNamed(p.line, 'Show');
  assert.ok(show, 'Show ends the sentence');
  await show.click();
  assert.deepEqual(p.opened, ['health']);
  assert.equal(p.vars().pendingCheck, 'cred-claude-work');
  // Health draws its rows, each carrying its check's id, and then brings the one asked for into view.
  const panel = makeNode('div');
  const rows = ['billing-override', 'cred-claude-work'].map((id) => {
    const row = makeNode('div');
    row.className = 'hc warn';
    row.dataset.check = id;
    panel.appendChild(row);
    return row;
  });
  assert.equal(p.revealPendingCheck(panel), rows[1]);
  assert.ok(rows[1].scrolled && rows[1].classList.contains('hc-shown'));
  assert.ok(!rows[0].scrolled && !rows[0].classList.contains('hc-shown'));
  assert.equal(p.vars().pendingCheck, null, 'asked once, done once');
  assert.equal(p.revealPendingCheck(panel), null, 'a later drawing of Health marks nothing');
});

test('when lending is the first thing, Show opens Other places', async () => {
  const p = page();
  p.drawStatusLine(statusView({ checks: [], lending: { on: false, needsYou: true } }));
  await buttonNamed(p.line, 'Show').click();
  assert.deepEqual(p.opened, ['gateway']);
  assert.equal(p.vars().pendingCheck, null);
});

test('before the checks have run the line is grey, and an answer with no sentence hides it', () => {
  const p = page();
  p.drawStatusLine(statusView({ checks: null, watchMode: 'off', lending: { on: false, needsYou: false } }));
  assert.equal(p.line.className, 'status-line off');
  assert.equal(words(p.line), 'Not checked yet. Switching: off. Lending: off.');
  p.drawStatusLine({ needed: true, count: 2, items: [] });
  assert.equal(p.line.hidden, true, 'an older answer without the sentence');
  assert.equal(p.line.children.length, 0);
  assert.deepEqual(p.statusLineView(null), { show: false, text: '', tone: 'off', target: null });
});

test('the Health dot and the sentence are drawn from one answer, and the dot counts only what is on Health', async () => {
  const p = page({ sb: { attention: async () => busy }, extra: ['refreshHealthDot'] });
  await p.refreshHealthDot();
  assert.equal(p.dot.hidden, false);
  assert.equal(p.tab.attrs['aria-label'], 'Health: 1 check needs you', 'lending being off is fixed on Other places, so it is not counted on Health');
  assert.match(words(p.line), /^2 things need you:/, 'the sentence counts both');
  assert.deepEqual(p.healthDotView(statusView({ checks: [], lending: { on: false, needsYou: true } })), { show: false, label: '' });
});

test('a redraw takes the sentence from the checks already run and never starts them', async () => {
  const asked = [];
  const sb = { status: async () => { asked.push('status'); return calm; }, attention: async () => { asked.push('attention'); return busy; } };
  const p = page({ sb, extra: ['refreshStatusLine'] });
  await p.refreshStatusLine();
  assert.deepEqual(asked, ['status']);
  assert.equal(words(p.line), calm.text);
  // A refresh from the main process (lending turned on or off, the setting changed) redraws it.
  assert.ok(HTML.includes('\nsb.onRefresh(() => refreshStatusLine());\n'));
});

test('Health puts its billing checks under "Billing" with the line that says what they check', async () => {
  const panel = makeNode('div');
  panel.id = 'tab-health';
  const checks = [
    { id: 'billing-override', level: 'ok', title: 'No API key is set that would bill Claude Code per use', detail: 'd' },
    { id: 'cred-claude-work', level: 'ok', title: 'Claude Code Work is signed in', detail: 'd' },
  ];
  const p = loadPage(['MARK', 'healthCheckRow', 'classifyDoctorCheck', 'revealPendingCheck', 'healthGroupPill', 'renderHealth'], ['renderHealth'], {
    roots: [panel],
    lets: { pendingCheck: null },
    globals: {
      sb: { doctor: async () => checks },
      beginRender: () => 1,
      isCurrentRender: () => true,
      tabSubtabs: () => makeNode('div'),
      appendBackgroundPrograms: async () => true,
      watchRunning: () => {},
      refreshHealthDot: () => {},
      toast: () => {},
    },
  });
  await p.renderHealth();
  const card = all(panel).find((n) => n.className === 'health-group-card');
  assert.ok(card, 'the billing group is drawn');
  assert.match(card.children[0].innerHTML, /^<span>Billing<\/span>/);
  assert.equal(card.children[1].children[0].innerHTML, 'Checks that nothing on this computer is forcing your tools to bill a different account.');
  assert.match(card.children[1].children[1].children[1].innerHTML, /^No API key is set that would bill Claude Code per use/);
});

test('the status sentence sits between the tab strip and the scrolling page, in the flow of the window, with an edge a scrolled page slides under', () => {
  assert.match(HTML, /<\/div>\n {2}<div class="status-line" id="statusLine" role="status" hidden><\/div>\n {2}<div class="notices" id="notices" aria-live="polite"><\/div>\n {2}<div class="page" id="page">/);
  // The sentence is the one fixed line under the strip: drawn on the strip's own background
  // with a bottom edge, so a page that scrolls is never cut off flush under loose text.
  const rule = HTML.match(/\n  \.status-line\{([^}]*)\}/)[1];
  assert.match(rule, /background:var\(--card\)/);
  assert.match(rule, /border-bottom:1px solid var\(--line\)/);
  assert.match(HTML, /\n  \.page\{[^}]*overflow-y:auto/, 'and everything under it scrolls as one page');
  assert.doesNotMatch(HTML.match(/\n  \.panel\{([^}]*)\}/)[1], /overflow-y/, 'a page does not scroll on its own inside it');
  assert.ok(lift('drawStatusLine').includes("box.className = 'status-line ' + statusTone(view.tone);"));
});

test('a refresh with a changed answer moves the Health dot with the sentence, both ways', async () => {
  let answer = busy;
  const p = page({ sb: { status: async () => answer }, extra: ['refreshStatusLine'] });
  await p.refreshStatusLine();
  assert.equal(p.dot.hidden, false, 'a check needs the person: the dot shows');
  assert.equal(p.tab.attrs['aria-label'], 'Health: 1 check needs you');
  answer = calm;
  await p.refreshStatusLine();
  assert.equal(words(p.line), calm.text);
  assert.equal(p.dot.hidden, true, 'fixed: the dot goes with the sentence');
  assert.equal(p.tab.attrs['aria-label'], undefined);
  answer = busy;
  await p.refreshStatusLine();
  assert.equal(p.dot.hidden, false, 'a new warning shows on the tab at once');
});

test('the same answer again leaves the line as it is, so a screen reader does not read it again', () => {
  const p = page();
  p.drawStatusLine(busy);
  const first = p.line.children[1];
  p.drawStatusLine(busy);
  assert.equal(p.line.children[1], first, 'not rebuilt');
  p.drawStatusLine(calm);
  assert.notEqual(p.line.children[1], first, 'a different answer is drawn');
});

test('the line takes its colour from core, not from what it says', () => {
  const p = page();
  assert.equal(p.statusLineView({ ...busy, tone: 'bad' }).tone, 'bad');
  assert.equal(p.statusLineView({ ...calm, tone: 'warn' }).tone, 'warn');
  assert.equal(p.statusLineView({ ...calm, tone: undefined }).tone, 'off', 'a tone core did not send is grey');
});

test('Show in the Usage Monitor opens Health with the check brought into view, as the window\'s own Show does', async () => {
  const p = page({ extra: ['navigationTarget', 'navigateTo'] });
  assert.deepEqual(p.navigationTarget('health?check=cred-claude-work'), { place: 'health', id: 'cred-claude-work' });
  assert.deepEqual(p.navigationTarget('gateway'), { place: 'gateway', id: '' });
  assert.deepEqual(p.navigationTarget('health?check=a%20b'), { place: 'health', id: 'a b' });
  p.navigateTo(busy.show.action.slice('open:'.length));
  assert.deepEqual(p.opened, ['health']);
  // The check is waiting to be brought into view once Health has drawn, and is brought there.
  assert.equal(p.vars().pendingCheck, 'cred-claude-work', 'Health opens with the check asked for');
  const panel = makeNode('div');
  const row = makeNode('div');
  row.className = 'hc warn';
  row.dataset.check = 'cred-claude-work';
  panel.appendChild(row);
  assert.equal(p.revealPendingCheck(panel), row);
  assert.ok(row.scrolled && row.classList.contains('hc-shown'), 'and it is scrolled into view and marked');
  p.navigateTo('accounts');
  assert.deepEqual(p.opened, ['health', 'accounts']);
  assert.equal(p.vars().pendingCheck, null, 'a tab alone brings no check into view');
  assert.ok(HTML.includes('\nsb.onNavigate((hash) => navigateTo(hash));\n'));
});
