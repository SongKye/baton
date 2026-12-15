// Default on wide screens; studio.html keeps the all-size design preview.
const responsive = document.documentElement.dataset.studio === 'responsive';
const wide = matchMedia('(min-width: 760px)');
const enabled = () => !responsive || wide.matches;
const originalChildren = new WeakMap();
const ko = window.LANG === 'ko';
const copy = (a, b) => ko ? a : b;
const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const modKey = isMac ? '⌘' : 'Ctrl+';

const nav = document.querySelector('#tabbar');
const SIDEBAR_KEY = 'baton:sidebar';

const ICON_PANEL = '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16M15 9l-3 3 3 3"/></svg>';
const ICON_SEARCH = '<svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const ICON_SPLIT = '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M12 4v16"/></svg>';
const ICON_USAGE = '<svg class="i" viewBox="0 0 24 24"><path d="M4 20h16"/><rect x="5" y="11" width="3.5" height="6" rx="1"/><rect x="10.25" y="6" width="3.5" height="11" rx="1"/><rect x="15.5" y="13" width="3.5" height="4" rx="1"/></svg>';
const ICON_REFRESH = '<svg class="i" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/></svg>';

const brand = document.createElement('div');
brand.className = 'studio-brand';
brand.innerHTML = `<a class="studio-brand-link" href="#/" data-tip="Baton"><span class="baton-mark studio-mark" aria-hidden="true"></span><strong>baton<span>WORKSPACE / STUDIO</span></strong></a>
  <button type="button" class="side-toggle" id="side-toggle" aria-label="${copy('사이드바 접기/펼치기', 'Toggle sidebar')}" data-tip="${copy(`사이드바 (${modKey}\\)`, `Sidebar (${modKey}\\)`)}" title="${copy(`사이드바 접기/펼치기 (${modKey}\\)`, `Toggle sidebar (${modKey}\\)`)}">${ICON_PANEL}</button>`;

const cmdBtn = document.createElement('button');
cmdBtn.type = 'button';
cmdBtn.className = 'side-cmd';
cmdBtn.setAttribute('data-tip', copy(`빠른 검색 (${modKey}K)`, `Quick search (${modKey}K)`));
cmdBtn.innerHTML = `${ICON_SEARCH}<span class="side-cmd-lbl">${copy('빠른 검색…', 'Quick search…')}</span><kbd>${modKey}K</kbd>`;
cmdBtn.onclick = () => window.dispatchEvent(new CustomEvent('baton:cmdk'));

const runsDock = document.createElement('div');
runsDock.className = 'side-runs';
runsDock.setAttribute('aria-label', copy('진행 중인 세션', 'Running sessions'));

const ICON_TERM = '<svg class="i" viewBox="0 0 24 24"><path d="m5 7 5 5-5 5"/><path d="M12.5 18H19"/></svg>';
const termDock = document.createElement('div');
termDock.className = 'side-term';
termDock.innerHTML = `<button type="button" class="side-usage-btn side-term-btn" data-tip="${copy('터미널', 'Terminal')}" title="${copy('터미널 열기/접기', 'Open or fold the terminal')}" aria-label="${copy('터미널 열기/접기', 'Open or fold the terminal')}">
    ${ICON_TERM}<span class="su-lbl">${copy('터미널', 'Terminal')}</span>
  </button>`;
termDock.querySelector('button').onclick = () => window.dispatchEvent(new CustomEvent('baton:terminal'));

const usageDock = document.createElement('div');
usageDock.className = 'side-usage';
usageDock.id = 'side-usage';
usageDock.innerHTML = `<a class="side-usage-btn" href="#/usage" aria-haspopup="dialog" aria-expanded="false" aria-label="${copy('사용량 · 한도', 'Usage & limits')}">
    ${ICON_USAGE}<span class="su-lbl">${copy('사용량 · 한도', 'Usage & limits')}</span><span class="su-pill" hidden></span><i class="su-dot" aria-hidden="true" hidden></i>
  </a>
  <div class="side-usage-pop" role="region" aria-label="${copy('남은 토큰 및 사용 한도', 'Remaining tokens & usage limits')}"></div>`;
const usageBtn = usageDock.querySelector('.side-usage-btn');
const usagePill = usageDock.querySelector('.su-pill');
const usageDot = usageDock.querySelector('.su-dot');
const usagePop = usageDock.querySelector('.side-usage-pop');

const foot = document.createElement('div');
foot.className = 'studio-foot';
foot.innerHTML = `<span>MAKE SOMETHING GOOD.</span><button type="button" class="side-kbd-btn" data-tip="${copy('단축키 (?)', 'Shortcuts (?)')}" title="${copy('키보드 단축키 (?)', 'Keyboard shortcuts (?)')}" aria-label="${copy('단축키', 'Shortcuts')}">?</button>`;
foot.querySelector('.side-kbd-btn').onclick = () => window.dispatchEvent(new CustomEvent('baton:shortcuts'));

let userPinnedOpen = false;
function isCollapsed() {
  return document.documentElement.dataset.sidebar === 'collapsed';
}
function setCollapsed(next, { persist = true, fromAuto = false } = {}) {
  if (!enabled()) return;
  if (next) document.documentElement.dataset.sidebar = 'collapsed';
  else delete document.documentElement.dataset.sidebar;
  const btn = brand.querySelector('#side-toggle');
  if (btn) btn.setAttribute('aria-expanded', String(!next));
  if (persist) {
    userPinnedOpen = !next;
    try { localStorage.setItem(SIDEBAR_KEY, next ? 'collapsed' : 'expanded'); } catch { /* ignore */ }
  } else if (!fromAuto) {
    userPinnedOpen = false;
  }
  window.dispatchEvent(new CustomEvent('baton:sidebar-change', { detail: { collapsed: next } }));
}
brand.querySelector('#side-toggle').onclick = () => setCollapsed(!isCollapsed(), { persist: true });

// Restore saved sidebar preference immediately on wide screens
try {
  if (enabled() && localStorage.getItem(SIDEBAR_KEY) === 'collapsed') {
    document.documentElement.dataset.sidebar = 'collapsed';
  }
} catch { /* ignore */ }

// Sync nav item tooltips for collapsed rail mode
function syncTabTooltips() {
  for (const a of nav.querySelectorAll(':scope > a')) {
    const label = a.querySelector('span:not(.tab-badge)')?.textContent?.trim();
    if (label) a.setAttribute('data-tip', label);
  }
}

// Render live runs inside the sidebar dock
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function renderSideRuns(runs = []) {
  if (!enabled() || !runs.length) { runsDock.innerHTML = ''; return; }
  const rows = runs.slice(0, 6).map((r) => {
    const title = r.title || r.prompt || copy('응답 중', 'Running');
    const tip = r.waiting ? `${title} · ${copy('답변 대기 중', 'Waiting for your reply')}` : title;
    const href = r.sessionId ? `#/s/${r.tool}/${encodeURIComponent(r.sessionId)}` : '#/';
    const splitBtn = r.sessionId
      ? `<button type="button" class="sr-split" data-split-tool="${escHtml(r.tool)}" data-split-id="${escHtml(r.sessionId)}" title="${copy('옆 창에 분할 열기', 'Open in split pane')}" aria-label="${copy('옆 창에 분할 열기', 'Open in split pane')}">${ICON_SPLIT}</button>`
      : '';
    return `<div class="side-run${r.waiting ? ' waiting' : ''}" data-href="${escHtml(href)}" data-tip="${escHtml(tip)}" role="button" tabindex="0">
      <i class="sr-dot${r.waiting ? ' warn' : ''}" aria-hidden="true"></i>
      <span class="sr-title">${escHtml(title)}</span>
      ${splitBtn}
    </div>`;
  }).join('');
  runsDock.innerHTML = `<div class="side-sec-h"><span>${copy('진행 중', 'Running')}</span><span>${runs.length}</span></div>${rows}`;
  for (const row of runsDock.querySelectorAll('.side-run')) {
    const go = (e) => {
      const sp = e.target.closest?.('.sr-split');
      if (sp) {
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent('baton:split-open', { detail: { tool: sp.dataset.splitTool, id: sp.dataset.splitId } }));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && row.querySelector('.sr-split')) {
        const s = row.querySelector('.sr-split');
        window.dispatchEvent(new CustomEvent('baton:split-open', { detail: { tool: s.dataset.splitTool, id: s.dataset.splitId } }));
        return;
      }
      location.hash = row.dataset.href;
    };
    row.onclick = go;
    row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } };
  }
}

// ---------- sidebar usage & remaining-token hover popover ----------
const TOOL_ORDER = ['claude', 'codex', 'agy', 'opencode', 'pi'];
const TOOL_NAME = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', pi: 'Pi' };
const USAGE_TTL = 60_000;
const locale = window.LOCALE || (ko ? 'ko-KR' : 'en-US');

const usageState = {
  installed: null, // array of installed tool ids once known
  limits: null,
  usage: null,
  updatedAt: 0,
  loading: false,
  error: null,
  seq: 0,
};
let usageCloseTimer = null;

function fmtTok(n) {
  n = n || 0;
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}K`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}
const tokTotal = (u) => (u?.input || 0) + (u?.cacheWrite || 0) + (u?.cacheRead || 0) + (u?.output || 0);

function agoShort(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return copy('방금', 'just now');
  if (s < 3600) return copy(`${Math.floor(s / 60)}분 전`, `${Math.floor(s / 60)}m ago`);
  if (s < 86400) return copy(`${Math.floor(s / 3600)}시간 전`, `${Math.floor(s / 3600)}h ago`);
  return copy(`${Math.floor(s / 86400)}일 전`, `${Math.floor(s / 86400)}d ago`);
}

function resetShort(ms) {
  if (!ms) return '';
  if (ms <= Date.now()) return copy('초기화됨', 'Reset');
  const d = new Date(ms), n = new Date();
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
  if (days === 0) return copy(`${time} 초기화`, `Resets ${time}`);
  if (days === 1) return copy(`내일 ${time} 초기화`, `Resets tomorrow ${time}`);
  const wd = d.toLocaleDateString(locale, { weekday: 'short' });
  return copy(`(${wd}) ${time} 초기화`, `Resets ${wd} ${time}`);
}

function windowRemain(w) {
  if (!w) return null;
  if (w.resetsAt && w.resetsAt <= Date.now()) return 100;
  if (w.usedPercent == null) return null;
  return Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)));
}

function remainLevel(remain) {
  if (remain == null) return '';
  if (remain <= 15) return 'hi';
  if (remain <= 40) return 'mid';
  return 'ok';
}

function visibleUsageTools() {
  if (Array.isArray(usageState.installed)) return usageState.installed;
  const set = new Set([
    ...Object.keys(usageState.limits || {}),
    ...Object.keys(usageState.usage?.tools || {}),
  ]);
  const ordered = TOOL_ORDER.filter((id) => set.has(id));
  for (const id of set) if (!ordered.includes(id)) ordered.push(id);
  return ordered;
}

function updateUsageTrigger() {
  const tools = visibleUsageTools();
  let minRemain = null;
  for (const tid of tools) {
    const L = usageState.limits?.[tid];
    if (!L || L.noLimits || !L.windows?.length) continue;
    for (const w of L.windows) {
      const r = windowRemain(w);
      if (r != null && (minRemain == null || r < minRemain)) minRemain = r;
    }
  }
  if (minRemain != null) {
    const lvl = remainLevel(minRemain);
    usagePill.textContent = `${minRemain}%`;
    usagePill.className = `su-pill ${lvl}`;
    usagePill.hidden = false;
    usageDot.className = `su-dot ${lvl}`;
    usageDot.hidden = false;
    usageBtn.setAttribute('aria-label', copy(`사용량 · 한도 (최소 남은 한도 ${minRemain}%)`, `Usage & limits (lowest remaining ${minRemain}%)`));
  } else {
    usagePill.hidden = true;
    usageDot.hidden = true;
    usageBtn.setAttribute('aria-label', copy('사용량 · 한도', 'Usage & limits'));
  }
}

function renderUsagePop() {
  updateUsageTrigger();
  const tools = visibleUsageTools();
  const hasAny = Boolean(usageState.limits || usageState.usage);
  const head = `<div class="su-head">
    <b>${copy('남은 토큰 · 한도', 'Remaining tokens & limits')}</b>
    <button type="button" class="su-refresh${usageState.loading ? ' spin' : ''}" title="${copy('새로고침', 'Refresh')}" aria-label="${copy('새로고침', 'Refresh')}">${ICON_REFRESH}</button>
  </div>`;

  let body = '';
  if (!hasAny && usageState.loading) {
    body = `<div class="su-loading"><div class="su-skel"></div><div class="su-skel"></div><span>${copy('남은 토큰 불러오는 중…', 'Loading remaining tokens…')}</span></div>`;
  } else if (!hasAny && usageState.error) {
    body = `<div class="su-empty">${copy('사용량 정보를 불러오지 못했어요', 'Couldn’t load usage info')}</div>`;
  } else if (!tools.length) {
    body = `<div class="su-empty">${copy('설치된 AI 도구가 없어요', 'No AI CLI installed')}</div>`;
  } else {
    const blocks = tools.map((tid) => {
      const L = usageState.limits?.[tid];
      const td = usageState.usage?.tools?.[tid];
      const todayTok = td?.periods?.today ? tokTotal(td.periods.today) : null;
      const d7Tok = td?.periods?.d7 ? tokTotal(td.periods.d7) : null;
      const plan = L?.plan ? `<span class="su-plan">${escHtml(String(L.plan).toUpperCase())}</span>` : '';
      const todayHtml = todayTok != null
        ? `<span class="su-tok">${copy('오늘', 'Today')} <b>${fmtTok(todayTok)}</b></span>`
        : '';

      let detail = '';
      if (L?.noLimits) {
        const prov = L.provider || L.plan || '';
        detail = `<div class="su-note">${prov ? `${escHtml(prov)} · ` : ''}${copy('구독 한도 없음', 'No subscription limit')}</div>`;
      } else if (L?.windows?.length) {
        const rows = L.windows.map((w) => {
          const r = windowRemain(w);
          const lvl = remainLevel(r);
          const pctLabel = r == null ? '–' : copy(`${r}% 남음`, `${r}% left`);
          const reset = resetShort(w.resetsAt);
          return `<div class="su-win">
            <div class="su-wt">
              <span class="su-wlbl">${escHtml(w.label)}</span>
              <b class="su-wpct ${lvl}">${escHtml(pctLabel)}</b>
            </div>
            <div class="su-bar ${lvl}"><i style="width:${r ?? 0}%"></i></div>
            ${reset ? `<div class="su-reset">${escHtml(reset)}</div>` : ''}
          </div>`;
        }).join('');
        const stale = L.error ? `<div class="su-err">⚠ ${escHtml(L.error)}</div>` : '';
        detail = `<div class="su-wins">${rows}${stale}</div>`;
      } else if (L?.error) {
        detail = `<div class="su-err">${escHtml(L.error)}</div>`;
      } else if (d7Tok != null) {
        detail = `<div class="su-note">${copy('최근 7일', 'Last 7d')} <b>${fmtTok(d7Tok)}</b> ${copy('토큰', 'tokens')}</div>`;
      } else {
        detail = `<div class="su-note">${copy('한도 정보 없음', 'No quota data')}</div>`;
      }

      return `<div class="su-tool">
        <div class="su-th"><span class="tool-badge ${escHtml(tid)}">${escHtml(TOOL_NAME[tid] || tid)}</span>${plan}${todayHtml}</div>
        ${detail}
      </div>`;
    }).join('');
    body = `<div class="su-list">${blocks}</div>`;
  }

  const stamp = usageState.loading
    ? copy('업데이트 중…', 'Updating…')
    : usageState.updatedAt
      ? copy(`${agoShort(usageState.updatedAt)} 업데이트`, `Updated ${agoShort(usageState.updatedAt)}`)
      : '';
  const footer = `<div class="su-foot">
    <span class="su-stamp">${escHtml(stamp)}</span>
    <a class="su-more" href="#/usage">${copy('자세히 보기 ›', 'Details ›')}</a>
  </div>`;

  usagePop.innerHTML = head + body + footer;
  const refBtn = usagePop.querySelector('.su-refresh');
  if (refBtn) {
    refBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      fetchUsageData({ force: true });
    };
  }
  const moreLink = usagePop.querySelector('.su-more');
  if (moreLink) moreLink.onclick = () => closeUsagePop();
}

async function fetchUsageData({ force = false } = {}) {
  if (!enabled()) return;
  if (usageState.loading && !force) return;
  const seq = ++usageState.seq;
  usageState.loading = true;
  usageState.error = null;
  renderUsagePop();
  try {
    const getJson = (u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
    const [limRes, useRes] = await Promise.allSettled([
      getJson(force ? '/api/limits?force=1' : '/api/limits'),
      getJson('/api/usage'),
    ]);
    if (seq !== usageState.seq) return;
    if (limRes.status === 'fulfilled' && limRes.value) usageState.limits = limRes.value;
    if (useRes.status === 'fulfilled' && useRes.value) usageState.usage = useRes.value;
    if (limRes.status === 'fulfilled' || useRes.status === 'fulfilled') {
      usageState.updatedAt = Date.now();
      usageState.error = null;
    } else {
      usageState.error = 'fetch';
    }
  } catch {
    if (seq !== usageState.seq) return;
    usageState.error = 'fetch';
  } finally {
    if (seq === usageState.seq) {
      usageState.loading = false;
      renderUsagePop();
    }
  }
}

function openUsagePop() {
  if (!enabled()) return;
  clearTimeout(usageCloseTimer);
  const wasOpen = usageDock.classList.contains('open');
  usageDock.classList.add('open');
  usageBtn.setAttribute('aria-expanded', 'true');
  const stale = !usageState.updatedAt || (Date.now() - usageState.updatedAt > USAGE_TTL);
  if (stale) fetchUsageData({ force: false });
  else if (!wasOpen) renderUsagePop();
}

function closeUsagePop() {
  clearTimeout(usageCloseTimer);
  usageDock.classList.remove('open');
  usageBtn.setAttribute('aria-expanded', 'false');
}

function scheduleCloseUsagePop() {
  clearTimeout(usageCloseTimer);
  usageCloseTimer = setTimeout(closeUsagePop, 150);
}

function syncUsageActive() {
  const on = /^#\/usage(?:[?/]|$)/.test(location.hash || '');
  usageBtn.classList.toggle('on', on);
}

usageDock.addEventListener('mouseenter', openUsagePop);
usageDock.addEventListener('mouseleave', scheduleCloseUsagePop);
usageDock.addEventListener('focusin', openUsagePop);
usageDock.addEventListener('focusout', (e) => {
  if (!usageDock.contains(e.relatedTarget) && !usageDock.matches(':hover')) closeUsagePop();
});
usageBtn.addEventListener('click', () => closeUsagePop());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && usageDock.classList.contains('open')) closeUsagePop();
});
window.addEventListener('hashchange', () => { syncUsageActive(); closeUsagePop(); });

window.addEventListener('baton:tools', (e) => {
  const list = e.detail?.tools;
  if (!Array.isArray(list)) return;
  usageState.installed = list.filter((x) => x.installed).map((x) => x.id);
  if (usageDock.classList.contains('open') || usageState.limits || usageState.usage) renderUsagePop();
  else updateUsageTrigger();
});

window.addEventListener('baton:usage', (e) => {
  const { limits, usage } = e.detail || {};
  if (limits) usageState.limits = limits;
  if (usage) usageState.usage = usage;
  if (limits || usage) {
    usageState.updatedAt = Date.now();
    usageState.error = null;
    if (usageDock.classList.contains('open')) renderUsagePop();
    else updateUsageTrigger();
  }
});

window.addEventListener('baton:runs', (e) => renderSideRuns(e.detail?.runs || []));
window.addEventListener('baton:toggle-sidebar', () => setCollapsed(!isCollapsed(), { persist: true }));
window.addEventListener('baton:workspace-density', (e) => {
  // Auto-collapse sidebar when multi-pane workspace opens on medium-width screens unless user explicitly expanded
  if (!enabled() || userPinnedOpen) return;
  const { dense } = e.detail || {};
  if (dense && window.innerWidth < 1480 && !isCollapsed()) {
    setCollapsed(true, { persist: false, fromAuto: true });
  }
});

function decorate() {
  if (!enabled()) return;
  syncTabTooltips();
  const view = document.querySelector('main.view');
  if (!view?.querySelector(':scope > .stats') || view.querySelector('.studio-intro')) return;
  originalChildren.set(view, [...view.children]);
  view.classList.add('studio-home');
  const intro = document.createElement('section');
  intro.className = 'studio-intro';
  const date = new Intl.DateTimeFormat(ko ? 'ko-KR' : 'en-US', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
  intro.innerHTML = `<div class="studio-eyebrow">YOUR PERSONAL AI WORKSPACE <span>${date}</span></div>
    <div class="studio-heading"><div><h2>${copy('좋은 흐름을,', 'Keep your ideas.')}<br><em>${copy('계속 이어가요.', 'Keep your flow.')}</em></h2><p>${copy('흩어진 AI 작업을 한곳에. 여기서 다음을 시작하세요.', 'All your AI work, together. Pick up where inspiration left off.')}</p></div>
    <a href="#/new" class="studio-start"><span aria-hidden="true">↗</span>${copy('새로운 작업 시작', 'Start something new')}</a></div>`;
  view.prepend(intro);
  const sections = [...view.querySelectorAll(':scope > .section:not(#home-usage)')];
  const primary = document.createElement('div');
  primary.className = 'studio-primary';
  const secondary = document.createElement('aside');
  secondary.className = 'studio-secondary';
  secondary.setAttribute('aria-label', copy('프로젝트와 사용량', 'Projects and usage'));
  for (const section of sections) {
    if (section.querySelector('.update-banner')) { section.classList.add('studio-update'); view.prepend(section); continue; }
    (section.querySelector('.srow') || section.querySelector('a[href="#/sessions"]') ? primary : secondary).append(section);
  }
  const usage = view.querySelector('#home-usage');
  if (usage) secondary.prepend(usage);
  view.append(primary, secondary);
}
new MutationObserver(decorate).observe(document.querySelector('#app'), { childList: true, subtree: true });
let usagePrefetchScheduled = false;
function syncLayout() {
  if (enabled()) {
    nav.prepend(brand, cmdBtn);
    nav.append(runsDock, termDock, usageDock, foot);
    syncTabTooltips();
    syncUsageActive();
    if (!usagePrefetchScheduled) {
      usagePrefetchScheduled = true;
      setTimeout(() => {
        if (enabled() && !usageState.updatedAt && !usageState.loading) fetchUsageData({ force: false });
      }, 1200);
    }
    try {
      const saved = localStorage.getItem(SIDEBAR_KEY);
      if (saved === 'collapsed') document.documentElement.dataset.sidebar = 'collapsed';
      else delete document.documentElement.dataset.sidebar;
    } catch { /* ignore */ }
    decorate();
  } else {
    closeUsagePop();
    brand.remove();
    cmdBtn.remove();
    runsDock.remove();
    termDock.remove();
    usageDock.remove();
    foot.remove();
    delete document.documentElement.dataset.sidebar;
    const view = document.querySelector('main.view.studio-home');
    if (!view) return;
    for (const child of originalChildren.get(view) || []) {
      if (view.contains(child)) view.append(child);
    }
    view.querySelectorAll(':scope > .studio-intro, :scope > .studio-primary, :scope > .studio-secondary').forEach(el => el.remove());
    view.querySelector(':scope > .studio-update')?.classList.remove('studio-update');
    view.classList.remove('studio-home');
    originalChildren.delete(view);
  }
}
if (responsive) wide.addEventListener('change', syncLayout);
syncLayout();
