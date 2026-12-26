// Run: node --test test/skip-intro.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../skip-intro.plugin.js'), 'utf8');

/** Loads the plugin with just enough of a browser around it. */
function load(fetch) {
  const element = () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, append() {}, appendChild() {}, remove() {}, addEventListener() {}, setAttribute() {}, querySelector: () => null });
  const window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  const timers = [];
  vm.runInNewContext(source, {
    window, fetch, AbortController, URLSearchParams, performance,
    document: { addEventListener() {}, removeEventListener() {}, createElement: element, getElementById: () => null, querySelector: () => null, head: element(), body: element(), documentElement: element() },
    location: { hash: '' }, localStorage: { getItem: () => null }, console: { log() {}, warn() {}, error() {} }, CustomEvent: class {},
    setTimeout: (run, ms) => timers.push({ run, ms }), clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame() {},
  });
  return { plugin: window.SkipIntro, timers };
}
const { parseMkvChapters, alignToChapters, mergeSegments } = load().plugin._internals;
const plain = (x) => JSON.parse(JSON.stringify(x)); // objects from the vm have other prototypes

/** The start of a Matroska file with these chapter times (seconds). */
function mkv(starts) {
  const el = (id, body) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE((0x10000000 | body.length) >>> 0);
    return Buffer.concat([Buffer.from(id, 'hex'), size, body]);
  };
  const atoms = starts.map((s) => {
    const ns = Buffer.alloc(8);
    ns.writeBigUInt64BE(BigInt(Math.round(s * 1e9)));
    return el('b6', el('91', ns));
  });
  const chapters = el('1043a770', el('45b9', Buffer.concat(atoms)));
  return new Uint8Array(Buffer.concat([el('1a45dfa3', Buffer.alloc(4)), el('18538067', Buffer.concat([chapters, el('1f43b675', Buffer.alloc(16))]))]));
}

// House of Cards S4E1 and S3E10: TheIntroDB's answers and the chapters of a disc release with a recap up front.
const S4E1 = {
  duration: 2961.98,
  api: { intro: [{ start_ms: 74917, end_ms: 167298, submission_count: 26 }], recap: [{ start_ms: 0, end_ms: 0, submission_count: 1 }], credits: [{ start_ms: 2780815, end_ms: null, submission_count: 22 }] },
  chapters: [0, 46.046, 211.878, 613.071, 1241.574, 1837.461, 2303.676, 2820.609],
};
const S3E10 = {
  duration: 3446.3,
  list: [{ type: 'outro', start: 0, end: 102.436, votes: 1 }, { type: 'outro', start: 3266.241, end: 3446.3, votes: 20 }],
  chapters: [0, 48.757, 148.482, 708.374, 1256.255, 1739.238, 2380.211, 3133.756, 3308.222],
};
const info = { videoId: 'tt1856010:4:1', imdbId: 'tt1856010', season: 4, episode: 1, streamUrl: 'http://127.0.0.1:11470/x/0' };
const server = (apiStatus, fileStatus = 206) => async (url) => (String(url).startsWith(info.streamUrl)
  ? new Response(mkv(S4E1.chapters), { status: fileStatus })
  : new Response(JSON.stringify(S4E1.api), { status: apiStatus() }));

test('chapters are read from a Matroska file', () => {
  assert.deepEqual(plain(parseMkvChapters(mkv([0, 46.046, 211.878]))), [0, 46.046, 211.878]);
});
test('other and broken files have no chapters', () => {
  assert.equal(parseMkvChapters(new Uint8Array(0)).length, 0);
  assert.equal(parseMkvChapters(new Uint8Array([0, 0, 0, 32, 102, 116, 121, 112])).length, 0);
  const file = mkv([0, 46, 211]);
  for (let n = 0; n < file.length; n++) parseMkvChapters(file.slice(0, n)); // cut anywhere: no exception
});

test('times move to the chapters when the file opens with a recap', async () => {
  const { segments } = await load(server(() => 200)).plugin._internals.resolveSegments(info, S4E1.duration);
  const [intro, outro] = segments;
  assert.equal(segments.length, 2);
  assert.ok(Math.abs(intro.start - 119.5) < 0.1 && Math.abs(intro.end - 211.878) < 0.01);
  assert.ok(Math.abs(outro.start - 2820.609) < 0.01 && outro.isTail);
});
test('a server without range support is not used', async () => {
  const { segments } = await load(server(() => 200, 200)).plugin._internals.resolveSegments(info, S4E1.duration);
  assert.equal(segments[0].start, 74.917);
});
test('times stay when the chapters do not confirm a move', () => {
  const list = [{ type: 'intro', start: 60, end: 150, votes: 9 }, { type: 'outro', start: 2500, end: 2600, votes: 9 }];
  for (const chapters of [[0, 60, 150, 900, 2500], [0, 50, 700, 1400, 2100], [0, 90, 180, 1300, 2502], [0, 300, 600, 900], [0], []]) {
    assert.deepEqual(plain(alignToChapters(list, chapters, 2600)), list);
  }
});
test('an intro filed as credits is used as the intro', () => {
  const segs = mergeSegments([alignToChapters(S3E10.list, S3E10.chapters, S3E10.duration)], S3E10.duration);
  assert.deepEqual(plain(segs.map((s) => [s.type, Math.round(s.start), Math.round(s.end)])), [['intro', 49, 148], ['outro', 3308, 3446]]);
});

test('credits in the first half are ignored', () => {
  const segs = mergeSegments([S3E10.list], S3E10.duration);
  assert.deepEqual(plain(segs.map((s) => s.start)), [3266.241]);
});
test('the entry with the most votes wins, and separate credits are kept', () => {
  const segs = mergeSegments([[
    { type: 'intro', start: 10, end: 40, votes: 1 }, { type: 'intro', start: 100, end: 160, votes: 8 },
    { type: 'outro', start: 1200, end: 1250, votes: 5 }, { type: 'outro', start: 1300, end: 1400, votes: 2 },
  ]], 1400);
  assert.deepEqual(plain(segs.map((s) => s.start)), [100, 1200, 1300]);
});
test('AniSkip wins over TheIntroDB, and credits still skip the preview', () => {
  const segs = mergeSegments([
    [{ type: 'intro', start: 10, end: 100, source: 'AniSkip' }],
    [{ type: 'intro', start: 200, end: 290, votes: 50 }, { type: 'outro', start: 1300, end: 1390, votes: 3 }, { type: 'preview', start: 1391, end: 1420, votes: 3 }],
  ], 1420);
  assert.equal(segs.filter((s) => s.type === 'intro').length, 1);
  assert.equal(segs[0].source, 'AniSkip');
  assert.equal(segs[1].skipTo, 1420);
});

test('a rate limited lookup is tried again', async () => {
  let calls = 0;
  const { plugin, timers } = load(server(() => (calls++ ? 200 : 429)));
  await plugin.controller.load(info, S4E1.duration);
  assert.equal(plugin.controller.segments.length, 0);
  const retry = timers.filter((t) => t.ms === 12000);
  assert.equal(retry.length, 1);
  retry[0].run();
  for (let i = 0; i < 100 && !plugin.controller.segments.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(plugin.controller.segments.length, 2);
});
test('retries stop after two', async () => {
  const { plugin, timers } = load(server(() => 429));
  await plugin.controller.load(info, S4E1.duration, 2);
  assert.equal(timers.filter((t) => t.ms === 12000).length, 0);
});
