import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meterTone, warningLevel, withMeterTones, METER_AMBER_AT, METER_RED_AT } from '../core/hooks.js';
import { trayFlyoutModel } from '../core/tray.js';
import { pageText, scriptOf } from '../test-support/stylesheet.js';
import { withoutComments } from '../test-support/code-only.js';

// A usage meter's colour is decided once, in core (core/hooks.js meterTone), and sent with the
// reading to the window and the Usage Monitor: green below 70%, amber from 70% and red from
// 90%, on every meter. For a while it followed the person's own warning level for that window,
// so a week 91% used drew green under a weekly level of 95%. The fixed colours were asked
// back, and the warning levels now decide only when an alert is sent.

const PAGES = { window: pageText('window'), monitor: pageText('monitor') };

/** One top-level function of a page, by the column-0 rule the pages keep. */
function lift(name, html) {
  const lines = html.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  assert.ok(start >= 0, `found ${name}`);
  const end = lines.findIndex((l, i) => i > start && l === '}');
  return lines.slice(start, end + 1).join('\n');
}

const DEFAULTS = { session: 80, week: 85 };

// test('a meter is green below the person\'s warning level for its window, amber from it and red from 90% (or at 100% when the warning level itself is 90% or above)', () => {
//   const five = (usedPercent, th = DEFAULTS) => meterTone({ key: 'session', label: 'Five-hour', usedPercent }, th);
//   const week = (usedPercent, th = DEFAULTS) => meterTone({ key: 'week', label: 'Week (all models)', usedPercent }, th);
//   // assert.deepEqual([five(0), five(79), five(80), five(99), five(100)], ['ok', 'ok', 'warn', 'warn', 'bad']);
//   // assert.deepEqual([week(84), week(85), week(100)], ['ok', 'warn', 'bad'], 'the weekly level is 85% by default');
//   assert.deepEqual([five(0), five(79), five(80), five(89), five(90), five(99), five(100)], ['ok', 'ok', 'warn', 'warn', 'bad', 'bad', 'bad']);
//   assert.deepEqual([week(84), week(85), week(89), week(90), week(100)], ['ok', 'warn', 'warn', 'bad', 'bad'], 'the weekly level is 85% by default and red from 90%');
//   assert.equal(five(60, { session: 60, week: 85 }), 'warn', 'the person\'s own level');
//   assert.equal(five(90, { session: 60, week: 85 }), 'bad', 'red from 90% when the warning level is under 90%');
//   assert.equal(week(90, { session: 60, week: 95 }), 'ok', 'still green below a 95% warning level');
//   assert.equal(week(95, { session: 60, week: 95 }), 'warn', 'amber from 95% to 99% when the warning level is 95%');
//   assert.equal(week(100, { session: 60, week: 95 }), 'bad');
//   assert.deepEqual([five(89, { session: 90, week: 90 }), five(90, { session: 90, week: 90 }), five(99, { session: 90, week: 90 }), five(100, { session: 90, week: 90 })], ['ok', 'warn', 'warn', 'bad']);
//   assert.equal(five(79, undefined), 'ok', 'no saved levels: the defaults');
//   assert.equal(meterTone({ key: 'session', usedPercent: null }, DEFAULTS), null, 'no percentage, no colour');
// });
test('a meter is green below 70%, amber from 70% and red from 90%, whatever warning levels the person set', () => {
  const five = (usedPercent, th = DEFAULTS) => meterTone({ key: 'session', label: 'Five-hour', usedPercent }, th);
  const week = (usedPercent, th = DEFAULTS) => meterTone({ key: 'week', label: 'Week (all models)', usedPercent }, th);
  assert.deepEqual([five(0), five(69), five(70), five(89), five(90), five(99), five(100)], ['ok', 'ok', 'warn', 'warn', 'bad', 'bad', 'bad']);
  assert.deepEqual([week(69), week(70), week(89), week(90), week(100)], ['ok', 'warn', 'warn', 'bad', 'bad'], 'the weekly meter by the same rule');
  // What was reported: a weekly warning level of 95%, and a week 91% used that drew green.
  assert.equal(week(91, { session: 80, week: 95 }), 'bad', 'red at 91%, though no weekly alert is due before 95%');
  assert.equal(week(75, { session: 80, week: 95 }), 'warn', 'and amber from 70%');
  assert.equal(five(60, { session: 60, week: 85 }), 'ok', 'a warning level of 60% sends its alert at 60% and leaves the meter green');
  assert.deepEqual([five(89, { session: 90, week: 90 }), five(90, { session: 90, week: 90 })], ['warn', 'bad']);
  assert.equal(meterTone({ key: 'week_sonnet', label: 'Week (Sonnet)', usedPercent: 91 }, { session: 80, week: 95 }), 'bad', 'a model\'s own week by the same rule');
  // Called without the helpers above, whose missing levels would become the defaults.
  for (const th of [undefined, null, {}, { session: 1, week: 100 }]) {
    const tone = (usedPercent) => meterTone({ key: 'week', label: 'Week (all models)', usedPercent }, th);
    assert.deepEqual([tone(69), tone(70), tone(89), tone(90)], ['ok', 'warn', 'warn', 'bad'], 'no levels, or any levels: the same colours');
  }
  assert.deepEqual([METER_AMBER_AT, METER_RED_AT], [70, 90]);
  assert.equal(meterTone({ key: 'session', usedPercent: null }, DEFAULTS), null, 'no percentage, no colour');
});

// warningLevel is kept beside the rule it served (core/hooks.js); no colour reads it now.
test('a meter with no level of its own takes the five-hour level for a five-hour window and the weekly level otherwise', () => {
  assert.equal(warningLevel({ key: 'week_sonnet', label: 'Week (Sonnet)' }, { session: 70, week: 90 }), 90);
  assert.equal(warningLevel({ key: 'gemini-5h', label: 'Gemini (five-hour)' }, { session: 70, week: 90 }), 70);
  assert.equal(warningLevel({ key: 'credits-x', label: 'Premium (monthly)' }, { session: 70, week: 90 }), 90);
});

test('a reading reaches the window with each meter\'s colour on it, and anything else comes back as it was', () => {
  const reading = { source: 'api', windows: [{ key: 'session', usedPercent: 81 }, { key: 'extra', usedPercent: null }] };
  const toned = withMeterTones(reading, DEFAULTS);
  assert.deepEqual(toned.windows.map((w) => w.tone), ['warn', null]);
  assert.equal(toned.source, 'api');
  assert.equal(reading.windows[0].tone, undefined, 'the cached reading itself is not changed');
  assert.deepEqual(withMeterTones({ error: 'unsupported' }, DEFAULTS), { error: 'unsupported' });
  assert.equal(withMeterTones(null, DEFAULTS), null);
});

// test('the Usage Monitor\'s model carries the same colours, from the same levels', () => {
//   const model = trayFlyoutModel({
//     providers: [{ id: 'claude', name: 'Claude Code' }],
//     accounts: [{ id: 'a', provider: 'claude', label: 'Work' }],
//     activeIds: { claude: 'a' },
//     signedIn: { a: true },
//     quotas: { a: { windows: [{ key: 'session', label: 'Five-hour', usedPercent: 82 }, { key: 'week', label: 'Week (all models)', usedPercent: 82 }] } },
//     thresholds: DEFAULTS,
//   });
//   const acct = model.providers[0].accounts[0];
//   assert.deepEqual(acct.windows.map((w) => w.tone), ['warn', 'ok'], '82% is past the five-hour level and under the weekly one');
//   assert.equal(acct.session.tone, 'warn');
//   assert.equal(acct.week.tone, 'ok');
// });
test('the Usage Monitor\'s model carries the same colours, whatever levels it is handed', () => {
  const quotas = { a: { windows: [{ key: 'session', label: 'Five-hour', usedPercent: 75 }, { key: 'week', label: 'Week (all models)', usedPercent: 91 }] } };
  for (const thresholds of [DEFAULTS, { session: 80, week: 95 }, undefined]) {
    const model = trayFlyoutModel({
      providers: [{ id: 'claude', name: 'Claude Code' }],
      accounts: [{ id: 'a', provider: 'claude', label: 'Work' }],
      activeIds: { claude: 'a' },
      signedIn: { a: true },
      quotas,
      thresholds,
    });
    const acct = model.providers[0].accounts[0];
    assert.deepEqual(acct.windows.map((w) => w.tone), ['warn', 'bad'], '75% is amber and 91% is red, under every level');
    assert.equal(acct.session.tone, 'warn');
    assert.equal(acct.week.tone, 'bad');
  }
});

test('the window and the Usage Monitor draw the tone core sent, agree with each other for every percentage, and decide none themselves', () => {
  const pageMeterTone = new Function(`${lift('meterTone', PAGES.window)}\nreturn meterTone;`)();
  const monitorBarTone = new Function(`${lift('barTone', PAGES.monitor)}\nreturn barTone;`)();
  for (const th of [DEFAULTS, { session: 60, week: 95 }]) {
    for (let pct = 0; pct <= 100; pct += 1) {
      for (const key of ['session', 'week']) {
        const win = withMeterTones({ windows: [{ key, usedPercent: pct }] }, th).windows[0];
        assert.equal(pageMeterTone(win), win.tone, `window ${key} ${pct}%`);
        assert.equal(monitorBarTone(win), win.tone, `Usage Monitor ${key} ${pct}%`);
      }
    }
  }
  assert.equal(pageMeterTone({ usedPercent: 100 }), 'off', 'no tone sent: grey, not a guess');
  assert.equal(monitorBarTone({ usedPercent: 100 }), 'off');
  // Neither page compares a percentage with a number of its own to pick a colour.
  for (const [name, html] of Object.entries(PAGES)) {
    for (const fn of name === 'window' ? ['meterTone', 'barClass'] : ['barTone', 'renderMeter']) {
      const body = withoutComments(lift(fn, html));
      assert.doesNotMatch(body, />=\s*(70|80|85|90)\b/, `${name} ${fn} has no level of its own`);
    }
  }
  assert.ok(scriptOf(PAGES.monitor).includes('const tone = barTone(win);'), 'the Usage Monitor colours a meter from its window');
});
