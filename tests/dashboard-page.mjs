#!/usr/bin/env node
// The dashboard page in a real browser: the interactions in mockup/interactions.json and mockup/v3/interactions.json
// (the rail, Overview, session tabs, Mailbox and Memory pages of mockup/v3/home.html), live polling and going offline.
// Run with the isolated server: node tests/browser-run.mjs (requires Playwright).
// Or use an existing static server: node tests/dashboard-page.mjs [http://127.0.0.1:47400]
// Not part of tests/run.sh, which runs without a browser.
import { chromium } from 'playwright';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { board, exampleMachine, mailbox } from '../plugins/proof/scripts/dashboard.mjs';
import { EventSession } from '../plugins/proof/scripts/timeline.mjs';
import { send } from '../plugins/proof/scripts/mail.mjs';

const BASE = process.argv[2] || 'http://127.0.0.1:47400';
const PAGE = `${BASE}/plugins/proof/scripts/dashboard.html`;
const FIX = `${BASE}/tests/fixtures/dashboard`;
let pass = 0, fail = 0;
const artifacts = process.env.PROOF_BROWSER_ARTIFACTS ? resolve(process.env.PROOF_BROWSER_ARTIFACTS) : mkdtempSync(join(tmpdir(), 'proof-browser-'));
mkdirSync(artifacts, { recursive: true });
let captureCount = 0;
async function captureFailure(name) {
  for (const context of browser.contexts()) for (const p of context.pages()) {
    if (captureCount >= 12) return;
    const file = `${++captureCount}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 70)}.png`;
    try { await p.screenshot({ path: join(artifacts, file), fullPage: true, timeout: 5000 }); } catch {}
  }
}
// expect(name, check): passes once check() is true, polling for up to a second (the page re-renders asynchronously).
const expect = async (name, check) => {
  let ok = false;
  for (let i = 0; i < 20 && !ok; i++) { try { ok = !!(await check()); } catch { ok = false; } if (!ok) await new Promise(r => setTimeout(r, 50)); }
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`); ok ? pass++ : fail++;
  if (!ok) await captureFailure(name);
};

const browser = await chromium.launch();
const errors = [];
const traces = new Map();
let pageNumber = 0;
async function newPage(options) {
  const p = await browser.newPage(options);
  p.on('pageerror', error => errors.push(error.message));
  await p.context().tracing.start({ screenshots: true, snapshots: true });
  traces.set(p.context(), ++pageNumber);
  return p;
}
async function closePage(p) {
  const context = p.context(), number = traces.get(context);
  if (number != null) {
    await context.tracing.stop({ path: join(artifacts, `page-${number}-trace.zip`) });
    traces.delete(context);
  }
  await p.close();
}
const page = await newPage({ viewport: { width: 1440, height: 900 } });
const id = t => page.locator(`[data-testid="${t}"]`).first();
const text = async t => (await id(t).innerText()).replace(/\s+/g, ' ').trim();
const count = t => page.locator(`[data-testid="${t}"]`).count();
const hash = () => page.evaluate(() => location.hash);
// The fixture's first session (a routed fixture that isn't on disk is a copy of home--working: its first is checkout).
const firstId = async fixture => { try { return (await (await fetch(`${FIX}/${fixture}.json`)).json()).sessions[0].id; } catch { return 'checkout'; } };
// open(q, fixture): the page opens on the Overview, so this opens the fixture's first session unless q has a hash.
const open = async (q = '', fixture = 'home--working') => { const h = q.includes('#') ? '' : `#s=${await firstId(fixture)}`; await page.goto(`${PAGE}?data=/tests/fixtures/dashboard/${fixture}.json${q}${h}&r=${Math.random()}`); await id('title').waitFor(); };
const overview = async (q = '', fixture = 'home--working') => { await page.goto(`${PAGE}?data=/tests/fixtures/dashboard/${fixture}.json${q}&r=${Math.random()}`); await id('title').waitFor(); };

try {
console.log('== overview and rail');
await overview();
await expect('the dashboard opens on the Overview of every session', async () => (await text('title')) === 'Overview' && !(await hash()).includes('s=') && (await id('nav-overview').getAttribute('aria-current')) === 'page');
await expect('its header counts sessions and projects', async () => (await text('title-sub')) === '8 sessions · 3 projects');
await expect('the rail lists every session, the one that needs you first with its orange mark', async () => (await text('rail-1')).startsWith('Admin access on production') && (await page.locator('[data-testid="rail-1"] .yb').count()) === 1 && (await count('rail-8')) === 1 && !(await count('rail-9')) && !(await count('rail-more')));
await expect('the table: needs you, then working, then the rest', async () => (await text('row-1-title')) === 'Admin access on production' && (await text('row-1-state')) === 'needs you' && (await text('row-2-state')) === 'working' && (await text('row-3-state')) === 'working' && (await text('row-4-state')) === 'finished');
await expect('a row says what it is doing, its agents, gate and features', async () => (await text('row-2-doing')) === '3 agents running' && (await text('row-2-agents')) === '3 running' && (await text('row-2-gate')) === 'failed' && (await text('row-2-progress')) === '12 of 20 features' && (await text('row-1-doing')) === 'Asked you a question');
await expect('the tiles: sessions, agents, activity in the last hour, memory', async () => (await text('k-sessions')) === '8' && (await text('k-sessions-s')) === '2 working · 1 needs you' && (await text('k-agents')) === '3 running' && (await page.locator('[data-testid="k-activity"] i').count()) === 20 && (await count('k-mem')) === 1);
await expect('one thing needs you: the chip names it; memory is under the line, so no memory chip', async () => (await text('chip-you')) === 'Admin access on production asked you' && !(await count('chip-mem')));
await id('chip-you').click();
await expect('the chip opens what needs you', async () => (await text('title')) === 'Admin access on production' && (await hash()).includes('s=admin') && (await id('rail-1').getAttribute('aria-current')) === 'page');
await expect('on its page the session does not repeat the chip: the status card already says it', async () => !(await count('chip-you')));
await page.keyboard.press('o');
await expect('O goes back to the Overview', async () => (await text('title')) === 'Overview');
await id('row-2').click();
await expect('a row opens its session, with a breadcrumb back', async () => (await text('title')) === 'Checkout flow build' && (await text('crumb-overview')) === 'Overview' && (await id('dt-activity').getAttribute('aria-selected')) === 'true');
await id('crumb-overview').click();
await expect('the breadcrumb goes back to the Overview', async () => (await text('title')) === 'Overview');
await page.keyboard.press('3');
await expect('1 to 9 open sessions in the rail order', async () => (await text('title')) === 'Dashboard UI redesign');
await page.keyboard.press('Escape');
await expect('Esc goes back to the Overview', async () => (await text('title')) === 'Overview');
await id('rail-2').click();
await expect('a rail row opens its session', async () => (await text('title')) === 'Checkout flow build');
await page.keyboard.press('Backspace');
await expect('Backspace goes back to the Overview', async () => (await text('title')) === 'Overview');
await page.keyboard.press('y');
await expect('Y opens Memory', async () => (await text('title')) === 'Memory, this Mac' && (await id('nav-memory').getAttribute('aria-current')) === 'page');
await page.keyboard.press('m');
await expect('M opens the Mailbox', async () => (await text('title')) === 'Mailbox' && (await id('nav-mail').getAttribute('aria-current')) === 'page');
// Many sessions: the rail shows 12, the rest behind "Show N more".
await page.route(u => u.pathname.endsWith('/many.json'), async r => {
  const f = JSON.parse(await (await fetch(`${FIX}/home--working.json`)).text());
  f.sessions = [...f.sessions, ...f.sessions.slice(3).map(x => ({ ...x, id: `${x.id}-2`, title: `${x.title} (2)` }))];
  await r.fulfill({ contentType: 'application/json', body: JSON.stringify(f) });
});
await overview('', 'many');
await expect('13 sessions: 12 in the rail and Show 1 more', async () => (await count('rail-12')) === 1 && !(await count('rail-13')) && (await text('rail-more')) === 'Show 1 more' && (await count('row-13')) === 1);
await id('rail-more').click();
await expect('Show more lists the rest; the label becomes Show fewer', async () => (await count('rail-13')) === 1 && (await text('rail-more')) === 'Show fewer');
await overview('', 'empty');
await expect('no sessions: the empty state, in the mockup\'s words', async () => (await text('empty-title')) === 'No sessions yet' && (await text('empty-body')).startsWith('Start Claude Code in a project with proof turned on') && (await count('empty-range-2')) === 1);
await overview('', 'switcher--hidden-needs-you');
await expect('a session that needs you comes first in the rail, wherever it is in the feed', async () => (await text('rail-1')).startsWith('Admin access on production') && (await page.locator('[data-testid="rail-1"] .yb').count()) === 1);

console.log('== memory chip');
await overview('&theme=dark', 'home--memory-warning');
await expect('past the warning line: an amber memory chip, no banner, and the rail footer in amber', async () => (await text('chip-mem')) === 'Memory 85% · runs wait' && !(await count('mem-banner')) && (await page.locator('[data-testid="rail-mem"] b.hi').count()) === 1);
await id('chip-mem-x').click();
await expect('✕ hides the chip; the rail still shows memory', async () => !(await count('chip-mem')) && (await count('rail-mem')) === 1);
await overview('&theme=dark', 'home--memory-warning');
await expect('a reload brings it back', async () => (await count('chip-mem')) === 1);
await id('chip-mem').click();
await expect('the chip opens Memory', async () => (await text('title')) === 'Memory, this Mac');

console.log('== command palette');
await page.keyboard.press('Control+k');
await expect('Ctrl+K opens the palette with the search focused', async () => await id('sw-search').evaluate(e => e === document.activeElement));
await page.keyboard.type('eap');
await expect('typing filters to the project, needs-you still on top', async () => (await text('sw-group-1')) === 'eap_multi_agent_backend' && !(await count('sw-group-2')) && (await text('sw-item-1')).startsWith('Admin access on production'));
await page.keyboard.press('ArrowDown');
await page.keyboard.press('Enter');
await expect('arrow and Enter open a session', async () => (await text('title')) === 'TRB test case documents review' && (await id('dt-activity').getAttribute('aria-selected')) === 'true' && !(await count('switcher')));
await page.keyboard.press('Control+k');
await page.keyboard.press('Escape');
await expect('Esc closes the palette', async () => !(await count('switcher')));

console.log('== range');
await open();
await expect('the range tabs are 5m, 1h, 6h and Session', async () => [await text('range-1'), await text('range-2'), await text('range-3'), await text('range-4')].join(' ') === '5m 1h 6h Session');
await id('range-1').click();
await expect('5m re-draws the chart in 1-minute bars', async () => (await text('act-desc')).startsWith('every minute'));
await expect('5m counts at most 5 minutes of work', async () => /^([0-5]m|\d+s|0m)$/.test(await text('leg-1-value')));
await id('range-2').click();
await expect('1h re-draws the chart in 5-minute bars', async () => (await text('act-desc')).startsWith('every 5 minutes'));
await id('range-3').click();
await expect('6h re-draws the chart in 15-minute bars', async () => (await text('act-desc')).startsWith('every 15 minutes'));
await id('range-4').click();
await expect('Session goes back to 10-minute bars', async () => (await text('act-desc')).startsWith('every 10 minutes'));
await page.goto(`${PAGE}?data=/tests/fixtures/dashboard/home--working.json#s=checkout&r=hour`); await id('title').waitFor();
await expect('a link saved with the old r=hour still opens on 1h', async () => (await id('range-2').getAttribute('aria-pressed')) === 'true');

console.log('== long step on the main thread');
const LONG = 'Deploy the admin site to Vercel production and check every route answers';
await page.route(u => u.pathname.endsWith("/home--long-step.json"), async r => {
  const f = JSON.parse(await (await fetch(`${FIX}/home--working.json`)).text()), s = f.sessions[0];
  s.now = s.now.filter(n => n.type === 'main').map(n => ({ ...n, label: LONG }));
  s.units = s.units.map(u => ({ ...u, running: false, end: u.end || f.now - 60e3 }));
  await r.fulfill({ contentType: 'application/json', body: JSON.stringify(f) });
});
await open('', 'home--long-step');
await expect('a long step stays inside the main thread node', async () => page.evaluate(() => {
  const n = document.querySelector('[data-testid="node-main"]'), b = n.querySelector('.badge');
  return b.getBoundingClientRect().right <= n.getBoundingClientRect().right - 8 && b.scrollWidth > b.clientWidth;
}));
await id('node-main').hover();
await expect('the full step is in the tooltip', async () => (await page.locator('.tip').innerText()).includes(LONG));
await open();

console.log('== tooltips');
await page.locator('[data-testid="activity"] rect[data-tip]').nth(3).hover();
await expect('a chart column lists its activity', async () => (await page.locator('.tip').innerText()).includes('Thinking & writing'));
await id('node-lane-b').hover();
await expect('an agent node says what it is doing', async () => (await page.locator('.tip').innerText()).includes('Running e2e tests'));

console.log('== session tabs');
await page.keyboard.press('w');
await expect('W opens Where the time went as a tab', async () => await id('t-cats').isVisible() && (await id('dt-time').getAttribute('aria-selected')) === 'true' && (await hash()).includes('d=time'));
await page.keyboard.press('t');
await expect('T switches to the Timeline tab', async () => await id('wf-title').isVisible() && (await id('dt-timeline').getAttribute('aria-selected')) === 'true');
await page.locator('[data-testid="wf-chart"] rect[data-tip]').nth(5).hover();
await expect('hovering a block shows what ran', async () => /Main thread · \d\d:\d\d/.test(await page.locator('.tip').innerText()));
await id('dt-log').click();
await id('log-tab-5').click();
await expect('log filters change what is listed', async () => (await text('log-count')).endsWith('of 40'));
await expect('gate failures since the last pass show beside the tabs', async () => (await text('foot-gate')) === '1 gate failure');
await page.keyboard.press('l');
await expect("the open tab's key goes back to Activity", async () => await id('agents-card').isVisible() && (await id('dt-activity').getAttribute('aria-selected')) === 'true');
await id('dt-time').click();
await id('dt-activity').click();
await expect('Activity goes back to the session home', async () => await id('agents-card').isVisible() && !(await count('tab-pane')));
await expect('no sheet, no scrim: the tabs are the page', async () => !(await count('sheet')) && !(await count('scrim')));

console.log('== drill-down and views');
await id('node-lane-b').click();
await expect('an agent opens its drill-down', async () => (await text('title')) === 'Lane B unit 13: payment screen' && (await text('brief-text')).startsWith('Build the payment screen'));
await id('show-earlier').click();
await expect('show earlier lists every tool call', async () => (await page.locator('[data-testid^="call-"][data-testid$="-time"]').count()) === 40);
await page.keyboard.press('Backspace');
await expect('Backspace goes back', async () => await id('agents-card').isVisible());
await id('node-main').click();
await expect('the main thread has a drill-down', async () => (await text('title')) === 'Main thread' && (await text('status-title')) === 'Waiting on 3 agents');
await id('back').click();
await expect('back returns to the session', async () => await id('agents-card').isVisible());
await id('nav-memory').click();
await expect("the rail's Memory opens the memory view", async () => (await text('mem-used')).startsWith('68% used'));
await open('#s=admin');
await id('answer-copy').click();
await expect('copy path says Copied', async () => (await text('answer-copy')) === 'Copied');
await open('#s=release');
await id('time-open').click();
await expect('Open in full opens the Where the time went tab', async () => await id('t-cats').isVisible() && (await id('dt-time').getAttribute('aria-selected')) === 'true');

console.log('== agent badge');
await open();
await expect('the session header names the agent it runs in', async () => (await text('agent-badge')) === 'opencode' && (await id('agent-badge').getAttribute('title')) === 'Runs in opencode');
await expect('copy that named Claude names the agent', async () => (await text('leg-1-name')) === 'opencode working');
await open('#s=admin');
await expect('a Claude session says Claude', async () => (await text('agent-badge')) === 'Claude');
await open('#m=1');
await expect('switcher rows carry their agent', async () => (await id('sw-item-3').getAttribute('data-agent')) === 'cursor' && (await page.locator('[data-testid="sw-item-3"] .badge.agent').innerText()) === 'Cursor');

console.log('== what proof caught');
await open();
await expect('all time by default: 16 caught, 64 sessions, 12 weekly bars', async () => (await id('recap-range-3').getAttribute('class')) === 'on' && (await text('recap-caught-value')) === '16' && (await text('recap-sessions')) === '64 sessions' && (await page.locator('[data-testid="recap-bars"] i').count()) === 12);
await page.locator('[data-testid="recap-bars"] i').nth(10).hover();
await expect('a bar says how many it caught and when', async () => (await page.locator('.tip').innerText()).replace(/\s+/g, ' ') === '4 caught 1 week ago');
await id('recap-handed').hover();
await expect('handed back splits asked you and gave up', async () => (await page.locator('.tip').innerText()).includes('46 times it asked you'));
await id('recap-flaky').hover();
await expect('flaky says what it means', async () => (await page.locator('.tip').innerText()) === 'Failed, then passed on a re-run with no change');
await id('recap-range-2').click();
await expect('7 days: 4 caught, bars per day ending today', async () => (await text('recap-caught-value')) === '4' && (await text('recap-time-value')) === '38m' && (await page.locator('[data-testid="recap-bars"] i').count()) === 7 && (await text('recap-axis-end')) === 'today');
await id('recap-range-1').click();
await expect('this session: its gate runs as a tracker, 1 caught, 9m in checks', async () => (await text('recap-sessions')) === 'this session' && (await text('recap-caught-label')) === 'failure caught before you saw it' && (await text('recap-time-value')) === '9m' && (await page.locator('[data-testid="recap-session-tracker"] i').count()) === 14);
await id('range-1').click();
await expect("the page's range tabs don't change the card", async () => (await text('recap-sessions')) === 'this session');
await open();
await expect('the choice is remembered in this browser', async () => (await id('recap-range-1').getAttribute('class')) === 'on');
await page.evaluate(() => localStorage.removeItem('proof-recap-range'));
await open('', 'recap--reading');
await expect('while past sessions are read, it says how far it got', async () => (await text('recap-loading-text')) === 'Reading past sessions… 23 of 64' && await id('recap-loading-spin').isVisible() && !(await count('recap-caught-value')));
await open('', 'recap--none');
await expect('nothing caught: a grey 0, every check passed', async () => (await text('recap-caught-label')) === 'failures to catch. Every check passed' && (await id('recap-caught-value').getAttribute('class')).includes('mf') && !(await count('recap-handed-bar')));
await open('&theme=dark', 'home--memory-warning');
await expect('no memory banner over a session: the card keeps its full height', async () => !(await count('mem-banner')) && !(await id('recap-card').getAttribute('class')).includes('tight'));
// A replay page past the memory line: the replay strip is the only thing above the page. Every number stays inside the card.
const both = { ...(await (await fetch(`${FIX}/home--memory-warning.json`)).json()), replay: { source: 'checkout' } };
await page.route('**/tests/fixtures/dashboard/two-banners.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(both) }));
await open('&theme=dark', 'two-banners');
await expect('under the replay strip the card is the tight one and nothing is cut off', async () => {
  const box = await id('recap-card').boundingBox();
  const rows = await page.locator('[data-testid="recap-card"] .rstat').evaluateAll(els => els.map(e => e.getBoundingClientRect().bottom));
  return await count('replay-banner') && (await id('recap-card').getAttribute('class')).includes('tight') && rows.length > 0 && rows.every(b => b <= box.y + box.height + 0.5);
});
await page.unroute('**/tests/fixtures/dashboard/two-banners.json');

console.log('== theme');
await open('&theme=light');
await id('theme').click();
await expect('the toggle switches to dark and remembers it', async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && (await page.evaluate(() => localStorage.getItem('proof-theme'))) === 'dark');
await page.evaluate(() => localStorage.removeItem('proof-theme'));

console.log('== live');
let n = 0, down = false; const t0 = Date.now();
const feed = await (await fetch(`${FIX}/home--working.json`)).json();
await page.route('**/data.json*', route => {
  n++;
  if (down) return route.abort();
  return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...feed, now: feed.now + (Date.now() - t0), live: true }) });
});
await page.goto(`${PAGE}#s=checkout`);
await id('title').waitFor();
await expect('rings draw in on the live page', async () => (await page.evaluate(() => document.getAnimations().filter(a => a.animationName === 'ring-in').length)) === 3);
const t1 = await text('status-timer');
await page.waitForTimeout(2300);
await expect('polls data.json every 2 seconds', async () => n >= 2);
await expect('timers tick between polls', async () => (await text('status-timer')) !== t1);
await expect('the logo dot is live', async () => !(await page.locator('.logo.off').count()));
down = true;
await page.waitForTimeout(4500);
await expect('a failed poll shows Not live and greys the dot', async () => (await id('offline-banner').isVisible()) && (await page.locator('.logo.off').count()) === 1);
down = false;
await page.waitForTimeout(2500);
await expect('and recovers by itself', async () => !(await count('offline-banner')));

console.log('== reduced motion');
const rm = await newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
await rm.goto(`${PAGE}?data=/tests/fixtures/dashboard/home--working.json#s=checkout`);
await rm.locator('[data-testid="title"]').waitFor();
await expect('no pulse, spin, wire flow or ring animation', async () => (await rm.evaluate(() => document.getAnimations().length)) === 0);
await rm.goto(`${PAGE}?data=/tests/fixtures/dashboard/home--working.json&r=2`);
await rm.locator('[data-testid="k-activity"]').waitFor();
await expect('none on the Overview either', async () => (await rm.evaluate(() => document.getAnimations().length)) === 0);

console.log('== agent tree');
await open('', 'job--nested');
await page.evaluate(() => { location.hash = 's=s1&v=job&j=' + encodeURIComponent('Lane A unit 2: cart'); });
await expect('a three-level build shows the agent tree', async () => (await count('tree-card')) === 1);
await expect('the tree lists the main thread and every agent, reviews included', async () => (await count('tree-main')) === 1 && (await count('tree-v1')) === 1 && (await count('tree-a2')) === 1);
await expect('the open agent is marked in the tree', async () => (await page.locator('[data-testid="tree-a2"]').getAttribute('class')).includes('on'));
await id('tree-a1').click();
await expect('clicking an agent in the tree opens it', async () => (await text('title')).includes('Lane A: cart and checkout'));
await open('', 'home--working');
await page.evaluate(() => { location.hash = 's=checkout&v=job&j=' + encodeURIComponent('Lane B unit 13: payment screen'); });
await expect('a flat build (no nesting) shows no tree card', async () => (await count('tree-card')) === 0 && (await count('activity-card')) === 1);

console.log('== responsive layout');
for (const [w, h] of [[390, 844], [768, 1024]]) {
  for (const [name, fixture, hash] of [['overview', 'home--working', ''], ['home', 'home--working', '#s=checkout'], ['job', 'job--nested', '#s=s1&v=job&j=' + encodeURIComponent('Lane A unit 2: cart')]]) {
    const m = await newPage({ viewport: { width: w, height: h } });
    await m.goto(`${PAGE}?data=/tests/fixtures/dashboard/${fixture}.json&theme=light${hash}`);
    await m.locator('[data-testid="title"]').waitFor();
    await m.waitForTimeout(400);
    await expect(`${name} at ${w}px: no horizontal page scroll`, async () => (await m.evaluate(() => document.documentElement.scrollWidth)) <= w);
    await expect(`${name} at ${w}px: every chart and graph has a height`, async () => (await m.evaluate(() => [...document.querySelectorAll('.main svg')].every(s => s.getBoundingClientRect().height > 0))));
    await expect(`${name} at ${w}px: the run graph keeps its width and scrolls inside its box`, async () => (await m.evaluate(() => { const g = document.querySelector('.graph-wrap'); return !g || (getComputedStyle(g).overflowX === 'auto' && g.firstElementChild.getBoundingClientRect().width >= 560); })));
    await m.screenshot({ path: join(artifacts, `dashboard-${name}-${w}.png`), fullPage: true });
    await closePage(m);
  }
}

console.log('== long session labels and keyboard-reachable detail tabs');
const longLabels = JSON.parse(await (await fetch(`${FIX}/home--working.json`)).text());
longLabels.sessions = longLabels.sessions.map(s => ({ ...s,
  title: 'Very long Codex session title for validating checkout flow '.repeat(5),
  project: 'long-project-name-without-a-break-'.repeat(4),
}));
for (const [w, h] of [[390, 844], [768, 600], [1024, 600], [1280, 600]]) {
  const m = await newPage({ viewport: { width: w, height: h } });
  await m.route('**/long-labels.json', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(longLabels) }));
  await m.goto(`${PAGE}?data=/tests/fixtures/dashboard/long-labels.json&theme=light#s=checkout`);
  await m.locator('[data-testid="title"]').waitFor();
  await expect(`long title at ${w}px: no horizontal page scroll`, async () => m.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await expect(`long title at ${w}px: its text wraps inside the page`, async () => m.locator('[data-testid="title"]').evaluate(e => e.getBoundingClientRect().right <= innerWidth && e.scrollWidth <= e.clientWidth + 1));
  if (w <= 1024) await expect(`detail tabs at ${w}px: every button fits without a horizontal strip`, async () => m.locator('[data-testid="dtabs"]').evaluate(e => e.scrollWidth <= e.clientWidth + 1));
  await m.screenshot({ path: join(artifacts, `dashboard-long-title-${w}.png`), fullPage: true });
  const log = m.locator('[data-testid="dt-log"]');
  await log.focus();
  await m.keyboard.press('Enter');
  await expect(`detail tabs at ${w}px: keyboard opens Log`, async () => (await log.getAttribute('aria-selected')) === 'true' && await m.locator('[data-testid="log-card"]').isVisible());
  await closePage(m);
}

console.log('== mailbox');
{
  // A real mailbox folder (outside git, so it is its own root), read with the dashboard's mailbox() on every poll.
  const dir = mkdtempSync(join(tmpdir(), 'proof-mailbox-')), box = join(dir, '.proof', 'mail', 'proof-1.0.jsonl');
  mkdirSync(join(dir, '.proof', 'mail'), { recursive: true });
  const T0 = Date.now(), at = m => T0 + m * 60e3;
  const put = (m, t) => appendFileSync(box, `${JSON.stringify({ id: Math.random().toString(36).slice(2), task: 'proof-1.0', to: 'supervisor', ...m, sent_at: t })}\n`);
  const seed = () => {
    writeFileSync(box, '');
    put({ id: 'a', thread: 'a', from: 'supervisor', to: 'A2+A3', unit: 'A2+A3', kind: 'dispatch', body: 'Build A2 and A3 in proof-a23.', budget_ms: 30 * 60e3 }, at(-22));
    put({ thread: 'a', from: 'A2+A3', unit: 'A2+A3', kind: 'progress', body: 'supervisor.sh 6/6 green.' }, at(-9));
    put({ id: 'b', thread: 'b', from: 'supervisor', to: 'A4+A5', unit: 'A4+A5', kind: 'dispatch', body: 'Build A4 and A5 in proof-a45.', budget_ms: 30 * 60e3 }, at(-34));
    put({ thread: 'b', from: 'supervisor', unit: 'A4+A5', kind: 'nudge', body: 'Budget passed (32m of 30m).' }, at(-4));
    put({ id: 'c', thread: 'c', from: 'supervisor', to: 'A6', unit: 'A6', kind: 'dispatch', body: 'Build A6 in proof-a6.', budget_ms: 30 * 60e3 }, at(-30));
    put({ thread: 'c', from: 'A6', unit: 'A6', kind: 'report', body: 'gate-merge.sh 12/12.' }, at(-12));
    put({ thread: 'c', from: 'supervisor', unit: 'A6', kind: 'merge', body: 'Merged v1-a6.' }, at(-11));
  };
  seed();
  let polls = 0, mailOverride = null;
  const base = await (await fetch(`${FIX}/home--working.json`)).json();
  await page.route('**/data.json*', route => {
    polls++;
    const sessions = base.sessions.map((s, i) => (i ? s : { ...s, mail: mailOverride || mailbox(dir) }));
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...base, now: Date.now(), live: true, sessions }) });
  });
  // within(name, ms, check): like expect, for what arrives on a poll: passes once check() is true within ms.
  const within = async (name, ms, check) => {
    const end = Date.now() + ms; let ok = false;
    while (!ok && Date.now() < end) { try { ok = !!(await check()); } catch { ok = false; } if (!ok) await new Promise(r => setTimeout(r, 50)); }
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`); ok ? pass++ : fail++;
  };
  const go = async (hash = 'v=mail') => { await page.goto(`${PAGE}?r=${Math.random()}#${hash}`); await id('title').waitFor(); };
  await page.evaluate(() => { try { localStorage.removeItem('proof.mailbox.view'); } catch {} }).catch(() => {});
  await go('');
  console.log('  -- finding it (mockup/v3/home.html)');
  await expect("the rail's Mailbox counts the units that need you, in orange", async () => (await text('nav-mail-count')) === '1' && (await id('nav-mail-count').getAttribute('class')).includes('you'));
  await expect('the Overview row says which unit, and the session is marked in the rail', async () => (await text('row-1-doing')) === 'A4+A5 is over budget' && (await page.locator('[data-testid="rail-1"] .yb').count()) === 1);
  await expect('two things need you (a question and a unit over budget): one chip says so', async () => (await text('chip-you')) === '2 need you');
  await id('chip-you').click();
  await expect('several things: the chip opens the Mailbox filtered to what needs you', async () => (await text('title')) === 'Mailbox' && (await hash()).includes('v=mail') && (await hash()).includes('f=you') && !(await hash()).includes('s=') && (await text('title-sub')) === 'Filtered to what needs you · 2 sessions');
  await expect('filtered: only the over-budget unit shows; the working and merged units are hidden', async () => {
    const names = await page.locator('[data-testid^="lane-"][data-testid$="-name"]').allInnerTexts();
    return names.length === 1 && names[0] === 'A4+A5';
  });
  await expect('filtered: the session that asked shows as a line into it, with no mail', async () => /asked you/.test(await text('g2-task')) && !(await page.locator('[data-testid="g2"] .lane').count()));
  await id('mail-filter-clear').click();
  await expect('Show all clears the filter: every unit is back', async () => !(await hash()).includes('f=you') && (await page.locator('[data-testid^="lane-"][data-testid$="-name"]').count()) === 3);
  await expect('the Mailbox groups mail by session', async () => (await text('g1-title')) === 'Checkout flow build' && (await text('title-sub')) === '1 session · 1 task · 3 units');
  await id('g1-open').click();
  await expect("Open session goes to that session's Mailbox tab", async () => (await text('title')) === 'Checkout flow build' && (await id('dt-mail').getAttribute('aria-selected')) === 'true' && (await count('lane-1')) === 1);
  await expect("the session's tab counts the units that need you; its chip names the one", async () => (await text('dt-mail-count')) === '1' && (await text('chip-you')) === 'A4+A5 over budget');
  await page.keyboard.press('o');
  await page.keyboard.press('m');
  await expect('M opens the Mailbox', async () => (await text('title')) === 'Mailbox' && (await id('nav-mail').getAttribute('aria-current')) === 'page');
  await go();
  await expect('lanes by default, one per unit', async () => (await id('view-lanes').getAttribute('aria-pressed')) === 'true' && (await count('lane-1')) === 1 && (await count('lane-3')) === 1 && !(await count('lane-4')));
  await expect('the task names its file and counts merged units', async () => (await text('task-title')) === 'proof-1.0' && (await text('task-state')) === '3 units · 1 merged');
  await expect('units in the order they were dispatched; the first is working, pulsing, 22m of 30m', async () => (await text('lane-1-name')) === 'A2+A3' && (await text('lane-1-state')) === 'working' && (await page.locator('[data-testid="lane-1-state"] .dot.live').count()) === 1 && (await text('lane-1-time')) === '22m of 30m');
  await expect('over budget is amber: badge, bar and lane border', async () => {
    const n = await page.locator('[data-testid^="lane-"][data-testid$="-name"]').allInnerTexts(), i = n.indexOf('A4+A5') + 1;
    return i > 0 && (await text(`lane-${i}-state`)) === 'over budget' && (await id(`lane-${i}-budget`).getAttribute('class')).includes('over') && (await id(`lane-${i}`).getAttribute('class')).includes('over') && (await text(`lane-${i}-time`)) === '34m of 30m';
  });
  await expect('a merged unit says merged and stops at its report', async () => (await page.locator('.lane', { hasText: 'Merged v1-a6.' }).locator('.badge').first().innerText()) === 'merged');
  await expect('message kinds are tagged', async () => (await id('lane-1-msg-1-kind').textContent()) === 'dispatch' && (await id('lane-1-msg-2-kind').textContent()) === 'progress');
  await expect('nothing on the page is orange while nothing needs you', async () => !(await page.locator('.mbx .solid-you, .mbx .you-cta').count()));

  console.log('  -- live');
  const p0 = polls;
  send(dir, { task: 'proof-1.0', from: 'A2+A3', to: 'supervisor', unit: 'A2+A3', kind: 'progress', body: 'Starting the SubagentStop gate.' });
  await within('a message sent to the mailbox shows on the next poll (within 2.5 s)', 2500, async () => (await count('lane-1-msg-3')) === 1 && (await text('lane-1-msg-3-body')) === 'Starting the SubagentStop gate.');
  await expect('it took a poll, not a reload', async () => polls > p0 && polls - p0 <= 2);

  console.log('  -- conversation');
  await id('view-conversation').click();
  await expect('Conversation selects the over-budget unit', async () => (await id('view-conversation').getAttribute('aria-pressed')) === 'true' && (await text('thread-name')) === 'A4+A5' && (await text('thread-state')) === 'over budget');
  await expect('its list ring is amber and its thread has the nudge', async () => {
    const n = await page.locator('[data-testid^="unit-"] .t').allInnerTexts(), i = n.indexOf('A4+A5') + 1;
    return (await page.locator(`[data-testid="unit-${i}"] .mring`).getAttribute('class')).includes('over') && (await id('msg-2-kind').textContent()) === 'nudge' && (await id('msg-2').getAttribute('class')).includes('nudge');
  });
  await expect('the choice is remembered', async () => (await page.evaluate(() => localStorage.getItem('proof.mailbox.view'))) === 'conversation');
  await id('unit-1').click();
  await expect('a unit in the list opens its thread', async () => (await text('thread-name')) === (await page.locator('[data-testid="unit-1"] .t').innerText()));
  await go();
  await expect('after a reload it opens on Conversation', async () => (await id('view-conversation').getAttribute('aria-pressed')) === 'true' && (await count('thread')) === 1);
  await expect('the toggle buttons are 28px high', async () => (await id('view-lanes').boundingBox()).height === 28);
  await id('view-lanes').click();
  await expect('and back to Lanes, remembered', async () => (await count('lane-1')) === 1 && (await page.evaluate(() => localStorage.getItem('proof.mailbox.view'))) === 'lanes');

  console.log('  -- needs you');
  put({ thread: 'b', from: 'proof', unit: 'A4+A5', kind: 'merge', body: 'Merge blocked: mail-hook.sh fails on the merged tree. Back out with git merge --abort.' }, Date.now());
  await within('a blocked merge makes the task need you (solid orange) on the next poll', 2500, async () => (await text('task-state')) === 'needs you' && (await id('task-state').getAttribute('class')).includes('solid-you'));
  await expect('its lane says merge blocked, red border, and offers the failing check', async () => {
    const lane = page.locator('.lane.blocked');
    return (await lane.count()) === 1 && (await lane.locator('.badge').first().innerText()) === 'merge blocked' && (await lane.locator('[data-testid$="-open"]').innerText()) === 'Open the failing check';
  });
  await expect('orange only for that: the badge and the button', async () => (await page.locator('.mbx .solid-you, .mbx .you-cta').count()) === 2);
  await id('view-conversation').click();
  await expect('Conversation selects the blocked unit before the over-budget one', async () => (await text('thread-name')) === 'A4+A5' && (await text('thread-state')) === 'merge blocked');
  await id('view-lanes').click();
  await page.locator('.lane.blocked [data-testid$="-open"]').click();
  await expect("Open the failing check opens its session's Log on the gate", async () => (await hash()).includes('s=checkout') && (await hash()).includes('d=log') && (await hash()).includes('lt=2') && await id('tab-pane').isVisible() && (await id('dt-log').getAttribute('aria-selected')) === 'true');
  await go();

  console.log('  -- long');
  const LONG = 'Report: the SubagentStop gate runs the fast checks inside the worktree and blocks only the subagent on red. '.repeat(4);
  for (let k = 0; k < 12; k++) send(dir, { task: 'proof-1.0', from: 'A2+A3', to: 'supervisor', unit: 'A2+A3', kind: 'progress', body: `step ${k + 1}` });
  send(dir, { task: 'proof-1.0', from: 'A2+A3', to: 'supervisor', unit: 'A2+A3', kind: 'report', body: LONG });
  await within('a lane shows the dispatch and the last 6, with the rest folded', 2500, async () => (await text('lane-1-earlier')) === '9 earlier messages' && (await page.locator('[data-testid="lane-1"] .note').count()) === 7);
  const more = page.locator('[data-testid="lane-1"] [data-testid$="-more"]');
  await expect('a long message clamps to 3 lines with Show all', async () => (await more.innerText()) === 'Show all' && await page.evaluate(() => { const p = document.querySelector('[data-testid="lane-1"] .note.clamp p'); return p.scrollHeight > p.clientHeight + 4 && Math.round(p.clientHeight / parseFloat(getComputedStyle(p).lineHeight)) === 3; }));
  await more.click();
  await expect('Show all expands it in place; the label becomes Show less', async () => (await more.innerText()) === 'Show less' && !(await page.locator('[data-testid="lane-1"] .note.clamp').count()));
  await id('lane-1-earlier').click();
  await expect('the fold opens the older messages', async () => (await page.locator('[data-testid="lane-1"] .note').count()) === 16 && !(await count('lane-1-earlier')));

  console.log('  -- error');
  appendFileSync(box, '{"id":"cut","thread":"a","kind":"progr');
  await within('a cut-off last line shows an error card, with the rest still shown', 2500, async () => /^Couldn't read \.proof\/mail\/proof-1\.0\.jsonl: the last line is cut off\. Showing the \d+ messages before it\.$/.test(await text('error-body')) && (await count('lane-1')) === 1);
  const p1 = polls;
  await id('error-retry').click();
  await expect('Reload re-reads it now', async () => polls > p1);

  console.log('  -- abandoned');
  const needBefore = await text('nav-mail-count');
  writeFileSync(join(dir, '.proof', 'mail', 'old.jsonl'), `${JSON.stringify({ id: 'z', thread: 'z', task: 'old', from: 'supervisor', to: 'unit-1', unit: 'unit-1', kind: 'dispatch', body: 'Build the form.', budget_ms: 20 * 60e3, sent_at: at(-180) })}\n`);
  const zl = page.locator('.lane', { hasText: 'Build the form.' });
  await within('a unit with no word for 3 hours (budget 20m) shows as abandoned, in grey, not over budget', 2500, async () => (await zl.locator('.badge').first().innerText()) === 'abandoned' && (await zl.locator('.badge').first().getAttribute('class')).includes('idle') && !(await zl.locator('.dot.live').count()) && !(await zl.getAttribute('class')).includes('over'));
  await expect('its clock stops at the last word from it, and its bar is grey', async () => (await zl.locator('.where [data-testid$="-time"]').innerText()) === '0s of 20m' && (await zl.locator('.budget').getAttribute('class')).includes('idle'));
  await expect("it doesn't count as needing you", async () => (await text('nav-mail-count')) === needBefore);
  writeFileSync(join(dir, '.proof', 'mail', 'old.jsonl'), '');   // an empty task file shows nothing

  console.log('  -- empty');
  mailOverride = { tasks: [] };
  await go();
  await expect('no mailbox: the empty state, in the mockup\'s words', async () => (await text('empty-title')) === 'No supervised work yet' && (await text('empty-body')).startsWith('When the chat hands units to subagents, each one shows up here') && (await text('title-sub')) === 'no supervised work');
  await expect('the empty state keeps the layout toggle, as drawn', async () => (await count('view-lanes')) === 1);
  await go('s=checkout&v=mail');
  await expect('a session with no mail: its Mailbox tab has no count and shows the empty state', async () => !(await count('dt-mail-count')) && (await text('empty-title')) === 'No supervised work yet');
  mailOverride = null;

  console.log('  -- light and narrow');
  for (const [w, theme] of [[1440, 'light'], [390, 'dark']]) {
    const m = await newPage({ viewport: { width: w, height: 900 } });
    await m.route('**/data.json*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...base, now: Date.now(), live: true, sessions: base.sessions.map((s, i) => (i ? s : { ...s, mail: mailbox(dir) })) }) }));
    await m.goto(`${PAGE}?theme=${theme}#v=mail`);
    await m.locator('[data-testid="lane-1"]').waitFor();
    await expect(`mailbox at ${w}px ${theme}: no horizontal page scroll (lanes scroll inside their box)`, async () => (await m.evaluate(() => document.documentElement.scrollWidth)) <= w);
    await m.screenshot({ path: join(artifacts, `proof-mailbox-${w}-${theme}.png`), fullPage: true });
    await closePage(m);
  }
  await page.unroute('**/data.json*');
}

console.log('== source-backed evidence and offline export');
{
  const s = new EventSession(new URL('fixtures/evidence/events/codex/scripted-codex-example.jsonl', import.meta.url).pathname);
  for (const line of readFileSync(s.file, 'utf8').trim().split('\n')) s.feed(JSON.parse(line));
  const entries = readFileSync(new URL('fixtures/evidence/ledger.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
  const now = 1797206411000;
  const data = board([s], { now, live: false, machine: exampleMachine(now), evidenceLedger: { entries, fixture: true } });
  // Match the request path only: the dashboard document also contains this path in its ?data= query.
  const evidenceFeed = url => url.pathname === '/evidence-sample.json';
  await page.route(evidenceFeed, r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(data) }));
  const response = await page.goto(`${PAGE}?data=/evidence-sample.json#s=${s.id}&d=evidence`);
  await expect('Evidence navigation loads dashboard HTML rather than intercepting its query as fixture JSON', async () => response.headers()['content-type'].includes('text/html'));
  await id('evidence-pane').waitFor();
  await expect('a frozen capture does not claim an epoch-sized live-update age', async () => (await page.locator('.rfoot').innerText()).includes('Captured snapshot'));
  await expect('Evidence renders shared nodes and declares the scripted fixture', async () => await count('evidence-node-1') === 1 && (await text('evidence-origin')).includes('Scripted fixture') && await page.locator('[data-testid="evidence-table"] tbody tr').count() === data.sessions[0].evidence.nodes.length);
  await expect('drawn arrows represent strict timestamp relationships, with no arrow between tied records', async () => await page.evaluate(() => [...document.querySelectorAll('.evidence-graph li')].filter(li => /[→↓]/.test(getComputedStyle(li, '::before').content)).length) === data.sessions[0].evidence.links.filter(l => l.relationship === 'observed-order').length);
  await id('evidence-node-6').focus();
  await page.keyboard.press('Enter');
  await expect('keyboard selection exposes the passing check source and comparable changed code', async () => (await text('evidence-facts')).includes('bbbbbbbb') && (await text('evidence-comparison')).includes('changed-code'));
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZfsAAAAASUVORK5CYII=', 'base64');
  await id('evidence-files').setInputFiles({ name: 'selected.png', mimeType: 'image/png', buffer: image });
  await expect('valid selected screenshot permits preparing a report', async () => await id('evidence-prepare').isEnabled());
  await id('evidence-prepare').click();
  await id('evidence-preview').waitFor();
  const exact = await id('evidence-preview').getAttribute('srcdoc');
  await expect('the preview contains offline source facts, selected image and explicit fixture disclosure', async () => exact.includes('data:image/png;base64,') && exact.includes('Scripted fixture') && exact.includes('changed-code') && !/<script\b/.test(exact));
  const downloaded = page.waitForEvent('download', { timeout: 10000 });
  await id('evidence-download').click();
  const download = await downloaded, file = join(artifacts, 'evidence-report.html');
  await expect('the exported report has an HTML filename for offline browsing', async () => download.suggestedFilename().endsWith('.html'));
  // Playwright's temporary path has no extension, so Chromium opens it as plain text.
  // Inspect the same saved .html file that the user would open after downloading.
  await download.saveAs(file);
  const exported = readFileSync(file, 'utf8');
  await expect('download is byte-for-byte the previewed snapshot', async () => exported === exact);
  await page.screenshot({ path: join(artifacts, 'evidence-desktop.png'), fullPage: true });
  const offline = await newPage({ viewport: { width: 768, height: 1024 } });
  const requests = [];
  offline.on('request', r => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
  await offline.context().setOffline(true);
  await offline.goto(pathToFileURL(file).href);
  await offline.locator('h1').waitFor({ timeout: 5000 });
  await expect('export opens without a server or network and retains the same event count', async () => await offline.locator('h1').innerText() === 'Evidence report' && await offline.locator('details').count() === data.sessions[0].evidence.nodes.length && requests.length === 0);
  await offline.screenshot({ path: join(artifacts, 'evidence-offline.png'), fullPage: true });
  await closePage(offline);
  await id('evidence-files').setInputFiles({ name: 'rejected.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await expect('non-raster selection clears the prior preview and reports an actionable error', async () => await count('evidence-error') === 1 && await count('evidence-preview') === 0 && await id('evidence-download').isDisabled());
  await id('evidence-files').setInputFiles([]);
  await expect('clearing the rejected selection recovers preparation', async () => await count('evidence-error') === 0 && await id('evidence-prepare').isEnabled());
  for (const width of [390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(`Evidence at ${width}px has no horizontal page overflow`, async () => await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 390) await page.screenshot({ path: join(artifacts, 'evidence-mobile.png'), fullPage: true });
  }
  await page.unroute(evidenceFeed);
}

await expect('no page errors', async () => errors.length === 0);
if (errors.length) console.log(errors);
} catch (error) {
  fail++;
  console.error(error);
  await captureFailure('uncaught-error');
} finally {
  for (const context of browser.contexts()) {
    const number = traces.get(context);
    if (number != null) try { await context.tracing.stop({ path: join(artifacts, `page-${number}-trace.zip`) }); } catch {}
  }
  await browser.close();
}
console.log(`Browser artifacts: ${artifacts}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
