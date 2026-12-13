// Web terminal dock (#164): real shells on the Baton PC in a panel along the bottom of the page.
// Terminals live on the server, so the dock survives page changes and reloads (it comes back folded) and a phone can
// pick up the same terminal. xterm.js is loaded only when a terminal is first shown.
export function createTerminalDock(ctx) {
  const { $, esc, t, api, toast, pick } = ctx;
  const MOBILE = window.matchMedia('(max-width: 759px)');
  const H_KEY = 'baton:termH';
  const tabs = []; // { id, cwd, title, exited, n, term, fit, pane, es, sendQ, sending, lastSize }
  let active = null, folded = false, dock = null, libs = null;

  // ---------------------------------------------------------------- xterm.js (lazy)
  function loadLibs() {
    if (libs) return libs;
    const script = (src) => new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(src)); document.head.append(s); });
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/vendor/xterm.css'; document.head.append(css);
    libs = script('/vendor/xterm.js').then(() => script('/vendor/xterm-fit.js')).then(() => {
      if (!window.Terminal || !window.FitAddon) throw new Error('xterm');
    }).catch((e) => { libs = null; throw e; });
    return libs;
  }

  // ---------------------------------------------------------------- layout
  const defaultH = () => Math.round(Math.max(220, Math.min(window.innerHeight * 0.4, 460)));
  const savedH = () => { const h = Number(localStorage.getItem(H_KEY)); return Number.isFinite(h) && h >= 140 ? h : defaultH(); };
  function applyHeight() {
    const root = document.documentElement;
    if (!tabs.length) { root.style.removeProperty('--term-h'); document.body.classList.remove('term-on', 'term-folded'); return; }
    const max = Math.round(window.innerHeight * (MOBILE.matches ? 0.6 : 0.75));
    const h = folded ? 40 : Math.min(savedH(), max);
    root.style.setProperty('--term-h', `${h}px`);
    document.body.classList.add('term-on');
    document.body.classList.toggle('term-folded', folded);
  }

  function ensureDock() {
    if (dock) return dock;
    dock = document.createElement('section');
    dock.className = 'term-dock';
    dock.setAttribute('aria-label', t('터미널'));
    dock.innerHTML = `<div class="term-grip" title="${t('끌어서 높이 조절')}"></div>
      <header class="term-head">
        <svg class="i term-ico" viewBox="0 0 24 24"><path d="m5 7 5 5-5 5"/><path d="M12.5 18H19"/></svg>
        <div class="term-tabs" role="tablist"></div>
        <button type="button" class="term-btn" data-term-new title="${t('같은 폴더에서 새 터미널')}" aria-label="${t('같은 폴더에서 새 터미널')}"><svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
        <button type="button" class="term-btn" data-term-fold title="${t('접기')}" aria-label="${t('접기')}"><svg class="i" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>
      </header>
      <div class="term-keys" role="toolbar" aria-label="${t('특수 키')}">
        <button type="button" data-key="\x1b">Esc</button><button type="button" data-key="\t">Tab</button><button type="button" data-key="\x03">Ctrl+C</button><button type="button" data-key="\x04">Ctrl+D</button>
        <button type="button" data-key="\x1b[A" aria-label="${t('위')}">↑</button><button type="button" data-key="\x1b[B" aria-label="${t('아래')}">↓</button><button type="button" data-key="\x1b[D" aria-label="${t('왼쪽')}">←</button><button type="button" data-key="\x1b[C" aria-label="${t('오른쪽')}">→</button>
      </div>
      <div class="term-body"></div>`;
    document.body.insertBefore(dock, $('#tabbar'));
    $('[data-term-new]', dock).onclick = () => open(active?.cwd || ctx.defaultCwd());
    $('[data-term-fold]', dock).onclick = () => setFolded(!folded);
    $('.term-head', dock).addEventListener('dblclick', (e) => { if (!e.target.closest('button')) setFolded(!folded); });
    dock.querySelectorAll('[data-key]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the terminal (and the phone keyboard) focused
      b.onclick = () => { if (active && !active.exited) { send(active, b.dataset.key); active.term?.focus(); } };
    });
    // the phone keyboard covers the bottom: while typing, the terminal takes the visible screen
    dock.addEventListener('focusin', () => document.body.classList.add('term-typing'));
    dock.addEventListener('focusout', () => setTimeout(() => { if (!dock.contains(document.activeElement)) document.body.classList.remove('term-typing'); }, 0));
    bindGrip($('.term-grip', dock));
    new ResizeObserver(() => fitActive()).observe($('.term-body', dock));
    window.addEventListener('resize', () => applyHeight());
    return dock;
  }

  function bindGrip(grip) {
    grip.addEventListener('pointerdown', (e) => {
      if (folded) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const startY = e.clientY, startH = dock.getBoundingClientRect().height;
      const move = (ev) => {
        const h = Math.round(Math.max(140, Math.min(window.innerHeight * 0.85, startH + (startY - ev.clientY))));
        localStorage.setItem(H_KEY, String(h));
        applyHeight();
      };
      const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
  }

  function setFolded(v) {
    folded = v;
    const b = $('[data-term-fold]', dock);
    b.title = folded ? t('펼치기') : t('접기');
    b.setAttribute('aria-label', b.title);
    b.classList.toggle('flip', folded);
    applyHeight();
    if (!folded) showActive();
  }

  function drawTabs() {
    const box = $('.term-tabs', dock);
    box.innerHTML = tabs.map((x) => `<div class="term-tab${x === active ? ' on' : ''}${x.exited ? ' ended' : ''}" role="tab" aria-selected="${x === active}" data-id="${x.id}" title="${esc(x.cwd)}">
      <button type="button" class="term-tab-l" data-pick>${esc(x.title)}</button><button type="button" class="term-tab-x" data-close aria-label="${t('터미널 닫기')}" title="${t('터미널 닫기')}">×</button></div>`).join('');
    box.querySelectorAll('.term-tab').forEach((el) => {
      const tab = tabs.find((x) => x.id === el.dataset.id);
      $('[data-pick]', el).onclick = () => { active = tab; drawTabs(); if (folded) setFolded(false); else showActive(); };
      $('[data-close]', el).onclick = () => closeTab(tab);
    });
  }

  // ---------------------------------------------------------------- one terminal
  async function showActive() {
    if (!active || folded) return;
    const body = $('.term-body', dock);
    for (const x of tabs) if (x.pane) x.pane.hidden = x !== active;
    const tab = active;
    if (!tab.pane) {
      tab.pane = document.createElement('div');
      tab.pane.className = 'term-pane';
      body.append(tab.pane);
      try { await loadLibs(); }
      catch {
        tab.pane.innerHTML = `<p class="term-msg">${t('터미널 화면을 불러오지 못했어요. Baton 폴더에서 npm ci --omit=dev를 실행한 뒤 이 화면을 새로고침해주세요.')}</p>`;
        return;
      }
      tab.term = new window.Terminal({
        cursorBlink: true, convertEol: false, scrollback: 5000, allowProposedApi: false,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "D2Coding", monospace', fontSize: MOBILE.matches ? 12 : 13,
        theme: { background: '#161614', foreground: '#e8e6e1', cursor: '#e8e6e1', selectionBackground: '#4a4a44' },
      });
      tab.fit = new window.FitAddon.FitAddon();
      tab.term.loadAddon(tab.fit);
      tab.term.open(tab.pane);
      tab.term.onData((d) => send(tab, d));
      // OSC 8 hyperlinks some CLIs print open in a new tab, like links in chat
      tab.term.options.linkHandler = { activate: (_, uri) => window.open(uri, '_blank', 'noopener') };
      connect(tab);
    }
    tab.pane.hidden = false;
    fitActive();
    if (!MOBILE.matches) tab.term?.focus();
  }

  let fitTimer = null;
  function fitActive() {
    const tab = active;
    if (!tab?.term || folded || tab.pane.hidden) return;
    try { tab.fit.fit(); } catch { return; }
    const size = `${tab.term.rows}x${tab.term.cols}`;
    if (size === tab.lastSize || tab.exited) return;
    tab.lastSize = size;
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => api(`/api/terminals/${tab.id}/resize`, { body: { rows: tab.term.rows, cols: tab.term.cols } }).catch(() => {}), 120);
  }

  function connect(tab) {
    tab.es?.close();
    const es = new EventSource(`/api/terminals/${tab.id}/stream?from=${tab.n}`);
    tab.es = es;
    es.onmessage = (m) => {
      tab.fails = 0;
      const ev = JSON.parse(m.data);
      if (ev.reset) tab.term.reset();
      if (ev.o) tab.term.write(ev.o);
      if (ev.n != null) tab.n = ev.n;
      if (ev.exit) {
        es.close();
        tab.exited = true;
        tab.term.write(`\r\n\x1b[2m${t('[터미널이 끝났어요. 탭의 ×로 닫을 수 있어요]')}\x1b[0m\r\n`);
        drawTabs();
      }
    };
    // EventSource would reconnect from the first offset and repeat output: reconnect by hand from where we are
    es.onerror = () => {
      es.close();
      if (tab.exited || !tabs.includes(tab)) return;
      // back off while Baton is unreachable (asleep laptop, lost network) instead of retrying every second forever
      tab.fails = (tab.fails || 0) + 1;
      setTimeout(async () => {
        if (tab.exited || !tabs.includes(tab)) return;
        const d = await api('/api/terminals').catch(() => null);
        if (!d) { connect(tab); return; }
        if (!d.terminals.some((x) => x.id === tab.id)) { // Baton restarted: the shell is gone
          tab.exited = true;
          tab.term?.write(`\r\n\x1b[2m${t('[Baton이 다시 시작돼서 이 터미널은 끝났어요]')}\x1b[0m\r\n`);
          drawTabs();
          return;
        }
        connect(tab);
      }, Math.min(30_000, 1000 * 2 ** (tab.fails - 1)));
    };
  }

  // keystrokes go out in order, batched while a request is in flight
  function send(tab, data) {
    if (tab.exited) return;
    tab.sendQ = (tab.sendQ || '') + data;
    if (tab.sending) return;
    const flush = async () => {
      if (!tab.sendQ) { tab.sending = false; return; }
      tab.sending = true;
      const chunk = tab.sendQ; tab.sendQ = '';
      try { await api(`/api/terminals/${tab.id}/input`, { body: { data: chunk } }); }
      catch (e) { // one notice per burst, not one per keystroke batch
        if (Date.now() - (tab.inputErrAt || 0) > 5000) toast(e.message, true);
        tab.inputErrAt = Date.now();
      }
      flush();
    };
    flush();
  }

  async function closeTab(tab) {
    if (!tab.exited) {
      const yes = await pick(t('이 터미널을 닫을까요?'), [
        { value: true, label: t('닫기'), desc: t('실행 중인 명령이 있으면 함께 끝나요'), danger: true },
        { value: false, label: t('취소') },
      ]);
      if (!yes) return;
    }
    api(`/api/terminals/${tab.id}/close`, { method: 'POST', body: {} }).catch(() => {});
    tab.es?.close();
    tab.term?.dispose();
    tab.pane?.remove();
    const i = tabs.indexOf(tab);
    tabs.splice(i, 1);
    if (active === tab) active = tabs[Math.min(i, tabs.length - 1)] || null;
    if (!tabs.length) { dock.hidden = true; applyHeight(); ctx.onClosed?.(); return; }
    drawTabs();
    showActive();
  }

  function addTab(x) {
    const had = tabs.find((y) => y.id === x.id);
    if (had) return had;
    const tab = { ...x, n: 0, exited: Boolean(x.exited) };
    tabs.push(tab);
    return tab;
  }

  // ---------------------------------------------------------------- public
  /** Open a new terminal in `cwd`, optionally with text waiting for the user's Enter. */
  async function open(cwd, input = '') {
    let d;
    try { d = await api('/api/terminals'); } catch (e) { toast(e.message, true); return; }
    if (!d.supported) { toast(d.reason || t('이 컴퓨터에서는 터미널을 열 수 없어요'), true); return; }
    let ack = false;
    if (!d.ack) {
      const yes = await pick(t('Baton에서 터미널을 열까요?'), [
        { value: true, label: t('터미널 열기'), desc: t('Baton이 켜진 컴퓨터의 셸이 내 계정 권한으로 열려요. 폰 등 원격으로 접속한 기기에서도 쓸 수 있으니, 출처를 아는 명령만 실행하세요. 이 안내는 한 번만 보여요.') },
        { value: false, label: t('취소') },
      ]);
      if (!yes) return;
      ack = true;
    }
    ensureDock();
    dock.hidden = false;
    // size the shell like the panel it will appear in, so the first prompt doesn't wrap oddly
    const cols = Math.max(40, Math.floor((dock.clientWidth || window.innerWidth) / 7.8));
    let r;
    try { r = await api('/api/terminals', { body: { cwd, ack, rows: 20, cols } }); }
    catch (e) { toast(e.message, true); if (!tabs.length) dock.hidden = true; return; }
    const tab = addTab(r.terminal);
    active = tab;
    folded = false;
    drawTabs();
    setFolded(false);
    if (input && !/[\x00-\x1f\x7f]/.test(input)) send(tab, input);
  }

  /** After a reload: bring back terminals that are still running, folded. */
  async function restore() {
    const d = await api('/api/terminals').catch(() => null);
    const live = (d?.terminals || []).filter((x) => !x.exited);
    if (!live.length) return;
    ensureDock();
    const opened = tabs.length > 0; // the person already opened one while this was loading: keep it in front
    for (const x of live) addTab(x);
    if (opened) { drawTabs(); return; }
    active = tabs[tabs.length - 1];
    folded = true;
    drawTabs();
    setFolded(true);
  }

  /** Sidebar button: fold/unfold the terminals already open, or open one in the default folder. */
  function toggle() {
    if (!tabs.length) return open(ctx.defaultCwd());
    setFolded(!folded);
  }

  return { open, restore, toggle };
}
