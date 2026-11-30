// PiShock: limits are applied before anything is sent, and the request matches the PiShock API.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { PiShock, pishockCommand } = await import('../src/pishock.ts');
const { DEFAULT_CONFIG, pishockFor } = await import('../src/config.ts');

const cfg = () => {
  const c = structuredClone(DEFAULT_CONFIG);
  Object.assign(c.pishock, { enabled: true, username: 'me', apikey: 'key', shareCodes: 'AAA, BBB' });
  return c;
};

test('caps shock intensity, duration and scales damage', () => {
  const p = cfg().pishock;
  assert.equal(pishockCommand(p, { mode: 'off', intensity: 50, duration: 1 }, null), null);
  assert.deepEqual(pishockCommand(p, { mode: 'shock', intensity: 90, duration: 10 }, null), { op: 0, mode: 'shock', intensity: 25, duration: 3 });
  assert.deepEqual(pishockCommand(p, { mode: 'vibrate', intensity: 40, duration: 1 }, 5), { op: 1, mode: 'vibrate', intensity: 20, duration: 1 });
  assert.equal(pishockCommand(p, { mode: 'vibrate', intensity: 40, duration: 1 }, 15).intensity, 60);
  assert.equal(pishockCommand(p, { mode: 'beep', intensity: 0, duration: 1 }, null).op, 2);
  assert.equal(pishockCommand({ ...p, maxShockIntensity: 0 }, { mode: 'shock', intensity: 10, duration: 1 }, null), null);
});

test('defaults: PiShock off, and died is a gentle 1s shock', () => {
  assert.equal(DEFAULT_CONFIG.pishock.enabled, false);
  const d = pishockFor(DEFAULT_CONFIG, 6, 15);
  assert.deepEqual(pishockCommand(DEFAULT_CONFIG.pishock, d.rule, d.scale), { op: 0, mode: 'shock', intensity: 10, duration: 1 });
});

test('sends one request per share code, and spaces out shocks', async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response('Operation Succeeded.'); };
  try {
    const c = cfg(), log = [];
    const ps = new PiShock(() => c, log);
    assert.equal(await ps.send({ op: 0, mode: 'shock', intensity: 10, duration: 1 }, 'died'), null);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].url, 'https://do.pishock.com/api/apioperate');
    assert.deepEqual(sent[0].body, { Username: 'me', Apikey: 'key', Code: 'AAA', Name: 'WoW LovenseLink', Op: '0', Duration: '1', Intensity: '10' });
    assert.equal(sent[1].body.Code, 'BBB');
    assert.equal(ps.status, 'OK');
    // A second shock straight away is skipped (still running, and inside the gap between shocks).
    assert.match(await ps.send({ op: 0, mode: 'shock', intensity: 10, duration: 1 }, 'wipe'), /skipped/);
    assert.equal(sent.length, 2);
    // Master switch off: nothing is sent.
    c.enabled = false;
    assert.ok(await ps.send({ op: 2, mode: 'beep', intensity: 1, duration: 1 }, 'x'));
    assert.equal(sent.length, 2);
  } finally { globalThis.fetch = realFetch; }
});

test('reports PiShock errors', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('Shocker is Paused, unable to send command.');
  try {
    const c = cfg(), log = [];
    const ps = new PiShock(() => c, log);
    await ps.send({ op: 2, mode: 'beep', intensity: 1, duration: 1 }, 'test');
    assert.match(ps.status, /Paused/);
    assert.equal(log[0].ok, false);
  } finally { globalThis.fetch = realFetch; }
});
