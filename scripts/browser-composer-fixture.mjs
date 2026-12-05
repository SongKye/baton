// Exercise the production chat routes and composer in Chromium with fixture sessions and run responses.
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkComposer({ browser, root, errors, viewport }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const makeSession = (id, title) => ({ id, tool: 'codex', title, cwd: '/project', updated: Date.now() });
  const sessions = new Map([['a', makeSession('a', 'Chat A')], ['b', makeSession('b', 'Chat B')]]);
  const state = {
    tools: [{ id: 'codex', installed: true }],
    defaultCwd: '/project',
    settings: { setupDone: true, defaultPerm: 'auto', sharedMemory: false },
    catalogs: { codex: { models: [{ id: '', label: 'Default' }, { id: 'sol', label: 'Sol' }, { id: 'astra', label: 'Astra' }], efforts: ['', 'low', 'medium', 'high'] } },
  };
  const started = new Map();
  const base = 'http://baton.test/';
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin) return route.abort();
      const { pathname } = url;
      if (pathname === '/i18n.js') return route.fulfill({
        contentType: 'application/javascript',
        body: `window.LOCALE = 'ko-KR'; window.LANG = 'ko'; window.t = (s, args = {}) => s.replace(/\\{(\\w+)\\}/g, (_, k) => args[k] ?? k);`,
      });
      if (pathname.startsWith('/vendor/')) {
        const vendor = pathname.endsWith('marked.js') ? 'marked/lib/marked.umd.js' : 'dompurify/dist/purify.min.js';
        return route.fulfill({ path: path.join(root, 'node_modules', vendor) });
      }
      if (!pathname.startsWith('/api/')) return route.fulfill({ path: path.join(root, 'public', pathname === '/' ? 'index.html' : pathname) });
      if (pathname === '/api/state') return route.fulfill({ json: state });
      if (pathname === '/api/sessions') return route.fulfill({ json: { items: [...sessions.values()] } });
      if (pathname.startsWith('/api/sessions/codex/')) {
        const id = pathname.split('/')[4];
        return route.fulfill({ json: { session: sessions.get(id), messages: [], start: 0 } });
      }
      if (pathname === '/api/run') {
        const { sessionId } = route.request().postDataJSON();
        const id = `run-${started.size + 1}`;
        if (!sessionId) sessions.set('new', makeSession('new', 'New chat'));
        started.set(id, sessionId || 'new');
        return route.fulfill({ json: { run: { id, sessionId, cwd: '/project' } } });
      }
      if (pathname.startsWith('/api/runs/') && pathname.endsWith('/stream')) {
        const id = started.get(pathname.split('/')[3]);
        return route.fulfill({
          contentType: 'text/event-stream',
          body: `data: ${JSON.stringify({ t: 'session', id, i: 0 })}\n\ndata: {"t":"done","i":1,"ok":true}\n\n`,
        });
      }
      return route.fulfill({ json: {} });
    });
    await context.addInitScript(() => {
      if (!localStorage.getItem('baton:prefs:codex')) localStorage.setItem('baton:prefs:codex', JSON.stringify({ model: 'sol', effort: 'high' }));
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    const chooseRow = async (label) => {
      await page.locator('.sheet.show .opt-row').filter({ hasText: label }).click();
      await page.locator('.scrim').waitFor({ state: 'detached' });
    };
    const choose = async (pane, field, label) => {
      await pane.locator(`[data-o="${field}"]`).click();
      await chooseRow(label);
    };
    const send = async (pane) => {
      await pane.locator('[data-ref="input"]').fill('Check settings');
      const [request] = await Promise.all([
        page.waitForRequest(req => req.url() === `${base}api/run`),
        pane.locator('[data-ref="send"]').click(),
      ]);
      const { sessionId, model, effort, perm } = request.postDataJSON();
      return { sessionId, model, effort, perm };
    };
    const storedDefault = () => page.evaluate(() => JSON.parse(localStorage.getItem('baton:prefs:codex')));
    if (viewport.width >= 1024) {
      // Issue #200: a change in chat B must not change chat A's buttons or what A sends.
      await page.goto(`${base}#/s/codex/a`);
      const a = page.locator('.ws-pane').filter({ has: page.locator('[data-ref="ctitle"]', { hasText: 'Chat A' }) });
      const b = page.locator('.ws-pane').filter({ has: page.locator('[data-ref="ctitle"]', { hasText: 'Chat B' }) });
      const openB = async () => { await a.locator('[data-ws-split]').click(); await chooseRow('Chat B'); };
      assert.deepEqual(await send(a), { sessionId: 'a', model: 'sol', effort: 'high', perm: 'auto' });
      await openB();
      await choose(b, 'model', /^Astra$/);
      await choose(b, 'effort', /^medium/);
      await choose(b, 'perm', /^읽기 전용/);
      assert.match(await a.locator('[data-o="effort"]').textContent(), /high/);
      assert.match(await b.locator('[data-o="effort"]').textContent(), /medium/);
      assert.deepEqual(await send(a), { sessionId: 'a', model: 'sol', effort: 'high', perm: 'auto' });
      assert.deepEqual(await send(b), { sessionId: 'b', model: 'astra', effort: 'medium', perm: 'plan' });
      // The latest pick is the default for new chats.
      assert.deepEqual(await storedDefault(), { model: 'astra', effort: 'medium', perm: 'plan', permPinned: true });
      // Reopening keeps each chat's own settings.
      await b.locator('[data-ws-close]').click();
      await openB();
      assert.match(await b.locator('[data-o="model"]').textContent(), /Astra/);
      assert.match(await b.locator('[data-o="effort"]').textContent(), /medium/);
      assert.match(await b.locator('[data-o="perm"]').textContent(), /읽기 전용/);
      const again = await context.newPage();
      await again.goto(`${base}#/s/codex/a`);
      assert.match(await again.locator('[data-o="effort"]').first().textContent(), /high/);
      await again.close();
    } else {
      // A new chat starts from the latest pick and keeps its own settings once it has a session.
      await page.goto(`${base}#/new?tool=codex`);
      const chat = page.locator('#app');
      assert.match(await chat.locator('[data-o="effort"]').textContent(), /high/);
      await choose(chat, 'effort', /^low/);
      assert.deepEqual(await send(chat), { sessionId: undefined, model: 'sol', effort: 'low', perm: 'auto' });
      await page.waitForURL('**/#/s/codex/new');
      await page.evaluate(() => localStorage.setItem('baton:prefs:codex', JSON.stringify({ model: 'sol', effort: 'medium' })));
      await page.reload();
      assert.match(await chat.locator('[data-o="effort"]').textContent(), /low/);
      assert.deepEqual(await send(chat), { sessionId: 'new', model: 'sol', effort: 'low', perm: 'auto' });
    }
  } finally {
    await context.close();
  }
}
