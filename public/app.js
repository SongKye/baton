// Baton — mobile-first PWA front-end (no build step).
import { createDesktopWorkspace, WS_ICON } from './workspace.js?v=6';
import { createRoutinesUI } from './routines.js?v=10';
import { createTerminalDock } from './terminal.js?v=4';
import { parseChoices, parseQuestions } from './choice-parser.js?v=3';
import { parseServerProposal } from './server-card-parser.js?v=1';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
let WS = null;
let ROUTINES = null;
let TERM = null; // web terminal dock (#164)
app.addEventListener('error', (event) => {
  if (event.target.matches?.('.uimgs a img')) event.target.closest('a').hidden = true;
}, true);

// ---------------------------------------------------------------- utils
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TOOL = {
  claude: { name: 'Claude', short: 'C' }, codex: { name: 'Codex', short: 'X' }, agy: { name: 'Antigravity', short: 'A' },
  opencode: { name: 'OpenCode', short: 'O' },
};
const toolOf = (id) => TOOL[id] || { name: String(id || '?'), short: String(id || '?').slice(0, 1).toUpperCase() || '?' };
const TOOL_IDS = () => Object.keys(TOOL);
/** Tools installed on this machine (falls back to all while state is loading). */
const INSTALLED = () => { const l = (G.state?.tools || []).filter((x) => x.installed).map((x) => x.id); return l.length ? l : TOOL_IDS(); };
const PERM = {
  plan: { label: t('읽기 전용'), desc: t('파일을 바꾸지 않고 읽기·분석·계획만 해요') },
  auto: { label: t('자동'), desc: t('일상적인 개발 작업을 자동으로 진행해요') },
  native: { label: t('내 CLI 설정 그대로'), desc: t('Baton이 덮어쓰지 않고 내 설정 파일 규칙만 써요') },
  full: { label: t('전체 허용'), desc: t('제한 없이 모든 명령과 수정을 승인해요. 주의!') },
};
const permCatalog = (tool) => G.state?.permissions?.[tool]?.options || Object.entries(PERM).map(([id, p]) => ({
  id, tier: id, simple: true, simpleLabel: p.label, label: p.label, native: '', boundary: '', desc: p.desc, danger: id === 'full',
}));
const permConfigOf = (tool) => G.state?.permissions?.[tool]?.config || null;
const defaultPermOf = (tool) => {
  const s = G.state?.settings;
  const opts = permCatalog(tool);
  const tp = s?.toolPerms?.[tool];
  if (tp && opts.some((o) => o.id === tp)) return tp;
  const def = s?.defaultPerm || 'auto';
  return opts.some((o) => o.id === def) ? def : 'auto';
};
const permOptionOf = (tool, id) => {
  const opts = permCatalog(tool);
  return opts.find((o) => o.id === id) || opts.find((o) => o.id === 'auto') || opts[0];
};
const permChipLabel = (tool, id) => {
  const opt = permOptionOf(tool, id);
  if (!opt) return t('자동');
  if (opt.id === 'native') return t('CLI 설정');
  return opt.simple ? opt.simpleLabel : opt.label;
};
const permTierClass = (tool, id) => `perm-${permOptionOf(tool, id)?.tier || 'auto'}`;
const ICON = {
  back: '<svg class="i" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  more: '<svg class="i" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>',
  bell: '<svg class="i" viewBox="0 0 24 24"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>',
  plus: '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  send: '<svg class="i" viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  stop: '<svg class="i" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/></svg>',
  search: '<svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  chev: '<svg class="i" viewBox="0 0 24 24" style="width:16px;height:16px"><path d="m9 6 6 6-6 6"/></svg>',
  down: '<svg class="i" viewBox="0 0 24 24" style="width:14px;height:14px"><path d="m6 9 6 6 6-6"/></svg>',
  check: '<svg class="i" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>',
  refresh: '<svg class="i" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/></svg>',
  folder: '<svg class="i" viewBox="0 0 24 24" style="width:17px;height:17px"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  pin: '📌',
  image: '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg>',
  x: '<svg class="i" viewBox="0 0 24 24" style="width:14px;height:14px"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  box: '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/></svg>',
};
/** Line glyphs (same stroke style as ICON) for lists and cards that used to use emoji. */
const GLYPH = {
  book: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/>',
  browser: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18M6.5 6.8h.01M9 6.8h.01"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 0 5 5l-8.8 8.8a2.1 2.1 0 0 1-3-3L16.5 8.5"/><path d="M14.5 6.5 17 4l3 3-2.5 2.5"/>',
  branch: '<circle cx="6" cy="5.5" r="2.2"/><circle cx="6" cy="18.5" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.7v8.6"/><path d="M18 10.2c0 4-6 3.3-11 6.6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6"/><path d="M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>',
  steps: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/>',
  ruler: '<path d="M4 15.5 15.5 4 20 8.5 8.5 20z"/><path d="m8 11.5 1.8 1.8M11 8.5l1.8 1.8M14 5.5l1.8 1.8"/>',
  alert: '<path d="M12 4 21 19.5H3z"/><path d="M12 10v4.2M12 17h.01"/>',
  pen: '<path d="M12 20h8"/><path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4z"/>',
  plug: '<path d="M9 3v4M15 3v4"/><path d="M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>',
  edit: '<path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4z"/>',
  spark: '<path d="M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.4L12 15.5l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2"/>',
  building: '<path d="M5 21V5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 15 5v16M15 10h3.5A1.5 1.5 0 0 1 20 11.5V21M3 21h18"/><path d="M8.5 7.5h3M8.5 11h3M8.5 14.5h3"/>',
  server: '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  checkCircle: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  bellOff: '<path d="M8.7 3.7A6 6 0 0 1 18 8c0 2.6.4 4.6 1 6M17 17H3s3-2 3-9c0-.5 0-1 .2-1.4"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0M3 3l18 18"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  hourglass: '<path d="M6.5 3.5h11M6.5 20.5h11M7.5 3.5c0 4.5 4.5 5.5 4.5 8.5s-4.5 4-4.5 8.5M16.5 3.5c0 4.5-4.5 5.5-4.5 8.5s4.5 4 4.5 8.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  shuffle: '<path d="M16 3.5h4.5V8M20.5 3.5 14 10M4 20l6.5-6.5M16 20.5h4.5V16M14.5 14.5l6 6M4 4l4.5 4.5"/>',
  pin: '<path d="M9 3.5h6M10 3.5v5L7 12.5h10l-3-4v-5M12 12.5V20.5"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7"/><path d="M6.5 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12.5"/><path d="M10 11v6M14 11v6"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.6A9.6 9.6 0 0 1 12 5.5c5 0 8.5 4.5 9.5 6.5-.5 1-1.5 2.4-2.9 3.7M6.5 6.9C4.6 8.2 3.2 10.2 2.5 12c1 2 4.5 6.5 9.5 6.5 1.6 0 3-.4 4.3-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  wrenchSm: '<path d="M14.5 6.5a4 4 0 0 0 5 5l-8.8 8.8a2.1 2.1 0 0 1-3-3L16.5 8.5"/><path d="M14.5 6.5 17 4l3 3-2.5 2.5"/>',
  thought: '<path d="M4 11.5C4 7.4 7.6 4.5 12 4.5s8 2.9 8 7-3.6 7-8 7c-1 0-2-.1-2.9-.4L5 19.5l1.1-3.3C4.8 15 4 13.4 4 11.5z"/>',
  rocket: '<path d="M14 4.5c3-1 5.5-1 5.5-1s0 2.5-1 5.5c-1 3-4 6-7.5 7.5L8.5 14C10 10.5 11 5.5 14 4.5z"/><path d="M8.5 14 5 13l2.5-3.5h3.5M10 15.5l1 3.5 3.5-2.5v-3.5"/><circle cx="15" cy="9" r="1.3"/>',
  play: '<polygon points="7 5 19 12 7 19 7 5"/>',
  pause: '<rect x="6.5" y="5" width="3.8" height="14" rx="1"/><rect x="13.7" y="5" width="3.8" height="14" rx="1"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6L20 9"/><path d="M20 4v5h-5"/>',
  xCircle: '<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6M15 9l-6 6"/>',
  minusCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/>',
  circle: '<circle cx="12" cy="12" r="8.5"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/>',
  clipboard: '<rect x="6" y="4.5" width="12" height="16" rx="2"/><path d="M9.5 4.5V3.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"/>',
  terminal: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7 9.5 3 2.5-3 2.5M12.5 15H17"/>',
  sliders: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.2"/><circle cx="15" cy="17" r="2.2"/>',
  layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
  eye: '<path d="M2.5 12c1.7-3.6 5.2-6 9.5-6s7.8 2.4 9.5 6c-1.7 3.6-5.2 6-9.5 6s-7.8-2.4-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>',
  helpCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.5a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2-2.5 3.6M12 17h.01"/>',
  wrapText: '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M15 16l-2 2 2 2M4 18h5"/>',
};
const glyph = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${GLYPH[name] || GLYPH.plug}</svg>`;
const TOOL_ICON = {
  ports: '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><path d="m8 8.5 2 1.5-2 1.5M12.5 11.5H16"/></svg>',
  repos: '<svg class="i" viewBox="0 0 24 24"><circle cx="6" cy="5.5" r="2.2"/><circle cx="6" cy="18.5" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.7v8.6"/><path d="M18 10.2c0 4-6 3.3-11 6.6"/></svg>',
  skills: '<svg class="i" viewBox="0 0 24 24"><path d="M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.4L12 15.5l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/></svg>',
  routines: '<svg class="i" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/></svg>',
  mcp: '<svg class="i" viewBox="0 0 24 24"><path d="M9 3v4M15 3v4"/><path d="M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v4"/></svg>',
  usage: '<svg class="i" viewBox="0 0 24 24"><path d="M4 20h16"/><rect x="5" y="11" width="3.5" height="6" rx="1"/><rect x="10.25" y="6" width="3.5" height="11" rx="1"/><rect x="15.5" y="13" width="3.5" height="4" rx="1"/></svg>',
  sched: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2"/><path d="M4.5 4.5 7 3M19.5 4.5 17 3"/></svg>',
  clean: '<svg class="i" viewBox="0 0 24 24"><path d="M12 3.5l1.6 4.4L18 9.5l-4.4 1.6L12 15.5l-1.6-4.4L6 9.5l4.4-1.6z"/><path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8zM5.5 15.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/></svg>',
  trash: '<svg class="i" viewBox="0 0 24 24"><path d="M4 7h16M9.5 7V4.5h5V7"/><path d="M6.5 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12.5"/><path d="M10 11v6M14 11v6"/></svg>',
};

function ago(ts) {
  if (!ts) return '';
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return t('방금');
  if (s < 3600) return t('{n}분 전', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n}시간 전', { n: Math.floor(s / 3600) });
  const d = Math.floor(s / 86400);
  if (d === 1) return t('어제');
  if (d < 7) return t('{n}일 전', { n: d });
  if (d < 30) return t('{n}주 전', { n: Math.floor(d / 7) });
  if (d < 365) return t('{n}개월 전', { n: Math.floor(d / 30) });
  return t('{n}년 전', { n: Math.floor(d / 365) });
}
function idleClass(days) { return days < 3 ? 'fresh' : days < 14 ? 'warm' : 'cold'; }
function idleText(days) { return days === 0 ? t('오늘') : days === 1 ? t('어제') : t('{n}일 전', { n: days }); }
function shortPath(p) { return String(p || '').replace(/^\/home\/[^/]+/, '~'); }
function projectName(p) { const b = String(p || '').split('/').filter(Boolean).pop() || '~'; return b.replace(/^\d{6}[_-]/, ''); }
function fmtDur(ms) { const s = Math.floor(ms / 1000); return s < 60 ? t('{s}초', { s }) : t('{m}분 {s}초', { m: Math.floor(s / 60), s: s % 60 }); }

const md = (text) => {
  try {
    const html = window.marked.parse(String(text || ''), { breaks: true, gfm: true });
    const body = window.DOMPurify.sanitize(html, { RETURN_DOM: true });
    for (const link of body.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href').trim();
      if (!href || href.startsWith('#') || /^(mailto|tel|sms):/i.test(href)) continue;
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
    return body.innerHTML;
  } catch { return esc(text); }
};

/** Wrap fenced code blocks in AI messages with a language badge and one-click copy button. */
function enhanceCodeBlocks(root) {
  if (!root) return;
  for (const pre of $$('.msg-ai pre', root)) {
    if (pre.parentElement?.classList.contains('pre-wrap')) continue;
    const code = pre.querySelector('code');
    const langMatch = code?.className?.match(/language-([a-z0-9_+#.-]+)/i);
    const lang = langMatch ? langMatch[1] : '';
    if (lang.toLowerCase() === 'baton-server') continue;
    const wrap = document.createElement('div');
    wrap.className = 'pre-wrap';
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    const bar = document.createElement('div');
    bar.className = 'pre-bar';
    bar.innerHTML = `<span class="pre-lang">${esc(lang)}</span><button type="button" class="code-copy" aria-label="${t('코드 복사')}">${WS_ICON.copy}<span>${t('복사')}</span></button>`;
    const btn = bar.querySelector('.code-copy');
    btn.onclick = async () => {
      const txt = code ? code.textContent : pre.textContent;
      try {
        await navigator.clipboard.writeText(txt || '');
        btn.classList.add('copied');
        btn.innerHTML = `${ICON.check}<span>${t('복사됨')}</span>`;
        setTimeout(() => {
          if (!btn.isConnected) return;
          btn.classList.remove('copied');
          btn.innerHTML = `${WS_ICON.copy}<span>${t('복사')}</span>`;
        }, 1600);
      } catch { toast(t('복사하지 못했어요'), true); }
    };
    wrap.prepend(bar);
  }
}

const store = {
  get(k, d) { try { const v = localStorage.getItem('baton:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('baton:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: {} };
  // The server accepts changes only as JSON (#213), so even a POST/DELETE without a body says so.
  if (init.method !== 'GET') init.headers['content-type'] = 'application/json';
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const r = await fetch(path, init);
  let j = null;
  try { j = await r.json(); } catch { /* empty */ }
  if (!r.ok) { const e = new Error(j?.error || t('요청 실패 ({code})', { code: r.status })); e.data = j; e.status = r.status; throw e; }
  return j;
}

function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, err ? 4200 : 2400);
}

// ---------------------------------------------------------------- bottom sheets
// Open sheets, oldest first: Escape closes only the topmost one.
const sheetStack = [];
function sheet({ title, body, footer, className = '', closable = false, onMount }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const layer = 60 + sheetStack.length * 2;
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    scrim.style.zIndex = String(layer);
    const el = document.createElement('div'); el.className = className ? `sheet ${className}` : 'sheet';
    el.tabIndex = -1;
    el.style.zIndex = String(layer + 1);
    const headHtml = title || closable
      ? `<div class="sh${closable ? ' has-close' : ''}">${title ? `<span class="sh-t">${esc(title)}</span>` : '<span></span>'}${closable ? `<button type="button" class="sheet-close" data-sheet-close aria-label="${t('닫기')}" title="${t('닫기')}">${ICON.x}</button>` : ''}</div>`
      : '';
    el.innerHTML = `<div class="grab"></div>${headHtml}<div class="sb">${body || ''}</div>${footer ? `<div class="sf">${footer}</div>` : ''}`;
    document.body.append(scrim, el);
    requestAnimationFrame(() => { scrim.classList.add('show'); el.classList.add('show'); });
    let done = false;
    const close = (v) => {
      if (done) return; done = true;
      const at = sheetStack.indexOf(close); if (at >= 0) sheetStack.splice(at, 1);
      document.removeEventListener('keydown', onKey, true);
      scrim.classList.remove('show'); el.classList.remove('show');
      setTimeout(() => { scrim.remove(); el.remove(); }, 250);
      if (sheetStack.length === 0 && prevFocus && prevFocus.isConnected && matchMedia('(hover: hover)').matches) {
        prevFocus.focus({ preventScroll: true });
      }
      resolve(v);
    };
    // Capture phase so an Escape inside a sheet's text field closes the sheet, not some handler behind it.
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.isComposing || sheetStack[sheetStack.length - 1] !== close) return;
      e.preventDefault(); e.stopPropagation();
      close(undefined);
    };
    sheetStack.push(close);
    document.addEventListener('keydown', onKey, true);
    scrim.onclick = () => close(undefined);
    $('[data-sheet-close]', el)?.addEventListener('click', () => close(undefined));
    // swipe down to dismiss — but never from inside a text field (selecting / scrolling text) or a scrolled area.
    // touchmove is non-passive so a drag on the sheet (or scrim) never scroll-chains into the page behind it.
    let x0 = 0, y0 = null, yLast = 0, dragging = false;
    const field = (t) => t.closest?.('input, textarea, select, [contenteditable]');
    const scrolled = (t) => { for (let n = t; n && n !== el; n = n.parentElement) if (n.scrollTop > 0) return true; return false; };
    const canScroll = (t, up) => {
      for (let n = t; n && n !== el; n = n.parentElement) {
        if (n.scrollHeight <= n.clientHeight + 1 || !/(auto|scroll)/.test(getComputedStyle(n).overflowY)) continue;
        if (up ? n.scrollTop + n.clientHeight < n.scrollHeight - 1 : n.scrollTop > 0) return true;
      }
      return false;
    };
    const canScrollX = (t) => {
      for (let n = t; n && n !== el; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
      }
      return false;
    };
    scrim.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    el.addEventListener('touchstart', (e) => {
      const tg = e.target;
      x0 = e.touches[0].clientX;
      yLast = e.touches[0].clientY;
      y0 = field(tg) || scrolled(tg) ? null : yLast;
      dragging = false;
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      const x = e.touches[0].clientX, y = e.touches[0].clientY, step = y - yLast; yLast = y;
      if (y0 != null) {
        const dx = Math.abs(x - x0), dy = y - y0;
        if (!dragging && (dy < -6 || (dx > Math.abs(dy) && dx > 6))) y0 = null; // vertical scroll or horizontal swipe
        else if (dragging || dy > 12) {
          if (!dragging) { dragging = true; el.style.transition = 'none'; }
          if (e.cancelable) e.preventDefault();
          el.style.transform = `translateY(${Math.max(0, dy - 12)}px)`;
          return;
        }
      }
      // not dragging: let inner scrollers / text fields scroll, but never chain the gesture to the page behind
      if (e.cancelable && !field(e.target) && !canScroll(e.target, step < 0) && !canScrollX(e.target)) e.preventDefault();
    }, { passive: false });
    const endDrag = (e) => {
      if (y0 != null && dragging) {
        const dy = e.changedTouches[0].clientY - y0;
        el.style.transition = '';
        el.style.transform = '';
        if (dy > 100) close(undefined);
      }
      y0 = null; dragging = false;
    };
    el.addEventListener('touchend', endDrag);
    el.addEventListener('touchcancel', endDrag);
    onMount?.(el, close);
    // Keep keyboard events inside the sheet so Enter cannot submit a chat composer behind it.
    if (!el.contains(document.activeElement)) {
      prevFocus?.blur?.();
      el.focus({ preventScroll: true });
    }
  });
}
function pick(title, options, current) {
  const body = options.map((o, i) => `<button class="opt-row ${o.danger ? 'danger' : ''}" data-i="${i}">${o.icon ? `<span class="oi">${o.icon}</span>` : ''}<div class="l"><b>${esc(o.label)}</b>${o.desc ? `<span>${esc(o.desc)}</span>` : ''}</div>${current !== undefined && o.value === current ? `<span class="check">${ICON.check}</span>` : ''}</button>`).join('');
  return sheet({ title, closable: true, body, onMount: (el, close) => $$('.opt-row', el).forEach((b) => (b.onclick = () => close(options[+b.dataset.i].value))) });
}
/** Like pick(), with a search box on top. load(q) returns the options for that query (async ok). */
function searchPick(title, { placeholder = '', load, current } = {}) {
  return sheet({
    title,
    closable: true,
    body: `<input type="text" data-search placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off" style="margin-bottom:8px"><div data-opts aria-live="polite"></div>`,
    onMount: (el, close) => {
      const search = $('[data-search]', el), list = $('[data-opts]', el);
      // rowsFor = the query the visible rows belong to; Enter only opens a result of the current query
      let serial = 0, timer, rows = [], rowsFor = null, enterPending = false;
      const draw = async () => {
        const id = ++serial, q = search.value.trim();
        let next;
        try { next = await load(q); } catch (e) {
          if (id === serial) { enterPending = false; list.innerHTML = `<p class="small muted">${esc(e.message || t('불러오지 못했어요'))}</p>`; }
          return;
        }
        if (id !== serial) return;
        rows = next; rowsFor = q;
        list.innerHTML = rows.map((o, i) => `<button class="opt-row" data-i="${i}">${o.icon ? `<span class="oi">${o.icon}</span>` : ''}<div class="l"><b>${esc(o.label)}</b>${o.desc ? `<span>${esc(o.desc)}</span>` : ''}</div>${current !== undefined && o.value === current ? `<span class="check">${ICON.check}</span>` : ''}</button>`).join('')
          || `<p class="small muted">${t('검색 결과가 없어요')}</p>`;
        $$('[data-i]', list).forEach((b) => (b.onclick = () => close(rows[+b.dataset.i].value)));
        if (enterPending) { enterPending = false; if (rows[0]) close(rows[0].value); }
      };
      search.oninput = () => { rowsFor = null; enterPending = false; clearTimeout(timer); timer = setTimeout(draw, 160); };
      search.onkeydown = (e) => {
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (rowsFor === search.value.trim()) { if (rows[0]) close(rows[0].value); return; }
        enterPending = true; // this query's results are still loading: open the first one once they arrive
        clearTimeout(timer);
        draw();
      };
      list.innerHTML = `<p class="small muted">${t('불러오는 중…')}</p>`;
      draw();
      if (matchMedia('(hover: hover)').matches) setTimeout(() => search.focus(), 30); // no surprise keyboard pop-up on phones
    },
  });
}
function folderPicker(initial, { suggestions = [], allowNew = true } = {}) {
  return sheet({
    title: t('작업 폴더 선택'),
    body: `<p class="small muted">${t('Baton이 실행 중인 컴퓨터의 폴더예요')}</p>
      <div class="folder-tools"><button class="btn sm" data-home>${t('홈 폴더')}</button><button class="btn sm" data-up>${t('상위 폴더')}</button><button class="btn sm" data-path>${t('경로 입력')}</button></div>
      <p class="folder-path" data-current></p>
      <input type="text" data-search placeholder="${t('폴더·프로젝트 이름 검색')}" aria-label="${t('폴더·프로젝트 이름 검색')}">
      <label class="small"><input type="checkbox" data-hidden> ${t('숨김 폴더 표시')}</label>
      <div data-folders aria-live="polite"></div>`,
    footer: `<button class="btn ghost" data-cancel>${t('취소')}</button><button class="btn primary" data-select disabled>${t('이 폴더 선택')}</button>`,
    onMount: (el, close) => {
      let current = null, serial = 0, navigation = 0, timer;
      const remoteCache = new Map();
      const list = $('[data-folders]', el), search = $('[data-search]', el), select = $('[data-select]', el);
      const fetchRemote = (q) => {
        const hit = remoteCache.get(q);
        if (hit) return hit;
        const p = api('/api/dirs?q=' + encodeURIComponent(q))
          .then((r) => {
            const items = (r.items || []).map((x) => ({ value: x.path, label: x.name, desc: x.path, workspace: x.workspace || null }));
            remoteCache.set(q, { done: true, items });
            return items;
          })
          .catch(() => {
            remoteCache.delete(q);
            return [];
          });
        remoteCache.set(q, p);
        return p;
      };
      const renderRows = (q, extra = [], loading = false) => {
        if (!current) return;
        const showHidden = $('[data-hidden]', el).checked;
        const folders = current.items.filter((x) => (showHidden || !x.hidden) && (!q || x.name.toLowerCase().includes(q)));
        const localKnown = suggestions.filter((x) => !q || `${x.label} ${x.value}`.toLowerCase().includes(q));
        const known = [...localKnown];
        for (const x of extra) {
          if (!known.some((k) => k.value === x.value)) known.push(x);
        }
        const rows = [...folders.map((x) => ({ value: x.path, label: x.name, desc: x.path })), ...known.filter((x) => !folders.some((f) => f.path === x.value))];
        list.innerHTML = rows.map((x, i) => `<button class="opt-row" data-folder="${i}"><span class="oi">${glyph(x.workspace ? 'branch' : 'folder')}</span><div class="l"><b>${esc(x.label)}</b><span>${esc(x.desc || x.value)}</span></div><span>›</span></button>`).join('')
          || `<p class="small muted">${loading ? t('불러오는 중…') : t('일치하는 폴더가 없어요')}</p>`;
        $$('[data-folder]', el).forEach((b) => b.onclick = () => open(rows[+b.dataset.folder].value));
      };
      const draw = async () => {
        const id = ++serial, q = search.value.trim().toLowerCase();
        if (!current) return;
        const cached = remoteCache.get(q);
        if (cached?.done) {
          renderRows(q, cached.items, false);
          return;
        }
        // Render direct children of the current folder immediately; append /api/dirs recommendations once ready.
        renderRows(q, [], true);
        const extra = await fetchRemote(q);
        if (id !== serial || !current) return;
        renderRows(q, extra, false);
      };
      const open = async (path) => {
        const id = ++navigation;
        ++serial; clearTimeout(timer); current = null;
        select.disabled = true; search.disabled = true;
        $('[data-up]', el).disabled = true;
        list.textContent = t('불러오는 중…');
        try {
          const d = await api('/api/dirs/browse?path=' + encodeURIComponent(path));
          if (id !== navigation) return;
          current = d; search.value = ''; search.disabled = false;
          $('[data-current]', el).textContent = d.path;
          $('[data-up]', el).disabled = !d.parent;
          select.disabled = false;
          draw();
        } catch (e) {
          if (id !== navigation) return;
          current = null; search.disabled = false; list.textContent = e.message;
          $('[data-current]', el).textContent = path;
          $('[data-up]', el).disabled = true;
        }
      };
      search.oninput = () => { ++serial; clearTimeout(timer); timer = setTimeout(draw, 180); };
      $('[data-hidden]', el).onchange = draw;
      $('[data-home]', el).onclick = () => open('~');
      $('[data-up]', el).onclick = () => current?.parent && open(current.parent);
      $('[data-cancel]', el).onclick = () => close();
      select.onclick = () => current && close(current.path);
      $('[data-path]', el).onclick = async () => {
        const p = await promptSheet(t('폴더 경로'), current?.path || initial);
        if (!p?.trim()) return;
        if (allowNew) {
          try { await api('/api/dirs/browse?path=' + encodeURIComponent(p.trim())); }
          catch (e) { if (e.data?.code !== 'ENOENT') { toast(e.message, true); return; } const yes = await pick(t('폴더를 열 수 없어요'), [{ value: true, label: t('이 경로 사용 (새 폴더는 시작할 때 생성)') }, { value: false, label: t('취소') }]); if (yes) close(p.trim()); return; }
        }
        open(p.trim());
      };
      open(initial || G.state?.defaultCwd || '~');
    },
  });
}

function promptSheet(title, value = '', { multiline = false, placeholder = '', okLabel = '' } = {}) {
  const field = multiline ? `<textarea placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input type="text" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
  return sheet({
    title, className: multiline ? 'sheet-note' : '', body: `<div style="padding:0 8px">${field}</div>`, footer: `<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${okLabel || t('저장')}</button>`,
    onMount: (el, close) => {
      const f = $('input,textarea', el); setTimeout(() => f.focus(), 250);
      $('[data-x]', el).onclick = () => close(undefined);
      $('[data-ok]', el).onclick = () => close(f.value);
      f.onkeydown = (e) => { if (e.key === 'Enter' && !multiline) close(f.value); };
    },
  });
}

// ---------------------------------------------------------------- global state
const G = { state: null, runs: [], cleanup: null, skipHash: null };
// Routines (#184) are a beta: hidden unless the server runs with BATON_BETA_ROUTINES=1.
const routinesOn = () => G.state?.features?.routines === true;

async function loadState() {
  try {
    G.state = await api('/api/state');
    normalizeAgyCatalog(G.state.catalogs?.agy);
    for (const x of G.state.tools || []) {
      if (!TOOL[x.id]) TOOL[x.id] = { name: x.name || x.id, short: x.short || String(x.id).slice(0, 1).toUpperCase() || '?' };
      TOOL[x.id].installed = x.installed;
    }
    window.dispatchEvent(new CustomEvent('baton:tools', { detail: { tools: G.state.tools || [] } }));
    updateRunPill(G.state.runs);
    updateAttentionBadge(G.state.attention?.count || 0);
    refreshHomeAttention(G.state.attention?.sig);
    deskNotifyPoll(G.state.lastEventId);
  } catch (e) { /* offline */ }
}

function updateAttentionBadge(count) {
  const n = Math.max(0, Number(count) || 0);
  const tab = $('#tabbar a[data-tab="home"]');
  if (!tab) return;
  let b = $('.attn-badge', tab);
  if (!n) { b?.remove(); return; }
  if (!b) {
    b = document.createElement('span');
    b.className = 'tab-badge attn-badge';
    tab.append(b);
  }
  b.textContent = n > 9 ? '9+' : String(n);
  b.setAttribute('aria-label', `${t('답변 필요')} ${n}`);
}

// ---------------------------------------------------------------- desktop system notifications
// On a PC, pop-ups go to the OS notification center (Windows taskbar corner, GNOME/Ubuntu banner, macOS)
// through the browser's Notification API. Phones rely on web push only.
const IS_MOBILE_UA = /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const osNotifySupported = () => 'Notification' in window && window.isSecureContext && 'serviceWorker' in navigator;
const deskNotifyOn = () => !IS_MOBILE_UA && osNotifySupported() && Notification.permission === 'granted';
// With push on, the service worker shows the notification whenever no Baton tab is focused,
// so this tab only covers events that happened while it had focus (no duplicates).
const desk = { floor: null, focusedSince: document.hasFocus() ? 0 : Infinity, pushOn: false, busy: false };
addEventListener('focus', () => { desk.focusedSince = Date.now(); });
addEventListener('blur', () => { desk.focusedSince = Infinity; });
async function deskNotifyPoll(lastId) {
  if (lastId == null) return;
  if (desk.floor == null || !deskNotifyOn()) { desk.floor = lastId; return; }
  if (lastId <= desk.floor || desk.busy) return;
  desk.busy = true;
  try {
    const { items } = await api(`/api/events/after/${desk.floor}`);
    for (const ev of items) {
      desk.floor = Math.max(desk.floor, ev.id);
      // Already looking at that session (including split panes), or the service worker covered it while this tab was in the background.
      const openKeys = WS?.openSessionKeys?.();
      const evMatch = ev.url?.match(/#\/s\/([a-z]+)\/(.+)$/);
      const evKey = evMatch ? `${evMatch[1]}:${decodeURIComponent(evMatch[2])}` : null;
      if (evKey && openKeys?.has(evKey)) continue;
      if (ev.url && ev.url !== '/#/' && location.hash && ev.url.endsWith(location.hash)) continue;
      if (desk.pushOn && ev.ts < desk.focusedSince) continue;
      if (Date.now() - ev.ts > 10 * 60 * 1000 || ev.quiet) continue; // muted session/project: inbox only
      deskNotify(ev);
    }
    desk.floor = Math.max(desk.floor, lastId);
  } catch { /* offline */ } finally { desk.busy = false; }
}
async function deskNotify(ev) {
  const reg = await navigator.serviceWorker.ready;
  // Same look and click handling (focus Baton + open the chat) as a web push from the service worker.
  await reg.showNotification(ev.title || 'Baton', {
    body: ev.body || '',
    tag: ev.url ? `ev-${ev.url}` : undefined,
    renotify: Boolean(ev.url),
    icon: '/icon-handoff-192-v1.png',
    badge: '/icon-handoff-192-v1.png',
    data: { url: new URL(ev.url || '/#/', location.origin).href },
  }).catch(() => {});
}

function updateRunPill(runs) {
  // Finished runs are announced by push (phone) and desktop notifications (PC), not an in-app toast.
  G.runs = runs;
  window.dispatchEvent(new CustomEvent('baton:runs', { detail: { runs: runs || [] } }));
  drawRunPill();
}
/** Pill for runs you're not looking at (on desktop it stays visible inside a chat too). */
function drawRunPill() {
  const openKeys = WS?.openSessionKeys?.();
  const onScreen = (r) => $(`.live[data-run="${CSS.escape(String(r.id))}"]`)
    || (r.sessionId && openKeys?.has(`${r.tool}:${r.sessionId}`))
    || (r.sessionId && location.hash.startsWith(`#/s/${r.tool}/${encodeURIComponent(r.sessionId)}`));
  const runs = (G.runs || []).filter((r) => !onScreen(r));
  let pill = $('#runpill');
  if (!runs.length) { pill?.remove(); return; }
  if (!pill) { pill = document.createElement('a'); pill.id = 'runpill'; pill.className = 'runpill'; document.body.append(pill); }
  const r = runs[0];
  pill.href = r.sessionId ? `#/s/${r.tool}/${encodeURIComponent(r.sessionId)}` : '#/';
  pill.title = WS?.canSplit?.() && r.sessionId ? t('클릭해서 열기 · Ctrl/⌘+클릭으로 옆 창에 분할 열기') : '';
  pill.onclick = (e) => {
    if (WS?.canSplit?.() && r.sessionId && (e.metaKey || e.ctrlKey || WS.isMounted())) {
      e.preventDefault();
      WS.openSplitFromAnywhere({ kind: 'chat', tool: r.tool, id: r.sessionId });
    }
  };
  pill.innerHTML = `<div class="spinner"></div><span>${runs.length > 1 ? t('{n}개 응답 중', { n: runs.length }) : esc(r.title || r.prompt || t('응답 중'))}</span>`;
}

setInterval(() => { if (document.visibilityState === 'visible') loadState(); }, 5000);

const MOBILE_SHELL = window.matchMedia('(max-width: 759px)');
/** Current page scroller on non-chat views: `main.view` inside the mobile app shell, `window` on desktop. */
const pageScroller = () => (MOBILE_SHELL.matches ? $('#view') : null);
const getPageScrollY = () => { const el = pageScroller(); return el ? el.scrollTop : window.scrollY; };
const setPageScrollY = (y) => {
  const el = pageScroller();
  if (el) el.scrollTop = y;
  else window.scrollTo(0, y);
};
const scrollPageBy = (dy) => {
  const el = pageScroller();
  if (el) el.scrollTop += dy;
  else window.scrollBy(0, dy);
};
const isKeyboardField = (el) => {
  if (!el || el === document.body) return false;
  if (el.matches?.('textarea, [contenteditable]')) return true;
  if (el.matches?.('input')) return !/^(checkbox|radio|button|submit|reset|file|hidden|range|color)$/i.test(el.type || 'text');
  return false;
};

/**
 * Phone web views (iOS WebKit especially) sometimes stop painting after a big screen swap — chat → list —
 * or when the keyboard closes late, leaving only the app's dark window background until a finger drag
 * scrolls the page. Do that scroll ourselves: a 1px round trip over two frames, plus a one-frame
 * compositing layer on #app, makes the compositor commit and paint the current screen again.
 */
let repaintQueued = false;
// When the user last scrolled/touched. A repaint nudge in the middle of a fling or drag is exactly what
// feels like "scroll suddenly stops / jumps back", so repaint waits until the hands are off.
const userMove = { at: 0, selfUntil: 0 };
const markMove = () => { userMove.at = Date.now(); };
['touchstart', 'touchmove', 'wheel', 'keydown', 'pointerdown'].forEach((ev) => window.addEventListener(ev, markMove, { passive: true, capture: true }));
const scrolling = () => Date.now() - userMove.at < 700;
function repaint(tries = 0) {
  if (repaintQueued && !tries) return;
  repaintQueued = true;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (scrolling()) { // try again once the finger is up and the momentum is over; give up quietly after ~6s
      if (tries < 12) setTimeout(() => repaint(tries + 1), 500); else repaintQueued = false;
      return;
    }
    const sc = pageScroller();
    const se = sc || document.scrollingElement || document.documentElement;
    const y = se.scrollTop, room = se.scrollHeight - se.clientHeight;
    const nudge = room > 0 ? (y > 0 ? y - 1 : 1) : null;
    userMove.selfUntil = Date.now() + 120;
    if (nudge != null) {
      if (sc) sc.scrollTop = nudge;
      else window.scrollTo(0, nudge);
    }
    app.style.willChange = 'opacity'; // opacity, not transform: transform would re-anchor fixed descendants
    requestAnimationFrame(() => {
      if (nudge != null && Math.round(se.scrollTop) === nudge) {
        userMove.selfUntil = Date.now() + 120;
        if (sc) sc.scrollTop = y;
        else window.scrollTo(0, y);
      }
      app.style.willChange = '';
      repaintQueued = false;
    });
  }));
}

/**
 * Keep the mobile viewport, chat height, and keyboard insets in sync with what is actually visible.
 * - With no keyboard open on mobile, chat fills `100%` of the fixed app shell (not a snapshot pixel
 *   height from visualViewport), so a stale or mid-transition visualViewport after tapping a notification
 *   or dismissing the keyboard can never leave a giant blank space below the chat.
 * - While a text field IS focused and the keyboard shrinks visualViewport, chat pins to the exact visual
 *   viewport rect (`--vvt`, `--vvh`) and non-chat views get bottom scroll room (`--kb-h`) while the flex
 *   tab bar stays pinned at the bottom of the app shell.
 */
let kbScrollResetAt = 0;
function syncViewport() {
  const root = document.documentElement;
  const vv = window.visualViewport;
  const chatMode = document.body.classList.contains('chat-mode');
  if (!MOBILE_SHELL.matches) {
    root.style.setProperty('--vvh', '100dvh');
    root.style.setProperty('--vvt', '0px');
    root.style.setProperty('--kb-h', '0px');
    document.body.classList.remove('kb-open');
    return;
  }
  const fullH = Math.max(root.clientHeight || 0, window.innerHeight || 0);
  const focused = isKeyboardField(document.activeElement);
  const kbGap = vv ? Math.max(0, fullH - vv.height) : 0;
  const kbOpen = Boolean(vv && focused && kbGap > 100);
  document.body.classList.toggle('kb-open', kbOpen);
  if (kbOpen) {
    const vvt = Math.max(0, Math.round(vv.offsetTop));
    const vvh = Math.max(200, Math.round(vv.height));
    root.style.setProperty('--vvh', `${vvh}px`);
    root.style.setProperty('--vvt', `${vvt}px`);
    root.style.setProperty('--kb-h', `${Math.round(kbGap)}px`);
    if (chatMode && vv.offsetTop > 1 && Date.now() - kbScrollResetAt > 120) {
      kbScrollResetAt = Date.now();
      userMove.selfUntil = Date.now() + 120;
      window.scrollTo(0, 0);
    }
  } else {
    root.style.setProperty('--vvh', '100%');
    root.style.setProperty('--vvt', '0px');
    root.style.setProperty('--kb-h', '0px');
    // Mobile scrolls inside #view / #scroll, so clearing stray document scroll never snaps the user's place.
    if (window.scrollY > 0 || (vv && vv.offsetTop > 1 && vv.scale <= 1.01)) {
      userMove.selfUntil = Date.now() + 120;
      window.scrollTo(0, 0);
    }
  }
  if (chatMode) {
    const sc = $('.chat-scroll');
    if (sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80) sc.scrollTop = sc.scrollHeight;
  }
}

/**
 * iOS standalone PWAs can keep a stale/shrunk root layout viewport after waking from a notification or
 * closing the keyboard. Nudging the fixed body inset synchronously within one turn (never hiding DOM)
 * forces WebKit to recompute the full-screen rect with zero flash and without moving inner scroll positions.
 */
function flushViewportLayout() {
  if (!MOBILE_SHELL.matches || isKeyboardField(document.activeElement)) return;
  const b = document.body;
  b.style.bottom = '-1px';
  void b.offsetHeight;
  b.style.bottom = '';
}

/**
 * Coming back to the app (notification tap, app switcher) iOS can keep a shifted or shrunk viewport left
 * behind by the keyboard or notification launch. Re-sync the viewport, clear stray document scroll, flush
 * WebKit's fixed layout rect when needed, and repaint — again after iOS finishes animating in.
 */
let viewportResetAt = 0;
let settleTimers = [];
function settleViewport({ force = false, fromScroll = false } = {}) {
  const fix = (allowFlush) => {
    syncViewport();
    if (isKeyboardField(document.activeElement)) return; // keyboard really is up
    const vv = window.visualViewport;
    if (MOBILE_SHELL.matches) {
      const displaced = Boolean(window.scrollY > 0 || (vv && vv.offsetTop > 1 && vv.scale <= 1.01));
      const shrunk = Boolean(vv && Math.abs(vv.height - window.innerHeight) > 40 && vv.scale <= 1.01);
      if (displaced) {
        userMove.selfUntil = Date.now() + 120;
        window.scrollTo(0, 0);
      }
      if (allowFlush && (force || displaced || shrunk)) {
        flushViewportLayout();
        syncViewport();
      }
    } else if (vv && vv.offsetTop > 1 && vv.scale <= 1.01 && !scrolling() && !(fromScroll && Date.now() - viewportResetAt < 5000)) {
      viewportResetAt = Date.now();
      userMove.selfUntil = Date.now() + 120;
      window.scrollTo(0, 0);
    }
    repaint();
  };
  for (const id of settleTimers) clearTimeout(id);
  settleTimers = [];
  fix(true);
  if (fromScroll) return;
  for (const ms of [120, 350, 900]) settleTimers.push(setTimeout(() => fix(ms <= 350), ms));
}
(() => {
  const vv = window.visualViewport;
  let kbDownTimer = null;
  vv?.addEventListener('resize', () => {
    syncViewport();
    clearTimeout(kbDownTimer);
    kbDownTimer = setTimeout(() => {
      syncViewport();
      if (!isKeyboardField(document.activeElement) && window.innerHeight - vv.height <= 120) repaint();
    }, 200);
  });
  vv?.addEventListener('scroll', () => {
    syncViewport();
    if (vv.offsetTop > 1 && !isKeyboardField(document.activeElement)) settleViewport({ fromScroll: true });
  });
  window.addEventListener('resize', syncViewport);
  window.addEventListener('orientationchange', () => settleViewport({ force: true }));
  document.addEventListener('focusin', () => { syncViewport(); setTimeout(syncViewport, 250); });
  document.addEventListener('focusout', () => { setTimeout(syncViewport, 50); setTimeout(() => settleViewport(), 320); });
  MOBILE_SHELL.addEventListener?.('change', () => settleViewport({ force: true }));
  window.addEventListener('pageshow', () => settleViewport({ force: true }));
  window.addEventListener('focus', () => settleViewport({ force: true }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') settleViewport({ force: true }); });
})();

// ---------------------------------------------------------------- back keeps your place
// Each history entry remembers where you were (page scroll + a few list states, e.g. which page of
// sessions). Opening a chat and coming back lands where you left, not at the top of page 1.
// New entries start empty, so links still open screens at the top.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; // we restore after the async render
function entryState() { const st = history.state; return st && typeof st === 'object' ? st : {}; }
function remember(patch) { try { history.replaceState({ ...entryState(), ...patch }, ''); } catch { /* replaceState rate limit */ } }
let scrollSaveTimer = null;
const saveScroll = () => { clearTimeout(scrollSaveTimer); scrollSaveTimer = null; if (!document.body.classList.contains('chat-mode')) remember({ y: Math.round(getPageScrollY()) }); };
window.addEventListener('scroll', (e) => {
  if (Date.now() > userMove.selfUntil) markMove();
  if (document.body.classList.contains('chat-mode')) return;
  const tg = e.target;
  const isPage = MOBILE_SHELL.matches ? tg?.id === 'view' : (tg === document || tg === window || tg === document.documentElement || tg === document.body);
  if (isPage) { clearTimeout(scrollSaveTimer); scrollSaveTimer = setTimeout(saveScroll, 150); }
}, { passive: true, capture: true });
document.addEventListener('click', (e) => { if (e.target.closest?.('a[href^="#"]')) saveScroll(); }, true); // tap right after a fling
/** Scroll back to `y` once the screen is tall enough (lists can still be growing); a touch cancels it. */
function restoreScroll(y, onDone) {
  let cancelled = false;
  const evs = ['touchstart', 'wheel', 'keydown', 'mousedown'];
  const stop = () => { cancelled = true; };
  evs.forEach((ev) => window.addEventListener(ev, stop, { once: true, passive: true, capture: true }));
  const finish = () => { evs.forEach((ev) => window.removeEventListener(ev, stop, true)); onDone?.(); };
  const until = Date.now() + 1200, navCount = G.navCount;
  const step = () => {
    if (cancelled || navCount !== G.navCount) { finish(); return; }
    userMove.selfUntil = Date.now() + 120;
    setPageScrollY(y);
    if (Math.abs(getPageScrollY() - y) > 2 && Date.now() < until) requestAnimationFrame(step);
    else finish();
  };
  step();
}

// ---------------------------------------------------------------- router
const routes = [
  [/^#?\/?$/, viewHome, 'home'],
  [/^#\/projects$/, viewProjects, 'projects'],
  [/^#\/p\/(.+)$/, viewProject, 'projects'],
  [/^#\/sessions$/, viewSessions, 'sessions'],
  [/^#\/boxes$/, viewBoxes, 'sessions'],
  [/^#\/box\/(.+)$/, viewBox, 'sessions'],
  [/^#\/s\/([a-z]+)\/(.+)$/, viewChat, null, 'sessions'],
  [/^#\/setup$/, viewSetup, 'settings'],
  [/^#\/new$/, viewNew, null, 'sessions'],
  [/^#\/settings$/, viewSettings, 'settings'],
  [/^#\/inbox$/, viewInbox, 'home'],
  [/^#\/usage$/, viewUsage, 'tools'],
  [/^#\/tools$/, viewTools, 'tools'],
  [/^#\/ports$/, viewPorts, 'tools'],
  [/^#\/repos$/, viewRepos, 'tools'],
  [/^#\/skills$/, viewSkills, 'tools'],
  [/^#\/skills\/new$/, viewSkillNew, 'tools'],
  [/^#\/skill\/(.+)$/, viewSkill, 'tools'],
  [/^#\/mcp$/, viewMcps, 'tools'],
  [/^#\/mcp\/new$/, viewMcpNew, 'tools'],
  [/^#\/mcp\/(.+)$/, viewMcp, 'tools'],
  [/^#\/cleanup$/, viewCleanup, 'tools'],
  [/^#\/trash$/, viewTrash, 'tools'],
  [/^#\/scheduled$/, viewScheduled, 'tools'],
  [/^#\/routines$/, () => (routinesOn() ? ROUTINES.viewRoutines() : viewTools()), 'tools'],
  [/^#\/routines\/new$/, () => (routinesOn() ? ROUTINES.viewRoutineEdit(null) : viewTools()), 'tools'],
  // handlers get the capture groups, already decoded
  [/^#\/routines\/edit\/(.+)$/, ([id]) => (routinesOn() ? ROUTINES.viewRoutineEdit(id) : viewTools()), 'tools'],
  [/^#\/routines\/run\/(.+)$/, ([id]) => (routinesOn() ? ROUTINES.viewRoutineRun(id) : viewTools()), 'tools'],
];

let readyNav = 0, refreshingNav = 0;
const PAGE_REFRESH = '.topbar [data-view-refresh]';

async function render() {
  const raw = location.hash || '#/';
  // skipHash is a one-shot: the URL we just rewrote ourselves (new chat got its session id). It must never
  // outlive the next navigation, or a later tap on that same session is swallowed and does nothing.
  if (G.skipHash) { const skip = G.skipHash === raw; G.skipHash = null; if (skip) return; }
  const [hash, qs] = raw.split('?');
  const params = new URLSearchParams(qs || '');
  const matched = routes.find(([re]) => hash.match(re));
  const keepWorkspace = Boolean(matched && matched[2] === null && WS?.canSplit?.() && WS.isMounted());
  if (!keepWorkspace && G.cleanup) { try { G.cleanup(); } catch { /* ignore */ } G.cleanup = null; }
  clearTimeout(scrollSaveTimer); scrollSaveTimer = null; // a pending save belongs to the screen we just left
  G.restore = entryState(); // what this entry remembered (empty when it's a new screen)
  // Same hash again = a refresh of this very screen (pull-to-refresh, an action that re-renders): stay where you are.
  const refresh = raw === G.lastRaw && !document.body.classList.contains('chat-mode');
  G.lastRaw = raw;
  const keepY = refresh ? Math.round(getPageScrollY()) : 0;
  app.style.minHeight = '';
  if (refresh) G.restore = { ...G.restore, y: keepY };
  if (keepY > 0) {
    if (!MOBILE_SHELL.matches) app.style.minHeight = `${document.documentElement.scrollHeight}px`; // don't let the skeleton shrink the desktop page
  }
  G.navCount = (G.navCount || 0) + 1;
  const navCount = G.navCount;
  for (const [re, fn, tab, sideTab] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    // tab === null → full-screen chat (mobile hides the tab bar); the desktop sidebar still marks where you are.
    document.body.classList.toggle('chat-mode', tab === null);
    syncViewport();
    $$('#tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === (tab ?? sideTab)));
    if (!keepY) { setPageScrollY(0); if (window.scrollY > 0) window.scrollTo(0, 0); }
    try { await fn(m.slice(1).map(decodeURIComponent), params); drawRunPill(); }
    catch (e) { console.error(e); if (navCount === G.navCount) app.innerHTML = `<div class="empty" style="padding-top:30vh"><b>${t('불러오지 못했어요')}</b>${esc(e.message)}<br><br><button class="btn" onclick="location.reload()">${t('다시 시도')}</button></div>`; }
    const unlock = () => { if (navCount === G.navCount) app.style.minHeight = ''; };
    if (navCount === G.navCount) {
      readyNav = navCount;
      const refreshBtn = $(PAGE_REFRESH);
      if (refreshBtn && refreshingNav !== navCount) refreshBtn.disabled = false;
      if (tab !== null && G.restore.y > 0) restoreScroll(G.restore.y, unlock); else unlock();
      repaint();
      runExtRenderHooks({ hash, params, tab });
    }
    return;
  }
  location.hash = '#/';
}
window.addEventListener('hashchange', render);

const refreshScreen = () => Promise.all([render(), loadState()]);

function refreshButton({ disabled = false, loading = false } = {}) {
  const label = esc(t('새로고침'));
  return `<button type="button" class="icon-btn" data-view-refresh title="${label}" aria-label="${label}"${disabled ? ' disabled' : ''}${loading ? ' aria-busy="true"' : ''}>${ICON.refresh}</button>`;
}

function bindRefreshButton(button, refresh) {
  button.onclick = async () => {
    if (button.hasAttribute('aria-busy')) return;
    button.setAttribute('aria-busy', 'true');
    try { await refresh(); }
    catch (e) { if (button.isConnected) toast(e.message, true); }
    finally { button.removeAttribute('aria-busy'); }
  };
}

async function refreshPage() {
  const restoreFocus = document.activeElement === $(PAGE_REFRESH);
  const nav = G.navCount + 1;
  refreshingNav = nav;
  try { await refreshScreen(); }
  finally {
    if (refreshingNav === nav) refreshingNav = 0;
    if (G.navCount === nav) {
      const button = $(PAGE_REFRESH);
      if (button) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        if (restoreFocus && document.activeElement === document.body) button.focus({ preventScroll: true });
      }
    }
  }
}

// ---------------------------------------------------------------- pull to refresh (touch only)
// List screens don't poll, and the installed app has no browser pull-to-refresh (body has overscroll-behavior: none).
// Pulling down from the very top re-renders the current screen; in a chat that means the chat's own scroller.
(() => {
  const PULL = 70, MAX = 110;
  let y0 = null, x0 = 0, dy = 0, pulling = false, busy = false, ind = null;
  const scroller = () => (document.body.classList.contains('chat-mode') ? $('.chat-scroll') : pageScroller());
  const atTop = () => { const s = scroller(); return s ? s.scrollTop <= 0 : (window.scrollY || document.documentElement.scrollTop) <= 0; };
  const indicator = () => {
    if (!ind) { ind = document.createElement('div'); ind.className = 'ptr'; ind.innerHTML = '<div class="spinner"></div>'; document.body.append(ind); }
    return ind;
  };
  const show = (d) => {
    const el = indicator(), p = Math.min(1, d / PULL);
    el.style.transition = 'none';
    el.style.opacity = String(p);
    el.style.transform = `translate(-50%, ${Math.min(d, MAX) * 0.6}px) rotate(${p * 270}deg)`;
    el.classList.toggle('ready', d >= PULL);
  };
  const hide = () => { if (!ind) return; ind.style.transition = ''; ind.style.opacity = '0'; ind.style.transform = 'translate(-50%, 0)'; ind.classList.remove('ready', 'busy'); };
  const move = (e) => {
    if (y0 == null) return;
    const t0 = e.touches[0], ddy = t0.clientY - y0, ddx = t0.clientX - x0;
    if (!pulling) {
      if (ddy < -4 || Math.abs(ddx) > Math.abs(ddy) + 4) { y0 = null; unlisten(); return; } // scrolling up or sideways
      if (ddy < 10 || !atTop()) return;
      pulling = true;
    }
    dy = ddy - 10;
    if (e.cancelable) e.preventDefault(); // no rubber-band while pulling
    show(dy);
  };
  // A non-passive touchmove listener makes the browser wait for JS before every scroll step. Keep it on
  // the document only for the gesture that can actually become a pull (finger down at the very top).
  const unlisten = () => document.removeEventListener('touchmove', move);
  document.addEventListener('touchstart', (e) => {
    y0 = null; pulling = false; dy = 0; unlisten();
    if (busy || sheetStack.length || e.touches.length !== 1) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable], .sheet, .scrim, .composer')) return;
    if (!atTop()) return;
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
    document.addEventListener('touchmove', move, { passive: false });
  }, { passive: true });
  const end = async () => {
    const go = pulling && dy >= PULL;
    unlisten();
    y0 = null; pulling = false; dy = 0;
    if (!go) { hide(); return; }
    busy = true;
    const el = indicator();
    el.style.transition = ''; el.style.opacity = '1'; el.style.transform = 'translate(-50%, 42px)';
    el.classList.add('busy');
    try { await refreshScreen(); } finally { busy = false; hide(); }
  };
  document.addEventListener('touchend', end);
  document.addEventListener('touchcancel', () => { unlisten(); y0 = null; pulling = false; dy = 0; hide(); });
})();

function shell({ title, sub = '', right = '', fab = true, refresh = refreshPage }) {
  const unread = G.state?.unread || 0;
  const extRight = renderExtSlot('topbar-right', { title });
  app.innerHTML = `
    <header class="topbar">
      <div style="flex:1;min-width:0"><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
      ${right}${extRight.html}
      ${refresh ? refreshButton({ disabled: readyNav !== G.navCount, loading: refreshingNav === G.navCount }) : ''}
      <a class="icon-btn" href="#/inbox" aria-label="${t('알림')}">${ICON.bell}${unread ? `<span class="badge-dot">${unread > 9 ? '9+' : unread}</span>` : ''}</a>
    </header>
    <main class="view" id="view"></main>
    ${fab ? `<a class="fab" href="#/new">${ICON.plus}${t('새 세션')}</a>` : ''}`;
  if (refresh) bindRefreshButton($(PAGE_REFRESH), refresh);
  extRight.mount($('.topbar'));
  return $('#view');
}

// ---------------------------------------------------------------- shared row renderers
function attentionInfo(att) {
  if (!att?.kind) return null;
  if (att.kind === 'question') return { label: t('질문 대기'), glyph: 'helpCircle', cls: 'ask', fallback: t('AI가 답변을 기다리고 있어요') };
  if (att.kind === 'permission') {
    if (att.live) return { label: t('승인 대기'), glyph: 'lock', cls: 'ask', fallback: t('도구 실행 승인을 기다리고 있어요') };
    if (att.fullBlocked) return { label: t('실행 차단'), glyph: 'lock', cls: 'warn', fallback: t('전체 허용에서도 CLI 정책에 막힌 작업이 있어요') };
    return { label: t('권한 필요'), glyph: 'lock', cls: 'warn', fallback: t('권한이 없어 실행하지 못한 작업이 있어요') };
  }
  if (att.kind === 'limit') return { label: t('한도 도달'), glyph: 'hourglass', cls: 'warn', fallback: t('사용 한도에 도달했어요') };
  if (att.kind === 'error') return { label: t('확인 필요'), glyph: 'alert', cls: 'err', fallback: t('지난 실행에서 오류가 발생했어요') };
  return null;
}
function attentionFlag(att) {
  const info = attentionInfo(att);
  if (!info) return '';
  return `<span class="flag attn ${info.cls}">${glyph(info.glyph, 'inl')}${info.label}</span>`;
}
function sessionRow(s, { showProject = true, focusAttention = false } = {}) {
  const flags = [];
  const attInfo = attentionInfo(s.attention);
  if (attInfo) flags.push(attentionFlag(s.attention));
  if (s.running && !s.attention?.live) flags.push(`<span class="flag run">${t('응답 중')}</span>`);
  else if (!s.running && s.terminal && s.background) flags.push(`<span class="flag warn">${t('백그라운드에서 작업 중')}</span>`);
  else if (!s.running && s.terminal) flags.push(`<span class="flag warn">${s.terminal === 'busy' ? t('PC에서 작업 중') : t('PC에서 열림')}</span>`);
  if (s.automated) flags.push(`<span class="flag">${t('자동')}</span>`);
  else if (s.delegated) flags.push(`<span class="flag" title="${t('Baton 밖에서 다른 도구가 실행해 실제로 작업한 세션')}">${t('외부 실행')}</span>`);
  if (s.notify < 0) flags.push(`<span class="flag bell" title="${t('알림 꺼짐')}">🔕</span>`);
  const preview = focusAttention && attInfo
    ? (s.attention.detail || attInfo.fallback)
    : (s.lastReply || s.lastPrompt || s.firstPrompt || '');
  const rowCls = focusAttention && attInfo ? `srow srow-attn ${attInfo.cls}` : 'srow';
  const previewCls = focusAttention && attInfo ? `p attn-p ${attInfo.cls}` : 'p';
  return `<a class="${rowCls}" href="#/s/${s.tool}/${encodeURIComponent(s.id)}">
    <div class="tool-avatar ${esc(s.tool)}">${esc(toolOf(s.tool).short)}${s.live ? `<i class="live-dot ${s.running || s.terminal === 'busy' ? 'busy' : ''}"></i>` : ''}</div>
    <div class="body">
      <div class="t">${s.pinned ? '<span>📌</span>' : ''}<span class="tt">${esc(s.title)}</span>${s.unseen ? '<i class="unseen"></i>' : ''}</div>
      <div class="m"><span>${esc(toolOf(s.tool).name)}</span>${showProject && s.project ? `<span>· ${esc(projectName(s.project))}</span>` : ''}${wsFlag(s.workspace)}<span>· ${ago(focusAttention && s.attention?.at ? s.attention.at : s.updated)}</span>${flags.join('')}</div>
      ${preview ? `<div class="${previewCls}">${esc(preview)}</div>` : ''}
    </div><span class="srow-acts"><span class="srow-split" role="button" tabindex="0" title="${t('옆 창에 분할 열기')}" aria-label="${t('옆 창에 분할 열기')}">${WS_ICON.split}</span><span class="srow-more" role="button" tabindex="0" aria-label="${t('세션 메뉴')}">${ICON.more}</span></span></a>`;
}
/** A separate work area (#137): its own folder and branch. Shown wherever a session or server lives in one. */
/** A work area's chip always shows its real branch (the user's own words stay in the tooltip). */
function wsFlag(w) {
  if (!w) return '';
  const named = w.name && w.name !== w.branch ? `${w.name} · ` : '';
  // switched to another branch outside Baton: show the current branch clearly so narrow screens never truncate it away
  if (w.moved && !w.gone) {
    const tip = t('지금 {current} 브랜치예요 (원래 브랜치: {branch})', { current: w.current, branch: w.branch });
    return `<span class="flag ws moved" title="${esc(named + tip)}">${glyph('alert', 'inl')}<span>${esc(w.current)}</span></span>`;
  }
  const tip = w.gone ? t('정리된 작업 공간 · {branch}', { branch: w.branch }) : `${w.branch} · ${w.path || ''}`;
  return `<span class="flag ws${w.gone ? ' gone' : ''}" title="${esc(named + tip)}">${glyph('branch', 'inl')}<span>${esc(w.branch)}</span></span>`;
}
/** Same rule as the server's slugify(): the branch name a work-area name turns into ('' = Baton picks one). */
function wsSlug(name) {
  const s = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').split('-').filter(Boolean).slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '');
  if (s.length < 2) return '';
  return /^(assets-src|assets|concept|scratchpad|node_modules|dist|build)$/.test(s) ? `${s}-work` : s;
}
const WS_BRANCH_PREFIXES = ['feat', 'fix', 'refactor', 'chore', 'docs', 'test', 'perf', 'style', 'ci', 'build', 'revert'];
function isValidWsPrefix(p) { return p === '' || p === 'auto' || WS_BRANCH_PREFIXES.includes(p); }
function wsPrefixOptionsHtml(selected = 'auto') {
  return [
    `<option value="auto"${selected === 'auto' ? ' selected' : ''}>${t('자동')}</option>`,
    ...WS_BRANCH_PREFIXES.map((p) => `<option value="${p}"${selected === p ? ' selected' : ''}>${p}/</option>`),
    `<option value=""${selected === '' ? ' selected' : ''}>${t('접두사 없음')}</option>`,
  ].join('');
}
function wsAutoHint(pv) {
  if (!pv?.autoNamed) return '';
  if (pv.prefixMode === 'auto') {
    return pv.slugAuto
      ? t('임시 브랜치로 시작하고, AI가 작업 내용에 맞게 접두사와 영문 브랜치 이름으로 정리해줘요')
      : t('AI가 작업 내용에 맞게 접두사(예: feat/, fix/)를 붙여 브랜치 이름을 정리해줘요');
  }
  if (pv.prefixMode === 'fixed' && pv.prefix) {
    return t('임시 브랜치로 시작하고, AI가 {prefix}/ 접두사를 유지해 영문 브랜치 이름으로 정리해줘요', { prefix: pv.prefix });
  }
  return t('임시 브랜치로 시작하고, AI가 접두사 없는 영문 브랜치 이름으로 정리해줘요');
}
/** Same rule as server resolveNaming(): explicit "fix/login-bug", auto/fixed/none selector prefix, an all-Latin first prompt
 *  when prefix is fixed/none, and non-Latin or blank names -> a temporary branch the AI renames. */
function wsPreview(name, prefix = 'auto', prompt = '') {
  const raw = String(name || '').trim();
  const letters = (text) => String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/\p{L}/gu) || [];
  const foreign = (text) => letters(text).some((c) => !/[A-Za-z]/.test(c));
  const autoPre = prefix === undefined || prefix === null || String(prefix).trim().toLowerCase() === 'auto';
  const cleanPre = (p) => {
    const v = String(p ?? '').trim().toLowerCase();
    if (!v || v === 'none' || v === 'auto') return '';
    return v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
  };
  const d = new Date();
  const auto = `task-${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let rest = raw;
  let explicit = '';
  const slash = raw.indexOf('/');
  if (slash > 0 && !foreign(raw.slice(0, slash))) {
    explicit = cleanPre(raw.slice(0, slash));
    if (explicit) rest = raw.slice(slash + 1).trim();
  }
  const useAutoPrefix = !explicit && autoPre;
  const p = explicit || (useAutoPrefix ? '' : cleanPre(prefix));
  const prefixMode = explicit ? 'fixed' : (useAutoPrefix ? 'auto' : (p ? 'fixed' : 'none'));
  const safe = (s) => (!p && WS_BRANCH_PREFIXES.includes(s) ? `${s}-work` : s);
  const out = (slug, autoNamed, slugAuto) => ({
    branch: p ? `${p}/${slug}` : slug,
    prefix: p,
    prefixMode,
    explicitPrefix: Boolean(explicit),
    autoNamed,
    slugAuto,
  });
  if (foreign(rest)) return out(auto, true, true);
  const slug = wsSlug(rest);
  if (slug) return out(safe(slug), useAutoPrefix, false);
  if (!useAutoPrefix) {
    const pr = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!raw && pr) {
      const ls = letters(pr);
      if (ls.length > 0 && ls.every((c) => /[A-Za-z]/.test(c))) {
        const fromPrompt = wsSlug(pr.split(/\s+/).slice(0, 5).join(' '));
        if (fromPrompt.length >= 3) return out(safe(fromPrompt), false, false);
      }
    }
  }
  return out(auto, true, true);
}
/** Session rows have a ⋯ button (and a desktop split-open icon): act directly from the list. */
function onRowMore(e) {
  const sp = e.target.closest?.('.srow-split');
  if (sp) {
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault(); e.stopPropagation();
    const a = sp.closest('a.srow');
    const m = a?.getAttribute('href')?.match(/^#\/s\/([a-z]+)\/(.+)$/);
    if (m) WS?.openSplitFromAnywhere({ kind: 'chat', tool: m[1], id: decodeURIComponent(m[2]) });
    return;
  }
  if (e.type === 'click' && (e.metaKey || e.ctrlKey) && WS?.canSplit?.()) {
    const a = e.target.closest?.('a.srow');
    const m = a?.getAttribute('href')?.match(/^#\/s\/([a-z]+)\/(.+)$/);
    if (m) {
      e.preventDefault(); e.stopPropagation();
      WS.openSplitFromAnywhere({ kind: 'chat', tool: m[1], id: decodeURIComponent(m[2]) });
      return;
    }
  }
  const b = e.target.closest?.('.srow-more'); if (!b) return;
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault(); e.stopPropagation();
  const a = b.closest('a.srow'); if (a) sessionMenuFromHref(a.getAttribute('href'));
}
document.addEventListener('click', onRowMore, true);
document.addEventListener('wheel', (e) => {
  const h = e.target.closest?.('.hscroll');
  if (!h || e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
  if (h.scrollWidth <= h.clientWidth + 1 || getComputedStyle(h).overflowX === 'visible') return;
  const max = h.scrollWidth - h.clientWidth;
  // At either end, let the page scroll on as usual.
  if ((e.deltaY < 0 && h.scrollLeft <= 0) || (e.deltaY > 0 && h.scrollLeft >= max - 1)) return;
  e.preventDefault();
  h.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
}, { passive: false });
document.addEventListener('keydown', onRowMore, true);
/** Checkbox row for bulk selection (Sessions tab, project page). Running sessions can't be selected. */
function selRow(s, { showProject = true } = {}) {
  return `<label class="srow ckrow"><input type="checkbox" data-k="${esc(s.key)}" ${s.live ? 'disabled' : ''}>
    <div class="body"><div class="t"><span class="tt">${esc(s.title)}</span></div><div class="m"><span class="tool-badge ${esc(s.tool)}">${esc(toolOf(s.tool).name)}</span>${showProject ? `<span>${esc(projectName(s.project || s.cwd))}</span>` : ''}<span>· ${ago(s.updated)}</span>${s.live ? `<span class="flag warn">${t('실행 중')}</span>` : ''}</div></div></label>`;
}
/** Bulk "move to trash" for the selected session keys; true when it went ahead. */
async function trashMany(keys) {
  if (!keys.length) return false;
  const ok = await pick(t('{n}개 세션을 휴지통으로 옮길까요?', { n: keys.length }), [{ value: true, label: t('옮기기'), desc: t('30일 안에는 휴지통에서 되살릴 수 있어요'), danger: true }, { value: false, label: t('취소') }]);
  if (!ok) return false;
  const r = await api('/api/sessions/trash', { body: { keys } });
  toast(t('{n}개를 휴지통으로 옮겼어요', { n: r.moved }));
  return true;
}
async function hideMany(keys, hidden = true) {
  if (!keys.length) return false;
  await api('/api/sessions/hide', { body: { keys, hidden } });
  toast(hidden ? t('{n}개를 숨겼어요 (세션 탭 「숨긴 세션」에서 볼 수 있어요)', { n: keys.length }) : t('{n}개를 다시 보이게 했어요', { n: keys.length }));
  return true;
}
function toolDots(tools) { return `<span class="tooldots">${Object.keys(tools || {}).map((k) => `<i class="${k}"></i>`).join('')}</span>`; }
function projectRow(p) {
  const line = p.lastSession?.title || '';
  return `<a class="card prow${p.missing ? ' is-missing' : ''}" href="#/p/${encodeURIComponent(p.id)}">
    <div class="top"><span class="name">${p.pinned ? '📌 ' : ''}${esc(p.name)}</span>${p.missing ? `<span class="status-chip missing">${t('폴더 없음')}</span>` : ''}${p.archived ? `<span class="status-chip archived">${t('보관')}</span>` : ''}${p.live ? '<i class="live-dot"></i>' : ''}<span class="idle ${idleClass(p.idleDays)}">${idleText(p.idleDays)}</span></div>
    ${line ? `<div class="line">${esc(line)}</div>` : ''}
    <div class="meta">${toolDots(p.tools)}<span>${t('세션 {n}', { n: p.sessions })}${p.autoSessions ? ` · ${t('자동 {n}', { n: p.autoSessions })}` : ''}</span><span class="path">${esc(p.path)}</span></div>
  </a>`;
}

// ---------------------------------------------------------------- HOME
async function viewHome(_, params) {
  const hour = new Date().getHours();
  const greet = hour < 6 ? t('늦은 밤이에요 🌙') : hour < 12 ? t('좋은 아침이에요 ☀️') : hour < 18 ? t('오후도 힘내요 🏃') : t('오늘 하루 수고했어요 🌆');
  const v = shell({ title: 'Baton', sub: greet });
  $('.topbar h1').classList.add('home-brand');
  $('.topbar h1').insertAdjacentHTML('afterbegin', '<span class="baton-mark" aria-hidden="true"></span>');
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:70px"></div></div><div class="section"><div class="skeleton" style="height:200px"></div></div>';
  const d = await api('/api/home');
  if (!v.isConnected) return;
  G.homeAttnPolled = null;
  drawHome(v, d);
  if (params?.get('update')) updateSheet();
}

const isHomeRoute = () => /^#?\/?$/.test((location.hash || '#/').split('?')[0]);
const ATTN_LIMIT = 5;
function attentionSection(attn, expanded) {
  if (!attn.length) return '';
  const head = attn.slice(0, ATTN_LIMIT).map((s) => sessionRow(s, { focusAttention: true })).join('');
  const rest = attn.length - ATTN_LIMIT;
  const extra = rest > 0
    ? `<div class="attn-extra"${expanded ? '' : ' hidden'}>${attn.slice(ATTN_LIMIT).map((s) => sessionRow(s, { focusAttention: true })).join('')}</div>
      <button type="button" class="attn-more-btn" data-attn-more>${expanded ? t('접기') : t('{n}개 더 보기', { n: rest })}</button>`
    : '';
  return `<div class="section" data-section="attention"><div class="section-h"><h2>${glyph('helpCircle', 'inl')}${t('답변 필요')}</h2><span class="count attn-count">${attn.length}</span></div>
    <div class="card list attn-card">${head}${extra}</div></div>`;
}
/** Draws Home from /api/home. `keepUsage` reuses the already-loaded usage card on a quiet refresh. */
function drawHome(v, d, { keepUsage = null, expanded = false } = {}) {
  const attn = d.attention || [];
  G.homeAttnSig = d.attentionSig ?? null;
  updateAttentionBadge(attn.length);
  const parts = [];
  const extBanner = renderExtSlot('home-banner', { data: d });
  if (extBanner.html) parts.push(extBanner.html);
  // Waiting conversations go first: on a phone they're visible the moment Home opens.
  parts.push(attentionSection(attn, expanded));
  parts.push(`<div class="stats">
    <div class="card stat"><div class="v">${d.stats.week}</div><div class="l">${t('이번 주 세션')}</div></div>
    <div class="card stat"><div class="v">${d.stats.weekProjects}</div><div class="l">${t('이번 주 프로젝트')}</div></div>
    <div class="card stat"><div class="v">${d.stats.projects}</div><div class="l">${t('전체 프로젝트')}</div></div>
  </div>`);
  parts.push('<div class="section" id="home-usage"><div class="skeleton" style="height:84px"></div></div>');
  if (d.live.length) {
    parts.push(`<div class="section"><div class="section-h"><h2>${t('지금 진행 중')}</h2><span class="count">${d.live.length}</span></div>
      <div class="card list">${d.live.map((s) => sessionRow(s)).join('')}</div></div>`);
  }
  if (d.pinned.length) {
    parts.push(`<div class="section"><div class="section-h"><h2>${t('📌 고정')}</h2></div><div class="card list">${d.pinned.map((s) => sessionRow(s)).join('')}</div></div>`);
  }
  parts.push(`<div class="section"><div class="section-h"><h2>${t('이어서 하기')}</h2><a class="more" href="#/sessions">${t('전체 보기')}</a></div>
    ${d.recent.length ? `<div class="card list">${d.recent.slice(0, 6).map((s) => sessionRow(s)).join('')}</div>` : `<div class="card empty"><b>${t('아직 세션이 없어요')}</b>${t('오른쪽 아래 「새 세션」으로 시작해보세요')}</div>`}</div>`);
  const u = d.unattended;
  if (u?.total) {
    parts.push(`<div class="section"><div class="section-h"><h2>${t('자동·외부 실행')}</h2><span class="count">${u.total}</span><a class="more" href="#/sessions?auto=1">${t('모두')}</a></div>
      <div class="small muted" style="margin:-4px 2px 8px">${t('직접 시작하지 않은 세션이에요')}${u.today ? ` · ${t('오늘 {n}개', { n: u.today })}` : ''}</div>
      <div class="card list">${u.items.map((s) => sessionRow(s)).join('')}</div></div>`);
  }
  if (d.activeProjects.length) {
    parts.push(`<div class="section"><div class="section-h"><h2>${t('최근 프로젝트')}</h2><a class="more" href="#/projects">${t('전체')}</a></div>
      <div class="list">${d.activeProjects.slice(0, 4).map(projectRow).join('')}</div></div>`);
  }
  v.innerHTML = parts.join('');
  extBanner.mount(v);
  const attnMore = $('[data-attn-more]', v);
  if (attnMore) {
    attnMore.onclick = () => {
      const box = $('.attn-extra', v);
      if (!box) return;
      box.hidden = !box.hidden;
      attnMore.textContent = box.hidden ? t('{n}개 더 보기', { n: attn.length - ATTN_LIMIT }) : t('접기');
    };
  }
  if (keepUsage) $('#home-usage', v)?.replaceWith(keepUsage);
  else homeUsageCard();
}
/** Home is open and the "Needs you" items changed (answered in another tab, a new question…): redraw in place. */
async function refreshHomeAttention(sig) {
  if (sig == null || G.homeAttnSig == null || sig === G.homeAttnSig || sig === G.homeAttnPolled || G.homeRefreshing) return;
  if (!isHomeRoute() || document.body.classList.contains('chat-mode')) return;
  const v = $('#view');
  if (!v) return;
  G.homeAttnPolled = sig; // ask once per change even if the two snapshots briefly disagree
  G.homeRefreshing = true;
  try {
    const d = await api('/api/home');
    if (!isHomeRoute() || $('#view') !== v) { G.homeAttnPolled = null; return; }
    drawHome(v, d, { keepUsage: $('#home-usage', v), expanded: $('.attn-extra', v)?.hidden === false });
    if (G.homeAttnSig === sig) G.homeAttnPolled = null;
  } catch { G.homeAttnPolled = null; /* offline: the next poll retries */ } finally { G.homeRefreshing = false; }
}

/** "What's new" + update in place (git installs) or download link (zip installs). */
async function updateSheet({ check = false } = {}) {
  let d;
  try { d = await api(check ? '/api/update/check' : '/api/update', check ? { method: 'POST' } : undefined); }
  catch (e) { toast(e.message, true); return; }
  if (G.state) G.state.update = { current: d.current, latest: d.latest, newer: d.newer };
  if (!d.newer) {
    toast(d.error ? t('새 버전을 확인하지 못했어요 ({e})', { e: d.error }) : t('최신 버전이에요 (v{v})', { v: d.current }), Boolean(d.error));
    return;
  }
  const i = d.install || {};
  const manual = i.manual || 'git pull --ff-only && npm ci --omit=dev';
  // restartOnly: the new version is already downloaded, only the running Baton is old.
  const mode = i.restartOnly ? 'restart' : i.canAuto ? 'update' : i.kind === 'git' ? 'manual' : 'zip';
  const how = mode === 'restart' ? `<p class="small muted">${t('새 버전(v{v})은 이미 받아져 있어요. 다시 켜기만 하면 적용돼요.', { v: esc(i.onDisk || d.latest) })}</p>`
    : mode === 'update' ? `<p class="small muted">${t('버튼을 누르면 새 버전을 받고 필요한 패키지를 설치한 뒤 Baton을 다시 켜요. 대화 기록과 설정은 그대로예요.')}</p>`
    : mode === 'manual' ? `<p class="small warn-text">${i.dirty ? t('Baton 폴더에 고친 파일이 있어서 자동으로 업데이트하지 않아요.') : t('지금 {b} 브랜치라 자동으로 업데이트하지 않아요.', { b: esc(i.branch || '?') })}</p><p class="small muted">${t('터미널에서 직접 실행하세요:')}</p><code class="copy" data-copy="${esc(manual)}">${esc(manual)}</code><p class="small muted">${t('실행한 뒤 아래 「다시 켜기」를 누르면 새 버전으로 켜져요.')}</p>`
      : `<p class="small muted">${t('zip으로 설치했어요. 새 zip을 받아 압축을 풀고, 기존 data 폴더를 옮긴 뒤 설치 스크립트를 다시 실행하세요.')}</p>`;
  await sheet({
    title: `🎉 Baton v${esc(d.latest)}`,
    body: `<div class="update-sheet"><p class="small muted">${t('지금 쓰는 버전: v{c}', { c: esc(d.current) })}${d.publishedAt ? ` · ${t('{when} 출시', { when: ago(d.publishedAt) })}` : ''}</p>
      <div class="card md-card msg-ai update-notes">${d.notes ? md(d.notes) : `<p>${t('바뀐 점은 릴리스 페이지에서 볼 수 있어요')}</p>`}</div>${how}<div class="jobbox" hidden></div></div>`,
    footer: `<a class="btn ghost" href="${esc(d.url)}" target="_blank" rel="noopener">${t('릴리스 페이지')} ↗</a>${mode === 'update' ? `<button class="btn primary" data-up>${t('지금 업데이트')}</button>`
      : mode === 'restart' || mode === 'manual' ? `<button class="btn primary" data-restart>${t('다시 켜기')}</button>`
      : d.zip ? `<a class="btn primary" href="${esc(d.zip)}" target="_blank" rel="noopener">${t('zip 받기')}</a>` : ''}`,
    onMount: (el) => {
      $$('code.copy', el).forEach((c) => (c.onclick = () => { navigator.clipboard?.writeText(c.dataset.copy); toast(t('복사했어요')); }));
      const r = $('[data-restart]', el);
      // manual: only wait for the new version if the terminal command already brought it in
      if (r) r.onclick = () => restartBaton(r, { version: mode === 'restart' ? i.onDisk : undefined });
      const b = $('[data-up]', el);
      if (!b) return;
      b.onclick = async () => {
        b.disabled = true;
        try {
          const { job } = await api('/api/setup/jobs', { body: { action: 'update' } });
          runJobBox($('.jobbox', el), job, async (ev) => {
            if (!ev.ok) { b.disabled = false; toast(t('업데이트하지 못했어요. 로그를 확인해주세요'), true); return; }
            await restartBaton(b, { version: d.latest });
          });
        } catch (e) { toast(e.message, true); b.disabled = false; }
      };
    },
  });
}

/** Restart the Baton server, wait until the new process answers (and runs `version`, if given), then reload. */
async function restartBaton(btn, { version } = {}) {
  const before = G.state?.boot;
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = t('다시 켜는 중…'); }
  await api('/api/update/restart', { method: 'POST' }).catch(() => {});
  for (let k = 0; k < 60; k++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const st = await api('/api/state');
      if (st.boot !== before && (!version || st.version === version)) { location.reload(); return; }
    } catch { /* restarting */ }
  }
  toast(t('다시 켜지지 않았어요. PC에서 Baton을 직접 실행해주세요'), true);
  if (btn) { btn.disabled = false; btn.textContent = label; }
}

const COMPAT_OS = { linux: 'Linux', windows: 'Windows', macos: 'macOS' };
/** A CLI's installed version vs the version THIS Baton release verified on this OS (server/compat.js)
 *  -> { installed, verifiedLabel, verified, others, note, pill, cls }: two lines the user can compare at a glance. */
function compatView(x) {
  const installed = !x.installed ? t('설치 안 됨') : x.version ? `v${esc(x.version)}` : t('버전을 읽지 못했어요');
  const c = x.compat;
  const os = COMPAT_OS[c?.here] || c?.here || '';
  const base = { installed, verifiedLabel: t('검증된 버전 ({os})', { os }), others: '' };
  if (!c) return { ...base, verified: t('Baton을 다시 켜면 보여요'), note: '', pill: '', cls: '' }; // server older than this page
  if (c.level === 'unverified') return { ...base, verified: t('없음 (공식 지원 안 함)'), note: t('연동 코드는 있지만 검증하지 않았어요'), pill: t('검증 안 됨'), cls: '' };
  if (!c.verified) return { ...base, verified: t('베타'), note: t('문서를 보고 만들었고 실제 설치로는 아직 검증하지 않았어요'), pill: t('베타'), cls: '' };
  // other OSes only when one of them has something this OS doesn't
  const elsewhere = Object.entries(c.platforms || {}).filter(([k, v]) => k !== c.here && v);
  base.others = elsewhere.length ? `${t('다른 OS')}: ${elsewhere.map(([k, v]) => `${COMPAT_OS[k] || k} v${esc(v)}`).join(' · ')}` : '';
  if (!c.hereVerified) {
    return { ...base, verified: t('아직 없음'), note: t('{os}에서는 아직 확인하지 않았어요. 다른 OS에서는 검증됐어요.', { os }), pill: t('이 OS 확인 전'), cls: '' };
  }
  const verified = `v${esc(c.hereVerified)}`;
  if (!x.installed) return { ...base, verified, note: '', pill: t('설치 안 됨'), cls: '' };
  if (c.state === 'verified') return { ...base, verified, note: '', pill: t('검증됨'), cls: 'ok' };
  if (c.state === 'newer') return { ...base, verified, note: t('검증된 버전보다 새 버전이라 아직 확인 전이에요. 대부분 그대로 동작하지만, 문제가 생기면 이 버전을 같이 알려주세요.'), pill: t('확인 전 새 버전'), cls: '' };
  if (c.state === 'older') return { ...base, verified, note: t('검증된 버전보다 오래됐어요. 동작이 이상하면 CLI를 업데이트해보세요.'), pill: t('검증된 버전보다 오래됨'), cls: 'warn' };
  return { ...base, verified, note: t('설치된 버전을 읽지 못했어요'), pill: t('버전 확인 불가'), cls: 'warn' };
}
const compatLines = (cv) => `${t('설치된 버전')}: <strong class="cv">${cv.installed}</strong><br>${cv.verifiedLabel}: <strong class="cv">${cv.verified}</strong>${cv.note ? `<br>${cv.note}` : ''}${cv.others ? `<br><small>${cv.others}</small>` : ''}`;
/** What the user can do about a version mismatch (server/compat.js compatInfo action) -> { note, button } */
function compatAction(x) {
  const c = x.compat || {};
  if (c.action === 'cli-update') return { note: t('검증된 버전으로 올릴 수 있어요'), button: `<button class="btn sm primary" data-job="cli-update" data-tool="${x.id}">${x.id === 'agy' ? t('최신 버전으로 업데이트') : t('v{v}로 업데이트', { v: esc(c.target) })}</button>` };
  if (c.action === 'baton-update') return { note: t('이 버전은 Baton v{v}에서 검증됐어요. Baton을 업데이트하면 지원돼요.', { v: esc(c.target) }), button: `<button class="btn sm primary" data-batonupdate>${t('Baton 업데이트')}</button>` };
  return { note: '', button: '' };
}

/** Settings → which CLI versions Baton supports, and how the installed ones compare. */
function compatCard(box) {
  box.innerHTML = `<div class="setting"><div class="l"><span>${t('불러오는 중…')}</span></div></div>`;
  api('/api/setup').then((st) => {
    if (!box.isConnected) return;
    box.innerHTML = st.tools.map((x) => {
      const cv = compatView(x), act = compatAction(x);
      if (act.note) cv.note = act.note;
      return `<div class="setting"><div class="l"><b>${esc(x.name)}</b><span>${compatLines(cv)}</span>${act.button ? `<div class="pact" style="margin-top:8px">${act.button}</div>` : ''}</div>${cv.pill ? `<span class="pill ${cv.cls}">${cv.pill}</span>` : ''}</div>${act.button ? `<div class="jobbox" hidden data-compatjob="${x.id}" style="margin:0 14px 10px"></div>` : ''}`;
    }).join('') + `<p class="small muted" style="padding:10px 14px 4px">${t('Baton은 각 CLI의 실행 옵션·출력 형식·세션 파일에 맞춰 동작해요. CLI가 업데이트되면서 이게 바뀌면 일부 기능이 멈출 수 있어요.')} <a href="https://github.com/SongKye/baton/blob/main/docs/compatibility.md" target="_blank" rel="noopener">${t('자세히')} ↗</a></p>`;
    $$('[data-batonupdate]', box).forEach((b) => (b.onclick = () => updateSheet()));
    $$('[data-job="cli-update"]', box).forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try {
        const { job } = await api('/api/setup/jobs', { body: { action: 'cli-update', tool: b.dataset.tool } });
        runJobBox($(`[data-compatjob="${b.dataset.tool}"]`, box), job, (ev) => { if (ev.ok) { toast(t('{x} 완료', { x: job.label })); setTimeout(() => compatCard(box), 1500); } else b.disabled = false; });
      } catch (e) { toast(e.message, true); b.disabled = false; }
    }));
  }).catch((e) => { if (box.isConnected) box.innerHTML = `<div class="setting"><div class="l"><span class="warn-text">${esc(e.message)}</span></div></div>`; });
}

/** Settings → Baton card: current version, latest release, an 업데이트 button that is only enabled when
 *  there is something to update to (opens the sheet: update → restart → reload), and a restart button. */
let versionCheckedAt = 0;
function versionCard(box) {
  const draw = (checking = false) => {
    const up = G.state?.update || {};
    const status = checking ? t('새 버전을 확인하는 중…')
      : up.newer ? t('최신 버전: v{v}', { v: esc(up.latest) })
      : up.latest ? t('최신 버전이에요') : t('새 버전을 확인하지 못했어요');
    box.innerHTML = `<div class="setting ${up.newer ? 'update-row' : ''}"><div class="l"><b>Baton v${esc(G.state?.version || '')}</b><span>${up.newer ? '🎉 ' : ''}${status}</span></div>
        <button class="btn sm ${up.newer ? 'primary' : ''}" data-v="update" ${up.newer && !checking ? '' : 'disabled'}>${t('업데이트')}</button></div>
      <div class="setting"><div class="l"><b>${t('Baton 다시 켜기')}</b><span>${t('Baton 서버를 껐다 켜요. 터미널에서 직접 업데이트했거나 뭔가 이상할 때 눌러보세요.')}</span></div><button class="btn sm" data-v="restart">${t('다시 켜기')}</button></div>`;
    $('[data-v="update"]', box).onclick = () => updateSheet();
    $('[data-v="restart"]', box).onclick = (e) => {
      const n = G.state?.runs?.length || 0;
      if (n && !confirm(t('지금 실행 중인 작업이 {n}개 있어요. 다시 켜면 멈출 수 있어요. 계속할까요?', { n }))) return;
      restartBaton(e.currentTarget);
    };
  };
  draw();
  // Ask GitHub when Settings opens (at most every 5 minutes), so the button reflects the real latest release.
  if (Date.now() - versionCheckedAt < 5 * 60_000) return;
  versionCheckedAt = Date.now();
  draw(true);
  api('/api/update/check', { method: 'POST' })
    .then((d) => { if (G.state) G.state.update = { current: d.current, latest: d.latest, newer: d.newer }; })
    .catch(() => {})
    .finally(() => { if (box.isConnected) draw(); });
}

// ---------------------------------------------------------------- PROJECTS
async function viewProjects(_, params) {
  const v = shell({ title: t('프로젝트'), refresh: load });
  v.innerHTML = '<div class="skeleton" style="height:300px;margin-top:10px"></div>';
  let query = '';
  let active = [], missing = [], archived = [];
  let showArchived = params.get('f') === 'archived';
  let missingOpen;
  async function load() {
    const d = await api('/api/projects');
    if (!v.isConnected) return;
    active = d.items.filter((p) => !p.archived && !p.missing);
    missing = d.items.filter((p) => !p.archived && p.missing);
    archived = d.items.filter((p) => p.archived);
    missingOpen ??= active.length === 0 && missing.length > 0;
    draw();
  }
  const draw = () => {
    if (showArchived && !archived.length) showArchived = false;
    const filterHtml = archived.length ? `<div class="chips" style="margin-bottom:12px">
      <button class="chip ${!showArchived ? 'on' : ''}" data-f="active">${t('프로젝트')} <span class="n">${active.length}</span></button>
      <button class="chip ${showArchived ? 'on' : ''}" data-f="archived">${t('보관')} <span class="n">${archived.length}</span></button>
    </div>` : '';
    const matches = (p) => {
      const needle = query.trim().toLowerCase();
      return !needle || `${p.name} ${p.id} ${p.path || ''}`.toLowerCase().includes(needle);
    };
    const renderBody = () => {
      const listEl = $('[data-project-list]', v);
      const missEl = $('[data-missing-projects]', v);
      if (showArchived) {
        listEl.innerHTML = archived.filter(matches).map(projectRow).join('') || `<div class="empty"><b>${t('비어 있어요')}</b></div>`;
        missEl.innerHTML = '';
        return;
      }
      const needle = query.trim();
      const hitActive = active.filter(matches);
      const hitMissing = missing.filter(matches);
      if (!hitActive.length && !hitMissing.length) {
        listEl.innerHTML = (!needle && !archived.length)
          ? `<div class="empty"><b>${t('아직 프로젝트가 없어요')}</b>${t('폴더를 골라 대화를 시작하면 여기 자동으로 정리돼요')}<div class="pact center" style="margin-top:12px"><a class="btn primary sm" href="#/new">${t('첫 대화 시작하기')}</a></div></div>`
          : `<div class="empty"><b>${t('비어 있어요')}</b></div>`;
        missEl.innerHTML = '';
        return;
      }
      listEl.innerHTML = hitActive.map(projectRow).join('');
      if (!hitMissing.length) {
        missEl.innerHTML = '';
        return;
      }
      const open = Boolean(needle) || missingOpen;
      missEl.innerHTML = `<details class="missing-projects"${open ? ' open' : ''}>
        <summary class="missing-projects-h">
          <span class="missing-projects-t">${t('사라진 폴더')} <span class="n">${hitMissing.length}</span></span>
          <span class="missing-projects-sub">${t('이전 세션 기록만 남아 있어요')}</span>
          <span class="missing-projects-chev" aria-hidden="true">›</span>
        </summary>
        <div class="list missing-projects-list">${hitMissing.map(projectRow).join('')}</div>
      </details>`;
      const det = $('details.missing-projects', missEl);
      if (det) det.ontoggle = () => { if (!query.trim()) missingOpen = det.open; };
    };
    v.innerHTML = `${filterHtml}
      <input class="project-search" type="search" placeholder="${t('프로젝트 이름·경로 검색')}" aria-label="${t('프로젝트 이름·경로 검색')}" value="${esc(query)}">
      <div class="list" data-project-list></div>
      <div data-missing-projects></div>`;
    renderBody();
    $('.project-search', v).oninput = (e) => { query = e.target.value; renderBody(); };
    $$('[data-f]', v).forEach((b) => (b.onclick = () => { showArchived = b.dataset.f === 'archived'; draw(); }));
  };
  await load();
}

// ---------------------------------------------------------------- GIT PANEL & DIFF VIEWER
const diffWrapPref = () => Boolean(store.get('diffWrap', false));
const diffWrapBtn = (on) => `<button type="button" class="btn sm ghost gwrap-btn${on ? ' on' : ''}" data-gwrap aria-pressed="${on ? 'true' : 'false'}" title="${t('긴 줄 자동 줄바꿈')}">${glyph('wrapText')}${t('줄바꿈')}</button>`;
function bindDiffWrap(sh) {
  const btn = $('[data-gwrap]', sh);
  if (!btn) return () => diffWrapPref();
  let wrap = diffWrapPref();
  btn.onclick = () => {
    wrap = !wrap;
    store.set('diffWrap', wrap);
    btn.classList.toggle('on', wrap);
    btn.setAttribute('aria-pressed', wrap ? 'true' : 'false');
    $('.diffview', sh)?.classList.toggle('wrap', wrap);
  };
  return () => wrap;
}

function diffFileChips(files, activeFile) {
  if (!files?.length) return '';
  return `<div class="gcommit-files">
    <button type="button" class="chip${!activeFile ? ' on' : ''}" data-gc-file="">${t('전체')} <span class="n">${files.length}</span></button>
    ${files.map((f) => {
      const { base } = splitFilePath(f.path);
      const stat = f.binary ? 'bin' : `${f.additions ? `+${f.additions}` : ''}${f.deletions ? ` -${f.deletions}` : ''}`.trim();
      return `<button type="button" class="chip${activeFile === f.path ? ' on' : ''}" data-gc-file="${esc(f.path)}" title="${esc(f.path)}">${esc(base)}${stat ? ` <span class="n">${esc(stat)}</span>` : ''}</button>`;
    }).join('')}
  </div>`;
}

function diffStatHtml(meta) {
  if (!meta || meta.binary || (!meta.additions && !meta.deletions)) return '';
  return `<span class="gnum">${meta.additions ? `<span class="gadd">+${meta.additions}</span>` : ''}${meta.deletions ? `<span class="gdel">-${meta.deletions}</span>` : ''}</span>`;
}

function renderUnifiedDiff(diffText, { binary = false, truncated = false, wrap = false } = {}) {
  if (binary) return `<div class="empty">${t('바이너리 파일은 diff를 표시할 수 없어요')}</div>`;
  if (!diffText || !diffText.trim()) return `<div class="empty">${t('표시할 변경 내용이 없어요')}</div>`;
  const lines = diffText.replace(/\n$/, '').split('\n');
  const html = [];
  let oldLn = 0, newLn = 0, inHunk = false, seenGitHeader = false;
  const row = (cls, o, n, text) => `<div class="dl ${cls}"><span class="dln" aria-hidden="true"><i class="dln-o">${o}</i><i class="dln-n">${n}</i></span><span class="dlc">${esc(text)}</span></div>`;
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      inHunk = false; seenGitHeader = true;
      html.push(`<div class="dl file"><span>${esc(m ? m[2] : line)}</span></div>`);
    } else if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) { oldLn = Number(m[1]); newLn = Number(m[2]); inHunk = true; }
      html.push(row('hunk', '', '', line));
    } else if (line.startsWith('index ')) {
      continue;
    } else if (seenGitHeader && ((line.startsWith('--- a/') && !line.endsWith('/dev/null')) || (line.startsWith('+++ b/') && !line.endsWith('/dev/null')))) {
      continue;
    } else if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('new file mode') || line.startsWith('deleted file mode') || line.startsWith('rename ') || line.startsWith('similarity ') || /^Binary files .* differ$/.test(line)) {
      inHunk = false;
      html.push(row('meta', '', '', line));
    } else if (line.startsWith('+')) {
      html.push(row('add', '', inHunk ? newLn++ : '', line));
    } else if (line.startsWith('-')) {
      html.push(row('del', inHunk ? oldLn++ : '', '', line));
    } else if (line.startsWith('\\ ')) {
      html.push(row('meta', '', '', line));
    } else {
      const o = inHunk ? oldLn++ : '';
      const n = inHunk ? newLn++ : '';
      html.push(row('ctx', o, n, line || ' '));
    }
  }
  return `${truncated ? `<div class="banner small gdiff-trunc">${t('내용이 길어 앞부분만 표시해요')}</div>` : ''}<div class="diffview${wrap ? ' wrap' : ''}"><code>${html.join('')}</code></div>`;
}

function splitFilePath(filePath) {
  const trail = filePath.endsWith('/') ? '/' : '';
  const trimmed = trail ? filePath.slice(0, -1) : filePath;
  const idx = trimmed.lastIndexOf('/');
  if (idx < 0) return { dir: '', base: filePath };
  return { dir: trimmed.slice(0, idx + 1), base: trimmed.slice(idx + 1) + trail };
}

function openGitDiffSheet(ctx, initialFile = null) {
  const title = initialFile ? splitFilePath(initialFile).base : t('전체 변경 내용');
  const allFiles = ctx.git?.files || [];
  const showChips = !initialFile && allFiles.length > 1;
  sheet({
    title,
    className: 'sheet-diff',
    closable: true,
    body: `<div class="gdiff-bar"><div class="small muted gdiff-path" data-gdiff-meta></div><div class="gdiff-acts">${diffWrapBtn(diffWrapPref())}${gitAskBtn()}</div></div><div class="gdiff-body" data-gdiff-body><div class="skeleton" style="height:220px"></div></div>`,
    onMount: async (sh, close) => {
      const box = $('[data-gdiff-body]', sh);
      const metaEl = $('[data-gdiff-meta]', sh);
      const askBtn = $('[data-gask]', sh);
      const getWrap = bindDiffWrap(sh);
      let activeFile = initialFile;
      const updateMeta = (file) => {
        if (file) {
          const m = allFiles.find((f) => f.path === file);
          metaEl.innerHTML = `<span class="gdiff-path-txt">${esc(file)}</span>${diffStatHtml(m)}`;
        } else {
          metaEl.textContent = allFiles.length ? t('바뀐 파일 {n}개', { n: allFiles.length }) : '';
        }
      };
      const loadDiff = async (file) => {
        activeFile = file;
        askBtn.disabled = true;
        updateMeta(file);
        try {
          const sp = new URLSearchParams();
          if (file) sp.set('file', file);
          if (ctx.areaPath) sp.set('area', ctx.areaPath);
          const qs = sp.toString() ? `?${sp.toString()}` : '';
          const res = await api(`/api/projects/${encodeURIComponent(ctx.projectId)}/git/diff${qs}`);
          if (activeFile !== file) return;
          const badge = res.untracked ? `<div class="small muted gdiff-note">${t('아직 Git에 추가되지 않은 새 파일이에요')}</div>` : '';
          const chipsHtml = showChips ? diffFileChips(allFiles, activeFile) : '';
          box.innerHTML = chipsHtml + badge + renderUnifiedDiff(res.diff, { ...res, wrap: getWrap() });
          $$('[data-gc-file]', box).forEach((b) => {
            b.onclick = () => loadDiff(b.dataset.gcFile || null);
          });
          askBtn.disabled = false;
          askBtn.onclick = () => askAiAboutDiff(ctx, gitAskText({ file, files: allFiles, res }), close);
        } catch (e) {
          if (activeFile !== file) return;
          box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
        }
      };
      loadDiff(initialFile);
    },
  });
}

/**
 * Switch the project's original folder to another branch without a terminal. The server refuses (and says why) while
 * anything could be mid-work there: a running AI session or routine, any uncommitted or untracked file, a merge or
 * rebase, or a detached commit no branch holds. Work areas keep their own branches and aren't touched.
 */
function openBranchSwitchSheet(project, { onSwitched, onShowGit } = {}) {
  const base = `/api/projects/${encodeURIComponent(project.id)}/git`;
  const intro = t('원래 폴더({path})를 다른 브랜치로 바꿔요. 작업 공간은 그대로예요.', { path: project.path });
  return sheet({
    title: t('브랜치 바꾸기'),
    className: 'sheet-brsw',
    closable: true,
    body: `<p class="small muted brsw-lead">${esc(intro)}</p>
      <div data-brsw-note></div>
      <div class="brsw-bar" data-brsw-bar hidden>
        <label class="search" data-brsw-qwrap hidden>${ICON.search}<input type="search" data-brsw-q placeholder="${t('브랜치 검색')}" aria-label="${t('브랜치 검색')}" autocomplete="off" enterkeyhint="search"></label>
        <button type="button" class="btn sm ghost brsw-refresh" data-brsw-refresh hidden>${ICON.refresh}<span data-brsw-refresh-lbl></span></button>
      </div>
      <div class="brsw-list" data-brsw-list><div class="skeleton" style="height:180px"></div></div>`,
    footer: `<button type="button" class="btn ghost" data-brsw-git>${t('Git 탭 보기')}</button><button type="button" class="btn primary" data-brsw-go disabled>${t('브랜치를 골라주세요')}</button>`,
    onMount: (el, close) => {
      const note = $('[data-brsw-note]', el), list = $('[data-brsw-list]', el), bar = $('[data-brsw-bar]', el);
      const lead = $('.brsw-lead', el);
      const qwrap = $('[data-brsw-qwrap]', el), q = $('[data-brsw-q]', el), go = $('[data-brsw-go]', el);
      const refreshBtn = $('[data-brsw-refresh]', el), refreshLbl = $('[data-brsw-refresh-lbl]', el);
      let info = null, picked = null, busy = false, refreshing = false;
      let serverTruncated = false, fullTotal = 0, reqSeq = 0, searchTimer = null;
      $('[data-brsw-git]', el).onclick = () => { close(); onShowGit?.(); };
      const canPick = (b) => !b.current && (!b.usedBy || b.canPreview) && !info?.blocker;
      const isPicked = (b) => b.name === picked?.name && Boolean(b.canPreview) === picked.preview;
      const sync = () => {
        const blocked = Boolean(info?.blocker);
        const label = busy
          ? t('바꾸는 중…')
          : blocked
            ? t('지금은 바꿀 수 없어요')
            : picked
              ? (picked.preview ? t('원격 버전 미리보기') : t('{branch} 브랜치로 바꾸기', { branch: picked.name }))
              : t('브랜치를 골라주세요');
        lead.textContent = picked?.preview
          ? t('원래 폴더({path})의 파일을 마지막으로 받아온 원격 커밋으로 바꿔요. 작업 공간은 그대로예요.', { path: project.path })
          : (info?.preview ? t('브랜치에 커밋하려면 먼저 아래에서 브랜치를 선택하세요.') : intro);
        go.disabled = busy || refreshing || !picked || !info || blocked;
        go.textContent = label;
        go.title = picked && !busy && !blocked ? label : '';
        go.classList.toggle('is-preview', Boolean(picked?.preview));
        refreshBtn.disabled = busy || refreshing;
        refreshBtn.classList.toggle('spin', refreshing);
        q.disabled = busy;
        const back = $('[data-brsw-return]', note);
        if (back) back.disabled = busy || refreshing || blocked;
      };
      const noteHtml = () => {
        const parts = [];
        const bl = info.blocker;
        if (bl) {
          const extra = bl.code === 'DIRTY' && bl.untracked ? ` ${t('(추적 안 된 새 파일 {n}개 포함)', { n: bl.untracked })}` : '';
          parts.push(`<div class="banner warn"><span class="bt">${esc(bl.message + extra)}</span>${bl.code === 'DIRTY' ? `<button type="button" class="btn sm" data-brsw-changes>${t('변경 보기')}</button>` : ''}</div>`);
        } else if (info.detached && !info.preview) {
          parts.push(`<div class="banner"><span class="bt">${esc(t('지금 특정 커밋({sha})에 분리돼 있어요. 아래에서 브랜치를 고르면 그 브랜치로 돌아가요.', { sha: info.current || 'HEAD' }))}</span></div>`);
        }
        if (info.preview) {
          const { branch, returnBranch } = info.preview;
          const back = returnBranch ? t('{branch} 브랜치로 돌아가기', { branch: returnBranch }) : '';
          parts.push(`<div class="banner brsw-preview"><span class="bt">${esc(t('{branch} 미리보기 중 · {sha}', { branch, sha: info.current }))}</span>${back ? `<button type="button" class="btn sm" data-brsw-return>${esc(back)}</button>` : ''}</div>`);
        }
        if (info.selfHosted) {
          parts.push(`<div class="banner"><span class="bt">${esc(t('Baton이 이 폴더에서 실행 중이에요. 화면 파일은 바로 바뀌고, 서버 코드는 Baton을 다시 시작하면 바뀐 버전으로 돌아요.'))}</span></div>`);
        }
        return parts.join('');
      };
      const rowHtml = (b) => {
        const tags = [];
        if (b.current) tags.push(`<em class="brsw-tag on">${t('지금')}</em>`);
        if (b.name === info.defaultBranch) tags.push(`<em class="brsw-tag">${t('기본')}</em>`);
        if (b.remote) tags.push(`<em class="brsw-tag">${t('원격에만 있음')}</em>`);
        if (b.canPreview) tags.push(`<em class="brsw-tag">${t('원격 미리보기')}</em>`);
        const sub = b.usedBy
          ? (b.usedBy.workspace ? t('작업 공간 {name}에서 쓰는 중', { name: b.usedBy.name || b.usedBy.path }) : t('다른 폴더({path})에서 쓰는 중', { path: b.usedBy.path }))
          : [b.subject, b.when ? ago(b.when * 1000) : ''].filter(Boolean).join(' · ');
        const off = !canPick(b);
        const selected = isPicked(b);
        return `<button type="button" class="opt-row brsw-row${selected ? ' sel' : ''}${b.current ? ' cur' : ''}" data-br="${esc(b.name)}"${off ? ' disabled' : ''} aria-pressed="${selected}">
          <span class="oi">${glyph('branch')}</span><div class="l"><b><span class="brsw-name">${esc(b.name)}</span>${tags.join('')}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>${b.current ? `<span class="check">${ICON.check}</span>` : ''}</button>`;
      };
      const draw = () => {
        const term = q.value.trim().toLowerCase();
        const rows = serverTruncated ? info.branches : info.branches.filter((b) => !term || b.name.toLowerCase().includes(term));
        if (picked && !rows.some((b) => isPicked(b) && canPick(b))) picked = null;
        if (!rows.length) {
          list.innerHTML = `<p class="small muted brsw-empty">${term ? t('검색 결과가 없어요') : t('아직 브랜치가 없어요')}</p>`;
        } else {
          list.innerHTML = rows.map(rowHtml).join('');
          if (info.truncated) {
            list.insertAdjacentHTML('beforeend', `<p class="small muted brsw-empty">${term ? t('일치하는 브랜치가 많아 상위 {n}개만 보여요. 더 구체적으로 검색해 주세요', { n: info.branches.length }) : t('최근 브랜치만 보여요. 검색해서 찾아주세요')}</p>`);
          } else if (!term && info.branches.length === 1 && info.branches[0].current) {
            list.insertAdjacentHTML('beforeend', `<p class="small muted brsw-empty">${t('다른 브랜치가 아직 없어요')}</p>`);
          }
        }
        $$('[data-br]', list).forEach((btn) => (btn.onclick = () => {
          if (busy || refreshing) return;
          const branch = rows.find((b) => b.name === btn.dataset.br);
          picked = isPicked(branch) ? null : { name: branch.name, preview: Boolean(branch.canPreview) };
          draw(); sync();
        }));
      };
      const load = async ({ fetch = false, query = '', manual = false } = {}) => {
        const seq = ++reqSeq;
        if (fetch || manual) { refreshing = true; sync(); }
        const qs = new URLSearchParams();
        if (fetch) qs.set('fetch', '1');
        if (query) qs.set('q', query);
        const url = `${base}/branches${qs.toString() ? `?${qs}` : ''}`;
        try {
          const next = await api(url);
          if (seq !== reqSeq || !el.isConnected) return;
          info = next;
        } catch (e) {
          if (seq !== reqSeq || !el.isConnected) return;
          if (fetch || manual) {
            toast(e.message, true);
          } else {
            info = null; picked = null;
            list.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
          }
          refreshing = false;
          sync();
          return;
        }
        refreshing = false;
        if (!query) {
          serverTruncated = Boolean(info.truncated);
          fullTotal = info.total ?? info.branches.length;
        }
        if (info.fetchError) toast(info.fetchError, true);
        note.innerHTML = noteHtml();
        $('[data-brsw-changes]', note)?.addEventListener('click', () => { close(); onShowGit?.(); });
        $('[data-brsw-return]', note)?.addEventListener('click', () => submit({ name: info.preview.returnBranch }));
        const showSearch = fullTotal > 8 || Boolean(q.value.trim());
        const showRefresh = Boolean(info.hasRemote || info.blocker);
        qwrap.hidden = !showSearch;
        refreshBtn.hidden = !showRefresh;
        refreshLbl.textContent = showSearch ? t('새로고침') : (info.hasRemote ? t('원격 새로고침') : t('다시 확인'));
        refreshBtn.title = info.hasRemote ? t('원격 브랜치 새로고침') : t('상태 다시 확인');
        bar.hidden = !showSearch && !showRefresh;
        draw(); sync();
      };
      refreshBtn.onclick = () => {
        if (busy || refreshing || !info) return;
        load({ fetch: Boolean(info.hasRemote), query: serverTruncated ? q.value.trim() : '', manual: true });
      };
      q.oninput = () => {
        if (!info || busy) return;
        if (serverTruncated) {
          clearTimeout(searchTimer);
          picked = null;
          sync();
          searchTimer = setTimeout(() => {
            if (el.isConnected && !busy) load({ query: q.value.trim() });
          }, 220);
        } else {
          draw(); sync();
        }
      };
      const submit = async ({ name, preview } = {}) => {
        if (!name || busy || refreshing || info?.blocker) return;
        busy = true; sync();
        try {
          const r = await api(`${base}/switch`, { body: preview ? { preview: name } : { branch: name } });
          toast(r.preview ? (r.unchanged ? t('이미 같은 커밋을 보고 있어요') : t('{branch} 원격 버전을 열었어요', { branch: r.preview }))
            : r.unchanged ? t('이미 {branch} 브랜치예요', { branch: r.branch })
            : r.created ? t('원격 브랜치를 가져와 {branch} 브랜치로 바꿨어요', { branch: r.branch })
              : t('{branch} 브랜치로 바꿨어요', { branch: r.branch }));
          close(r);
          onSwitched?.(r);
        } catch (e) {
          toast(e.message, true);
          busy = false;
          if (!el.isConnected) return;
          await load({ query: serverTruncated ? q.value.trim() : '' }); // show the new reason (a session that just started, a file that just changed…)
          sync();
        }
      };
      go.onclick = () => { if (picked) submit(picked); };
      load();
    },
  });
}

function openGitCommitSheet(ctx, commit) {
  sheet({
    title: `${commit.hash} · ${commit.subject || ''}`,
    className: 'sheet-diff',
    closable: true,
    body: `<div class="gdiff-bar"><div class="small muted gdiff-path" data-gdiff-meta></div><div class="gdiff-acts">${diffWrapBtn(diffWrapPref())}${gitAskBtn()}</div></div><div class="gdiff-body" data-gcommit-body><div class="skeleton" style="height:220px"></div></div>`,
    onMount: async (sh, close) => {
      const box = $('[data-gcommit-body]', sh);
      const metaEl = $('[data-gdiff-meta]', sh);
      const askBtn = $('[data-gask]', sh);
      const getWrap = bindDiffWrap(sh);
      let activeFile = null;
      const loadCommit = async (file = null) => {
        activeFile = file;
        askBtn.disabled = true;
        const sp = new URLSearchParams();
        if (file) sp.set('file', file);
        if (ctx.areaPath) sp.set('area', ctx.areaPath);
        const qs = sp.toString() ? `?${sp.toString()}` : '';
        try {
          const res = await api(`/api/projects/${encodeURIComponent(ctx.projectId)}/git/commit/${encodeURIComponent(commit.hash)}${qs}`);
          if (activeFile !== file) return; // another file was picked while this one loaded
          askBtn.disabled = false;
          askBtn.onclick = () => askAiAboutDiff(ctx, gitAskText({ file, files: res.files, res, commit: { hash: res.hash || commit.hash, subject: res.subject || commit.subject } }), close);
          const metaLine = [res.author, res.ts ? ago(res.ts) : ''].filter(Boolean).join(' · ');
          if (file) {
            const fm = (res.files || []).find((f) => f.path === file);
            metaEl.innerHTML = `<span class="gdiff-path-txt">${esc(file)}</span>${diffStatHtml(fm)}${metaLine ? `<span class="gdiff-sep">·</span><span>${esc(metaLine)}</span>` : ''}`;
          } else {
            metaEl.textContent = metaLine;
          }
          const longBody = res.body && (res.body.split('\n').length > 2 || res.body.length > 140);
          const bodyHtml = res.body
            ? (longBody
              ? `<details class="gcommit-details"><summary>${t('커밋 설명 보기')}</summary><pre class="gcommit-msg">${esc(res.body)}</pre></details>`
              : `<pre class="gcommit-msg">${esc(res.body)}</pre>`)
            : '';
          box.innerHTML = `${bodyHtml}${diffFileChips(res.files, activeFile)}${renderUnifiedDiff(res.diff, { ...res, wrap: getWrap() })}`;
          $$('[data-gc-file]', box).forEach((b) => {
            b.onclick = () => loadCommit(b.dataset.gcFile || null);
          });
        } catch (e) {
          if (activeFile !== file) return;
          box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
        }
      };
      loadCommit(null);
    },
  });
}

// ---- Ask the AI about a change (#146): the file path and a short diff excerpt go into a chat's input box,
// so the user only adds one line ("undo this", "explain why") instead of retyping where the change is.
const ASK_DIFF_MAX = 2500; // longer diffs are not pasted: the AI is told how to read them itself
const shellArg = (s) => (/^[\w./@:+=-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
const gitAskBtn = () => `<button type="button" class="btn sm gask-btn" data-gask disabled>${glyph('thought')}${t('AI에게 요청')}</button>`;

/** The context block put in front of the user's request. Plain text, so it can be edited before sending. */
function gitAskText({ file = null, files = [], res = {}, commit = null }) {
  const stat = (f) => (f && !f.binary && (f.additions || f.deletions) ? ` (+${f.additions || 0} -${f.deletions || 0})` : '');
  const lines = [commit
    ? t('[커밋 참고] {hash} "{subject}"', { hash: commit.hash, subject: commit.subject || '' })
    : t('[변경 참고] 아직 커밋하지 않은 변경')];
  if (file) {
    const meta = (files || []).find((f) => f.path === file);
    lines.push(`${t('파일: {path}', { path: file })}${stat(meta)}${res.untracked ? ` · ${t('새 파일 (아직 Git에 추가 안 됨)')}` : ''}`);
  } else if (files?.length) {
    lines.push(t('바뀐 파일 {n}개:', { n: files.length }));
    for (const f of files.slice(0, 20)) lines.push(`- ${f.code ? `${f.code} ` : ''}${f.path}${stat(f)}`);
    if (files.length > 20) lines.push(t('- …외 {n}개', { n: files.length - 20 }));
  }
  const body = String(res.diff || '').split('\n').filter((l) => !l.startsWith('index ')).join('\n').trim();
  const cmd = commit
    ? `git show -m --first-parent ${commit.hash}${file ? ` -- ${shellArg(file)}` : ''}`
    : res.untracked ? '' : `git diff HEAD${file ? ` -- ${shellArg(file)}` : ''}`;
  if (res.binary) lines.push(t('바이너리 파일이라 내용은 붙이지 않았어요.'));
  else if (body && body.length <= ASK_DIFF_MAX && !res.truncated) {
    let fence = '```';
    while (body.includes(fence)) fence += '`';
    lines.push(`${fence}diff\n${body}\n${fence}`);
  } else if (body) {
    lines.push(cmd ? t('변경이 길어 diff는 붙이지 않았어요. `{cmd}`로 직접 확인해 주세요.', { cmd }) : t('내용이 길어 붙이지 않았어요. 파일을 직접 열어 확인해 주세요.'));
  }
  return `${lines.join('\n')}\n\n`;
}

/** Pick where the context goes (an open pane, a recent chat of this project, or a new chat) and put it in that input. */
async function askAiAboutDiff(ctx, text, closeSheet) {
  const cwd = ctx.areaPath || ctx.path || ctx.projectId;
  const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const projPath = norm(ctx.path);
  const areaNorm = ctx.areaPath ? norm(ctx.areaPath) : '';
  const projSessionKeys = new Set((ctx.sessions || []).map((s) => `${s.tool}:${s.id}`));
  const sameProjectPane = (p) => {
    if (p.projectId && ctx.projectId) return p.projectId === ctx.projectId;
    if (p.kind === 'chat' && projSessionKeys.has(`${p.tool}:${p.id}`)) return true;
    const pCwd = norm(p.cwd);
    if (pCwd && projPath) return pCwd === projPath || pCwd.startsWith(`${projPath}/`);
    return false;
  };
  const projSessions = ctx.sessions || [];
  const goneKeys = new Set(projSessions.filter((s) => s.workspace?.gone).map((s) => `${s.tool}:${s.id}`));
  const wsByKey = new Map(projSessions.filter((s) => s.workspace).map((s) => [`${s.tool}:${s.id}`, s.workspace]));
  const panes = (WS?.isMounted?.() ? WS.listPanes() : []).filter((p) => sameProjectPane(p) && !(p.kind === 'chat' && goneKeys.has(`${p.tool}:${p.id}`)));
  const open = new Set(panes.filter((p) => p.kind === 'chat').map((p) => `${p.tool}:${p.id}`));
  const options = panes.map((p) => {
    const ws = p.kind === 'chat' ? wsByKey.get(`${p.tool}:${p.id}`) : null;
    return {
      value: { pane: p.uid },
      icon: WS_ICON.split,
      label: p.title || (p.kind === 'new' ? t('새 세션') : TOOL[p.tool]?.name || p.tool),
      desc: `${p.active ? t('지금 보고 있는 창') : t('열려 있는 창')}${ws ? ` · ${ws.branch}` : ''} · ${t('입력창에 바로 넣어요')}`,
    };
  });
  // Prioritize chats matching the selected Git area (a specific work area, or the original folder).
  const human = projSessions.filter((s) => !s.automated && !s.workspace?.gone && TOOL[s.tool]);
  const isPreferred = (s) => (areaNorm ? (s.workspace && norm(s.workspace.path) === areaNorm) : !s.workspace);
  const ordered = [...human.filter(isPreferred), ...human.filter((s) => !isPreferred(s))];
  ordered.filter((s) => !open.has(`${s.tool}:${s.id}`)).slice(0, 4).forEach((s) => options.push({
    value: { tool: s.tool, id: s.id },
    icon: glyph(s.workspace ? 'branch' : 'thought'),
    label: s.title || TOOL[s.tool].name,
    desc: `${s === ordered[0] && isPreferred(s) ? `${t('가장 최근 대화')} · ` : ''}${TOOL[s.tool].name}${s.workspace ? ` · ${s.workspace.branch}` : ''} · ${ago(s.updated)}`,
  }));
  options.push({ value: { fresh: true }, icon: glyph('plus'), label: t('새 대화에서 요청'), desc: shortPath(cwd) });
  const target = await pick(t('어느 대화에 보낼까요?'), options);
  if (!target) return;
  closeSheet?.();
  const hint = () => toast(t('입력창에 변경 내용을 넣었어요. 요청을 한 줄 적어 보내세요'));
  if (target.pane) {
    if (WS.insertIntoPane(target.pane, text)) hint();
    return;
  }
  if (WS?.isMounted?.()) {
    // Desktop split view: open it next to what is on screen, then put the text in its input.
    const spec = target.fresh
      ? { kind: 'new', cwd, prefillId: Math.random().toString(36).slice(2, 10) }
      : { kind: 'chat', tool: target.tool, id: target.id };
    const uid = WS.openPane(spec);
    if (uid && WS.insertIntoPane(uid, text)) { hint(); return; }
  }
  if (target.fresh) { openPrefilledNewSession(cwd, text); hint(); return; }
  // The chat isn't on screen: leave the text as its draft (after anything already typed there), then open it.
  const key = `draft:${target.tool}:${target.id}`;
  const prev = (sessionStorage.getItem(key) || store.get(key, '') || '').trim();
  sessionStorage.removeItem(key);
  store.set(key, prev ? `${prev}\n\n${text}` : text);
  location.hash = `#/s/${target.tool}/${encodeURIComponent(target.id)}`;
  hint();
}

/** Row button in the Git tab: the same request without opening the diff first. */
async function askAiAboutFile(ctx, filePath, btn) {
  btn.disabled = true;
  try {
    const sp = new URLSearchParams({ file: filePath });
    if (ctx.areaPath) sp.set('area', ctx.areaPath);
    const res = await api(`/api/projects/${encodeURIComponent(ctx.projectId)}/git/diff?${sp.toString()}`);
    await askAiAboutDiff(ctx, gitAskText({ file: filePath, files: ctx.git?.files, res }));
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

/** Status banner for a moved work area's original owned branch (`w.branch`). Shared by removal & resolution sheets. */
function ownedBranchBannerHtml(owned) {
  if (!owned?.branch) return '';
  if (!owned.exists) {
    return `<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('원래 브랜치({branch})는 이미 삭제됐어요.', { branch: esc(owned.branch) })}</span></div>`;
  }
  const prLink = owned.pr?.url ? `<a class="btn sm ghost" href="${esc(owned.pr.url)}" target="_blank" rel="noopener">${t('PR 보기')} ↗</a>` : '';
  if (owned.pr?.state === 'MERGED' && owned.prMergedCurrent) {
    return `<div class="banner ok">${glyph('checkCircle', 'inl')}<span class="bt">${t('원래 브랜치({branch})는 PR #{n}로 머지됐어요.', { branch: esc(owned.branch), n: owned.pr.number || '' })}</span>${prLink}</div>`;
  }
  if (owned.pr?.state === 'MERGED' && !owned.prMergedCurrent) {
    const msg = owned.commitsAfterMerge > 0
      ? t('원래 브랜치({branch})에 PR #{n} 머지 이후 커밋 {c}개가 더 있어요.', { branch: esc(owned.branch), n: owned.pr.number || '', c: owned.commitsAfterMerge })
      : t('원래 브랜치({branch})의 PR #{n} 머지 상태를 현재 커밋과 대조하지 못했어요.', { branch: esc(owned.branch), n: owned.pr.number || '' });
    return `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${msg}</span>${prLink}</div>`;
  }
  if (owned.gitCheckFailed) {
    return `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('원래 브랜치({branch}) 상태를 확인하지 못했어요. 안전을 위해 로컬 브랜치는 보존해요.', { branch: esc(owned.branch) })}</span></div>`;
  }
  if (owned.untouched) {
    return `<div class="banner">${glyph('checkCircle', 'inl')}<span class="bt">${t('원래 브랜치({branch})에는 추가된 커밋이 없어요.', { branch: esc(owned.branch) })}</span></div>`;
  }
  if (owned.unmergedCommits === 0) {
    return `<div class="banner ok">${glyph('checkCircle', 'inl')}<span class="bt">${t('원래 브랜치({branch})는 기본 브랜치에 이미 반영됐어요.', { branch: esc(owned.branch) })}</span></div>`;
  }
  if (owned.pushed === true) {
    return `<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('원래 브랜치({branch})에 머지 전 커밋 {n}개가 있지만 원격에 올라가 있어요.', { branch: esc(owned.branch), n: owned.unmergedCommits })}</span></div>`;
  }
  return `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('원래 브랜치({branch})에 푸시도 머지도 안 된 커밋 {n}개가 남아 있어요. 로컬 브랜치는 보존해요.', { branch: esc(owned.branch), n: owned.unmergedCommits })}</span></div>`;
}

/** Phase 2 (#137): inspect merge/dirty/.env status and safely remove a work area. */
function removeWorkspaceSheet(area, onRemoved) {
  sheet({
    title: t('작업 공간 정리'),
    closable: true,
    body: `<div class="wsrm-box" data-wsrm-body><div class="wsbusy"><i class="spin"></i><span>${t('상태를 확인하는 중…')}</span></div></div>`,
    footer: `<button type="button" class="btn ghost" data-wsrm-cancel>${t('취소')}</button><button type="button" class="btn primary" data-wsrm-ok disabled>${t('작업 공간 정리')}</button>`,
    onMount: async (el, close) => {
      const box = $('[data-wsrm-body]', el);
      const okBtn = $('[data-wsrm-ok]', el);
      $('[data-wsrm-cancel]', el).onclick = () => close();
      let check = null;
      let canDelBranch = false;
      let canDelOwned = false;
      let branchRisky = false;

      const renderCheck = (next, staleNotice = false) => {
        check = next;
        okBtn.classList.remove('primary', 'danger-fill');
        okBtn.textContent = t('작업 공간 정리');
        okBtn.hidden = false;
        if (check.gone) {
          box.innerHTML = `<div class="banner">${glyph('checkCircle', 'inl')}<span class="bt">${t('작업 공간 정리가 끝났어요. 폴더는 이미 없어요.')}</span></div>`;
          okBtn.hidden = true;
          okBtn.disabled = true;
          onRemoved?.();
          return;
        }
        // Deleting the branch is on by default only when no commit can be lost (merged, or on a remote). A refreshed
        // check keeps the user's choice only if that did not change: a box ticked while safe must not carry over.
        const prevBr = $('[data-wsrm-br]', box);
        const prevOwned = $('[data-wsrm-owned]', box);
        const wasRisky = branchRisky;
        branchRisky = !check.branchDeleteSafe;
        const keepChecked = prevBr && wasRisky === branchRisky ? prevBr.checked : !branchRisky;
        const keepOwnedChecked = prevOwned ? prevOwned.checked : true;
        const notes = [];
        if (staleNotice) {
          notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('방금 작업 공간 상태가 바뀌었어요. 최신 내용을 다시 확인해주세요.')}</span></div>`);
        }
        const blocked = check.runningSessions?.length > 0;
        if (blocked) {
          notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('이 작업 공간에서 AI가 작업 중이에요. 응답이 끝난 뒤 정리할 수 있어요.')}</span></div>`);
        } else if (check.pr?.state === 'MERGED' && check.prMergedCurrent) {
          notes.push(`<div class="banner ok">${glyph('checkCircle', 'inl')}<span class="bt">${t('PR #{n}이 머지됐어요. 안심하고 정리할 수 있어요.', { n: check.pr.number || '' })}</span>${check.pr.url ? `<a class="btn sm ghost" href="${esc(check.pr.url)}" target="_blank" rel="noopener">${t('PR 보기')} ↗</a>` : ''}</div>`);
        } else if (check.pr?.state === 'MERGED' && !check.prMergedCurrent) {
          let msg = check.commitsAfterMerge > 0
            ? t('PR #{n} 머지 이후 로컬에 새 커밋 {c}개가 더 있어요.', { n: check.pr.number || '', c: check.commitsAfterMerge })
            : t('PR #{n}이 머지됐지만 현재 커밋과 일치하는지 확인하지 못했어요.', { n: check.pr.number || '' });
          if (check.pushed === true) msg += ` ${t('원격 브랜치에 올라가 있어서 커밋은 사라지지 않아요.')}`;
          notes.push(`<div class="banner${check.pushed === true ? '' : ' warn'}">${glyph('alert', 'inl')}<span class="bt">${msg}</span>${check.pr.url ? `<a class="btn sm ghost" href="${esc(check.pr.url)}" target="_blank" rel="noopener">${t('PR 보기')} ↗</a>` : ''}</div>`);
        } else if (check.pr?.state === 'OPEN') {
          notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('PR #{n}이 아직 열려 있어요.', { n: check.pr.number || '' })}</span>${check.pr.url ? `<a class="btn sm ghost" href="${esc(check.pr.url)}" target="_blank" rel="noopener">${t('PR 보기')} ↗</a>` : ''}</div>`);
        }
        if (check.gitCheckFailed) notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('Git 상태를 확인하지 못했어요. 정리하면 폴더의 변경 사항은 사라질 수 있어요. 로컬 브랜치는 보존해요.')}</span></div>`);
        if (check.moved) {
          notes.push(check.safe ? `<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('지금 다른 브랜치({branch})로 전환돼 있어 현재 로컬 브랜치는 지우지 않고 폴더만 정리해요.', { branch: esc(check.branch) })}</span></div>` : `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('지금 다른 브랜치({branch})로 전환돼 있어 현재 로컬 브랜치는 지우지 않고 폴더만 정리해요.', { branch: esc(check.branch) })}</span></div>`);
          const ownedNote = ownedBranchBannerHtml(check.ownedBranchCheck);
          if (ownedNote) notes.push(ownedNote);
        } else if (check.ambiguousOwner && !check.detached) notes.push(`<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('임시 브랜치({placeholder})에서 전환된 브랜치({branch})는 로컬 브랜치를 남기고 폴더만 정리해요.', { placeholder: esc(check.placeholder || ''), branch: esc(check.branch) })}</span></div>`);
        else if (check.externalBranch && !check.detached) notes.push(`<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('기존 브랜치({branch})를 열어 만든 작업 공간이라 로컬 브랜치는 남기고 폴더만 정리해요.', { branch: esc(check.branch) })}</span></div>`);
        if (check.dirty > 0) notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('커밋하지 않은 변경 {n}개가 사라져요.', { n: check.dirty })}</span></div>`);
        if (check.unmergedCommits > 0 && !check.prMergedCurrent && !(check.pr?.state === 'MERGED' && check.commitsAfterMerge > 0)) {
          // merged and backed up are different things; detached HEAD commits have no branch ref to preserve them
          notes.push(check.pushed === true
            ? `<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('아직 머지되지 않은 커밋 {n}개가 있지만, 원격 브랜치에 올라가 있어서 정리해도 사라지지 않아요.', { n: check.unmergedCommits })}</span></div>`
            : check.detached
              ? `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('브랜치에서 분리된 상태(detached HEAD)에 푸시·머지되지 않은 커밋 {n}개가 있어요. 작업 공간을 정리하면 이 커밋은 사라지니 남기려면 먼저 새 브랜치를 만들어주세요.', { n: check.unmergedCommits })}</span></div>`
              : `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('푸시도 머지도 안 된 커밋 {n}개가 있어요. 로컬 브랜치를 남겨두면 커밋은 그대로 보존돼요.', { n: check.unmergedCommits })}</span></div>`);
        }
        if (check.uniqueEnvFiles?.length) notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('이 작업 공간에만 있거나 바뀐 설정 파일({files})도 함께 지워져요.', { files: esc(check.uniqueEnvFiles.slice(0, 4).join(', ')) })}</span></div>`);
        if (check.envScanIncomplete) notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('설정 파일을 전부 확인하지 못했어요. 정리하기 전에 중요한 설정을 따로 보관해주세요.')}</span></div>`);
        if (check.runningServers?.length) notes.push(`<div class="banner">${glyph('alert', 'inl')}<span class="bt">${t('실행 중인 개발 서버({ports})도 함께 중지해요.', { ports: check.runningServers.map((s) => `:${s.port}`).join(', ') })}</span></div>`);

        canDelBranch = Boolean(check.canDeleteBranch); // the server's rule (owned branch, not the default/base branch)
        canDelOwned = Boolean(check.moved && check.ownedBranchCheck?.deleteSafe);
        const brRisk = !branchRisky ? ''
          : `<span class="wsrm-risk">${t('켜면 푸시도 머지도 안 된 커밋 {n}개가 함께 사라져요.', { n: check.unmergedCommits ?? 0 })}</span>`;
        const heading = check.name && check.name !== check.branch ? `${check.name} · ${check.branch}` : (check.branch || area.current || area.branch);
        box.innerHTML = `<div class="wsrm-head">${glyph('branch', 'inl')}<b>${esc(heading)}</b><span class="small muted">${esc(check.path)}</span></div>
          ${notes.join('')}
          ${canDelBranch && !blocked ? `<label class="ck wsrm-ck"><input type="checkbox" data-wsrm-br ${keepChecked ? 'checked' : ''}><span>${t('로컬 브랜치({branch})도 함께 삭제', { branch: esc(check.branch) })}${brRisk}</span></label>` : ''}
          ${canDelOwned && !blocked ? `<label class="ck wsrm-ck"><input type="checkbox" data-wsrm-owned ${keepOwnedChecked ? 'checked' : ''}><span>${t('원래 로컬 브랜치({branch})도 함께 삭제', { branch: esc(check.ownedBranch) })}</span></label>` : ''}
          <div class="wshint">${t('정리해도 대화 기록은 원래 프로젝트에서 읽기 전용으로 볼 수 있어요.')}</div>`;

        okBtn.classList.add(check.safe ? 'primary' : 'danger-fill');
        // not safe: the button says what is given up, not just a red colour
        if (!check.safe && !blocked) {
          okBtn.textContent = check.dirty > 0
            ? t('변경 {n}개 버리고 정리', { n: check.dirty })
            : (check.detached && check.unmergedCommits > 0 && check.pushed !== true
              ? t('커밋 {n}개 버리고 정리', { n: check.unmergedCommits })
              : t('그래도 정리'));
        }
        okBtn.disabled = blocked;
      };

      try {
        const res = await api(`/api/workspaces/removal-check?path=${encodeURIComponent(area.path)}`);
        if (!box.isConnected) return;
        renderCheck(res);
      } catch (e) {
        if (!box.isConnected) return;
        box.innerHTML = `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${esc(e.message)}</span></div>`;
        return;
      }

      okBtn.onclick = async () => {
        if (!check || check.gone) return;
        const idleText = okBtn.textContent;
        okBtn.disabled = true;
        okBtn.textContent = t('작업 공간 정리 중…');
        const deleteBranch = canDelBranch ? Boolean($('[data-wsrm-br]', box)?.checked) : false;
        const deleteOwnedBranch = canDelOwned ? Boolean($('[data-wsrm-owned]', box)?.checked) : false;
        // force = discard the folder anyway; deleting an unmerged, unpushed branch is a separate, explicit choice
        const forceDeleteBranch = deleteBranch && branchRisky && !check.gitCheckFailed;
        try {
          const r = await api('/api/workspaces/remove', { body: { path: check.path, force: !check.safe, deleteBranch, forceDeleteBranch, deleteOwnedBranch, confirmToken: check.confirmToken } });
          toast((r.branchDeleted || r.ownedBranchDeleted) ? t('작업 공간을 정리했어요 (브랜치도 삭제)') : t('작업 공간을 정리했어요'));
          for (const w of r.warnings || []) toast(w, true);
          if (r.repoSync?.canFastForward) {
            toast(t('원래 폴더({branch})에 원격 최신 커밋 {n}개가 있어요. Git 탭에서 바로 받을 수 있어요', { branch: r.repoSync.branch, n: r.repoSync.behind }));
          }
          close(true);
          onRemoved?.(r);
        } catch (e) {
          if ((e.data?.code === 'STATE_CHANGED' || e.data?.code === 'NEEDS_CONFIRM') && e.data?.check) {
            renderCheck(e.data.check, true);
            toast(e.message, true);
            return;
          }
          toast(e.message, true);
          okBtn.disabled = false;
          okBtn.textContent = idleText;
        }
      };
    },
  });
}

/** Resolution sheet for a moved work area: inspect both original & current branches and adopt, revert (+ optional split), or remove cleanly. */
function resolveMovedWorkspaceSheet(area, onDone) {
  sheet({
    title: t('작업 공간 브랜치 정리'),
    closable: true,
    body: `<div class="wsrm-box" data-wsres-body><div class="wsbusy"><i class="spin"></i><span>${t('브랜치 상태를 확인하는 중…')}</span></div></div>`,
    footer: `<div class="wsres-foot"><button type="button" class="btn ghost garea-rm" data-wsres-rm>${glyph('trash', 'inl')}${t('작업 공간 정리')}</button><button type="button" class="btn ghost" data-wsres-close>${t('닫기')}</button></div>`,
    onMount: async (el, close) => {
      const box = $('[data-wsres-body]', el);
      const rmBtn = $('[data-wsres-rm]', el);
      const closeBtn = $('[data-wsres-close]', el);
      let check = null;
      let busy = false;

      closeBtn.onclick = () => close();
      rmBtn.onclick = () => {
        if (busy) return;
        close();
        removeWorkspaceSheet(area, onDone);
      };

      const renderState = (next, staleNotice = false) => {
        check = next;
        if (check.gone) {
          box.innerHTML = `<div class="banner">${glyph('checkCircle', 'inl')}<span class="bt">${t('작업 공간 정리가 끝났어요. 폴더는 이미 없어요.')}</span></div>`;
          rmBtn.hidden = true;
          onDone?.();
          return;
        }
        if (!check.moved) {
          box.innerHTML = `<div class="banner ok">${glyph('checkCircle', 'inl')}<span class="bt">${t('지금은 원래 브랜치({branch})와 일치하는 정상 상태예요.', { branch: esc(check.owned?.branch || check.current?.branch || '') })}</span></div>`;
          onDone?.();
          return;
        }
        const prevDelOwned = $('[data-wsres-del-owned]', box);
        const prevSplit = $('[data-wsres-split]', box);
        const delOwnedChecked = prevDelOwned ? prevDelOwned.checked : true;
        const splitChecked = prevSplit ? prevSplit.checked : false;

        const notes = [];
        if (staleNotice) {
          notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('방금 작업 공간 상태가 바뀌었어요. 최신 내용을 다시 확인해주세요.')}</span></div>`);
        }
        if (check.runningSessions?.length) {
          notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('이 작업 공간에서 AI가 작업 중이에요. 응답이 끝난 뒤 정리할 수 있어요.')}</span></div>`);
        }
        const ownedNote = ownedBranchBannerHtml(check.owned);
        if (ownedNote) notes.push(ownedNote);
        if (check.current?.pr?.state === 'MERGED') {
          const curPrLink = check.current.pr.url ? `<a class="btn sm ghost" href="${esc(check.current.pr.url)}" target="_blank" rel="noopener">${t('PR 보기')} ↗</a>` : '';
          if (check.current.prMergedCurrent && check.current.dirty === 0) {
            notes.push(`<div class="banner ok">${glyph('checkCircle', 'inl')}<span class="bt">${t('현재 브랜치({branch})의 PR #{n}도 이미 머지됐어요. 아래 「작업 공간 정리」로 바로 비울 수 있어요.', { branch: esc(check.current.branch), n: check.current.pr.number || '' })}</span>${curPrLink}</div>`);
          } else {
            const curMsg = check.current.commitsAfterMerge > 0
              ? t('현재 브랜치({branch})에 PR #{n} 머지 이후 새 커밋 {c}개가 더 있어요.', { branch: esc(check.current.branch), n: check.current.pr.number || '', c: check.current.commitsAfterMerge })
              : check.current.dirty > 0
                ? t('현재 브랜치({branch})의 PR #{n}은 머지됐지만 커밋하지 않은 변경 {d}개가 남아 있어요.', { branch: esc(check.current.branch), n: check.current.pr.number || '', d: check.current.dirty })
                : t('현재 브랜치({branch})의 PR #{n}이 머지됐지만 현재 커밋과 일치하는지 확인하지 못했어요.', { branch: esc(check.current.branch), n: check.current.pr.number || '' });
            notes.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${curMsg}</span>${curPrLink}</div>`);
          }
        }

        const preferAdopt = Boolean(check.canAdopt && (check.owned?.deleteSafe || !check.owned?.exists));
        const preferRevert = Boolean(check.canRevert && !preferAdopt);
        const curLabel = check.detached ? `${check.current.branch} (detached)` : check.current.branch;

        const adoptExtra = [];
        if (check.canAdopt) {
          if (!check.current.bornHere) {
            adoptExtra.push(`<div class="wshint">${t('이 작업 공간에서 직접 만든 브랜치로 확인되지 않아, 나중에 작업 공간을 정리해도 이 로컬 브랜치는 안전하게 남겨둬요.')}</div>`);
          }
          if (check.owned?.deleteSafe) {
            adoptExtra.push(`<label class="ck wsrm-ck"><input type="checkbox" data-wsres-del-owned ${delOwnedChecked ? 'checked' : ''}><span>${t('이전 로컬 브랜치({branch})도 함께 삭제', { branch: esc(check.owned.branch) })}</span></label>`);
          } else if (check.owned?.exists) {
            adoptExtra.push(`<div class="wshint">${t('이전 로컬 브랜치({branch})는 삭제하지 않고 그대로 남겨둬요.', { branch: esc(check.owned.branch) })}</div>`);
          }
        } else if (check.adoptBlocker) {
          adoptExtra.push(`<div class="wshint warn">${esc(check.adoptBlocker)}</div>`);
        }

        const revertExtra = [];
        if (check.canRevert) {
          if (check.canSplitCurrent) {
            revertExtra.push(`<label class="ck wsrm-ck"><input type="checkbox" data-wsres-split ${splitChecked ? 'checked' : ''}><span>${t('{branch} 브랜치는 새 작업 공간으로 따로 열기', { branch: esc(check.current.branch) })}</span></label>`);
            if (check.uniqueEnvFiles?.length) {
              revertExtra.push(`<div class="wshint">${t('현재 작업 공간에서 바뀐 설정 파일({files})도 새 작업 공간에 함께 복사해요.', { files: esc(check.uniqueEnvFiles.slice(0, 4).join(', ')) })}</div>`);
            } else if (check.envScanIncomplete) {
              revertExtra.push(`<div class="wshint">${t('일부 설정 파일을 확인하지 못했어요. 분리 후 새 작업 공간의 설정 파일을 확인해주세요.')}</div>`);
            }
          }
        } else if (check.revertBlocker) {
          revertExtra.push(`<div class="wshint warn">${esc(check.revertBlocker)}</div>`);
        }

        box.innerHTML = `<div class="wsres-pair">
            <div class="wsres-row"><span class="muted small">${t('원래 브랜치')}</span><code>${esc(check.owned.branch)}</code></div>
            <div class="wsres-row"><span class="muted small">${t('현재 브랜치')}</span><code class="is-cur">${esc(curLabel)}</code></div>
            <div class="small muted">${esc(check.path)}</div>
          </div>
          ${notes.join('')}
          <div class="wsres-card">
            <div class="wsres-ct">${glyph('branch', 'inl')}<b>${t('현재 브랜치({branch}) 기준으로 전환', { branch: esc(curLabel) })}</b></div>
            <div class="wshint">${t('이 작업 공간의 기준을 현재 브랜치로 바꿔 노란 경고를 해제해요.')}</div>
            ${adoptExtra.join('')}
            <div class="wsres-acts"><button type="button" class="btn sm ${preferAdopt ? 'primary' : 'ghost'}" data-wsres-adopt ${check.canAdopt ? '' : 'disabled'}>${t('현재 브랜치로 전환')}</button></div>
          </div>
          <div class="wsres-card">
            <div class="wsres-ct">${glyph('refresh', 'inl')}<b>${t('원래 브랜치({branch})로 되돌리기', { branch: esc(check.owned.branch) })}</b></div>
            <div class="wshint">${t('이 폴더를 원래 브랜치로 되돌려 정상 상태로 복구해요.')}</div>
            ${revertExtra.join('')}
            <div class="wsres-acts"><button type="button" class="btn sm ${preferRevert ? 'primary' : 'ghost'}" data-wsres-revert ${check.canRevert ? '' : 'disabled'}>${t('원래 브랜치로 되돌리기')}</button></div>
          </div>`;

        const adoptBtn = $('[data-wsres-adopt]', box);
        const revertBtn = $('[data-wsres-revert]', box);
        const setBusy = (on) => {
          busy = on;
          if (adoptBtn) adoptBtn.disabled = on || !check.canAdopt;
          if (revertBtn) revertBtn.disabled = on || !check.canRevert;
          rmBtn.disabled = on;
        };

        if (adoptBtn) {
          adoptBtn.onclick = async () => {
            if (busy || !check?.canAdopt) return;
            const deleteOwnedBranch = Boolean($('[data-wsres-del-owned]', box)?.checked);
            const idle = adoptBtn.textContent;
            setBusy(true);
            adoptBtn.textContent = t('전환하는 중…');
            try {
              const r = await api('/api/workspaces/adopt-branch', { body: { path: check.path, deleteOwnedBranch, confirmToken: check.confirmToken } });
              toast(r.previousBranchDeleted
                ? t('기준 브랜치를 {branch}로 전환했어요 (이전 브랜치 삭제)', { branch: r.branch })
                : t('기준 브랜치를 {branch}로 전환했어요', { branch: r.branch }));
              for (const w of r.warnings || []) toast(w, true);
              close(true);
              onDone?.(r);
            } catch (e) {
              if (e.data?.code === 'STATE_CHANGED' && e.data?.check) {
                setBusy(false);
                renderState(e.data.check, true);
                toast(e.message, true);
                return;
              }
              toast(e.message, true);
              adoptBtn.textContent = idle;
              setBusy(false);
            }
          };
        }

        if (revertBtn) {
          revertBtn.onclick = async () => {
            if (busy || !check?.canRevert) return;
            const splitCurrent = Boolean($('[data-wsres-split]', box)?.checked);
            const idle = revertBtn.textContent;
            setBusy(true);
            revertBtn.textContent = splitCurrent ? t('되돌리고 분리하는 중…') : t('되돌리는 중…');
            try {
              const r = await api('/api/workspaces/revert-branch', { body: { path: check.path, splitCurrent, confirmToken: check.confirmToken } });
              toast(r.splitWorkspace
                ? t('{branch}로 되돌리고 {cur} 작업 공간을 따로 열었어요', { branch: r.branch, cur: r.previousCurrent })
                : t('원래 브랜치({branch})로 되돌렸어요', { branch: r.branch }));
              for (const w of r.warnings || []) toast(w, true);
              close(true);
              onDone?.(r);
            } catch (e) {
              if (e.data?.code === 'STATE_CHANGED' && e.data?.check) {
                setBusy(false);
                renderState(e.data.check, true);
                toast(e.message, true);
                return;
              }
              toast(e.message, true);
              revertBtn.textContent = idle;
              setBusy(false);
            }
          };
        }
      };

      try {
        const res = await api(`/api/workspaces/moved-check?path=${encodeURIComponent(area.path)}`);
        if (!box.isConnected) return;
        renderState(res);
      } catch (e) {
        if (!box.isConnected) return;
        box.innerHTML = `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${esc(e.message)}</span></div>`;
      }
    },
  });
}

/** Phase 3 (#137): inspect and remove multiple merged work areas safely (only `check.safe === true` items are selectable). */
function bulkRemoveWorkspacesSheet(areas, onDone, projectId = '') {
  sheet({
    title: t('머지된 작업 공간 한 번에 정리'),
    closable: true,
    body: `<div class="wsrm-box" data-wsbulk-body><div class="wsbusy"><i class="spin"></i><span>${t('작업 공간 상태를 확인하는 중…')}</span></div></div>`,
    footer: `<button type="button" class="btn ghost" data-wsbulk-cancel>${t('취소')}</button><button type="button" class="btn primary" data-wsbulk-ok disabled>${t('선택한 작업 공간 정리')}</button>`,
    onMount: async (el, close) => {
      const box = $('[data-wsbulk-body]', el);
      const okBtn = $('[data-wsbulk-ok]', el);
      $('[data-wsbulk-cancel]', el).onclick = () => close();
      const checks = await Promise.all(areas.map(async (a) => {
        try {
          const check = await api(`/api/workspaces/removal-check?path=${encodeURIComponent(a.path)}`);
          return { area: a, check, error: null };
        } catch (e) {
          return { area: a, check: null, error: e.message };
        }
      }));
      const items = checks.filter((x) => !x.check?.gone);
      if (!items.length) {
        box.innerHTML = `<div class="banner">${glyph('checkCircle', 'inl')}<span class="bt">${t('정리할 작업 공간이 없어요.')}</span></div>`;
        okBtn.hidden = true;
        onDone?.();
        return;
      }
      const whyUnsafe = (c, err) => {
        if (err) return err;
        if (c.runningSessions?.length) return t('AI 작업 중');
        if (c.dirty > 0) return t('변경 {n}개 · 개별 정리 필요', { n: c.dirty });
        if (c.uniqueEnvFiles?.length || c.envScanIncomplete) return t('설정 파일 확인 필요 · 개별 정리');
        return t('개별 정리에서 확인 필요');
      };
      box.innerHTML = `<div class="wsbulk-list">${items.map((it, idx) => {
        const c = it.check;
        const safe = Boolean(c && c.safe);
        const br = c?.branch || it.area.current || it.area.branch;
        const sub = safe
          ? (c.pr?.state === 'MERGED' && c.pr?.number ? t('PR #{n} 머지됨 · 안전하게 정리 가능', { n: c.pr.number }) : t('안전하게 정리 가능'))
          : whyUnsafe(c, it.error);
        return safe
          ? `<label class="ck wsbulk-row"><input type="checkbox" data-wsbulk-idx="${idx}" checked><span><b>${esc(br)}</b><small class="muted">${esc(sub)}</small></span></label>`
          : `<div class="ck wsbulk-row is-skip"><input type="checkbox" disabled><span><b>${esc(br)}</b><small class="muted">${esc(sub)}</small></span><button type="button" class="btn sm ghost wsbulk-one" data-wsbulk-one="${idx}">${t('개별 정리')}</button></div>`;
      }).join('')}</div>
      <div class="wshint">${t('안전하게 확인된 작업 공간만 한 번에 정리해요. 변경이나 설정 파일이 남은 공간은 개별 정리에서 확인할 수 있어요.')}</div>`;

      const syncBtn = () => {
        const n = $$('[data-wsbulk-idx]:checked', box).length;
        okBtn.disabled = n === 0;
        okBtn.textContent = n > 0 ? t('선택한 {n}개 정리', { n }) : t('선택한 작업 공간 정리');
      };
      $$('[data-wsbulk-idx]', box).forEach((cb) => { cb.onchange = syncBtn; });
      $$('[data-wsbulk-one]', box).forEach((btn) => {
        btn.onclick = () => {
          const it = items[Number(btn.dataset.wsbulkOne)];
          if (!it?.area) return;
          close(false);
          removeWorkspaceSheet(it.area, () => onDone?.());
        };
      });
      syncBtn();

      okBtn.onclick = async () => {
        const picked = $$('[data-wsbulk-idx]:checked', box).map((cb) => items[Number(cb.dataset.wsbulkIdx)]).filter((x) => x?.check);
        if (!picked.length) return;
        okBtn.disabled = true;
        okBtn.textContent = t('작업 공간 정리 중…');
        let doneCount = 0;
        let lastSync = null;
        const errs = [];
        for (let i = 0; i < picked.length; i++) {
          const c = picked[i].check;
          try {
            const r = await api('/api/workspaces/remove', {
              body: { path: c.path, force: false, deleteBranch: Boolean(c.branchDeleteSafe), forceDeleteBranch: false, confirmToken: c.confirmToken, skipSyncCheck: true },
            });
            doneCount++;
            for (const w of r.warnings || []) toast(w, true);
          } catch (e) {
            errs.push(`${c.branch}: ${e.message}`);
          }
        }
        if (doneCount > 0 && projectId) {
          const syncRes = await api(`/api/projects/${encodeURIComponent(projectId)}/git/sync?fetch=1`).catch(() => null);
          lastSync = syncRes?.repoSync || null;
        }
        if (doneCount) toast(t('작업 공간 {n}개를 정리했어요', { n: doneCount }));
        for (const msg of errs) toast(msg, true);
        if (lastSync?.canFastForward) {
          toast(t('원래 폴더({branch})에 원격 최신 커밋 {n}개가 있어요. Git 탭에서 바로 받을 수 있어요', { branch: lastSync.branch, n: lastSync.behind }));
        }
        close(doneCount > 0);
        if (doneCount > 0) onDone?.();
      };
    },
  });
}

/** Phase 3 (#137): split an existing original-folder session into its own Baton work area (+ optional change transfer). */
function splitWorkspaceSheet(s, onSplit) {
  sheet({
    title: t('새 작업 공간으로 분리'),
    closable: true,
    body: `<div class="wsrm-box" data-wssplit-body><div class="wsbusy"><i class="spin"></i><span>${t('폴더 상태를 확인하는 중…')}</span></div></div>`,
    footer: `<button type="button" class="btn ghost" data-wssplit-cancel>${t('취소')}</button><button type="button" class="btn primary" data-wssplit-ok disabled>${t('새 작업 공간으로 분리')}</button>`,
    onMount: async (el, close) => {
      const box = $('[data-wssplit-body]', el);
      const okBtn = $('[data-wssplit-ok]', el);
      $('[data-wssplit-cancel]', el).onclick = () => close();
      if (s.live || s.running) {
        box.innerHTML = `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('AI 응답이 끝난 뒤 작업 공간으로 분리할 수 있어요')}</span></div>`;
        return;
      }
      let info = null;
      try { info = await api(`/api/workspaces/inspect?cwd=${encodeURIComponent(s.cwd || '')}&includeDirty=1`); }
      catch (e) { box.innerHTML = `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${esc(e.message)}</span></div>`; return; }
      if (!info?.git || !info.eligible) {
        box.innerHTML = `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${esc(info?.reason || t('Git 저장소가 아니라서 새 작업 공간을 만들 수 없어요'))}</span></div>`;
        return;
      }
      if (info.workspace) {
        box.innerHTML = `<div class="banner">${glyph('branch', 'inl')}<span class="bt">${t('이미 독립 작업 공간에서 작업 중인 대화예요')}</span></div>`;
        return;
      }
      const otherBusy = (info.busy || []).filter((b) => !(b.tool === s.tool && b.id === s.id));
      const dirty = info.dirty || 0;
      const canMoveChanges = dirty > 0 && otherBusy.length === 0;
      let prefix = 'auto', name = '', moveChanges = canMoveChanges;

      box.innerHTML = `
        <div class="wsname-row">
          <select data-sp-pre aria-label="${t('브랜치 접두사')}">${wsPrefixOptionsHtml(prefix)}</select>
          <input type="text" data-sp-name maxlength="60" autocomplete="off" placeholder="${t('작업 이름 (예: login-bug)')}">
        </div>
        <div class="wsline"><span class="wsbr">${glyph('branch', 'inl')}<code data-sp-slug></code></span><span>${esc(t('지금 작업 중인 브랜치 ({branch})에서 시작', { branch: info.current?.branch || 'HEAD' }))}</span></div>
        <div class="wshint" data-sp-note hidden></div>
        ${dirty > 0 && otherBusy.length > 0 ? `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${t('원래 폴더에서 다른 AI가 작업 중이라 변경 파일은 옮기지 않고 깨끗한 작업 공간으로만 분리해요.')}</span></div>` : ''}
        ${canMoveChanges ? `<label class="ck"><input type="checkbox" data-sp-move checked><span>${t('커밋하지 않은 변경 {n}개도 새 작업 공간으로 옮기기', { n: dirty })}</span></label>` : ''}
        <div class="wshint">${t('이 대화의 작업 폴더를 새 작업 공간으로 옮기고, 다음 메시지부터 새 폴더·브랜치에서 이어서 작업해요.')}${info.settings?.length ? ' ' + esc(t('설정 파일({files})은 자동으로 복사돼요.', { files: `${info.settings.slice(0, 3).join(', ')}${info.settings.length > 3 ? ' …' : ''}` })) : ''}</div>`;

      const preEl = $('[data-sp-pre]', box);
      const nameEl = $('[data-sp-name]', box);
      const draw = () => {
        const pv = wsPreview(name, prefix, '');
        $('[data-sp-slug]', box).textContent = pv.branch;
        preEl.disabled = pv.explicitPrefix;
        const noteEl = $('[data-sp-note]', box);
        const msg = wsAutoHint(pv);
        noteEl.textContent = msg;
        noteEl.hidden = !msg;
      };
      draw();
      preEl.onchange = () => { prefix = preEl.value; draw(); };
      nameEl.oninput = () => { name = nameEl.value; draw(); };
      if ($('[data-sp-move]', box)) $('[data-sp-move]', box).onchange = (e) => { moveChanges = e.target.checked; };
      okBtn.disabled = false;

      okBtn.onclick = async () => {
        okBtn.disabled = true;
        okBtn.textContent = t('분리하는 중…');
        try {
          const r = await api(`/api/sessions/${s.tool}/${encodeURIComponent(s.id)}/split-workspace`, {
            body: { name: name.trim(), prefix, base: 'current', moveChanges },
          });
          const moved = Number(r.movedFilesCount || 0);
          const kept = Number(r.keptInOriginalCount || 0);
          toast(moved > 0 && kept > 0
            ? t('새 작업 공간({branch})으로 분리했어요 · {moved}개 옮김, {kept}개는 두 곳에 남음', { branch: r.workspace.branch, moved, kept })
            : moved > 0
              ? t('변경 {n}개와 함께 새 작업 공간({branch})으로 분리했어요', { n: moved, branch: r.workspace.branch })
              : kept > 0
                ? t('새 작업 공간({branch})으로 분리했어요 · 변경 {n}개는 두 곳에 남아 있어요', { branch: r.workspace.branch, n: kept })
                : t('새 작업 공간({branch})으로 분리했어요', { branch: r.workspace.branch }));
          for (const w of r.workspace?.warnings || []) toast(w, true);
          close(true);
          onSplit?.(r);
        } catch (e) {
          toast(e.message, true);
          okBtn.disabled = false;
          okBtn.textContent = t('새 작업 공간으로 분리');
        }
      };
    },
  });
}

function workspaceSessionHref(cwd, branch, workspace) {
  const params = new URLSearchParams({ cwd, branch, prefill: Math.random().toString(36).slice(2, 10) });
  if (workspace) {
    params.set('worktree', workspace.path);
    if (workspace.detached) params.set('detached', '1');
  }
  return `#/new?${params}`;
}

function gitPanelHtml(git, { attr = '', repo = null, workAreas = [], activeArea = '', rootGit = null, repoSync = null } = {}) {
  if (!git) return '';
  const areas = Array.isArray(workAreas) ? workAreas : [];
  const activeObj = activeArea ? areas.find((a) => a.path === activeArea) || null : null;
  const syncParts = [];
  if (git.ahead) syncParts.push(`↑${git.ahead}`);
  if (git.behind) syncParts.push(`↓${git.behind}`);
  const syncText = syncParts.length ? ` · ${syncParts.join(' ')}` : '';
  const files = git.files || [];
  const filesBlock = files.length
    ? `<div class="card gcard">
        <div class="gcard-h"><span>${t('변경된 파일')} <span class="muted">${git.dirty}</span></span><button type="button" class="btn sm ghost" data-git-diff-all>${t('전체 diff')}</button></div>
        <div class="gfile-list">${files.map((f) => {
          const { dir, base } = splitFilePath(f.path);
          const stat = f.binary
            ? `<span class="gnum muted">bin</span>`
            : (f.additions || f.deletions)
              ? `<span class="gnum">${f.additions ? `<span class="gadd">+${f.additions}</span>` : ''}${f.deletions ? `<span class="gdel">-${f.deletions}</span>` : ''}</span>`
              : '';
          return `<div class="gfile-row"><button type="button" class="gfile" data-git-file="${esc(f.path)}">
            <span class="gstat gstat-${esc(f.status)}">${esc(f.code)}</span>
            <span class="gpath" title="${esc(f.path)}">${dir ? `<span class="gdir">${esc(dir)}</span>` : ''}<b class="gbase">${esc(base)}</b></span>
            ${stat}
          </button><button type="button" class="gfile-ask" data-git-ask="${esc(f.path)}" title="${t('이 파일 변경에 대해 AI에게 요청')}" aria-label="${t('이 파일 변경에 대해 AI에게 요청')}">${glyph('thought')}</button></div>`;
        }).join('')}</div>
      </div>`
    : `<div class="card compact-empty"><span>${glyph('checkCircle', 'inl')}${t('변경된 파일이 없어요')}</span></div>`;
  const commitsBlock = `<div class="card gcard" style="margin-top:10px">
      <div class="gcard-h"><span>${t('최근 커밋')}</span></div>
      ${git.commits?.length
        ? `<div class="gcommit-list">${git.commits.slice(0, 10).map((c) => `<button type="button" class="commit commit-btn" data-git-commit="${esc(c.hash)}" data-git-subj="${esc(c.subject)}"><span class="h">${esc(c.hash)}</span><span class="s">${esc(c.subject)}</span><span class="d">${ago(c.ts)}</span></button>`).join('')}</div>`
        : `<div class="muted small" style="padding:10px 14px">${t('커밋이 아직 없어요')}</div>`}
    </div>`;
  const rGit = rootGit || (!activeObj ? git : null);
  const rootBranch = rGit?.preview?.branch || rGit?.branch;
  const areaBar = areas.length
    ? `<div class="git-areas" role="tablist">${`<button type="button" class="garea-chip${!activeObj ? ' on' : ''}" data-git-area="" role="tab" aria-selected="${!activeObj}">${glyph('folder', 'inl')}<span>${t('원래 폴더')}</span>${rootBranch ? `<em class="muted">${esc(rootBranch)}</em>` : ''}${rGit?.dirty ? `<b class="garea-n">${rGit.dirty}</b>` : ''}</button>`}${areas.map((a) => {
        const on = activeObj?.path === a.path;
        const br = a.current || a.branch;
        const named = a.name && a.name !== a.branch ? `${a.name} · ` : '';
        const iconName = a.moved ? 'alert' : (a.merged ? 'checkCircle' : 'branch');
        return `<button type="button" class="garea-chip${on ? ' on' : ''}${a.moved ? ' moved' : ''}${a.merged ? ' merged' : ''}" data-git-area="${esc(a.path)}" role="tab" aria-selected="${on}" title="${esc(`${named}${br} · ${a.path}`)}">${glyph(iconName, 'inl')}<span>${esc(br)}</span>${a.merged ? `<em class="garea-merged">${t('머지됨')}</em>` : ''}${a.dirty ? `<b class="garea-n">${a.dirty}</b>` : ''}</button>`;
      }).join('')}</div>`
    : '';
  const mergedAreas = areas.filter((a) => a.merged);
  const mergedBanner = mergedAreas.length === 1
    ? `<div class="banner ok gsync-bar">${glyph('checkCircle', 'inl')}<span class="bt">${t('머지된 작업 공간({branch})을 정리할 수 있어요.', { branch: esc(mergedAreas[0].current || mergedAreas[0].branch) })}</span><button type="button" class="btn sm" data-ws-remove="${esc(mergedAreas[0].path)}">${t('정리')}</button></div>`
    : mergedAreas.length > 1
      ? `<div class="banner ok gsync-bar">${glyph('checkCircle', 'inl')}<span class="bt">${t('머지된 작업 공간 {n}개를 정리할 수 있어요.', { n: mergedAreas.length })}</span><button type="button" class="btn sm" data-ws-bulk-rm>${t('한 번에 정리')}</button></div>`
      : '';
  let syncBanner = '';
  if (!activeObj && repoSync?.behind > 0) {
    if (repoSync.canFastForward) {
      syncBanner = `<div class="banner gsync-bar">${glyph('refresh', 'inl')}<span class="bt">${t('원래 폴더({branch})에 원격 최신 커밋 {n}개가 있어요.', { branch: esc(repoSync.branch), n: repoSync.behind })}</span><button type="button" class="btn sm primary" data-git-sync>${t('최신 코드 받기')}</button></div>`;
    } else if (repoSync.dirty > 0) {
      syncBanner = `<div class="banner gsync-bar">${glyph('alert', 'inl')}<span class="bt">${t('원래 폴더({branch})에 원격 최신 커밋 {n}개가 있지만 커밋하지 않은 변경이 있어 자동으로 받을 수 없어요.', { branch: esc(repoSync.branch), n: repoSync.behind })}</span></div>`;
    } else if (repoSync.ahead > 0) {
      syncBanner = `<div class="banner gsync-bar">${glyph('alert', 'inl')}<span class="bt">${t('원래 폴더({branch})에 원격 최신 커밋 {n}개가 있지만 로컬 커밋도 있어 자동으로 합칠 수 없어요.', { branch: esc(repoSync.branch), n: repoSync.behind })}</span></div>`;
    }
  }
  const selectedBar = activeObj
    ? `<div class="garea-bar"><div class="garea-meta">${glyph(activeObj.merged ? 'checkCircle' : (activeObj.moved ? 'alert' : 'branch'), 'inl')}<b>${esc(activeObj.current || activeObj.branch)}</b>${activeObj.prNumber && activeObj.prUrl ? `<a class="small muted" href="${esc(activeObj.prUrl)}" target="_blank" rel="noopener">PR #${activeObj.prNumber} ↗</a>` : ''}<span class="small muted">${esc(activeObj.path)}</span></div><div class="garea-acts"><a class="btn sm ${activeObj.merged ? 'ghost' : 'primary'}" href="${esc(workspaceSessionHref(activeObj.repo, activeObj.current || activeObj.branch, activeObj))}" data-ws-new>${ICON.plus}${t('새 세션')}</a>${ON_THIS_PC ? `<button type="button" class="btn sm ghost" data-ws-vscode="${esc(activeObj.path)}" title="${esc(t('이 작업 공간 폴더를 VS Code로 열기'))}">${glyph('code', 'inl')}VS Code</button>` : ''}<button type="button" class="btn sm ${activeObj.merged ? 'primary' : 'ghost garea-rm'}" data-ws-remove="${esc(activeObj.path)}">${glyph('trash', 'inl')}${t('정리')}</button></div></div>`
    : '';
  const movedBanner = activeObj?.moved
    ? `<div class="banner warn gsync-bar">${glyph('alert', 'inl')}<span class="bt">${t('원래 브랜치({branch})에서 {current}로 전환된 작업 공간이에요.', { branch: esc(activeObj.branch), current: esc(activeObj.current) })}</span><button type="button" class="btn sm primary" data-ws-resolve="${esc(activeObj.path)}">${t('브랜치 정리')}</button></div>`
    : '';
  return `<div class="section" id="pgit"${attr ? ` ${attr}` : ''}>
    <div class="section-h"><h2>Git</h2><span class="count">${glyph('branch', 'inl')}${esc(git.preview ? t('{branch} 미리보기', git.preview) : git.branch || 'HEAD')}${esc(syncText)}</span>${repo ? `<a class="more" href="${esc(repo.url)}" target="_blank" rel="noopener">${t('저장소')} ↗</a>` : ''}<button type="button" class="more" data-git-refresh>${t('새로고침')}</button></div>
    ${areaBar}
    ${mergedBanner}
    ${syncBanner}
    ${selectedBar}
    ${movedBanner}
    ${filesBlock}
    ${commitsBlock}
  </div>`;
}

const gitSyncFetchAt = new Map();

/**
 * ctx = { projectId, path, sessions, git, repo, workAreas, areaPath, rootGit, attr }: supports switching work areas &
 * cleanup. onAreaChange(area, git) tells the caller what is shown, so its next reload can keep the same work area.
 */
function bindGitPanel(el, ctx, onRefresh, onAreaChange) {
  if (!el) return;
  let currentNode = el;
  let switchSeq = 0;
  let renderedArea = ctx.areaPath || '';
  let pendingArea = renderedArea;
  let liveCtx = { ...ctx, rootGit: ctx.rootGit || (!ctx.areaPath ? ctx.git : null) };
  const setSwitching = (targetArea, loading) => {
    if (!currentNode.isConnected) return;
    currentNode.classList.toggle('is-switching', loading);
    $$('[data-git-area]', currentNode).forEach((c) => {
      const on = (c.dataset.gitArea || '') === targetArea;
      c.classList.toggle('on', on);
      c.setAttribute('aria-selected', String(on));
    });
    $$('[data-ws-remove], [data-ws-resolve], [data-ws-bulk-rm], [data-git-sync], [data-git-ask], [data-git-diff-all], [data-git-file], [data-git-commit], [data-git-refresh]', currentNode)
      .forEach((btn) => { btn.disabled = loading; });
  };
  const swap = (nextCtx, html) => {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const freshEl = tmp.firstElementChild;
    if (freshEl && currentNode.isConnected) {
      currentNode.replaceWith(freshEl);
      currentNode = freshEl;
      renderedArea = nextCtx.areaPath || '';
      pendingArea = renderedArea;
      wire(freshEl, nextCtx);
    }
  };
  const wire = (node, curCtx) => {
    liveCtx = curCtx;
    $('[data-git-refresh]', node)?.addEventListener('click', async () => {
      if (!curCtx.areaPath) { onRefresh?.(); return; }
      const my = ++switchSeq;
      setSwitching(renderedArea, true);
      try {
        const r = await api(`/api/projects/${encodeURIComponent(curCtx.projectId)}/git?area=${encodeURIComponent(curCtx.areaPath)}&fresh=1`);
        if (my !== switchSeq || !currentNode.isConnected) return;
        onAreaChange?.(curCtx.areaPath, r.git);
        const nextCtx = { ...curCtx, git: r.git };
        if (r.workspace) {
          nextCtx.workAreas = (curCtx.workAreas || []).map((a) => (a.path === curCtx.areaPath ? { ...a, ...r.workspace, dirty: r.git?.dirty || 0 } : a));
        }
        swap(nextCtx, gitPanelHtml(r.git, { attr: curCtx.attr || '', repo: curCtx.repo, workAreas: nextCtx.workAreas, activeArea: curCtx.areaPath, rootGit: curCtx.rootGit, repoSync: curCtx.repoSync }));
      } catch (e) {
        if (my === switchSeq) {
          setSwitching(renderedArea, false);
          toast(e.message, true);
          onRefresh?.();
        }
      }
    });
    $('[data-git-diff-all]', node)?.addEventListener('click', () => openGitDiffSheet(curCtx, null));
    $$('[data-git-file]', node).forEach((b) => {
      b.onclick = () => openGitDiffSheet(curCtx, b.dataset.gitFile);
    });
    $$('[data-git-ask]', node).forEach((b) => {
      b.onclick = () => askAiAboutFile(curCtx, b.dataset.gitAsk, b);
    });
    $$('[data-git-commit]', node).forEach((b) => {
      b.onclick = () => openGitCommitSheet(curCtx, { hash: b.dataset.gitCommit, subject: b.dataset.gitSubj || '' });
    });
    $$('[data-git-area]', node).forEach((b) => {
      b.onclick = async () => {
        const nextArea = b.dataset.gitArea || '';
        if (nextArea === pendingArea) return;
        const my = ++switchSeq;
        pendingArea = nextArea;
        // Switching back to the already rendered area cancels any in-flight request for another area immediately.
        if (nextArea === renderedArea) {
          setSwitching(renderedArea, false);
          onAreaChange?.(renderedArea, curCtx.git);
          return;
        }
        setSwitching(nextArea, true);
        try {
          const r = nextArea
            ? await api(`/api/projects/${encodeURIComponent(curCtx.projectId)}/git?area=${encodeURIComponent(nextArea)}`)
            : (curCtx.rootGit
              ? { git: curCtx.rootGit, workspace: null }
              : await api(`/api/projects/${encodeURIComponent(curCtx.projectId)}/git`));
          if (my !== switchSeq || !currentNode.isConnected) return;
          const nextCtx = { ...curCtx, git: r.git, areaPath: nextArea };
          if (nextArea && r.workspace) {
            nextCtx.workAreas = (curCtx.workAreas || []).map((a) => (a.path === nextArea ? { ...a, ...r.workspace, dirty: r.git?.dirty || 0 } : a));
          }
          onAreaChange?.(nextArea, r.git);
          swap(nextCtx, gitPanelHtml(r.git, { attr: curCtx.attr || '', repo: curCtx.repo, workAreas: nextCtx.workAreas, activeArea: nextArea, rootGit: curCtx.rootGit, repoSync: curCtx.repoSync }));
        } catch (e) {
          if (my !== switchSeq || !currentNode.isConnected) return;
          pendingArea = renderedArea;
          setSwitching(renderedArea, false);
          toast(e.message, true);
        }
      };
    });
    $$('[data-ws-new]', node).forEach((newBtn) => {
      newBtn.onclick = (e) => {
        if (WS?.isMounted?.()) {
          e.preventDefault();
          WS.openPane(newChatSpec(new URLSearchParams(newBtn.hash.split('?')[1])));
        }
      };
    });
    $$('[data-ws-vscode]', node).forEach((b) => { b.onclick = () => openInVscode(b.dataset.wsVscode); });
    $$('[data-ws-resolve]', node).forEach((resBtn) => {
      resBtn.onclick = () => {
        const a = (curCtx.workAreas || []).find((x) => x.path === resBtn.dataset.wsResolve);
        if (a) {
          resolveMovedWorkspaceSheet(a, (r) => {
            if (r && ('branchDeleted' in r || 'alreadyGone' in r) && curCtx.areaPath === a.path) onAreaChange?.('');
            onRefresh?.();
          });
        }
      };
    });
    $$('[data-ws-remove]', node).forEach((rmBtn) => {
      rmBtn.onclick = () => {
        const a = (curCtx.workAreas || []).find((x) => x.path === rmBtn.dataset.wsRemove);
        if (a) removeWorkspaceSheet(a, () => { if (curCtx.areaPath === a.path) onAreaChange?.(''); onRefresh?.(); });
      };
    });
    const bulkBtn = $('[data-ws-bulk-rm]', node);
    if (bulkBtn) {
      bulkBtn.onclick = () => {
        const mergedAreas = (curCtx.workAreas || []).filter((x) => x.merged);
        if (mergedAreas.length) bulkRemoveWorkspacesSheet(mergedAreas, () => { onAreaChange?.(''); onRefresh?.(); }, curCtx.projectId);
      };
    }
    const syncBtn = $('[data-git-sync]', node);
    if (syncBtn) {
      syncBtn.onclick = async () => {
        syncBtn.disabled = true;
        syncBtn.textContent = t('받는 중…');
        try {
          const r = await api(`/api/projects/${encodeURIComponent(curCtx.projectId)}/git/sync`, { method: 'POST' });
          gitSyncFetchAt.set(curCtx.projectId, Date.now());
          toast(r.alreadyUpToDate
            ? t('이미 최신 상태예요 ({branch})', { branch: r.branch })
            : t('원래 폴더({branch})에 최신 커밋 {n}개를 반영했어요', { branch: r.branch, n: r.pulled }));
          onRefresh?.();
        } catch (e) {
          toast(e.message, true);
          syncBtn.disabled = false;
          syncBtn.textContent = t('최신 코드 받기');
        }
      };
    }
  };
  wire(el, liveCtx);
  // Refresh remote behind/ahead status in the background (with a 45s cooldown) so PR merges show the pull banner
  // without blocking initial project rendering or requiring a manual refresh click.
  if (ctx.projectId && !ctx.fresh && Date.now() - (gitSyncFetchAt.get(ctx.projectId) || 0) > 45_000) {
    gitSyncFetchAt.set(ctx.projectId, Date.now());
    api(`/api/projects/${encodeURIComponent(ctx.projectId)}/git/sync?fetch=1`).then((r) => {
      if (!currentNode.isConnected) return;
      const nextSync = r?.repoSync || null;
      if (JSON.stringify(nextSync) === JSON.stringify(liveCtx.repoSync || null)) return;
      liveCtx = { ...liveCtx, repoSync: nextSync };
      if (renderedArea === '') {
        swap(liveCtx, gitPanelHtml(liveCtx.git, { attr: liveCtx.attr || '', repo: liveCtx.repo, workAreas: liveCtx.workAreas, activeArea: '', rootGit: liveCtx.rootGit, repoSync: liveCtx.repoSync }));
      }
    }).catch(() => {});
  }
}

async function viewProject([id]) {
  const v = shell({ title: '…', fab: false, refresh: () => Promise.all([load(), loadState()]) });
  const head = $('.topbar');
  head.insertAdjacentHTML('afterbegin', `<a class="icon-btn" href="#/projects" style="margin-left:-10px">${ICON.back}</a>`);
  v.innerHTML = '<div class="skeleton" style="height:160px;margin-top:10px"></div>';
  let selecting = false, noteEditing = false, reloadAfterNote = false;
  const PAGE = matchMedia('(min-width: 1100px)').matches ? 6 : 4;
  let page = G.restore.ppage || 0; // survives reloads (memo save, archive toggle…) and Back from a chat
  let mtab = G.restore.pmtab || 'work';
  let stab = G.restore.pstab || 'memory';
  // session search + branch filter: kept across reloads (memo save, server toggle…) and Back from a chat
  let sq = G.restore.psq || '';
  let sbranch = G.restore.pbranch ?? null; // null = every branch, '' = the original folder, else a work area's branch
  const sel = new Set();
  let gitSel = { area: '', git: null }; // work area picked in the Git tab
  let loadVersion = 0;
  G.cleanup = () => document.body.classList.remove('selecting');
  const load = async ({ fresh = false } = {}) => {
    if (noteEditing) { reloadAfterNote = true; return; } // don't wipe a memo that's being typed
    const version = ++loadVersion;
    const d = await api(`/api/projects/${encodeURIComponent(id)}${fresh ? '?fresh=1' : ''}`);
    if (!v.isConnected || version !== loadVersion) return;
    if (noteEditing) { reloadAfterNote = true; return; }
    const p = d.project;
    $('.topbar h1').textContent = p.name;
    // load() re-runs after every edit — update the header in place instead of appending again.
    let sub = head.querySelector('h1 + .sub');
    if (!sub) { $('.topbar h1').insertAdjacentHTML('afterend', '<div class="sub"></div>'); sub = head.querySelector('h1 + .sub'); }
    sub.textContent = p.path;
    head.querySelector('.icon-btn[href="#/inbox"]')?.replaceWith(Object.assign(document.createElement('button'), { className: 'icon-btn', id: 'pmore', innerHTML: ICON.more }));
    const human = d.sessions.filter((s) => !s.automated);
    // Branch filter: the original folder plus every work-area branch a session lives on (newest first).
    // A work area switched to another branch outside Baton counts under both names, like its chip (a → b).
    const branchesOf = (s) => {
      const w = s.workspace;
      if (!w) return [''];
      return w.moved && !w.gone && w.current && w.current !== w.branch ? [w.branch, w.current] : [w.branch];
    };
    const branchOpts = new Map();
    for (const s of d.sessions) {
      for (const b of branchesOf(s)) {
        const o = branchOpts.get(b) || { n: 0, gone: true };
        o.n++;
        if (b === '' || !s.workspace?.gone) o.gone = false;
        branchOpts.set(b, o);
      }
    }
    const hasBranches = [...branchOpts.keys()].some(Boolean);
    if (sbranch !== null && (!hasBranches || !branchOpts.has(sbranch))) sbranch = null; // that branch has no sessions any more
    const matchSession = (s, words) => {
      if (!words.length) return true;
      const w = s.workspace;
      const hay = [s.title, s.firstPrompt, s.lastPrompt, s.lastReply, s.cwd, toolOf(s.tool).name, w?.name, w?.branch, w?.current].filter(Boolean).join('\n').toLowerCase();
      return words.every((x) => hay.includes(x));
    };
    const filtering = () => Boolean(sq) || sbranch !== null;
    let view = d.sessions, pages = 1;
    const applyFilter = () => {
      const words = sq.toLowerCase().split(/\s+/).filter(Boolean);
      view = filtering() ? d.sessions.filter((s) => (sbranch === null || branchesOf(s).includes(sbranch)) && matchSession(s, words)) : d.sessions;
      pages = Math.max(1, Math.ceil(view.length / PAGE));
      page = Math.min(page, pages - 1);
    };
    applyFilter();
    const countHtml = () => (filtering()
      ? t('{n} / 전체 {total}', { n: view.length, total: d.sessions.length })
      : `${d.sessions.length}${p.autoSessions ? ` · ${t('자동 {n}', { n: p.autoSessions })}` : ''}`);
    const emptyHtml = () => (filtering()
      ? `<div class="empty"><b>${t('찾는 세션이 없어요')}</b><button type="button" class="btn sm ghost" data-sclear>${t('검색 조건 지우기')}</button></div>`
      : `<div class="empty">${t('세션이 없어요')}</div>`);
    const listHtml = () => view.slice(page * PAGE, (page + 1) * PAGE).map((s) => (selecting ? selRow(s, { showProject: false }) : sessionRow(s, { showProject: false }))).join('') || emptyHtml();
    // only worth the space once the list runs past one page (or a filter is already on)
    const showFilter = d.sessions.length > PAGE || filtering();
    const rootLabel = d.git?.branch ? `${t('원래 폴더')} · ${d.git.branch}` : t('원래 폴더');
    const branchSelHtml = () => (hasBranches ? `<label class="psess-branch" title="${t('브랜치별 세션 보기')}">${glyph('branch', 'inl')}<select id="psbranch" aria-label="${t('브랜치별 세션 보기')}">
        <option value="*"${sbranch === null ? ' selected' : ''}>${t('모든 브랜치')} · ${d.sessions.length}</option>
        ${[...branchOpts].map(([b, o]) => `<option value="${esc(b)}"${sbranch === b ? ' selected' : ''}>${esc(b || rootLabel)}${o.gone ? ` (${t('정리됨')})` : ''} · ${o.n}</option>`).join('')}
      </select></label>` : '');
    const filterHtml = () => (showFilter ? `<div class="psess-filter">
        <label class="search">${ICON.search}<input id="psq" type="search" placeholder="${t('제목·내용·브랜치 검색')}" aria-label="${t('이 프로젝트의 세션 검색')}" value="${esc(sq)}" autocomplete="off" enterkeyhint="search"></label>
        ${branchSelHtml()}
      </div>` : '');
    const pagerHtml = () => (pages > 1 ? `<button class="btn sm ghost" data-pg="-1" ${page ? '' : 'disabled'}>‹ ${t('이전')}</button><span class="pg-n">${page + 1} / ${pages}</span><button class="btn sm ghost" data-pg="1" ${page < pages - 1 ? '' : 'disabled'}>${t('다음')} ›</button>` : '');
    const latest = human[0] || d.sessions[0];
    const git = d.git;
    if (!git && mtab === 'git') mtab = 'work';
    if (!git && stab === 'git') stab = 'memory';
    const services = d.services || [];
    const repo = services.find((x) => REPO_KINDS.has(x.kind));
    const liveSite = services.find((x) => x.site) || services.find((x) => x.custom);
    const servers = d.servers || [];
    const runningServers = servers.filter((x) => x.running);
    const runningSrv = runningServers.length;
    let liveChip = '';
    if (runningSrv === 1) {
      const s0 = runningServers[0];
      const href = s0.web ? (ON_THIS_PC ? `http://localhost:${s0.port}` : s0.phoneUrl) : null;
      liveChip = href
        ? `<a class="pchip is-live" href="${esc(href)}" target="_blank" rel="noopener"><i class="pchip-dot"></i>:${s0.port} ${t('열기')} ↗</a>`
        : `<button type="button" class="pchip is-live" data-jump="srv"><i class="pchip-dot"></i>:${s0.port} ${t('실행 중')}</button>`;
    } else if (runningSrv > 1) {
      liveChip = `<button type="button" class="pchip is-live" data-jump="srv"><i class="pchip-dot"></i>${t('실행 중')} ${runningSrv}</button>`;
    }
    const gitChipTitle = git?.preview ? t('{branch} 미리보기', git.preview) : t('브랜치 바꾸기');
    const gitChip = git
      ? `<button type="button" class="pchip pchip-branch${git.preview ? ' is-preview' : ''}" data-branch-switch title="${esc(gitChipTitle)}" aria-haspopup="dialog">${glyph('branch')}${git.preview ? `<em>${t('미리보기')}</em>` : ''}<span class="pchip-branch-name">${esc(git.preview?.branch || git.branch || 'HEAD')}</span>${git.dirty ? ` <em>· ${t('변경 {n}', { n: git.dirty })}</em>` : ''}${git.ahead ? ` <em>· ↑${git.ahead}</em>` : ''}<svg class="i pchip-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg></button>`
      : '';
    const siteChip = liveSite
      ? `<a class="pchip" href="${esc(liveSite.site || liveSite.url)}" target="_blank" rel="noopener">${glyph('globe')}${esc(liveSite.custom ? liveSite.name : t('운영 사이트'))} ↗</a>`
      : '';
    const repoChip = repo
      ? `<a class="pchip" href="${esc(repo.url)}" target="_blank" rel="noopener">${brandIcon(repo.kind)}${esc(repo.name)} ↗</a>`
      : '';
    const metaChips = [liveChip, siteChip, gitChip, repoChip].filter(Boolean).join('');
    const srvHtml = servers.length ? `<div class="section" id="psrv" data-m="work"><div class="section-h"><h2>${t('개발 서버')}</h2><span class="count">${runningSrv}/${servers.length}</span><button type="button" class="more" data-srv-add>+ ${t('띄우기')}</button><a class="more" href="#/ports">${t('전체 ›')}</a></div>
      <div class="card list">${servers.map((x) => serverRow(x, { showProject: false })).join('')}</div></div>` : '';
    const workAreas = d.workAreas || [];
    // keep the work area picked in the Git tab across reloads (memo save, server toggle…); back to the original
    // folder only when that work area is gone or can't be read
    if (gitSel.area && !workAreas.some((a) => a.path === gitSel.area)) gitSel = { area: '', git: null };
    if (gitSel.area) {
      const selected = gitSel;
      const next = await api(`/api/projects/${encodeURIComponent(id)}/git?area=${encodeURIComponent(selected.area)}${fresh ? '&fresh=1' : ''}`).catch(() => null);
      if (!v.isConnected || version !== loadVersion) return;
      if (noteEditing) { reloadAfterNote = true; return; }
      if (gitSel === selected) gitSel = next ? { area: selected.area, git: next.git } : { area: '', git: null };
    }
    const shownGit = gitSel.area && gitSel.git ? gitSel.git : git;
    const gitHtml = gitPanelHtml(shownGit, { attr: 'data-m="git" data-s="git"', repo, workAreas, activeArea: shownGit === git ? '' : gitSel.area, rootGit: git, repoSync: d.repoSync || null });
    const refocusSearch = document.activeElement?.id === 'psq'; // a reload mid-typing must not drop the search box's focus
    const newSessionMeta = () => {
      if (sbranch) {
        const matchesBranch = (w) => w && !w.gone && w.current === sbranch;
        const wa = workAreas.find(matchesBranch) || d.sessions.find((s) => matchesBranch(s.workspace))?.workspace;
        return { href: workspaceSessionHref(p.path, sbranch, wa), label: `${t('새 세션')} · ${sbranch}`, title: t('{branch} 작업 공간에서 새 세션 열기', { branch: sbranch }) };
      }
      return { href: `#/new?cwd=${encodeURIComponent(p.path)}`, label: t('새 세션'), title: t('새 세션') };
    };
    const pnewMeta = newSessionMeta();
    v.innerHTML = `
      ${p.missing ? `<div class="section" style="margin-top:8px"><div class="banner">${t('이 폴더는 현재 디스크에 없어요. 이전 세션 기록만 볼 수 있어요')}</div></div>` : ''}
      ${p.archived ? `<div class="section"${p.missing ? '' : ' style="margin-top:8px"'}><div class="banner">${t('목록에서 숨겨둔 프로젝트예요')} <button class="btn sm" id="punarchive">${t('다시 보이기')}</button></div></div>` : ''}
      ${p.muted ? `<div class="section"${p.missing || p.archived ? '' : ' style="margin-top:8px"'}><div class="banner">${glyph('bellOff', 'inl')}${t('이 프로젝트는 알림이 꺼져 있어요')} <button class="btn sm" id="punmute">${t('다시 켜기')}</button></div></div>` : ''}
      <div class="phead">
        ${metaChips ? `<div class="pmeta">${metaChips}</div>` : ''}
        <div class="pacts">
          ${p.missing ? '' : `<a class="btn sm primary pacts-new" id="pnew" href="${esc(pnewMeta.href)}" title="${esc(pnewMeta.title)}">${ICON.plus}<span>${esc(pnewMeta.label)}</span></a>`}
          ${latest ? `<a class="btn sm" href="#/s/${latest.tool}/${encodeURIComponent(latest.id)}">${t('최근 세션 열기')}</a>` : ''}
          ${latest && WS?.canSplit?.() ? `<button type="button" class="btn sm ghost pacts-split" id="psplitopen">${WS_ICON.split}${t('분할 보기')}</button>` : ''}
        </div>
      </div>
      <div class="seg proj-mtabs" role="tablist">
        <button type="button" class="${mtab === 'work' ? 'on' : ''}" data-mtab="work" role="tab" aria-selected="${mtab === 'work'}">${t('작업')}</button>
        <button type="button" class="${mtab === 'memory' ? 'on' : ''}" data-mtab="memory" role="tab" aria-selected="${mtab === 'memory'}">${t('메모리')}<span class="tab-n" data-mem-count></span></button>
        ${git ? `<button type="button" class="${mtab === 'git' ? 'on' : ''}" data-mtab="git" role="tab" aria-selected="${mtab === 'git'}">Git${git.dirty ? `<span class="tab-n"> ${git.dirty}</span>` : ''}</button>` : ''}
        <button type="button" class="${mtab === 'env' ? 'on' : ''}" data-mtab="env" role="tab" aria-selected="${mtab === 'env'}">${t('환경')}</button>
      </div>
      <div class="project-bento" data-mtab="${mtab}" data-stab="${stab}">
        <div class="project-main">
          <div class="section" id="psess" data-m="work"><div class="section-h"><h2>${t('세션')}</h2><span class="count" id="pscount">${countHtml()}</span>
            ${d.sessions.length ? `<button class="more" id="pselbtn">${selecting ? t('완료') : t('선택')}</button>` : ''}</div>
            ${filterHtml()}
            <div class="card list" id="plist">${listHtml()}</div>
            <div class="pager" id="ppager">${pagerHtml()}</div>
          </div>
          ${srvHtml}
        </div>
        <div class="project-side">
          <div class="section" id="pnote" data-m="work"><div class="section-h"><h2>${t('메모')}</h2><button class="more" id="pnotefold" hidden></button></div>
            ${p.note ? `<button class="card memo" id="pnotecard" title="${t('눌러서 고치기')}">${esc(p.note)}</button>`
              : `<button class="memo-empty" id="pnotecard">${glyph('doc', 'inl')}${t('메모 남기기')}<span>${t('다음에 돌아왔을 때 볼 메모')}</span></button>`}</div>
          <div class="section pmem-preview" id="pmem-preview" data-m="work"></div>
          <div class="seg proj-stabs" role="tablist">
            <button type="button" class="${stab === 'memory' ? 'on' : ''}" data-stab="memory" role="tab" aria-selected="${stab === 'memory'}">${t('메모리')}<span class="tab-n" data-mem-count></span></button>
            ${git ? `<button type="button" class="${stab === 'git' ? 'on' : ''}" data-stab="git" role="tab" aria-selected="${stab === 'git'}">Git${git.dirty ? `<span class="tab-n"> ${git.dirty}</span>` : ''}</button>` : ''}
            <button type="button" class="${stab === 'env' ? 'on' : ''}" data-stab="env" role="tab" aria-selected="${stab === 'env'}">${t('환경')}</button>
          </div>
          <div class="section" id="pmem" data-m="memory" data-s="memory"></div>
          ${gitHtml}
          ${servicesHtml(services, 'data-m="env" data-s="env"')}
          <div class="section" id="pskills" data-m="env" data-s="env"></div>
          <div class="section" id="pmcp" data-m="env" data-s="env"></div>
        </div>
      </div>
      <div class="bulkbar" id="pbar" ${selecting ? '' : 'hidden'}><button class="btn sm ghost" id="pall">${t('전체 선택')}</button><span>${t('{n}개 선택', { n: '<b id="pcount">0</b>' })}</span><button class="btn sm" id="phide">${t('숨기기')}</button><button class="btn primary danger-fill" id="ptrash">${t('휴지통으로')}</button></div>`;
    const bento = $('.project-bento', v);
    const setMtab = (next) => {
      mtab = next;
      if (bento) bento.dataset.mtab = mtab;
      $$('[data-mtab]', v).forEach((b) => {
        const on = b.dataset.mtab === mtab;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      });
      remember({ pmtab: mtab });
    };
    const setStab = (next) => {
      stab = next;
      if (bento) bento.dataset.stab = stab;
      $$('[data-stab]', v).forEach((b) => {
        const on = b.dataset.stab === stab;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      });
      remember({ pstab: stab });
    };
    $$('[data-mtab]', v).forEach((b) => (b.onclick = () => setMtab(b.dataset.mtab)));
    $$('[data-stab]', v).forEach((b) => (b.onclick = () => setStab(b.dataset.stab)));
    $('[data-branch-switch]', v)?.addEventListener('click', () => openBranchSwitchSheet(p, {
      onSwitched: () => { gitSel = { area: '', git: null }; load({ fresh: true }); },
      onShowGit: () => {
        setMtab('git');
        setStab('git');
        $('#pgit')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    }));
    $$('[data-jump]', v).forEach((b) => (b.onclick = () => {
      const target = b.dataset.jump;
      if (target === 'git') {
        setMtab('git');
        setStab('git');
        $('#pgit')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (target === 'srv') {
        if (!matchMedia('(min-width: 1100px)').matches) setMtab('work');
        $('#psrv')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }));
    if ($('#psplitopen') && latest) {
      $('#psplitopen').onclick = () => WS?.openSplitFromAnywhere({ kind: 'chat', tool: latest.tool, id: latest.id }, { withProjectId: p.id });
    }
    loadProjectSkills($('#pskills'), p);
    loadProjectMcp($('#pmcp'), p.path, p.id);
    loadProjectMemory($('#pmem'), p, {
      previewEl: $('#pmem-preview'),
      onCount: (n) => $$('[data-mem-count]', v).forEach((el) => { el.textContent = n > 0 ? ` ${n}` : ''; }),
      onOpenAll: () => {
        setMtab('memory');
        setStab('memory');
        $('#pmem')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    });
    if ($('#pgit')) {
      if (fresh) gitSyncFetchAt.set(p.id, Date.now());
      bindGitPanel($('#pgit'), { projectId: p.id, path: p.path, sessions: d.sessions, git: shownGit, rootGit: git, repoSync: d.repoSync || null, fresh, areaPath: shownGit === git ? '' : gitSel.area, repo, workAreas, attr: 'data-m="git" data-s="git"' },
        () => load({ fresh: true }), (area, g) => { gitSel = { area, git: g || null }; });
    }
    if ($('#psrv')) {
      bindServers($('#psrv'), () => load());
      $('[data-srv-add]', $('#psrv'))?.addEventListener('click', () => openAddServerSheet({ cwd: p.path, runningPorts: runningServers.map((x) => x.port) }, () => load()));
    }
    bindServices($('#psvc'), p.id, () => load());
    // memo: tap it to edit right there
    const editNote = (ev) => {
      if (noteEditing) return;
      noteEditing = true;
      const box = $('#pnote');
      // Stay where the reader is: remember where the card sat on screen and which character was tapped,
      // so the editor opens in the same spot with the caret there (not at the top of the page).
      const topBefore = box.getBoundingClientRect().top;
      const note = p.note || '';
      let caret = note.length;
      if (ev && ev.clientX != null && note) {
        const pos = document.caretPositionFromPoint?.(ev.clientX, ev.clientY);
        const node = pos ? pos.offsetNode : null, off = pos ? pos.offset : document.caretRangeFromPoint?.(ev.clientX, ev.clientY)?.startOffset;
        if (node?.nodeType === 3 && node.parentElement?.closest('.card.memo') && off != null) caret = Math.min(off, note.length);
      }
      box.innerHTML = `<div class="section-h"><h2>${t('메모')}</h2></div>
        <div class="card memo-edit"><textarea id="pnotetxt" placeholder="${t('예) 결제 붙이기 전에 약관 먼저 정리')}" maxlength="2000">${esc(p.note || '')}</textarea>
          <div class="memo-act"><span class="small muted">${t('Ctrl+Enter로 저장')}</span><button class="btn sm ghost" data-nx>${t('취소')}</button><button class="btn sm primary" data-nok>${t('저장')}</button></div></div>`;
      const ta = $('#pnotetxt', box);
      // Grow with the text (no inner scroll) so the editor lines up with the card it replaced.
      // Measuring needs height:auto, which briefly shrinks the page; the browser then clamps the scroll position
      // and the view jumps up on the first keystroke. Hold the page height and the scroll position across it.
      const fit = () => {
        const sc = pageScroller();
        const y = getPageScrollY();
        if (sc) box.style.minHeight = `${box.offsetHeight}px`;
        else app.style.minHeight = `${document.documentElement.scrollHeight}px`;
        ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`;
        if (Math.abs(getPageScrollY() - y) > 1) { userMove.selfUntil = Date.now() + 120; setPageScrollY(y); }
        if (sc) box.style.minHeight = '';
        else app.style.minHeight = '';
      };
      fit(); ta.oninput = fit;
      ta.focus({ preventScroll: true }); ta.setSelectionRange(caret, caret);
      // The editor's text is bigger (16px, so iOS doesn't zoom) and wraps differently than the card, so aligning
      // the card tops drifts. Align the tapped line instead: measure where the caret is in the editor with a
      // mirror element and scroll so it sits where the finger was (kept above the on-screen keyboard).
      const mirror = document.createElement('div'), cs = getComputedStyle(ta);
      mirror.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;white-space:pre-wrap;overflow-wrap:break-word;width:${ta.clientWidth}px;`
        + ['font', 'lineHeight', 'letterSpacing', 'wordBreak', 'paddingTop', 'paddingLeft', 'paddingRight'].map((k) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${cs[k]};`).join('');
      mirror.textContent = ta.value.slice(0, caret);
      const mark = document.createElement('span'); mark.textContent = '\u200b'; mirror.appendChild(mark);
      document.body.appendChild(mirror);
      const caretY = ta.getBoundingClientRect().top + mark.offsetTop;
      mirror.remove();
      const vh = window.visualViewport?.height || innerHeight;
      const want = ev && ev.clientY != null ? Math.min(ev.clientY, vh * 0.4) : topBefore;
      const drift = caretY - want;
      if (Math.abs(drift) > 1) { userMove.selfUntil = Date.now() + 120; scrollPageBy(drift); }
      const finish = async (save) => {
        if (save && ta.value !== (p.note || '')) {
          try { await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { note: ta.value } }); toast(t('메모를 저장했어요')); }
          catch (e) { toast(e.message, true); return; }
        }
        noteEditing = false; reloadAfterNote = false; load();
      };
      $('[data-nok]', box).onclick = () => finish(true);
      $('[data-nx]', box).onclick = () => finish(false);
      ta.onkeydown = (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      };
    };
    $('#pnotecard').onclick = editNote;
    // long memo: fold it to a few lines, with a toggle in the header (remembered per project)
    const memo = $('.card.memo', v), fold = $('#pnotefold');
    if (memo && memo.scrollHeight > 190) {
      const key = `baton.noteOpen.${id}`;
      const paint = () => {
        const open = localStorage.getItem(key) === '1';
        memo.classList.toggle('folded', !open);
        fold.textContent = open ? t('접기') : t('펼치기');
      };
      fold.hidden = false; paint();
      fold.onclick = () => { localStorage.setItem(key, localStorage.getItem(key) === '1' ? '0' : '1'); paint(); };
    }
    $('#punarchive') && ($('#punarchive').onclick = async () => { await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { archived: false } }); toast(t('목록에 다시 보이게 했어요')); load(); });
    $('#punmute') && ($('#punmute').onclick = async () => { await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { muted: false } }); toast(t('알림을 다시 켰어요')); load(); });
    // session list: ⋯ / long-press menu, or checkboxes for bulk trash
    const shown = () => view.slice(page * PAGE, (page + 1) * PAGE);
    const drawBar = () => { $('#pcount').textContent = sel.size; $('#ptrash').disabled = !sel.size; $('#phide').disabled = !sel.size; };
    if (!selecting) attachLongPress($('#plist'));
    const bindChecks = () => $$('#plist [data-k]', v).forEach((c) => { c.checked = sel.has(c.dataset.k); c.onchange = () => { c.checked ? sel.add(c.dataset.k) : sel.delete(c.dataset.k); drawBar(); }; });
    bindChecks();
    drawBar();
    // pages of 4; sessions picked while selecting stay picked across pages
    const redrawList = () => {
      $('#plist').innerHTML = listHtml();
      $('#ppager').innerHTML = pagerHtml();
      $('#pscount').innerHTML = countHtml();
      bindChecks(); bindPager(); bindClear();
    };
    const bindPager = () => $$('#ppager [data-pg]', v).forEach((b) => (b.onclick = () => {
      page = Math.max(0, Math.min(pages - 1, page + Number(b.dataset.pg)));
      remember({ ppage: page });
      redrawList();
    }));
    bindPager();
    // search / branch filter: redraw only the list, so the search box keeps focus while typing
    const syncNewBtn = () => {
      const btn = $('#pnew', v);
      if (!btn) return;
      const m = newSessionMeta();
      btn.href = m.href;
      btn.title = m.title;
      const span = $('span', btn);
      if (span) span.textContent = m.label;
    };
    const refilter = () => {
      page = 0;
      applyFilter();
      remember({ psq: sq, pbranch: sbranch, ppage: page });
      syncNewBtn();
      redrawList();
    };
    const sqIn = $('#psq'), bsel = $('#psbranch');
    let sqTimer;
    const clearFilter = () => {
      clearTimeout(sqTimer);
      sq = ''; sbranch = null;
      if (sqIn) sqIn.value = '';
      if (bsel) bsel.value = '*';
      refilter();
    };
    const bindClear = () => { const b = $('#plist [data-sclear]', v); if (b) b.onclick = clearFilter; };
    bindClear();
    if (sqIn) {
      sqIn.oninput = () => { clearTimeout(sqTimer); sqTimer = setTimeout(() => { if (sq !== sqIn.value.trim()) { sq = sqIn.value.trim(); refilter(); } }, 150); };
      sqIn.onkeydown = (e) => { if (e.key === 'Escape' && sqIn.value) { e.preventDefault(); e.stopPropagation(); clearTimeout(sqTimer); sqIn.value = ''; sq = ''; refilter(); } };
      if (refocusSearch) { sqIn.focus({ preventScroll: true }); const n = sqIn.value.length; sqIn.setSelectionRange(n, n); }
    }
    if (bsel) bsel.onchange = () => { sbranch = bsel.value === '*' ? null : bsel.value; refilter(); };
    $('#pselbtn') && ($('#pselbtn').onclick = () => { selecting = !selecting; sel.clear(); document.body.classList.toggle('selecting', selecting); load(); });
    $('#pall').onclick = () => {
      const ok = shown().filter((s) => !s.live);
      const all = ok.every((s) => sel.has(s.key));
      for (const s of ok) all ? sel.delete(s.key) : sel.add(s.key);
      $$('[data-k]', v).forEach((c) => { c.checked = sel.has(c.dataset.k); }); drawBar();
    };
    $('#ptrash').onclick = async () => {
      if (!(await trashMany([...sel]))) return;
      sel.clear(); selecting = false; document.body.classList.remove('selecting'); load();
    };
    $('#phide').onclick = async () => {
      if (!(await hideMany([...sel]))) return;
      sel.clear(); selecting = false; document.body.classList.remove('selecting'); load();
    };
    $('#pmore').onclick = async () => {
      const act = await pick(p.name, [
        { value: 'pin', icon: glyph('pin'), label: p.pinned ? t('고정 해제') : t('상단 고정') },
        { value: 'rename', icon: glyph('edit'), label: t('이름 바꾸기') },
        { value: 'note', icon: glyph('doc'), label: p.note ? t('메모 고치기') : t('메모 남기기'), desc: t('다음에 돌아왔을 때 볼 메모 (메모를 눌러도 고칠 수 있어요)') },
        ...(p.missing ? [] : [{ value: 'server', icon: glyph('server'), label: t('개발 서버 띄우기'), desc: t('AI에게 실행 요청을 작성하거나 직접 등록해요') }]),
        ...(p.missing ? [] : [{ value: 'terminal', icon: glyph('terminal'), label: t('이 폴더에서 터미널 열기'), desc: shortPath(p.path) }]),
        { value: 'mute', icon: glyph(p.muted ? 'bell' : 'bellOff'), label: p.muted ? t('이 프로젝트 알림 다시 켜기') : t('이 프로젝트 알림 끄기'), desc: p.muted ? t('세션 응답이 끝날 때마다 다시 알려줘요') : t('이 프로젝트의 모든 세션은 끝나도 알리지 않아요 (알림함에는 남아요)') },
        { value: 'archive', icon: ICON.box, label: p.archived ? t('목록에 다시 보이기') : t('목록에서 숨기기 (보관)'), desc: p.archived ? t('프로젝트 목록과 홈에 다시 표시해요') : t('프로젝트 목록 「보관」에서 언제든 다시 꺼낼 수 있어요') },
      ]);
      if (act === 'pin') await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { pinned: !p.pinned } });
      else if (act === 'rename') { const n = await promptSheet(t('프로젝트 이름'), p.name); if (n !== undefined) await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { name: n } }); }
      else if (act === 'note') { if (!matchMedia('(min-width: 1100px)').matches) setMtab('work'); $('#pnote').scrollIntoView({ behavior: 'smooth', block: 'center' }); return editNote(); }
      else if (act === 'server') { openAddServerSheet({ cwd: p.path, runningPorts: runningServers.map((x) => x.port) }, () => load()); return; }
      else if (act === 'terminal') { await TERM.open(p.path); return; }
      else if (act === 'mute') { await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { muted: !p.muted } }); toast(p.muted ? t('알림을 다시 켰어요') : t('이 프로젝트 알림을 껐어요')); }
      else if (act === 'archive') { await api(`/api/projects/${encodeURIComponent(id)}/meta`, { body: { archived: !p.archived } }); toast(p.archived ? t('목록에 다시 보이게 했어요') : t('목록에서 숨겼어요 (프로젝트 목록 「보관」에서 다시 꺼낼 수 있어요)')); }
      else return;
      load();
    };
  };
  await load();
}

/**
 * Compact docked Project Context Drawer displayed alongside chat panes on desktop.
 * Reuses live sessions, inline memo, shared memory, dev servers, git, skills & MCP.
 */
function mountProjectDrawer(root, projectId, opts = {}) {
  let destroyed = false;
  const tabs = [
    ['sessions', t('세션')],
    ['memory', t('메모리')],
    ['git', 'Git'],
    ['env', t('환경')],
  ];
  const validTabs = new Set(tabs.map(([k]) => k));
  let activeTab = validTabs.has(opts.tab) ? opts.tab : 'sessions';
  let openKeys = opts.openKeys || new Set();
  let data = null;
  let gitSel = { area: '', git: null }; // work area picked in the Git tab: survives tab switches and reloads

  root.innerHTML = `<div class="ctx-head">
      <button type="button" class="ctx-head-t ctx-switch" data-ctx-switch title="${t('다른 프로젝트 보기')}" aria-label="${t('다른 프로젝트 보기')}"><span class="ctx-switch-l"><b data-ctx-name>${esc(projectName(projectId))}</b><span data-ctx-path>${esc(shortPath(projectId))}</span></span><svg class="i ctx-switch-c" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>
      <a class="pane-btn" href="#/p/${encodeURIComponent(projectId)}" title="${t('프로젝트 전체 화면으로 열기')}" aria-label="${t('프로젝트 전체 화면으로 열기')}">${WS_ICON.maximize}</a>
      <button type="button" class="pane-btn" data-ctx-close title="${t('패널 닫기')}" aria-label="${t('패널 닫기')}">${WS_ICON.close}</button>
    </div>
    <div class="ctx-tabs">${tabs.map(([k, l]) => `<button type="button" class="ctx-tab${k === activeTab ? ' on' : ''}" data-ctx-tab="${k}"${k === 'git' ? ' hidden' : ''}>${l}</button>`).join('')}</div>
    <div class="ctx-body" data-ctx-body><div class="skeleton" style="height:140px"></div></div>`;

  const bodyEl = root.querySelector('[data-ctx-body]');
  const syncTabs = () => {
    const gitBtn = root.querySelector('[data-ctx-tab="git"]');
    if (gitBtn) {
      gitBtn.hidden = !data?.git;
      gitBtn.innerHTML = data?.git?.dirty ? `Git <span class="tab-n">${data.git.dirty}</span>` : 'Git';
    }
    if (!data?.git && activeTab === 'git') activeTab = 'sessions';
    root.querySelectorAll('[data-ctx-tab]').forEach((x) => x.classList.toggle('on', x.dataset.ctxTab === activeTab));
  };
  root.querySelector('[data-ctx-close]').onclick = () => opts.onClose?.();
  // Switch the panel to another project without needing an open session there
  root.querySelector('[data-ctx-switch]').onclick = async () => {
    let all = null;
    const pid = await searchPick(t('프로젝트 선택'), {
      placeholder: t('프로젝트 이름·경로 검색'),
      current: projectId,
      load: async (q) => {
        all ||= (await api('/api/projects')).items || [];
        const needle = q.toLowerCase();
        return all
          .filter((x) => (needle ? `${x.name} ${x.path || ''}`.toLowerCase().includes(needle) : (!x.archived && !x.missing) || x.id === projectId))
          .map((x) => ({ value: x.id, icon: glyph(x.pinned ? 'pin' : 'folder'), label: x.name, desc: `${x.path || ''}${x.missing ? ` · ${t('폴더 없음')}` : ''}${x.lastActivity ? ` · ${ago(x.lastActivity)}` : ''}` }));
      },
    });
    if (pid && pid !== projectId && !destroyed) opts.onSwitchProject?.(pid);
  };
  root.querySelectorAll('[data-ctx-tab]').forEach((b) => {
    b.onclick = () => {
      activeTab = b.dataset.ctxTab;
      opts.onTabChange?.(activeTab);
      syncTabs();
      renderTab();
    };
  });

  const renderTab = () => {
    if (destroyed || !bodyEl || !data) return;
    const p = data.project;
    if (activeTab === 'sessions') {
      const list = data.sessions || [];
      bodyEl.innerHTML = `${p.missing ? `<div class="banner" style="margin-bottom:8px">${t('이 폴더는 현재 디스크에 없어요. 이전 세션 기록만 볼 수 있어요')}</div>` : `<div style="display:flex;gap:6px"><button type="button" class="btn sm primary block" data-dnew>${ICON.plus}${t('이 프로젝트에 새 세션')}</button></div>`}
        <div class="card list" data-dsessions>${list.map((s) => {
          const isOpen = openKeys.has(`${s.tool}:${s.id}`);
          return `<div class="srow${isOpen ? ' is-open' : ''}" data-ds-tool="${esc(s.tool)}" data-ds-id="${esc(s.id)}" style="cursor:pointer">
            <div class="tool-avatar ${s.tool}">${TOOL[s.tool]?.short || '?'}${s.live ? `<i class="live-dot ${s.running || s.terminal === 'busy' ? 'busy' : ''}"></i>` : ''}</div>
            <div class="body">
              <div class="t"><span class="tt">${esc(s.title)}</span>${isOpen ? `<span class="flag run">${t('열림')}</span>` : ''}</div>
              <div class="m"><span>${TOOL[s.tool]?.name || s.tool}</span><span>· ${ago(s.updated)}</span>${s.running ? `<span class="flag run">${t('응답 중')}</span>` : ''}</div>
            </div>
            <span class="srow-acts"><button type="button" class="srow-split" data-ds-split title="${t('옆 창에 분할 열기')}" aria-label="${t('옆 창에 분할 열기')}">${WS_ICON.split}</button></span>
          </div>`;
        }).join('') || `<div class="empty">${t('세션이 없어요')}</div>`}</div>`;
      const dnew = bodyEl.querySelector('[data-dnew]');
      if (dnew) dnew.onclick = () => opts.onNewSession?.(p.path);
      bodyEl.querySelectorAll('[data-ds-id]').forEach((row) => {
        row.onclick = (e) => {
          const sp = e.target.closest?.('[data-ds-split]');
          if (sp || e.metaKey || e.ctrlKey) {
            e.stopPropagation();
            opts.onSplitSession?.(row.dataset.dsTool, row.dataset.dsId);
          } else {
            opts.onOpenSession?.(row.dataset.dsTool, row.dataset.dsId);
          }
        };
      });
    } else if (activeTab === 'memory') {
      bodyEl.innerHTML = `<div class="section" data-dnote><div class="section-h"><h2>${t('메모')}</h2></div>
          ${p.note ? `<button type="button" class="card memo" data-dnotecard>${esc(p.note)}</button>` : `<button type="button" class="memo-empty" data-dnotecard>${glyph('doc', 'inl')}${t('메모 남기기')}</button>`}
        </div><div data-dmem></div>`;
      const noteBtn = bodyEl.querySelector('[data-dnotecard]');
      if (noteBtn) {
        noteBtn.onclick = async () => {
          const val = await promptSheet(t('메모'), p.note || '', { multiline: true, placeholder: t('예) 결제 붙이기 전에 약관 먼저 정리') });
          if (val === undefined || val === (p.note || '')) return;
          await api(`/api/projects/${encodeURIComponent(projectId)}/meta`, { body: { note: val } });
          toast(t('메모를 저장했어요'));
          load();
        };
      }
      renderMemoryPanel(bodyEl.querySelector('[data-dmem]'), p.id);
    } else if (activeTab === 'git') {
      const repo = (data.services || []).find((x) => REPO_KINDS.has(x.kind));
      const workAreas = data.workAreas || [];
      const area = gitSel.area && gitSel.git && workAreas.some((a) => a.path === gitSel.area) ? gitSel.area : '';
      const shown = area ? gitSel.git : data.git;
      bodyEl.innerHTML = gitPanelHtml(shown, { repo, workAreas, activeArea: area, rootGit: data.git, repoSync: data.repoSync || null });
      bindGitPanel(bodyEl.querySelector('#pgit'), { projectId: p.id, path: p.path, sessions: data.sessions, git: shown, rootGit: data.git, repoSync: data.repoSync || null, areaPath: area, repo, workAreas },
        () => load({ fresh: true }), (a, g) => { gitSel = { area: a, git: g || null }; });
    } else if (activeTab === 'env') {
      const srvHtml = data.servers?.length ? `<div class="section" data-dsrv><div class="section-h"><h2>${t('개발 서버')}</h2><span class="count">${data.servers.filter((x) => x.running).length}/${data.servers.length}</span><button type="button" class="more" data-srv-add>+ ${t('띄우기')}</button></div>
        <div class="card list">${data.servers.map((x) => serverRow(x, { showProject: false })).join('')}</div></div>` : '';
      bodyEl.innerHTML = `${srvHtml}${servicesHtml(data.services)}<div class="section" data-dskills></div><div class="section" data-dmcp></div>`;
      if (bodyEl.querySelector('[data-dsrv]')) {
        bindServers(bodyEl.querySelector('[data-dsrv]'), () => load());
        bodyEl.querySelector('[data-srv-add]')?.addEventListener('click', () => openAddServerSheet({ cwd: p.path, runningPorts: (data.servers || []).filter((x) => x.running).map((x) => x.port) }, () => load()));
      }
      bindServices(bodyEl.querySelector('#psvc'), p.id, () => load());
      loadProjectSkills(bodyEl.querySelector('[data-dskills]'), p);
      loadProjectMcp(bodyEl.querySelector('[data-dmcp]'), p.path, p.id);
    }
  };

  const load = async ({ fresh = false } = {}) => {
    try {
      const d = await api(`/api/projects/${encodeURIComponent(projectId)}${fresh ? '?fresh=1' : ''}`);
      if (destroyed) return;
      if (gitSel.area && !(d.workAreas || []).some((a) => a.path === gitSel.area)) gitSel = { area: '', git: null };
      if (gitSel.area) {
        try { gitSel.git = (await api(`/api/projects/${encodeURIComponent(projectId)}/git?area=${encodeURIComponent(gitSel.area)}${fresh ? '&fresh=1' : ''}`)).git; }
        catch { gitSel = { area: '', git: null }; }
        if (destroyed) return;
      }
      data = d;
      root.querySelector('[data-ctx-name]').textContent = d.project.name;
      root.querySelector('[data-ctx-path]').textContent = shortPath(d.project.path);
      syncTabs();
      renderTab();
    } catch (e) {
      if (!destroyed && bodyEl) bodyEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  };
  load();

  return {
    syncOpenKeys(keys) {
      openKeys = keys || new Set();
      if (activeTab === 'sessions' && data) renderTab();
    },
    destroy() { destroyed = true; },
  };
}

// ---------------------------------------------------------------- SESSIONS
async function viewSessions(_, params) {
  const v = shell({ title: t('세션'), right: `<a class="icon-btn" href="#/boxes" aria-label="${t('보관함')}" title="${t('보관함')}">${ICON.box}</a><button class="btn sm ghost" id="selbtn">${t('선택')}</button>` });
  let selecting = false;
  const sel = new Set();
  const f = { tool: '', hidden: false, ...store.get('sfilter', {}) };
  if (f.tool && !TOOL[f.tool]) f.tool = '';
  f.automated = params?.get('auto') === '1'; // opened from the Home widget's "all" link; never sticky
  const seenTools = new Set();
  let q = sessionStorage.getItem('sq') || '';
  let offset = 0, items = [], total = 0;
  v.innerHTML = `
    <label class="search">${ICON.search}<input id="sq" type="search" placeholder="${t('제목·대화 내용·폴더 검색')}" value="${esc(q)}" autocomplete="off"></label>
    <div class="chips" id="sf"></div>
    ${f.automated ? `<div class="banner" style="margin-top:10px"><span>${t('자동·외부 실행 세션만 보고 있어요')}</span><a class="btn sm" href="#/sessions">${t('전체 보기')}</a></div>` : ''}
    <div id="slist" style="margin-top:12px"></div>
    <div class="bulkbar" id="sbar" hidden><button class="btn sm ghost" id="sall">${t('전체 선택')}</button><span>${t('{n}개 선택', { n: '<b id="scount">0</b>' })}</span><button class="btn sm" id="shide"></button><button class="btn primary danger-fill" id="strash">${t('휴지통으로')}</button></div>`;
  const drawChips = () => {
    $('#sf').innerHTML = [['', t('전체')], ...TOOL_IDS().filter((k) => k === f.tool || seenTools.has(k) || INSTALLED().includes(k)).map((k) => [k, TOOL[k].name])]
      .map(([k, l]) => `<button class="chip ${f.tool === k ? 'on' : ''}" data-tool="${k}">${l}</button>`).join('')
      + `<button class="chip ${f.hidden ? 'on' : ''}" data-tg="hidden">${t('숨긴 세션')}</button><a class="chip" href="#/cleanup">${t('🧹 정리하기')}</a>`;
    $$('[data-tool]', v).forEach((b) => (b.onclick = () => { f.tool = b.dataset.tool; reload(); }));
    $$('[data-tg]', v).forEach((b) => (b.onclick = () => { f[b.dataset.tg] = !f[b.dataset.tg]; reload(); }));
  };
  const fetchPage = async () => {
    const sp = new URLSearchParams({ offset, limit: 50 });
    if (q) sp.set('q', q);
    if (f.tool) sp.set('tool', f.tool);
    if (f.hidden) sp.set('hidden', '1');
    if (f.automated) sp.set('automated', '1');
    const d = await api('/api/sessions?' + sp);
    total = d.total; items = offset ? items.concat(d.items) : d.items;
    for (const s of d.items) seenTools.add(s.tool); // history from a CLI that's since been uninstalled still gets a chip
  };
  const draw = () => {
    if (!v.isConnected) return;
    $('#slist').innerHTML = items.length
      ? `<div class="small muted" style="margin:0 2px 8px">${t('{n}개', { n: total })}</div><div class="card list">${items.map((s) => (selecting ? selRow(s) : sessionRow(s))).join('')}</div>
         ${items.length < total ? `<button class="btn block ghost" id="smore" style="margin-top:10px">${t('더 보기')}</button>` : ''}`
      : `<div class="empty"><b>${q ? t('검색 결과가 없어요') : f.hidden ? t('숨긴 세션이 없어요') : t('세션이 없어요')}</b></div>`;
    const more = $('#smore'); if (more) more.onclick = async () => { offset += 50; await fetchPage(); if (v.isConnected) { remember({ soff: offset }); draw(); } };
    if (!selecting) attachLongPress($('#slist'));
    $$('[data-k]', v).forEach((c) => { c.checked = sel.has(c.dataset.k); c.onchange = () => { c.checked ? sel.add(c.dataset.k) : sel.delete(c.dataset.k); drawBar(); }; });
    drawBar();
  };
  const drawBar = () => { $('#sbar').hidden = !selecting; $('#scount').textContent = sel.size; $('#strash').disabled = !sel.size; $('#shide').disabled = !sel.size; $('#shide').textContent = f.hidden ? t('다시 보이기') : t('숨기기'); };
  $('#selbtn').onclick = () => { selecting = !selecting; sel.clear(); $('#selbtn').textContent = selecting ? t('완료') : t('선택'); document.body.classList.toggle('selecting', selecting); draw(); };
  $('#sall').onclick = () => { const all = items.filter((s) => !s.live).every((s) => sel.has(s.key)); for (const s of items) if (!s.live) all ? sel.delete(s.key) : sel.add(s.key); draw(); };
  $('#strash').onclick = async () => {
    if (!(await trashMany([...sel]))) return;
    sel.clear(); await reload();
  };
  $('#shide').onclick = async () => {
    if (!(await hideMany([...sel], !f.hidden))) return;
    sel.clear(); await reload();
  };
  let searchTimer;
  G.cleanup = () => {
    clearTimeout(searchTimer);
    document.body.classList.remove('selecting');
  };
  let reach = G.restore.soff || 0; // Back from a chat: load as far as you had scrolled with 더 보기
  const reload = async () => {
    store.set('sfilter', f); drawChips(); offset = 0; await fetchPage();
    while (offset < reach && items.length < total) { offset += 50; await fetchPage(); }
    if (!v.isConnected) return;
    if (!reach) remember({ soff: 0 });
    reach = 0;
    drawChips(); draw();
  };
  $('#sq').oninput = (e) => {
    clearTimeout(searchTimer);
    const query = e.target.value.trim();
    sessionStorage.setItem('sq', query);
    searchTimer = setTimeout(() => { q = query; reload(); }, 220);
  };
  await reload();
}

// ---------------------------------------------------------------- BOXES
// Saved keyword views, like mail folders: a session whose title or first message has one of the keywords
// shows up in the box. Nothing is hidden anywhere else. Server side: server/boxes.js.

/** Create or edit a box. Resolves the saved box, 'deleted', or undefined (cancelled). */
function boxSheet(box = null) {
  const kws = [...(box?.keywords || [])];
  return sheet({
    title: box ? t('보관함 편집') : t('새 보관함'),
    body: `<div class="boxform">
      <label>${t('이름')}<input type="text" data-name maxlength="40" value="${esc(box?.name || '')}" placeholder="${t('예) 매일 리포트')}"></label>
      <div class="boxform-l">${t('키워드')}</div>
      <div class="kwadd"><input type="text" data-kw maxlength="60" placeholder="${t('키워드를 적고 추가를 누르세요')}" enterkeyhint="done"><button class="btn sm" data-add>${t('추가')}</button></div>
      <div class="kwchips" data-chips></div>
      <p class="small muted">${t('제목이나 첫 메시지에 키워드가 하나라도 들어 있는 세션이 여기에 모여요. 다른 화면에서 숨겨지지는 않아요.')}</p>
    </div>`,
    footer: `${box ? `<button class="btn ghost danger" data-del>${t('삭제')}</button>` : ''}<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${t('저장')}</button>`,
    onMount: (el, close) => {
      const name = $('[data-name]', el), kw = $('[data-kw]', el), chips = $('[data-chips]', el);
      const draw = () => {
        chips.innerHTML = kws.length
          ? kws.map((k, i) => `<span class="kwchip">${esc(k)}<button data-rm="${i}" aria-label="${t('빼기')}">${ICON.x}</button></span>`).join('')
          : `<span class="small muted">${t('아직 키워드가 없어요')}</span>`;
        $$('[data-rm]', chips).forEach((b) => (b.onclick = () => { kws.splice(+b.dataset.rm, 1); draw(); }));
      };
      const add = () => {
        const k = kw.value.trim();
        if (!k) return;
        if (!kws.some((x) => x.toLowerCase() === k.toLowerCase())) kws.push(k);
        kw.value = ''; draw(); kw.focus();
      };
      draw();
      setTimeout(() => (box ? kw : name).focus(), 250);
      $('[data-add]', el).onclick = add;
      kw.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } }; // not mid-way through a Korean syllable
      $('[data-x]', el).onclick = () => close(undefined);
      $('[data-ok]', el).onclick = async () => {
        add(); // a keyword typed but not added yet still counts
        if (!name.value.trim()) { toast(t('이름을 적어주세요'), true); name.focus(); return; }
        if (!kws.length) { toast(t('키워드를 하나 이상 넣어주세요'), true); kw.focus(); return; }
        try { close(await api('/api/boxes', { body: { id: box?.id, name: name.value, keywords: kws } })); }
        catch (e) { toast(e.message, true); }
      };
      const del = $('[data-del]', el);
      if (del) del.onclick = async () => {
        const ok = await pick(t('「{name}」 보관함을 지울까요?', { name: box.name }), [{ value: true, label: t('지우기'), desc: t('세션은 지워지지 않아요'), danger: true }, { value: false, label: t('취소') }]);
        if (!ok) return;
        await api(`/api/boxes/${encodeURIComponent(box.id)}`, { method: 'DELETE' });
        close('deleted');
      };
    },
  });
}

async function viewBoxes() {
  const v = shell({ title: t('보관함'), fab: false, right: `<a class="icon-btn" href="#/sessions" aria-label="${t('목록')}">${ICON.back}</a>` });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:120px"></div></div>';
  const d = await api('/api/boxes');
  if (!v.isConnected) return;
  v.innerHTML = `
    <div class="section"><p class="small muted" style="margin:0 2px">${t('키워드로 세션을 모아 보는 곳이에요. 주기적으로 도는 작업이 언제 돌았고 결과가 어땠는지 가끔 확인할 때 좋아요.')}</p></div>
    <div class="section">${d.items.length ? `<div class="list">${d.items.map((b) => `
      <a class="card boxrow" href="#/box/${encodeURIComponent(b.id)}">
        <div class="top"><span class="name">🗂 ${esc(b.name)}</span><span class="n">${t('{n}개', { n: b.n })}</span></div>
        <div class="kws">${b.keywords.map((k) => `<span class="kwchip sm">${esc(k)}</span>`).join('')}</div>
        <div class="meta">${b.last ? t('마지막 {ago}', { ago: ago(b.last) }) : t('아직 모인 세션이 없어요')}</div>
      </a>`).join('')}</div>` : `<div class="card empty"><b>${t('보관함이 없어요')}</b>${t('예) 매일 도는 리포트의 키워드로 보관함을 만들어 보세요')}</div>`}</div>
    <div class="section"><button class="btn block" id="bnew">＋ ${t('새 보관함')}</button></div>`;
  $('#bnew').onclick = async () => {
    const r = await boxSheet();
    if (r?.id) location.hash = `#/box/${encodeURIComponent(r.id)}`;
  };
}

async function viewBox([id]) {
  const v = shell({ title: t('보관함'), fab: false, right: `<button class="icon-btn" id="bedit" aria-label="${t('편집')}">${glyph('edit')}</button><a class="icon-btn" href="#/boxes" aria-label="${t('목록')}">${ICON.back}</a>` });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:160px"></div></div>';
  const d = await api(`/api/boxes/${encodeURIComponent(id)}`);
  if (!v.isConnected) return;
  $('.topbar h1').textContent = `🗂 ${d.box.name}`;
  $('#bedit').onclick = async () => {
    const r = await boxSheet(d.box);
    if (r === 'deleted') { toast(t('보관함을 지웠어요')); location.hash = '#/boxes'; }
    else if (r) { toast(t('보관함을 저장했어요')); render(); }
  };
  // per local day, newest first
  const dayKey = (ts) => { const x = new Date(ts); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };
  const today0 = new Date().setHours(0, 0, 0, 0);
  const yest0 = (() => { const x = new Date(today0); x.setDate(x.getDate() - 1); return x.getTime(); })();
  const DAYS = 14, days = [];
  for (let i = DAYS - 1; i >= 0; i--) { const d0 = new Date(today0); d0.setDate(d0.getDate() - i); days.push({ key: dayKey(d0), at: d0.getTime(), n: 0 }); }
  const byKey = new Map(days.map((x) => [x.key, x]));
  for (const ts of d.times) { const x = byKey.get(dayKey(ts)); if (x) x.n++; }
  const max = Math.max(1, ...days.map((x) => x.n));
  const dayLabel = (at) => (at === today0 ? t('오늘') : at === yest0 ? t('어제') : new Date(at).toLocaleDateString(LOCALE, { month: 'short', day: 'numeric', weekday: 'short' }));
  const short = (at) => new Date(at).toLocaleDateString(LOCALE, { month: 'numeric', day: 'numeric' });
  const sum14 = days.reduce((a, x) => a + x.n, 0);
  const todayN = days[DAYS - 1].n;
  const groups = [];
  for (const s of d.items) {
    const k = dayKey(s.updated);
    if (groups[groups.length - 1]?.key !== k) groups.push({ key: k, at: new Date(s.updated).setHours(0, 0, 0, 0), items: [] });
    groups[groups.length - 1].items.push(s);
  }
  v.innerHTML = `
    <div class="section"><div class="kws">${d.box.keywords.map((k) => `<span class="kwchip sm">${esc(k)}</span>`).join('')}</div></div>
    <div class="stats">
      <div class="card stat"><div class="v">${d.total}</div><div class="l">${t('전체')}</div></div>
      <div class="card stat"><div class="v">${todayN}</div><div class="l">${t('오늘')}</div></div>
      <div class="card stat"><div class="v">${d.items[0] ? esc(ago(d.items[0].updated)) : '–'}</div><div class="l">${t('마지막')}</div></div>
    </div>
    <div class="section"><div class="card boxchart-card">
      <div class="boxchart-h"><b>${t('최근 14일')}</b><span id="bread">${t('{n}개', { n: sum14 })}</span></div>
      <div class="boxchart" role="img" aria-label="${esc(days.map((x) => `${short(x.at)} ${x.n}`).join(', '))}">${days.map((x) => `
        <button class="bcol ${x.n ? '' : 'zero'}" data-day="${x.key}" title="${esc(`${dayLabel(x.at)} · ${t('{n}개', { n: x.n })}`)}"><i style="height:${x.n ? Math.max(6, Math.round((x.n / max) * 100)) : 0}%"></i></button>`).join('')}</div>
      <div class="boxchart-x"><span>${short(days[0].at)}</span><span>${t('오늘')}</span></div>
    </div></div>
    ${groups.length ? groups.map((g) => `<div class="section" id="day-${g.key}"><div class="section-h"><h2>${esc(dayLabel(g.at))}</h2><span class="count">${g.items.length}</span></div>
      <div class="card list">${g.items.map((s) => sessionRow(s)).join('')}</div></div>`).join('')
      : `<div class="section"><div class="card empty"><b>${t('아직 모인 세션이 없어요')}</b>${t('키워드가 제목이나 첫 메시지에 들어 있는 세션이 생기면 여기에 보여요')}</div></div>`}
    ${d.total > d.items.length ? `<div class="section small muted" style="text-align:center">${t('최근 {n}개만 보여요', { n: d.items.length })}</div>` : ''}`;
  // tap a bar: read its count, and jump to that day's sessions
  $$('.boxchart .bcol', v).forEach((b) => (b.onclick = () => {
    const x = byKey.get(b.dataset.day);
    $$('.boxchart .bcol', v).forEach((o) => o.classList.toggle('on', o === b));
    $('#bread').textContent = `${dayLabel(x.at)} · ${t('{n}개', { n: x.n })}`;
    document.getElementById(`day-${x.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $$('.card.list', v).forEach(attachLongPress);
}

function attachLongPress(root) {
  let timer = null, fired = false;
  root.addEventListener('touchstart', (e) => {
    const a = e.target.closest('a.srow'); if (!a) return;
    fired = false;
    timer = setTimeout(() => { fired = true; navigator.vibrate?.(10); sessionMenuFromHref(a.getAttribute('href')); }, 480);
  }, { passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach((ev) => root.addEventListener(ev, () => clearTimeout(timer), { passive: true }));
  root.addEventListener('click', (e) => { if (fired) { e.preventDefault(); fired = false; } }, true);
  root.addEventListener('contextmenu', (e) => { const a = e.target.closest('a.srow'); if (a) { e.preventDefault(); sessionMenuFromHref(a.getAttribute('href')); } });
}
async function sessionMenuFromHref(href) {
  const m = href.match(/#\/s\/(\w+)\/(.+)$/); if (!m) return;
  const tool = m[1], id = decodeURIComponent(m[2]);
  const d = await api(`/api/sessions/${tool}/${encodeURIComponent(id)}?limit=1&seen=0`);
  await sessionMenu(d.session, () => render());
}
async function sessionMenu(s, after, { onTrashed } = {}) {
  const canSaveMem = Boolean(s.project && G.state?.settings?.sharedMemory !== false);
  const gone = Boolean(s.workspace?.gone);
  const folderMissing = !gone && Boolean(s.folderMissing);
  const readOnly = gone || folderMissing;
  const act = await pick(s.title, [
    ...(canSaveMem ? [{ value: 'saveMemory', icon: glyph('brain'), label: t('공유 메모리에 저장'), desc: t('지금까지의 대화를 AI가 정리해 프로젝트 공유 메모리에 반영해요') }] : []),
    { value: 'notify', icon: glyph(s.notify < 0 ? 'bell' : 'bellOff'), label: s.notify < 0 ? t('이 세션 알림 다시 켜기') : t('이 세션 알림 끄기'), desc: s.notify < 0 ? t('응답이 끝날 때마다 다시 알려줘요') : t('응답이 끝나도 폰·PC로 알리지 않아요 (알림함에는 남아요)') },
    ...(!readOnly && routinesOn() ? [{ value: 'routine', icon: glyph('steps'), label: t('루틴 실행'), desc: t('저장한 CLI·모델·프롬프트 루틴을 이 작업 폴더·세션으로 실행해요') }] : []),
    ...(!readOnly ? [{ value: 'schedule', icon: glyph('clock'), label: t('메시지 예약'), desc: t('한도가 풀리면 바로, 또는 정한 시각에 이 세션으로 보내요') }] : []),
    ...(!folderMissing ? [{
      value: 'newhere',
      icon: glyph(s.workspace && !gone ? 'branch' : 'plus'),
      label: s.workspace && !gone ? t('이 작업 공간에서 새 세션') : t('이 프로젝트에서 새 세션'),
      desc: gone
        ? t('원래 프로젝트에서 원하는 CLI로 새 작업을 시작해요')
        : s.workspace
          ? t('{branch} 작업 공간에서 원하는 CLI로 새 작업을 시작해요 (맥락은 넘기지 않아요)', { branch: s.workspace.current || s.workspace.branch })
          : t('같은 폴더에서 원하는 CLI로 새 작업을 시작해요 (맥락은 넘기지 않아요)'),
    }] : []),
    // the folder this chat really works in: its own work area if it has one
    ...(!readOnly && ON_THIS_PC && (s.cwd || s.project) ? [{
      value: 'vscode',
      icon: glyph('code'),
      label: s.workspace ? t('VS Code로 작업 공간 열기') : t('VS Code로 프로젝트 열기'),
      desc: s.workspace ? `${s.workspace.current || s.workspace.branch} · ${s.cwd}` : (s.cwd || s.project),
    }] : []),
    ...(!readOnly && (s.cwd || s.project) ? [{ value: 'terminal', icon: glyph('terminal'), label: t('이 폴더에서 터미널 열기'), desc: s.cwd || s.project }] : []),
    { value: 'mcp', icon: glyph('plug'), label: t('MCP 서버 보기'), desc: t('이 세션이 불러오는 MCP와 실제로 호출한 도구') },
    { value: 'move', icon: glyph('folder'), label: t('작업 폴더 옮기기'), desc: s.moved ? t('지금: {p}', { p: s.cwd }) : t('실제 작업하는 프로젝트 폴더로 이 세션을 옮겨요') },
    ...(!readOnly && !s.workspace && s.cwd && s.inGit !== false ? [{ value: 'wsSplit', icon: glyph('branch'), label: t('새 작업 공간으로 분리'), desc: t('이 대화를 별도 폴더·브랜치로 옮겨서 다른 AI와 섞이지 않게 이어가요') }] : []),
    ...(!readOnly && s.workspace?.moved && !s.workspace.inferred ? [{ value: 'wsResolve', icon: glyph('alert'), label: t('브랜치 변경 정리'), desc: t('{branch} → {current} 전환을 정리해요', { branch: s.workspace.branch, current: s.workspace.current }) }] : []),
    ...(!readOnly && s.workspace && !s.workspace.inferred ? [{ value: 'wsRemove', icon: glyph('trash'), label: t('작업 공간 정리'), desc: t('{branch} 폴더와 브랜치를 정리해요', { branch: s.workspace.current || s.workspace.branch }), danger: true }] : []),
    ...(!readOnly ? [{ value: 'handoff', icon: glyph('shuffle'), label: t('다른 CLI로 이어가기'), desc: t('지금까지의 맥락을 넘겨서 다른 도구로 이어가요') }] : []),
    { value: 'pin', icon: glyph('pin'), label: s.pinned ? t('고정 해제') : t('고정') },
    { value: 'rename', icon: glyph('edit'), label: t('이름 바꾸기') },
    { value: 'project', icon: glyph('folder'), label: t('프로젝트 보기'), desc: shortPath(s.project || s.cwd) },
    { value: 'hide', icon: glyph('eyeOff'), label: s.hidden ? t('숨김 해제') : t('목록에서 숨기기') },
    { value: 'trash', icon: glyph('trash'), label: t('휴지통으로'), desc: t('세션 파일을 휴지통으로 옮겨요 (30일 안에 되살리기 가능)'), danger: true },
  ]);
  const meta = (body) => api(`/api/sessions/${s.tool}/${encodeURIComponent(s.id)}/meta`, { body });
  if (act === 'saveMemory') {
    toast(t('대화를 정리해 공유 메모리에 저장하는 중이에요…'));
    try {
      const r = await api(`/api/sessions/${s.tool}/${encodeURIComponent(s.id)}/memory`, { method: 'POST' });
      toast(r.changed ? t('공유 메모리에 {n}건을 반영했어요', { n: r.changed }) : t('이미 모두 반영돼 있어요'));
      memoryChip(s);
    } catch (e) { toast(e.message, true); }
    return;
  }
  else if (act === 'pin') { await meta({ pinned: !s.pinned }); toast(s.pinned ? t('고정을 풀었어요') : t('고정했어요')); }
  else if (act === 'hide') { await meta({ hidden: !s.hidden }); toast(s.hidden ? t('다시 보이게 했어요') : t('숨겼어요 (세션 탭 「숨긴 세션」에서 볼 수 있어요)')); }
  else if (act === 'rename') { const n = await promptSheet(t('세션 이름 (Baton에서만 보여요)'), s.title); if (n === undefined) return; await meta({ title: n || null }); }
  else if (act === 'project') { if (s.project) location.hash = `#/p/${encodeURIComponent(s.project)}`; return; }
  else if (act === 'notify') { await meta({ notify: s.notify < 0 ? 0 : -1 }); toast(s.notify < 0 ? t('알림을 다시 켰어요') : t('이 세션 알림을 껐어요')); }
  else if (act === 'newhere') { await newSessionHere(s); return; }
  else if (act === 'routine') { await ROUTINES.pickAndRunRoutine({ cwd: s.cwd || s.project, sessionKey: s.key, project: s.project }); return; }
  else if (act === 'schedule') { if (await scheduleSheet(s)) after?.(); return; }
  else if (act === 'mcp') { await mcpSessionSheet(s); return; }
  else if (act === 'vscode') { await openInVscode(s.cwd || s.project); return; }
  else if (act === 'terminal') { await TERM.open(s.cwd || s.project); return; }
  else if (act === 'move') { if (await moveSessionSheet(s)) after?.(); return; }
  else if (act === 'wsSplit') { splitWorkspaceSheet(s, () => after?.()); return; }
  else if (act === 'wsResolve') { resolveMovedWorkspaceSheet(s.workspace, () => after?.()); return; }
  else if (act === 'wsRemove') { removeWorkspaceSheet(s.workspace, () => after?.()); return; }
  else if (act === 'handoff') { const d = await api(`/api/sessions/${s.tool}/${encodeURIComponent(s.id)}?limit=1&seen=0`).catch(() => ({})); await handoffSheet(s, d.links); return; }
  else if (act === 'trash') { if (await trashOne(s)) { if (onTrashed) onTrashed(); else after?.(); } return; }
  else return;
  after?.();
}

// ---------------------------------------------------------------- CHAT
function groupMessages(msgs) {
  const out = [];
  for (const m of msgs) {
    if (m.role === 'tool' || m.role === 'thinking') {
      const last = out[out.length - 1];
      if (last?.kind === 'tools') last.items.push(m);
      else out.push({ kind: 'tools', items: [m] });
    } else out.push({ kind: 'msg', m });
  }
  return out;
}
/** mcp__context7__resolve-library-id -> plug icon + "context7 · resolve-library-id" (escaped HTML). */
function toolLabel(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(name || ''));
  if (!m) return esc(name);
  const server = m[1].startsWith('claude_ai_') ? `claude.ai ${m[1].slice(10).replace(/_/g, ' ')}` : m[1];
  return `${glyph('plug', 'inl')}${esc(server)} <span class="muted">· ${esc(m[2])}</span>`;
}
function toolsHtml(items, open = false) {
  const tools = items.filter((x) => x.role === 'tool');
  const thinks = items.filter((x) => x.role === 'thinking');
  if (!tools.length && thinks.length) {
    return thinks.map((th) => `<details class="thinking"><summary>${glyph('thought', 'inl')}${t('생각 과정')}</summary><div class="tx">${esc(th.text)}</div></details>`).join('');
  }
  const names = [...new Set(tools.map((x) => x.tool.name.replace(/^mcp__(.+?)__(.+)$/, (m, a, b) => `${a.replace(/^claude_ai_/, '')}.${b}`)))];
  const errs = tools.filter((x) => x.tool.error).length;
  return `<details class="tools" ${open ? 'open' : ''}><summary><span>${glyph('wrenchSm', 'inl')}${t('도구 {n}회', { n: tools.length })}</span><span class="names">${esc(names.slice(0, 4).join(', '))}${errs ? ` · ${t('오류 {n}', { n: errs })}` : ''}</span><span class="chev">${ICON.chev}</span></summary>
    ${items.map((it) => it.role === 'thinking'
      ? `<details class="tool-item"><summary><span class="tn">${glyph('thought', 'inl')}${t('생각')}</span><span class="ts">${esc(it.text.slice(0, 100))}</span></summary><pre>${esc(it.text)}</pre></details>`
      : `<details class="tool-item ${it.tool.error ? 'err' : ''}"><summary><span class="tn">${toolLabel(it.tool.name)}</span><span class="ts">${esc(it.tool.summary || '')}</span></summary>
        ${it.tool.input ? `<div class="lbl">${t('입력')}</div><pre>${esc(typeof it.tool.input === 'string' ? it.tool.input : JSON.stringify(it.tool.input, null, 2))}</pre>` : ''}
        ${it.tool.output ? `<div class="lbl">${t('결과')}</div><pre>${esc(it.tool.output)}</pre>` : ''}</details>`).join('')}
  </details>`;
}
function msgsHtml(msgs) {
  return groupMessages(msgs).map((g) => {
    if (g.kind === 'tools') return toolsHtml(g.items);
    const m = g.m;
    if (m.role === 'user') {
      // Baton handoff prompts: show a compact marker + the user's actual request
      const h = String(m.text).match(/^(?:You are continuing a session handed over from (.+?) \(|While you were paused, this work continued in another agent \((.+?)\))[\s\S]*?`([^`]+)`[\s\S]*?User's request: ([\s\S]*)$/);
      const handoff = h ? `<div class="handoff-mark">🔀 ${t('{name}에서 넘겨받음', { name: esc(h[1] || h[2]) })} · <code>${esc(h[3])}</code></div>` : '';
      const photos = (m.imageUrls || []).filter((url) => /^\/api\/sessions\/claude\/[^/]+\/images\/[\d.a-f]+$/.test(url));
      return `${handoff}<div class="msg-user">${photos.length ? `<div class="uimgs">${photos.map((url) => `<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" loading="lazy" decoding="async" width="84" height="84" alt="${t('첨부 이미지')}"></a>`).join('')}</div>` : ''}${esc(h ? h[4].trim() : m.text)}${m.images ? `<div class="imgs">${t('🖼 사진 {n}장', { n: m.images })}</div>` : ''}</div>`;
    }
    if (m.role === 'assistant') return `<div class="msg-ai">${md(m.text)}</div>`;
    return `<div class="msg-sys">${esc(m.text)}</div>`;
  }).join('');
}

/** Persisted non-blocking MCP `ask_user` card: submits answers with requestId as the next turn, or dismisses safely. */
function pendingAskCard(pending, sendText, dismissAsk) {
  const qs = pending?.questions || [];
  const reqId = pending?.requestId || '';
  const card = askPager(qs, {
    onSubmit: async (ans) => {
      if (!ans) {
        const ok = await dismissAsk?.(reqId);
        if (ok) card.remove();
        return Boolean(ok);
      }
      const msg = qs.length === 1
        ? String(ans[qs[0].question] || '')
        : qs.map((q, i) => (ans[q.question] ? `${i + 1}. ${q.question}\n→ ${ans[q.question]}` : '')).filter(Boolean).join('\n\n');
      if (!msg.trim()) return false;
      const ok = await sendText(msg, reqId);
      if (ok) card.remove();
      return ok;
    },
  });
  card.classList.add('ask-mcp-card');
  return card;
}

/** The pager for questions asked in plain text; the answers go back as one ordinary message. */
function textAskCard(qs, sendText) {
  const card = askPager(qs.map((q) => ({ question: q.question, header: '', multiSelect: false, options: q.options.map((o) => ({ label: o.label, description: o.full !== o.label ? o.full : '' })) })), {
    onSubmit: async (ans) => {
      if (!ans) { card.remove(); return true; }
      const msg = qs.map((q, i) => (ans[q.question] ? `${i + 1}. ${q.question}\n→ ${ans[q.question]}` : '')).filter(Boolean).join('\n\n');
      const ok = await sendText(msg);
      if (ok) card.remove();
      return ok;
    },
  });
  card.classList.add('ask-text-card');
  return card;
}

const PERM_RANK = { plan: 0, 'sandbox-offline': 1, auto: 2, full: 3 };
/** Clear a legacy unpinned prefs:<tool>.perm only when the new target is narrower or equal (never silently widening). */
function releaseLegacyPermIfNarrower(tool, targetPerm) {
  const raw = rawComposerPrefs(tool);
  if (!raw.perm || raw.permPinned) return false;
  const curRank = PERM_RANK[raw.perm];
  const nextRank = PERM_RANK[targetPerm];
  if (typeof curRank === 'number' && typeof nextRank === 'number' && nextRank < curRank) {
    delete raw.perm;
    store.set(`prefs:${tool}`, raw);
    return true;
  }
  return false;
}
// prefs:<tool> = the latest pick, used by new chats. session-prefs:<tool>:<id> = what that session last used,
// so a change in one chat never changes the buttons (or the next send) of another chat that already ran.
const sessionPrefsKey = (tool, id) => `session-prefs:${tool}:${id}`;
function rawComposerPrefs(tool, sessionId) {
  const saved = (sessionId && store.get(sessionPrefsKey(tool, sessionId), null)) || store.get(`prefs:${tool}`, null);
  return saved && typeof saved === 'object' ? { ...saved } : {};
}
function composerPrefs(tool, sessionId) {
  return prefsFromRaw(tool, rawComposerPrefs(tool, sessionId));
}
function prefsFromRaw(tool, raw) {
  const def = defaultPermOf(tool);
  const opts = permCatalog(tool);
  const validSaved = raw.perm && opts.some((o) => o.id === raw.perm);
  return { model: raw.model || '', effort: raw.effort || '', perm: validSaved ? raw.perm : def, permPinned: Boolean(validSaved) };
}
function pickPermSheet(tool, currentPerm, isPinned) {
  const opts = permCatalog(tool);
  const defId = defaultPermOf(tool);
  const defOpt = permOptionOf(tool, defId);
  const list = opts.filter((o) => o.simple || o.id === currentPerm);
  const items = [];
  if (isPinned) {
    items.push({ value: '', label: t('기본값 따르기 · {label}', { label: defOpt?.simpleLabel || defOpt?.label || t('자동') }), desc: t('설정의 기본 권한을 자동으로 따라가요') });
  }
  for (const o of list) {
    items.push({
      value: o.id,
      label: o.simple ? o.simpleLabel : o.label,
      desc: PERM[o.id]?.desc || o.desc,
      danger: Boolean(o.danger),
    });
  }
  return pick(t('권한'), items, isPinned ? currentPerm : '');
}
// Mouse + keyboard machine: Enter sends, Shift+Enter breaks the line. Touch keeps Enter as a newline.
const DESK_KEYS = matchMedia('(hover: hover) and (pointer: fine)');
const sendHint = () => (DESK_KEYS.matches ? t('Enter로 보내기 · Shift+Enter로 줄바꿈') : t('Ctrl+Enter로 보내기'));
function composerHtml(tool, isNew = false) {
  return `<div class="composer"><div class="inner"><div class="mention" data-ref="mention" role="listbox" hidden></div><div class="box">
    <div class="thumbs" data-ref="thumbs" hidden></div>
    <textarea data-ref="input" rows="1" placeholder="${isNew ? t('{name}에게 첫 메시지…', { name: toolOf(tool).name }) : t('{name}에게 이어서 물어보기…', { name: toolOf(tool).name })}" enterkeyhint="${DESK_KEYS.matches ? 'send' : 'enter'}"></textarea>
    <div class="row"><button class="attach" data-ref="attach" aria-label="${t('사진 첨부')}" title="${t('사진 첨부 · 붙여넣기나 끌어다 놓기도 돼요')}">${ICON.image}</button><input type="file" data-ref="file" accept="image/*" multiple hidden><div class="opts" data-ref="opts"></div><button class="send" data-ref="send" disabled aria-label="${t('보내기')}" title="${t('보내기')} (${sendHint()})">${ICON.send}</button></div>
  </div></div></div>`;
}
const EFFORT_DESC = { minimal: t('최소 · 가장 빠름'), low: t('낮음 · 빠르고 저렴'), medium: t('보통'), high: t('높음 · 더 깊게 생각'), xhigh: t('매우 높음'), max: t('최대 · 가장 느리고 토큰 많이 씀') };
// Normalize catalogs from servers started before model/effort grouping was added.
function normalizeAgyCatalog(cat) {
  if (!cat?.models) return;
  const clean = (label) => label?.replace(/\s*\((minimal|low|medium|high|xhigh|max)\)$/i, '');
  const groups = new Map();
  const models = [];
  for (const original of cat.models) {
    const m = { ...original, label: clean(original.label), short: clean(original.short) };
    const match = m.id.match(/-(minimal|low|medium|high|xhigh|max)$/);
    if (!match || m.variants) { models.push(m); continue; }
    const base = m.id.slice(0, -match[0].length);
    let group = groups.get(base);
    if (!group) {
      group = { ...m, desc: base, defaultEffort: match[1], efforts: [], variants: {} };
      groups.set(base, group);
      models.push(group);
    }
    group.efforts.push(match[1]);
    group.variants[match[1]] = m.id;
  }
  const order = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  for (const group of groups.values()) group.efforts.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const defaultGroup = models.find((m) => Object.values(m.variants || {}).includes(cat.defaults?.model));
  if (defaultGroup) {
    const defaultOption = models.find((m) => !m.id);
    if (defaultOption) defaultOption.efforts = defaultGroup.efforts;
  }
  cat.models = models;
}
function effectiveOpts(tool, p) {
  const cat = G.state?.catalogs?.[tool] || { models: [{ id: '', label: t('기본값') }], efforts: [''], defaults: {} };
  const model = cat.models.find((m) => m.id === p.model || Object.values(m.variants || {}).includes(p.model)) || (p.model ? { id: p.model, label: p.model, short: p.model } : cat.models[0]);
  const variantEffort = Object.entries(model?.variants || {}).find(([, id]) => id === p.model)?.[0];
  const defEffort = variantEffort || model?.defaultEffort || cat.defaults?.effort || null;
  return { cat, model, defEffort, effort: p.effort || defEffort };
}
/** state = { raw, sessionId }: what this composer shows and sends. A pick also becomes the default for new chats. */
function drawOpts(root, tool, state) {
  const optsEl = $('[data-ref="opts"]', root);
  if (!optsEl) return;
  const p = prefsFromRaw(tool, state.raw);
  const { cat, model, defEffort, effort } = effectiveOpts(tool, p);
  const mShort = model?.short || model?.label || t('기본');
  const mTag = !p.model ? ` <i class="def">${t('기본')}</i>` : ['fable', 'opus', 'sonnet', 'haiku'].includes(p.model) ? ` <i class="def">${t('최신')}</i>` : '';
  optsEl.innerHTML = `
    <button class="opt" data-o="model">${esc(mShort)}${mTag}</button>
    <button class="opt" data-o="effort">${t('노력')} ${esc(effort || '?')}${!p.effort ? ` <i class="def">${t('기본')}</i>` : ''}</button>
    <button class="opt ${permTierClass(tool, p.perm)}" data-o="perm">${esc(permChipLabel(tool, p.perm))}</button>`;
  $$('[data-o]', optsEl).forEach((b) => (b.onclick = async () => {
    const k = b.dataset.o;
    let v;
    if (k === 'model') {
      const opts = cat.models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }));
      if (p.model && !cat.models.some((m) => m.id === p.model || Object.values(m.variants || {}).includes(p.model))) opts.push({ value: p.model, label: p.model, desc: t('직접 입력한 모델') });
      opts.push({ value: '__custom', icon: glyph('edit'), label: t('모델 ID 직접 입력'), desc: t('사내 게이트웨이·Bedrock 추론 프로필·사내 LLM 모델 이름 등') });
      v = await pick(t('모델'), opts, model?.id || p.model);
      if (v === '__custom') { v = await promptSheet(t('모델 ID'), p.model || '', { placeholder: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0' }); if (v === undefined || v === null) return; v = v.trim(); }
    }
    else if (k === 'effort') {
      const allowed = model?.efforts;
      const list = cat.efforts.filter((e) => !e || !allowed || allowed.includes(e));
      const src = tool === 'codex' && cat.defaults?.effortSource === 'config' ? t('~/.codex/config.toml 설정값')
        : tool === 'agy' ? t('모델 이름에 들어 있는 값') : t('실제 실행에서 확인된 값');
      v = await pick(t('추론 노력 (effort)'), list.map((e) => (e
        ? { value: e, label: e, desc: EFFORT_DESC[e] }
        : { value: '', label: `${t('기본값 ·')} ${defEffort || t('알 수 없음')}`, desc: src })), p.effort);
    } else v = await pickPermSheet(tool, p.perm, p.permPinned);
    if (v === undefined) return;
    // Only change the field the user actually picked so editing model/effort never pins perm.
    const apply = (raw) => {
      if (k === 'perm') {
        if (!v) { delete raw.perm; delete raw.permPinned; }
        else { raw.perm = v; raw.permPinned = true; }
      } else {
        raw[k] = v;
        if (tool === 'agy' && (k === 'model' || k === 'effort')) {
          const selected = effectiveOpts(tool, { model: raw.model || '', effort: raw.effort || '' }).model;
          if (selected?.efforts?.length && raw.effort && !selected.efforts.includes(raw.effort)) raw.effort = '';
          if (raw.model && selected?.variants?.[raw.effort]) raw.model = selected.variants[raw.effort];
        }
      }
      return raw;
    };
    state.raw = apply({ ...state.raw });
    if (k === 'perm') state.permVersion = (state.permVersion || 0) + 1;
    if (state.sessionId) store.set(sessionPrefsKey(tool, state.sessionId), state.raw);
    store.set(`prefs:${tool}`, apply(rawComposerPrefs(tool)));
    drawOpts(root, tool, state);
  }));
}

function setupViewport() {
  syncViewport();
  return () => {
    // Leaving with the keyboard up or the message list still coasting: end both before the screen is
    // swapped. Otherwise the phone finishes them against a layout that no longer exists and can leave
    // the next screen unpainted (black) until the next touch-scroll.
    const f = document.activeElement;
    if (isKeyboardField(f)) f.blur();
    $$('.chat-scroll').forEach((sc) => { sc.style.overflowY = 'hidden'; }); // stops momentum scrolling now
    document.body.classList.remove('kb-open');
    document.documentElement.style.setProperty('--vvh', MOBILE_SHELL.matches ? '100%' : '100dvh');
    document.documentElement.style.setProperty('--vvt', '0px');
    document.documentElement.style.setProperty('--kb-h', '0px');
    settleViewport();
  };
}


/** Live run renderer. Appends a streaming block to `container`. */
function liveRun(container, runId, { onSession, onDone } = {}) {
  const el = document.createElement('div');
  el.className = 'live';
  el.dataset.run = runId; // lets the run pill skip the run that's already on screen
  el.style.cssText = 'display:flex;flex-direction:column;gap:12px';
  container.append(el);
  drawRunPill();
  const segs = []; // {type:'text', text, el} | {type:'tools', items, el}
  let lastI = -1, es = null, closed = false, started = Date.now(), thinking = false, rafPending = false, waitingAsk = false;
  const asks = new Map();
  const approvals = new Map();
  const openApprovals = new Set();
  const status = document.createElement('div');
  status.className = 'live-status';
  el.append(status);
  const timer = setInterval(() => drawStatus(), 1000);
  function drawStatus() {
    const label = openApprovals.size ? t('승인을 기다리는 중') : waitingAsk ? t('답을 기다리는 중') : thinking ? t('생각하는 중') : t('응답 중');
    status.innerHTML = `<div class="spinner"></div><span>${label}</span><span class="timer">${fmtDur(Date.now() - started)}</span><button class="btn sm ghost stop">${t('중지')}</button>`;
    $('.stop', status).onclick = async () => { await api(`/api/runs/${runId}/stop`, { method: 'POST' }).catch(() => {}); };
  }
  drawStatus();
  const scroll = () => { const sc = container.closest('.chat-scroll'); if (sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 220) sc.scrollTop = sc.scrollHeight; };
  const flush = () => {
    rafPending = false;
    for (const s of segs) {
      if (!s.dirty) continue;
      s.dirty = false;
      if (s.type === 'text') { s.el.innerHTML = md(s.text); s.el.classList.toggle('typing-caret', s === segs[segs.length - 1] && !s.ended); if (s.ended) enhanceCodeBlocks(s.el.parentElement); }
      else { const wasOpen = s.el.querySelector('details.tools')?.open; s.el.innerHTML = toolsHtml(s.items, wasOpen); }
    }
    scroll();
  };
  const mark = (s) => { s.dirty = true; if (!rafPending) { rafPending = true; requestAnimationFrame(flush); } };
  const lastSeg = () => segs[segs.length - 1];
  const handle = (ev) => {
    if (ev.i != null) { if (ev.i <= lastI) return; lastI = ev.i; }
    if (ev.t === 'session') onSession?.(ev.id);
    else if (ev.t === 'thinking') { thinking = true; drawStatus(); }
    else if (ev.t === 'text') {
      thinking = false;
      let s = lastSeg();
      if (!s || s.type !== 'text' || s.ended) { s = { type: 'text', text: '', el: Object.assign(document.createElement('div'), { className: 'msg-ai' }) }; el.insertBefore(s.el, status); segs.push(s); }
      s.text += ev.text; mark(s);
    } else if (ev.t === 'text_end') { const s = lastSeg(); if (s?.type === 'text') { s.ended = true; mark(s); } }
    else if (ev.t === 'tool') {
      thinking = false;
      let s = lastSeg();
      if (!s || s.type !== 'tools') { s = { type: 'tools', items: [], el: document.createElement('div') }; el.insertBefore(s.el, status); segs.push(s); }
      s.items.push({ role: 'tool', tool: { name: ev.name, summary: ev.summary } }); mark(s);
    } else if (ev.t === 'tool_done') {
      const s = lastSeg(); if (s?.type === 'tools') { const it = [...s.items].reverse().find((x) => x.tool && x.tool.done == null); if (it) { it.tool.done = true; it.tool.error = ev.error; mark(s); } }
    } else if (ev.t === 'memory') {
      const fromNames = (ev.from || []).map((x) => TOOL[x]?.name || x).join(' · ');
      const bits = [];
      if (ev.items) bits.push(t('기억 {n}', { n: ev.items }));
      if (ev.activities) bits.push(t('활동 {n}', { n: ev.activities }));
      if (ev.recalled) bits.push(t('회상 {n}', { n: ev.recalled }));
      if (ev.servers) bits.push(t('서버 {n}', { n: ev.servers }));
      const label = fromNames
        ? t('{tools} 소식을 함께 전달했어요', { tools: fromNames })
        : t('프로젝트 공유 메모리를 함께 전달했어요');
      const n = document.createElement('button');
      n.type = 'button';
      n.className = 'mem-note';
      n.innerHTML = `<span>${glyph('brain', 'inl')}${esc(label)}${bits.length ? ` <i>(${esc(bits.join(' · '))})</i>` : ''}</span>`;
      n.onclick = () => (ev.sections?.length ? memoryDeliverySheet(ev) : ev.project && openMemorySheet(ev.project));
      el.insertBefore(n, status);
    } else if (ev.t === 'mcp') {
      // only speak up when something is wrong — a healthy MCP list would just be noise.
      // claude.ai connectors that were never authorized (Gmail/Calendar/Drive come attached to the
      // account) report needs-auth on every run; that isn't a problem until you use one, so the MCP
      // panel shows it and the chat stays quiet
      const bad = (ev.servers || []).filter((x) => /fail|auth/i.test(x.status || '') && !(/auth/i.test(x.status) && /^claude\.ai /.test(x.name || '')));
      if (bad.length) {
        const n = document.createElement('div');
        n.className = 'mcp-note';
        n.innerHTML = `${glyph('plug', 'inl')}${t('MCP 연결 문제:')} ${bad.map((x) => `<b>${esc(x.name)}</b> (${esc(/auth/i.test(x.status) ? t('인증 필요') : t('연결 실패'))})`).join(', ')}`;
        el.insertBefore(n, status);
      }
    } else if (ev.t === 'ask') {
      thinking = false;
      if (ev.mode === 'turn') {
        // Non-blocking MCP ask_user: the agent ends its turn right after; keep questions visible without collapsing on `done`.
        const preview = document.createElement('div');
        preview.className = 'ask-card';
        const qs = ev.questions || [];
        preview.innerHTML = `<div class="ask-top">❓ ${t('AI가 물어봐요')}</div>${qs.map((q) => `<div class="ask-q">${q.header ? `<span class="ask-h">${esc(q.header)}</span>` : ''}<div class="ask-text">${esc(q.question)}</div></div>`).join('')}`;
        el.insertBefore(preview, status);
        setTimeout(() => preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
      } else {
        const card = askCard(runId, ev);
        el.insertBefore(card, status);
        asks.set(ev.requestId, card);
        waitingAsk = true; drawStatus();
        setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
      }
    } else if (ev.t === 'ask_done') {
      asks.get(ev.requestId)?.answered(ev.canceled ? undefined : ev.answers);
      waitingAsk = false; drawStatus();
    } else if (ev.t === 'approval') {
      thinking = false;
      if (!approvals.has(ev.requestId)) {
        const card = approvalCard(runId, ev);
        el.insertBefore(card, status);
        approvals.set(ev.requestId, card);
        openApprovals.add(ev.requestId);
        drawStatus();
        setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
      }
    } else if (ev.t === 'approval_done') {
      approvals.get(ev.requestId)?.resolved(ev);
      openApprovals.delete(ev.requestId);
      drawStatus();
    } else if (ev.t === 'done') {
      waitingAsk = false;
      openApprovals.clear();
      for (const c of asks.values()) c.answered?.(undefined);
      for (const c of approvals.values()) c.resolved?.(null);
      finish(ev);
    }
  };
  const finish = (ev) => {
    if (closed) return; closed = true;
    clearInterval(timer); es?.close(); status.remove();
    for (const s of segs) if (s.type === 'text') { s.ended = true; mark(s); }
    flush();
    document.removeEventListener('visibilitychange', onVis);
    onDone?.(ev, el);
  };
  const connect = () => {
    if (closed) return;
    es = new EventSource(`/api/runs/${runId}/stream?from=${lastI + 1}`);
    es.addEventListener('meta', (e) => { try { const m = JSON.parse(e.data); started = m.startedAt || started; } catch { /* ignore */ } });
    es.onmessage = (e) => { try { handle(JSON.parse(e.data)); } catch (err) { console.warn(err); } };
    es.onerror = () => {
      es.close();
      if (closed) return;
      // The server ends the stream after `done`; if we got here otherwise, retry.
      setTimeout(async () => {
        if (closed) return;
        try { const { runs } = await api('/api/runs'); const r = runs.find((x) => x.id === runId); if (!r || r.status !== 'running') { if (!r) finish({ t: 'done', ok: true, lost: true }); else connect(); return; } } catch { /* offline */ }
        connect();
      }, 1500);
    };
  };
  connect();
  const onVis = () => { if (document.visibilityState === 'visible' && !closed && es?.readyState === 2) connect(); };
  document.addEventListener('visibilitychange', onVis);
  return { close: () => { closed = true; clearInterval(timer); es?.close(); document.removeEventListener('visibilitychange', onVis); } };
}

/**
 * Questions from the agent, one per page: tap an option (a single choice moves on by itself) or type your own,
 * then a review page and 「제출」. A lone single-choice question is still answered with one tap.
 * onSubmit({ [question]: "label" | "a, b" | "free text" } | null = skipped) resolves true when it went through.
 */
function askPager(qs, { onSubmit, top = `❓ ${t('AI가 물어봐요')}` }) {
  const n = qs.length;
  const pick = qs.map(() => new Set());
  const other = qs.map(() => '');
  const quick = n === 1 && !qs[0].multiSelect;
  let step = 0; // 0..n-1 = a question, n = review page (only when there are several)
  let busy = false, advance = null;
  const card = document.createElement('div');
  card.className = 'ask-card';
  const answerOf = (i) => {
    const labels = [...pick[i]].map((j) => qs[i].options[j].label);
    if (other[i].trim()) labels.push(other[i].trim());
    return labels.join(', ');
  };
  const answers = () => Object.fromEntries(qs.map((q, i) => [q.question, answerOf(i)]).filter(([, v]) => v));
  const done = (i) => Boolean(pick[i].size || other[i].trim());
  const reach = () => { const k = qs.findIndex((_, i) => !done(i)); return k < 0 ? n : k; }; // furthest page you may jump to
  const submit = async (ans) => {
    if (busy) return;
    busy = true; clearTimeout(advance);
    $$('button, input', card).forEach((x) => { x.disabled = true; });
    const ok = await onSubmit(ans).catch(() => false);
    busy = false;
    if (!ok && card.isConnected && !card.classList.contains('done')) draw();
  };
  const go = (i) => { clearTimeout(advance); step = Math.max(0, Math.min(i, n > 1 ? n : 0)); draw(); };
  const optHtml = (q, i) => q.options.map((o, j) => `<button class="ask-opt ${pick[i].has(j) ? 'on' : ''}" data-o="${j}"><b>${esc(o.label)}</b>${o.description && o.description.trim().toLowerCase() !== o.label.trim().toLowerCase() ? `<span>${esc(o.description)}</span>` : ''}</button>`).join('');
  const syncButtons = () => {
    const nx = $('[data-next]', card); if (nx) nx.disabled = !done(step);
    const sd = $('[data-send]', card);
    if (sd) { sd.disabled = !qs.every((_, i) => done(i)); if (quick) sd.hidden = !other[0].trim(); }
  };
  function draw() {
    const review = n > 1 && step === n;
    const steps = n > 1 ? `<div class="ask-steps">${qs.map((q, i) => `<button class="ask-dot${i === step ? ' on' : ''}${done(i) ? ' ok' : ''}" data-go="${i}" ${i > reach() ? 'disabled' : ''} aria-label="${esc(q.header || String(i + 1))}"></button>`).join('')}<span>${review ? t('답 확인') : `${step + 1} / ${n}`}</span></div>` : '';
    let body;
    if (review) {
      body = `<div class="ask-review">${qs.map((q, i) => `<button class="ask-ans" data-go="${i}"><span>${esc(q.question)}</span><b>${esc(answerOf(i))}</b></button>`).join('')}</div>
        <div class="small muted">${t('고칠 답을 누르면 그 질문으로 돌아가요')}</div>`;
    } else {
      const q = qs[step];
      body = `<div class="ask-q">
        ${q.header ? `<span class="ask-h">${esc(q.header)}</span>` : ''}<div class="ask-text">${esc(q.question)}</div>
        ${q.multiSelect ? `<div class="small muted">${t('여러 개 골라도 돼요')}</div>` : ''}
        <div class="ask-opts">${optHtml(q, step)}</div>
        <input class="ask-other" placeholder="${t('직접 입력…')}" autocomplete="off" value="${esc(other[step])}">
      </div>`;
    }
    const prev = n > 1 && step > 0 ? `<button class="btn sm ghost" data-prev>${t('이전')}</button>` : '';
    const fwd = n === 1 || review
      ? `<button class="btn sm primary" data-send>${n > 1 ? t('제출') : t('답하기')}</button>`
      : `<button class="btn sm primary" data-next>${step === n - 1 ? t('확인') : t('다음')}</button>`;
    card.innerHTML = `<div class="ask-top">${top}</div>${steps}${body}
      <div class="ask-act"><button class="btn sm ghost" data-skip>${t('건너뛰기')}</button><span class="sp"></span>${prev}${fwd}</div>`;
    syncButtons();
    $$('[data-go]', card).forEach((x) => (x.onclick = () => go(Number(x.dataset.go))));
    $('[data-prev]', card) && ($('[data-prev]', card).onclick = () => go(step - 1));
    $('[data-next]', card) && ($('[data-next]', card).onclick = () => done(step) && go(step + 1));
    $('[data-send]', card) && ($('[data-send]', card).onclick = () => submit(answers()));
    $('[data-skip]', card).onclick = () => submit(null);
    if (review) return;
    const i = step, q = qs[i], inp = $('.ask-other', card);
    $$('.ask-opt', card).forEach((x) => (x.onclick = () => {
      const j = Number(x.dataset.o);
      if (q.multiSelect) { pick[i].has(j) ? pick[i].delete(j) : pick[i].add(j); }
      else { pick[i] = new Set([j]); other[i] = ''; inp.value = ''; }
      $$('.ask-opt', card).forEach((y) => y.classList.toggle('on', pick[i].has(Number(y.dataset.o))));
      syncButtons();
      if (quick) return submit(answers());
      // single choice with more questions to go: show the tap, then turn the page
      if (!q.multiSelect && n > 1) { clearTimeout(advance); advance = setTimeout(() => { if (step === i) go(i + 1); }, 220); }
    }));
    inp.oninput = () => {
      other[i] = inp.value;
      if (!q.multiSelect && inp.value.trim()) { pick[i].clear(); $$('.ask-opt', card).forEach((y) => y.classList.remove('on')); }
      syncButtons();
    };
    inp.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing || !done(i)) return;
      e.preventDefault();
      if (n > 1) go(i + 1); else submit(answers());
    };
  }
  draw();
  return card;
}

/** Claude Code AskUserQuestion during a live run: the answer goes back to the CLI on stdin. */
function askCard(runId, ev) {
  const card = askPager(ev.questions || [], {
    onSubmit: async (ans) => {
      try { await api(`/api/runs/${runId}/answer`, { body: { requestId: ev.requestId, answers: ans } }); return true; }
      catch (e) { toast(e.message, true); return false; }
    },
  });
  card.answered = (ans) => {
    card.classList.add('done');
    const rows = ans === undefined ? `<div class="small muted">${t('응답이 끝나서 닫혔어요')}</div>`
      : !ans ? `<div class="small muted">${t('건너뛰었어요')}</div>`
        : Object.entries(ans).map(([q, a]) => `<div class="ask-ans"><span>${esc(q)}</span><b>${esc(a)}</b></div>`).join('');
    card.innerHTML = `<div class="ask-top">✓ ${t('AI의 질문')}</div>${rows}`;
    card.answered = () => {};
  };
  return card;
}

function approvalModeLabel(mode) {
  if (mode === 'acceptEdits') return t('파일 수정 자동 허용');
  if (mode === 'bypassPermissions') return t('전체 허용');
  if (mode === 'plan') return t('계획 모드');
  if (mode === 'default') return t('기본 모드');
  return mode || '';
}

function approvalDestLabel(dest) {
  if (dest === 'userSettings') return t('사용자 설정에 항상 허용');
  if (dest === 'projectSettings') return t('프로젝트 공유 설정에 허용');
  return t('이 프로젝트에서 항상 허용');
}

function approvalSuggestionLabels(list) {
  const labels = [];
  for (const s of list || []) {
    if (!s || typeof s !== 'object') continue;
    if (Array.isArray(s.rules)) for (const r of s.rules) if (r) labels.push(String(r));
    if (Array.isArray(s.directories)) for (const d of s.directories) if (d) labels.push(`${t('폴더')}: ${d}`);
    if (s.mode) labels.push(approvalModeLabel(s.mode));
  }
  return [...new Set(labels)];
}

function approvalSuggestionMeta(ev) {
  const list = Array.isArray(ev?.suggestions) ? ev.suggestions : [];
  const turnLabels = approvalSuggestionLabels(list);
  const singleMode = list.length === 1 && list[0]?.type === 'setMode' ? list[0].mode : '';
  const turnLabel = singleMode === 'acceptEdits'
    ? t('이번 응답 중 파일 수정 자동 허용')
    : singleMode === 'bypassPermissions'
      ? t('이번 응답 중 전체 허용')
      : t('이번 응답 중 허용');

  let alwaysOptions = [];
  if (!ev?.suppressAlwaysAllow) {
    if (Array.isArray(ev?.alwaysOptions)) {
      alwaysOptions = ev.alwaysOptions
        .filter((o) => o && typeof o.destination === 'string' && Array.isArray(o.suggestions) && o.suggestions.length)
        .map((o) => ({ destination: o.destination, label: approvalDestLabel(o.destination), labels: approvalSuggestionLabels(o.suggestions) }));
    } else {
      const dests = [...new Set(list.filter((s) => ['localSettings', 'projectSettings', 'userSettings'].includes(s?.destination)).map((s) => s.destination))];
      alwaysOptions = dests.map((dest) => ({
        destination: dest,
        label: approvalDestLabel(dest),
        labels: approvalSuggestionLabels(list.filter((s) => s?.destination === dest)),
      }));
    }
  }
  return { hasTurn: list.length > 0, turnLabels, turnLabel, alwaysOptions };
}

function approvalInputHtml(ev, { expandDetails = false } = {}) {
  const tool = ev.tool || 'tool';
  const input = ev.input && typeof ev.input === 'object' && !Array.isArray(ev.input) ? ev.input : {};
  const keys = Object.keys(input);
  const parts = [];
  let shownPrimary = false;
  let extraKeys = keys;
  const openAttr = expandDetails ? ' open' : '';

  if (tool === 'Bash' && typeof input.command === 'string' && input.command.trim()) {
    parts.push(`<pre class="appr-code">${esc(input.command)}</pre>`);
    shownPrimary = true;
    extraKeys = keys.filter((k) => k !== 'command' && k !== 'description');
  } else if ((tool === 'Edit' || tool === 'MultiEdit') && typeof input.file_path === 'string' && input.file_path) {
    parts.push(`<div class="appr-target-row"><code class="appr-target">${esc(input.file_path)}</code></div>`);
    shownPrimary = true;
    if (input.replace_all === true) {
      parts.push(`<div class="appr-meta"><b>${t('치환 범위')}</b> ${t('파일 내 모든 일치 항목')} (<code>replace_all</code>)</div>`);
    }
    if (typeof input.old_string === 'string' || typeof input.new_string === 'string') {
      const oldLines = input.old_string ? input.old_string.split('\n').map((l) => `- ${l}`).join('\n') : '';
      const newLines = input.new_string ? input.new_string.split('\n').map((l) => `+ ${l}`).join('\n') : '';
      const diffText = [oldLines, newLines].filter(Boolean).join('\n');
      if (diffText) parts.push(`<details class="appr-details"${openAttr}><summary>${t('변경 내용 미리보기')}</summary><pre>${esc(diffText)}</pre></details>`);
      const hiddenKeys = ['file_path', 'old_string', 'new_string', ...(typeof input.replace_all === 'boolean' ? ['replace_all'] : [])];
      extraKeys = keys.filter((k) => !hiddenKeys.includes(k));
    } else {
      extraKeys = keys.filter((k) => k !== 'file_path');
    }
  } else if (tool === 'Write' && typeof input.file_path === 'string' && input.file_path) {
    parts.push(`<div class="appr-target-row"><code class="appr-target">${esc(input.file_path)}</code></div>`);
    shownPrimary = true;
    if (typeof input.content === 'string') {
      if (input.content) parts.push(`<details class="appr-details"${openAttr}><summary>${t('작성 내용 미리보기')}</summary><pre>${esc(input.content)}</pre></details>`);
      else parts.push(`<div class="appr-meta"><b>${t('작성 내용')}</b> ${t('(빈 파일)')}</div>`);
    }
    extraKeys = keys.filter((k) => k !== 'file_path' && k !== 'content');
  } else if (tool === 'WebFetch' && typeof input.url === 'string' && input.url) {
    parts.push(`<div class="appr-target-row"><code class="appr-target">${esc(input.url)}</code></div>`);
    shownPrimary = true;
    extraKeys = keys.filter((k) => k !== 'url');
  } else if (ev.summary) {
    parts.push(`<pre class="appr-code">${esc(ev.summary)}</pre>`);
    shownPrimary = true;
  }

  if (ev.description && ev.description !== ev.summary) {
    parts.push(`<div class="appr-meta">${esc(ev.description)}</div>`);
  }
  if (ev.blockedPath) {
    parts.push(`<div class="appr-meta"><b>${t('보호 경로')}</b> <code>${esc(ev.blockedPath)}</code></div>`);
  }
  if (ev.reason) {
    parts.push(`<div class="appr-meta"><b>${t('사유')}</b> ${esc(ev.reason)}</div>`);
  }
  if (keys.length && (!shownPrimary || extraKeys.length > 0)) {
    parts.push(`<details class="appr-details"${openAttr}><summary>${t('요청 인자 보기')}</summary><pre>${esc(JSON.stringify(input, null, 2))}</pre></details>`);
  }
  return parts.join('');
}

/** Claude Code live tool permission prompt during a run: responds via /api/runs/:id/approval -> stdin control_response. */
function approvalCard(runId, ev) {
  const card = document.createElement('div');
  card.className = 'appr-card';
  const toolTitle = ev.displayName || ev.tool || 'tool';
  const sug = approvalSuggestionMeta(ev);
  const fullNote = ev.perm === 'full'
    ? `<div class="appr-full-note">${t('전체 허용 모드에서도 CLI 보호 정책 확인이 필요한 요청이에요')}</div>`
    : '';
  const sugRows = [];
  if (sug.alwaysOptions.length) {
    for (const opt of sug.alwaysOptions) {
      if (opt.labels.length) {
        sugRows.push(`<div class="appr-sug"><span class="appr-sug-lbl">${esc(opt.label)}</span><span class="appr-sug-vals">${opt.labels.map((x) => `<code>${esc(x)}</code>`).join(' ')}</span></div>`);
      }
    }
    const alwaysSet = new Set(sug.alwaysOptions.flatMap((o) => o.labels));
    const hasExtraTurn = sug.turnLabels.some((x) => !alwaysSet.has(x));
    if (hasExtraTurn && sug.turnLabels.length) {
      sugRows.push(`<div class="appr-sug"><span class="appr-sug-lbl">${esc(sug.turnLabel)}</span><span class="appr-sug-vals">${sug.turnLabels.map((x) => `<code>${esc(x)}</code>`).join(' ')}</span></div>`);
    }
  } else if (sug.hasTurn && sug.turnLabels.length) {
    sugRows.push(`<div class="appr-sug"><span class="appr-sug-lbl">${esc(sug.turnLabel)}</span><span class="appr-sug-vals">${sug.turnLabels.map((x) => `<code>${esc(x)}</code>`).join(' ')}</span></div>`);
  }
  const truncHtml = ev.inputTruncated
    ? `<div class="appr-trunc" data-ref="trunc"><span>⚠️ ${t('입력이 길어 일부가 생략됐어요. 실행할 전체 내용을 확인한 뒤 허용할 수 있어요.')}</span><button type="button" class="btn sm" data-act="load-full">${t('전체 내용 불러오기')}</button></div>`
    : '';
  card.innerHTML = `<div class="appr-top"><span>🔐 ${t('권한 승인이 필요해요')}</span><span class="appr-tool">${esc(toolTitle)}</span></div>
    ${fullNote}
    <div class="appr-body" data-ref="body">${approvalInputHtml(ev)}</div>
    ${truncHtml}
    ${sugRows.join('')}
    <input class="appr-reason" placeholder="${t('거절 시 사유나 대안 입력 (선택 · Enter로 거절)')}" autocomplete="off">
    <div class="appr-act">
      <button type="button" class="btn sm ghost danger" data-act="deny">${t('거절')}</button>
      <span class="sp"></span>
      ${sug.alwaysOptions.map((opt) => `<button type="button" class="btn sm ghost" data-act="always" data-dest="${esc(opt.destination)}">${esc(opt.label)}</button>`).join('')}
      ${sug.hasTurn ? `<button type="button" class="btn sm" data-act="session">${esc(sug.turnLabel)}</button>` : ''}
      <button type="button" class="btn sm primary" data-act="once">${t('이번 한 번 허용')}</button>
    </div>`;

  let busy = false;
  let done = false;
  let truncated = Boolean(ev.inputTruncated);
  let loadingFull = false;
  const inp = $('.appr-reason', card);
  const allowButtons = () => $$('[data-act="once"], [data-act="session"], [data-act="always"]', card);
  const syncDisabled = () => {
    const allDisabled = busy || done;
    $$('button, input', card).forEach((x) => { x.disabled = allDisabled; });
    if (!allDisabled) {
      if (truncated) allowButtons().forEach((b) => { b.disabled = true; });
      const loadBtn = $('[data-act="load-full"]', card);
      if (loadBtn) loadBtn.disabled = loadingFull;
    }
  };
  syncDisabled();

  const loadFullBtn = $('[data-act="load-full"]', card);
  if (loadFullBtn) {
    loadFullBtn.onclick = async () => {
      if (loadingFull || busy || done) return;
      loadingFull = true;
      syncDisabled();
      try {
        const full = await api(`/api/runs/${runId}/approval/${encodeURIComponent(ev.requestId)}`);
        if (done || !card.isConnected) return;
        ev.input = full.input;
        ev.inputTruncated = false;
        truncated = false;
        loadingFull = false;
        const bodyEl = $('[data-ref="body"]', card);
        if (bodyEl) bodyEl.innerHTML = approvalInputHtml(ev, { expandDetails: true });
        $('[data-ref="trunc"]', card)?.remove();
        syncDisabled();
      } catch (e) {
        loadingFull = false;
        if (!done && card.isConnected) { syncDisabled(); toast(e.message, true); }
      }
    };
  }

  const submit = async (behavior, scope = 'once', destination = null) => {
    if (busy || done) return;
    if (behavior === 'allow' && truncated) return;
    busy = true;
    syncDisabled();
    const reason = behavior === 'deny' ? inp.value.trim() : '';
    try {
      await api(`/api/runs/${runId}/approval`, {
        body: {
          requestId: ev.requestId,
          behavior,
          scope,
          ...(destination ? { destination } : {}),
          ...(reason ? { reason } : {}),
        },
      });
    } catch (e) {
      busy = false;
      if (!done && card.isConnected) { syncDisabled(); toast(e.message, true); }
    }
  };
  $('[data-act="once"]', card).onclick = () => submit('allow', 'once');
  const sessionBtn = $('[data-act="session"]', card);
  if (sessionBtn) sessionBtn.onclick = () => submit('allow', 'session');
  $$('[data-act="always"]', card).forEach((btn) => { btn.onclick = () => submit('allow', 'always', btn.dataset.dest || null); });
  $('[data-act="deny"]', card).onclick = () => submit('deny');
  inp.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    submit('deny');
  };

  card.resolved = (res) => {
    if (done) return;
    done = true;
    card.classList.add('done');
    const summaryText = ev.summary || (ev.tool === 'Bash' && ev.input?.command) || ev.input?.file_path || '';
    const summaryRow = summaryText ? `<code class="appr-done-cmd">${esc(String(summaryText).slice(0, 220))}</code>` : '';
    if (!res) {
      card.innerHTML = `<div class="appr-top"><span>🔒 ${t('권한 승인 요청')} · ${esc(toolTitle)}</span></div><div class="small muted">${t('응답이 끝나서 닫혔어요')}</div>`;
    } else if (res.behavior === 'canceled') {
      card.innerHTML = `<div class="appr-top"><span>🔒 ${t('권한 승인 요청')} · ${esc(toolTitle)}</span></div>${summaryRow}<div class="small muted">${t('요청이 취소됐어요')}</div>`;
    } else if (res.behavior === 'allow') {
      const scopeText = res.scope === 'always'
        ? (res.destination === 'userSettings' ? t('사용자 설정 저장') : res.destination === 'projectSettings' ? t('프로젝트 설정 저장') : t('프로젝트 규칙 저장'))
        : res.scope === 'session' ? t('이번 응답 중') : t('이번 한 번');
      card.classList.add('ok');
      card.innerHTML = `<div class="appr-top"><span>✓ ${t('허용했어요')} (${esc(scopeText)}) · ${esc(toolTitle)}</span></div>${summaryRow}`;
    } else {
      card.classList.add('denied');
      card.innerHTML = `<div class="appr-top"><span>✕ ${t('거절했어요')} · ${esc(toolTitle)}</span></div>${summaryRow}${res.reason ? `<div class="small muted">${t('사유')}: ${esc(res.reason)}</div>` : ''}`;
    }
    card.resolved = () => {};
  };
  return card;
}

function chatLayout(root, { backHref, title, subHtml, tool, extraHead = '', banner = '', isNew = false, showBack = true }) {
  root.innerHTML = `<div class="chat">
    <div class="chat-head">
      ${showBack ? `<a class="icon-btn" href="${backHref}" data-ref="back">${ICON.back}</a>` : ''}
      <div class="ttl"><div class="a" data-ref="ctitle">${esc(title)}</div><div class="b" data-ref="csub">${subHtml}</div></div>
      <div class="pane-ctl" data-ref="ws-ctl"></div>
      ${extraHead}
    </div>
    ${banner}
    <div class="chat-scroll" data-ref="scroll"><div class="msgs" data-ref="msgs"></div></div>
    <button type="button" class="chat-jump" data-ref="jump" aria-label="${t('맨 아래로')}">${WS_ICON.downArrow}<span>${t('최신 메시지')}</span></button>
    <div class="chat-alerts" data-ref="calerts"></div>
    ${composerHtml(tool, isNew)}
  </div>`;
  const back = $('[data-ref="back"]', root);
  if (back) back.onclick = (e) => { e.preventDefault(); if (G.navCount > 1) history.back(); else location.hash = back.getAttribute('href'); };
  const sc = $('[data-ref="scroll"]', root);
  const jump = $('[data-ref="jump"]', root);
  if (sc && jump) {
    const syncJump = () => {
      const far = sc.scrollHeight - sc.scrollTop - sc.clientHeight > 240;
      jump.classList.toggle('show', far);
    };
    sc.addEventListener('scroll', syncJump, { passive: true });
    jump.onclick = () => { sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' }); };
  }
}

/** Downscale a picked photo (iPhone photos are 4-12MB) to <=1600px and return {url, mime, data}. */
async function shrinkImage(file) {
  const url0 = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url0; });
    const max = 1600;
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    const mime = file.type === 'image/png' && file.size < 1.5e6 ? 'image/png' : 'image/jpeg';
    const url = c.toDataURL(mime, 0.85);
    return { url, mime, data: url.slice(url.indexOf(',') + 1) };
  } finally { URL.revokeObjectURL(url0); }
}
const userBubble = (text, imgs = []) => `<div class="msg-user msg-new">${imgs.length ? `<div class="uimgs">${imgs.map((a) => `<img src="${a.url}" alt="">`).join('')}</div>` : ''}${esc(text)}</div>`;
const imgPayload = (imgs) => (imgs?.length ? imgs.map((a) => ({ mime: a.mime, data: a.data })) : undefined);

// ---------------------------------------------------------------- @ picker
// Type @ to search this chat's files, folders, skills and MCP servers; picking one writes text at the cursor.
const MENTION_CACHE = new Map();
const MENTION_ALL_CAPS = { routine: 4, skill: 5, mcp: 4, file: 8 };
const MENTION_FILE_CAP = 80;
const MENTION_SEARCH_ALL_CAP = 30;
const MENTION_SEARCH_FILE_CAP = 60;
const mentionScore = (text, q, desc = '') => {
  if (!q) return 0;
  const s = String(text || '').toLowerCase();
  const base = s.replace(/\/$/, '').split('/').pop();
  if (base.startsWith(q)) return 0;
  if (base.includes(q)) return 1;
  if (s.includes(q)) return 2;
  let i = 0;
  for (const c of s) if (c === q[i]) i++;
  if (i === q.length) return 3;
  if (desc && String(desc).toLowerCase().includes(q)) return 4;
  return -1;
};
const mentionPath = (p) => (/\s/.test(p) ? `@"${p}"` : `@${p}`);
// Prompt prefixes used by Skills/MCP "try it now" cards.
const skillText = (tool, name) => (tool === 'claude' ? `/${name}` : tool === 'codex' ? `$${name}` : t('「{name}」 스킬을 써서', { name }));
const mcpText = (name) => t('「{name}」 MCP를 써서', { name });
// Inline text inserted at the cursor: Claude Code slash commands only trigger at index 0, Codex $skill works anywhere.
const mentionText = (tool, r, atStart) => {
  if (r.kind === 'dir' || r.kind === 'file') return mentionPath(r.x);
  if (r.kind === 'skill') {
    if (tool === 'claude' && atStart) return `/${r.x.name}`;
    if (tool === 'codex') return `$${r.x.name}`;
    return t('「{name}」 스킬', { name: r.x.name });
  }
  if (r.kind === 'other') return t('`{path}` 스킬', { path: r.x.path });
  return t('「{name}」 MCP', { name: r.x.name });
};
const applyMentionInsert = (value, tok, tool, r) => {
  const head = value.slice(0, tok.start), tail = value.slice(tok.end);
  const ins = mentionText(tool, r, head.length === 0) + ' ';
  return { value: head + ins + tail.replace(/^ /, ''), caret: head.length + ins.length };
};

function buildMentionView(d, qRaw, tab) {
  const q = String(qRaw || '').toLowerCase();
  const rank = (arr, kind, text, desc) => arr
    .map((x) => ({ x, kind, s: mentionScore(text(x), q, desc ? desc(x) : '') }))
    .filter((r) => r.s >= 0)
    .sort((a, b) => a.s - b.s);

  const routinesList = Array.isArray(d.routines) ? d.routines : [];
  const routines = q ? rank(routinesList, 'routine', (x) => x.name, (x) => x.description) : routinesList.map((x) => ({ x, kind: 'routine', s: 0 }));
  const skills = q ? rank(d.skills, 'skill', (x) => x.name, (x) => x.description) : d.skills.map((x) => ({ x, kind: 'skill', s: 0 }));
  const others = q ? rank(d.others, 'other', (x) => x.name, (x) => x.description) : d.others.map((x) => ({ x, kind: 'other', s: 0 }));
  const mcp = q ? rank(d.mcp, 'mcp', (x) => x.name) : d.mcp.map((x) => ({ x, kind: 'mcp', s: 0 }));
  const files = q
    ? [...rank(d.dirs, 'dir', (x) => x), ...rank(d.files, 'file', (x) => x)]
      .sort((a, b) => a.s - b.s || (a.kind === b.kind ? a.x.length - b.x.length : a.kind === 'dir' ? -1 : 1))
    : [...d.dirs.filter((x) => !x.slice(0, -1).includes('/')).map((x) => ({ x, kind: 'dir', s: 0 })),
       ...d.files.filter((x) => !x.includes('/')).map((x) => ({ x, kind: 'file', s: 0 }))];

  const allSkillTotal = d.skills.length + d.others.length;
  const allFileTotal = d.dirs.length + d.files.length;
  const tabs = [{ id: 'all', label: t('전체'), count: null }];
  if (routinesList.length > 0) tabs.push({ id: 'routine', label: t('루틴'), count: routines.length });
  if (allSkillTotal > 0) tabs.push({ id: 'skill', label: t('스킬'), count: skills.length + others.length });
  if (d.mcp.length > 0) tabs.push({ id: 'mcp', label: 'MCP', count: mcp.length });
  if (allFileTotal > 0 || d.truncated) tabs.push({ id: 'file', label: t('파일'), count: d.truncated && !allFileTotal ? null : files.length });

  const singleCat = tabs.length === 2 ? tabs[1].id : null;
  const activeTab = singleCat || (tabs.some((x) => x.id === tab) ? tab : 'all');
  const rows = [];

  if (activeTab === 'routine') {
    for (const r of routines) rows.push(r);
  } else if (activeTab === 'skill') {
    if (skills.length && others.length) rows.push({ sec: t('이 도구 스킬') });
    for (const r of skills) rows.push(r);
    if (others.length) {
      rows.push({ sec: t('다른 도구 스킬') });
      for (const r of others) rows.push(r);
    }
  } else if (activeTab === 'mcp') {
    for (const r of mcp) rows.push(r);
  } else if (activeTab === 'file') {
    const cap = q ? MENTION_SEARCH_FILE_CAP : MENTION_FILE_CAP;
    for (const r of files.slice(0, cap)) rows.push(r);
  } else if (!q) {
    if (routines.length) {
      rows.push({ sec: t('루틴 (Beta)') });
      for (const r of routines.slice(0, MENTION_ALL_CAPS.routine)) rows.push(r);
      if (routines.length > MENTION_ALL_CAPS.routine) rows.push({ kind: 'more', label: t('루틴 {n}개 모두 보기', { n: routines.length }), action: { tab: 'routine' } });
    }
    const allSk = [...skills, ...others];
    if (allSk.length) {
      rows.push({ sec: t('스킬') });
      for (const r of allSk.slice(0, MENTION_ALL_CAPS.skill)) rows.push(r);
      if (allSk.length > MENTION_ALL_CAPS.skill) rows.push({ kind: 'more', label: t('스킬 {n}개 모두 보기', { n: allSk.length }), action: { tab: 'skill' } });
    }
    if (mcp.length) {
      rows.push({ sec: 'MCP' });
      for (const r of mcp.slice(0, MENTION_ALL_CAPS.mcp)) rows.push(r);
      if (mcp.length > MENTION_ALL_CAPS.mcp) rows.push({ kind: 'more', label: t('MCP {n}개 모두 보기', { n: mcp.length }), action: { tab: 'mcp' } });
    }
    if (files.length) {
      rows.push({ sec: t('폴더 · 파일') });
      for (const r of files.slice(0, MENTION_ALL_CAPS.file)) rows.push(r);
      if (files.length > MENTION_ALL_CAPS.file) rows.push({ kind: 'more', label: t('폴더·파일 {n}개 모두 보기', { n: files.length }), action: { tab: 'file' } });
    }
  } else {
    const order = { routine: 0, skill: 1, other: 2, mcp: 3, dir: 4, file: 5 };
    const merged = [...routines, ...skills, ...others, ...mcp, ...files]
      .sort((a, b) => a.s - b.s || order[a.kind] - order[b.kind] || (typeof a.x !== 'string' ? 0 : a.x.length - b.x.length));
    for (const r of merged.slice(0, MENTION_SEARCH_ALL_CAP)) rows.push(r);
  }

  return { tabs: tabs.length > 2 ? tabs : [], activeTab, rows };
}

function wireMention(root, tool, ta, ctx, onChange, { onRoutine = null, routineProject = null } = {}) {
  const box = $('[data-ref="mention"]', root);
  if (!box || !ctx) return { key: () => false };
  let items = [], sel = 0, tok = null, seq = 0, tab = 'all', lastData = null;
  let rtCache = { at: 0, key: '', list: [] };
  const cacheKey = () => `${tool}|${JSON.stringify(ctx())}`;
  const loadRoutines = async () => {
    if (!routinesOn() || !onRoutine) return [];
    const proj = routineProject?.() || '';
    if (rtCache.key === proj && Date.now() - rtCache.at < 4000) return rtCache.list;
    try {
      const qs = proj ? `?project=${encodeURIComponent(proj)}` : '';
      const d = await api(`/api/routines${qs}`);
      const list = [...(d.routines || []), ...(d.starters || [])];
      rtCache = { at: Date.now(), key: proj, list };
      return list;
    } catch { return []; }
  };
  const load = async () => {
    const k = cacheKey();
    const hit = MENTION_CACHE.get(k);
    let base;
    if (hit?.pending) base = await hit.pending;
    else if (hit && Date.now() - hit.at < 30000) base = hit.data;
    else {
      const pending = api(`/api/mention?${new URLSearchParams({ tool, ...ctx() })}`).then((d) => ({ others: [], mcp: [], ...d })).catch(() => ({ files: [], dirs: [], skills: [], others: [], mcp: [] }));
      MENTION_CACHE.set(k, { pending });
      base = await pending;
      MENTION_CACHE.set(k, { at: Date.now(), data: base });
    }
    const routines = await loadRoutines();
    return { ...base, routines };
  };
  const close = () => { box.hidden = true; items = []; tok = null; tab = 'all'; lastData = null; seq++; };
  const token = () => {
    if (ta.selectionStart !== ta.selectionEnd) return null;
    const before = ta.value.slice(0, ta.selectionStart);
    const m = before.match(/(^|\s)@([^\s@]*)$/); // only after a space or at line start, so emails don't trigger it
    return m ? { start: before.length - m[2].length - 1, end: ta.selectionStart, q: m[2] } : null;
  };
  const draw = (d) => {
    lastData = d;
    const view = buildMentionView(d, tok.q, tab);
    tab = view.activeTab;
    items = view.rows.filter((r) => !r.sec);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    const empty = (view.activeTab === 'file' || view.activeTab === 'all') && d.truncated && !d.files.length
      ? t('이 폴더는 너무 커서 파일 목록을 보여주지 않아요')
      : view.activeTab === 'routine' ? t('찾는 루틴이 없어요')
        : view.activeTab === 'skill' ? t('찾는 스킬이 없어요')
          : view.activeTab === 'mcp' ? t('찾는 MCP가 없어요')
            : view.activeTab === 'file' ? t('찾는 파일·폴더가 없어요')
              : t('찾는 파일·폴더·스킬·MCP가 없어요');
    const tabsHtml = view.tabs.length
      ? `<div class="mention-tabs" role="tablist">${view.tabs.map((tb) => `<button type="button" class="mention-tab${tb.id === view.activeTab ? ' on' : ''}" role="tab" aria-selected="${tb.id === view.activeTab}" data-tab="${tb.id}">${esc(tb.label)}${tb.count != null ? `<span>${tb.count}</span>` : ''}</button>`).join('')}</div>`
      : '';
    let idx = 0;
    const listHtml = !items.length ? `<div class="mention-empty">${empty}</div>` : view.rows.map((r) => {
      if (r.sec) return `<div class="mention-sec">${esc(r.sec)}</div>`;
      const i = idx++;
      if (r.kind === 'more') {
        return `<div class="mention-item mention-more${i === sel ? ' on' : ''}" role="option" data-i="${i}"><span class="mi">${ICON.chev}</span><b>${esc(r.label)}</b></div>`;
      }
      if (r.kind === 'routine') {
        const icon = glyph(r.x.builtin ? 'spark' : 'steps');
        const flow = (r.x.steps || []).map((s) => toolOf(s.tool).name).join(' → ');
        const tag = r.x.builtin ? t('스타터') : t('내 루틴');
        const sub = `${tag}${flow ? ` · ${flow}` : ''}${r.x.description ? ` · ${r.x.description}` : ''}`;
        return `<div class="mention-item${i === sel ? ' on' : ''}" role="option" data-i="${i}"><span class="mi">${icon}</span><b>${esc(r.x.name)}</b><span class="ms">${esc(sub)}</span></div>`;
      }
      const sk = r.kind === 'skill' || r.kind === 'other' || r.kind === 'mcp';
      const icon = glyph(r.kind === 'mcp' ? 'plug' : sk ? 'spark' : r.kind === 'dir' ? 'folder' : 'file');
      const path0 = sk ? '' : r.x.replace(/\/$/, '');
      const name = sk ? r.x.name : path0.split('/').pop() + (r.kind === 'dir' ? '/' : '');
      const sub = r.kind === 'mcp' ? t('MCP 서버')
        : r.kind === 'other' ? `${t('{name} 스킬', { name: TOOL[r.x.from]?.name || r.x.from })}${r.x.description ? ` · ${r.x.description}` : ''}`
          : r.kind === 'skill' ? (r.x.scope === 'project' ? `${t('프로젝트 스킬')}${r.x.description ? ` · ${r.x.description}` : ''}` : (r.x.description || t('스킬')))
            : path0.includes('/') ? path0.slice(0, path0.lastIndexOf('/') + 1) : '';
      return `<div class="mention-item${i === sel ? ' on' : ''}" role="option" data-i="${i}"><span class="mi">${icon}</span><b>${esc(name)}</b><span class="ms">${esc(sub)}</span></div>`;
    }).join('');
    box.innerHTML = `${tabsHtml}<div class="mention-list">${listHtml}</div>`;
    box.hidden = false;
    box.querySelector('.mention-item.on')?.scrollIntoView({ block: 'nearest' });
  };
  const update = async () => {
    const next = token();
    if (!next) { if (tok) close(); return; }
    if (next.q !== tok?.q) sel = 0;
    tok = next;
    const my = ++seq;
    if (!MENTION_CACHE.get(cacheKey())?.data) { box.innerHTML = `<div class="mention-list"><div class="mention-empty">${t('찾는 중…')}</div></div>`; box.hidden = false; }
    const d = await load();
    if (my !== seq) return; // typed on or closed meanwhile
    draw(d);
  };
  const choose = (i) => {
    const r = items[i];
    if (!r || !tok) return;
    if (r.action?.tab && lastData) {
      tab = r.action.tab;
      sel = 0;
      draw(lastData);
      const listEl = box.querySelector('.mention-list');
      if (listEl) listEl.scrollTop = 0;
      ta.focus();
      return;
    }
    if (r.kind === 'routine') {
      const head = ta.value.slice(0, tok.start);
      const tail = ta.value.slice(tok.end).replace(/^ /, '');
      ta.value = head + tail;
      close();
      onChange();
      onRoutine?.(r.x);
      return;
    }
    const { value, caret } = applyMentionInsert(ta.value, tok, tool, r);
    ta.value = value;
    close();
    ta.focus();
    ta.setSelectionRange(caret, caret);
    onChange(); // resize + save the draft (setting .value doesn't fire input)
  };
  box.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the textarea (and phone keyboard) focused
  box.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn && lastData) {
      tab = tabBtn.dataset.tab;
      sel = 0;
      draw(lastData);
      const listEl = box.querySelector('.mention-list');
      if (listEl) listEl.scrollTop = 0;
      return;
    }
    const el = e.target.closest('[data-i]');
    if (el) choose(+el.dataset.i);
  });
  ta.addEventListener('input', update);
  ta.addEventListener('click', update);
  ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta) close(); }, 150));
  return {
    /** keydown while the list is open; true = handled (never while an IME is composing) */
    key(e) {
      if (box.hidden || e.isComposing || e.keyCode === 229) return false;
      if (e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation(); return true; }
      if (!items.length) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        sel = (sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        $$('.mention-item', box).forEach((el, i) => el.classList.toggle('on', i === sel));
        box.querySelector('.mention-item.on')?.scrollIntoView({ block: 'nearest' });
        e.preventDefault(); return true;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); choose(sel); return true; }
      return false;
    },
  };
}

function wireComposer(root, tool, onSend, draftKey, mentionCtx, { sessionOnly = false, sessionId = null, onRoutine = null, routineProject = null } = {}) {
  const prefs = { sessionId, raw: rawComposerPrefs(tool, sessionId) };
  const ta = $('[data-ref="input"]', root), btn = $('[data-ref="send"]', root);
  let atts = [];
  const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.38) + 'px'; btn.disabled = !ta.value.trim() && !atts.length; };
  const drawThumbs = () => {
    const el = $('[data-ref="thumbs"]', root);
    el.hidden = !atts.length;
    el.innerHTML = atts.map((a, i) => `<div class="thumb"><img src="${a.url}" alt=""><button data-i="${i}" aria-label="${t('빼기')}">${ICON.x}</button></div>`).join('');
    $$('button', el).forEach((b) => (b.onclick = () => { atts.splice(+b.dataset.i, 1); drawThumbs(); fit(); }));
  };
  // Same path for the file picker, clipboard paste and drag & drop: images only, 8 max.
  const addFiles = async (list) => {
    const imgs = [...list].filter((f) => f && f.type?.startsWith('image/'));
    if (!imgs.length) return false;
    const files = imgs.slice(0, Math.max(0, 8 - atts.length));
    for (const f of files) {
      try { atts.push(await shrinkImage(f)); } catch { toast(t('{name}을(를) 읽지 못했어요', { name: f.name || 'image' }), true); }
    }
    if (imgs.length > files.length || (files.length && atts.length >= 8)) toast(t('사진은 8장까지 첨부할 수 있어요'));
    drawThumbs(); fit();
    return true;
  };
  const fileIn = $('[data-ref="file"]', root);
  $('[data-ref="attach"]', root).onclick = () => fileIn.click();
  fileIn.onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    await addFiles(files);
  };
  const clipImages = (dt) => {
    if (!dt) return [];
    const files = [...(dt.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) return files;
    return [...(dt.items || [])].filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
  };
  ta.addEventListener('paste', (e) => {
    const files = clipImages(e.clipboardData);
    if (!files.length) return; // plain text paste stays native
    e.preventDefault();
    addFiles(files);
  });
  const chat = ta.closest('.chat');
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  if (chat) {
    let depth = 0;
    const off = () => { depth = 0; chat.classList.remove('dropping'); };
    chat.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; chat.classList.add('dropping'); });
    chat.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    chat.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--depth <= 0) off(); });
    chat.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); off();
      if (!(await addFiles(e.dataTransfer.files))) toast(t('사진 파일만 첨부할 수 있어요'), true);
      else ta.focus();
    });
  }
  const saveDraft = (v) => {
    if (sessionOnly) {
      if (v) sessionStorage.setItem(draftKey, v);
      else sessionStorage.removeItem(draftKey);
    } else store.set(draftKey, v);
  };
  const draft = sessionOnly
    ? (sessionStorage.getItem(draftKey) || '')
    : (sessionStorage.getItem(draftKey) || store.get(draftKey, ''));
  if (draft) { ta.value = draft; if (!sessionOnly) sessionStorage.removeItem(draftKey); }
  ta.oninput = () => { fit(); saveDraft(ta.value); };
  const mention = wireMention(root, tool, ta, mentionCtx, ta.oninput, { onRoutine, routineProject });
  ta.onkeydown = (e) => {
    if (mention.key(e)) return;
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; // IME (Korean/Japanese) is still composing
    const send = e.metaKey || e.ctrlKey || (DESK_KEYS.matches && !e.shiftKey && !e.altKey);
    if (!send) return; // Shift+Enter on desktop, plain Enter on touch → newline
    e.preventDefault();
    if (!btn.disabled) btn.click();
  };
  btn.onclick = async () => {
    const imgs = atts.slice();
    const text = ta.value.trim() || (imgs.length ? t('이 사진을 봐줘.') : '');
    if (!text) return;
    btn.disabled = true;
    const ok = await onSend(text, prefsFromRaw(tool, prefs.raw), imgs);
    if (ok) { ta.value = ''; atts = []; drawThumbs(); saveDraft(''); fit(); if (!DESK_KEYS.matches) ta.blur(); } else btn.disabled = false;
  };
  drawOpts(root, tool, prefs);
  fit();
  return {
    /** The model/effort/perm shown under this message box (= what the next message sends). */
    getPrefs: () => prefsFromRaw(tool, prefs.raw),
    /** Monotonic counter bumped whenever the user or session code changes this composer's permission mode. */
    getPermVersion: () => prefs.permVersion || 0,
    /** Update this session's permission mode without altering other tabs or new-chat defaults. */
    setPerm(perm) {
      if (!permCatalog(tool).some((o) => o.id === perm)) return false;
      prefs.raw = { ...prefs.raw, perm, permPinned: true };
      prefs.permVersion = (prefs.permVersion || 0) + 1;
      drawOpts(root, tool, prefs);
      this.remember();
      return true;
    },
    /** Keep the shown settings for this session after a message was sent, or once a new chat gets its session id. */
    remember(id = prefs.sessionId) {
      if (!id) return;
      prefs.sessionId = id;
      store.set(sessionPrefsKey(tool, id), prefs.raw);
    },
    setBusy(b) { ta.placeholder = b ? t('응답이 끝나면 이어서 보낼 수 있어요') : t('{name}에게 이어서 물어보기…', { name: toolOf(tool).name }); },
    focus() { ta.focus(); },
    insert(text) {
      ta.value = ta.value.trim() ? `${ta.value.trim()}\n\n${text}` : text;
      saveDraft(ta.value);
      fit();
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    },
  };
}

/** Root-scoped chat pane controller: powers both single mobile chat and multi-pane desktop workspace. */
function mountChatPane(root, opts = {}) {
  const { tool, id } = opts;
  const key = `${tool}:${id}`;
  let destroyed = false;
  let meta = {
    splitMode: Boolean(opts.splitMode),
    maximized: Boolean(opts.maximized),
    canAddSplit: Boolean(opts.canAddSplit),
    drawerOpen: Boolean(opts.drawerOpen),
  };

  chatLayout(root, {
    backHref: '#/',
    title: t('불러오는 중…'),
    subHtml: `<span class="tool-badge ${esc(tool)}">${esc(toolOf(tool).name)}</span>`,
    tool,
    showBack: !meta.splitMode,
    extraHead: `${refreshButton({ disabled: true })}<button class="icon-btn" data-ref="cmore" aria-label="${t('세션 메뉴')}">${ICON.more}</button>`,
  });
  let live = null, session = null, start = 0, busy = false, links = { from: [], to: [] };
  let loadVersion = 0, sending = false;
  let loadedOlder = false;
  let outcome = null, lim = null, deniedExpandedKey = null;
  let wsStatus = null, wsStatusSeq = 0;
  const msgsEl = $('[data-ref="msgs"]', root), scroll = $('[data-ref="scroll"]', root), alertsEl = $('[data-ref="calerts"]', root);
  const wsCtl = $('[data-ref="ws-ctl"]', root);

  const renderWsControls = () => {
    if (!wsCtl || !opts.onSplitAdd) return;
    const parts = [];
    if (session?.project && opts.onToggleProject) {
      parts.push(`<button type="button" class="pane-pill-btn${meta.drawerOpen ? ' on' : ''}" data-ws-proj title="${t('프로젝트 컨텍스트 패널 (Ctrl/⌘+.)')}">${glyph('folder')}<span>${t('프로젝트')}</span></button>`);
    }
    if (meta.canAddSplit) {
      parts.push(`<button type="button" class="pane-btn" data-ws-split title="${t('옆 창에 세션 분할 추가')}" aria-label="${t('옆 창에 세션 분할 추가')}">${WS_ICON.splitPlus}</button>`);
    }
    if (meta.splitMode && opts.onMaximize) {
      parts.push(`<button type="button" class="pane-btn" data-ws-max title="${meta.maximized ? t('분할 복원') : t('이 창 최대화')}" aria-label="${meta.maximized ? t('분할 복원') : t('이 창 최대화')}">${meta.maximized ? WS_ICON.restore : WS_ICON.maximize}</button>`);
    }
    if (meta.splitMode && opts.onClosePane) {
      parts.push(`<button type="button" class="pane-btn" data-ws-close title="${t('창 닫기')}" aria-label="${t('창 닫기')}">${WS_ICON.close}</button>`);
    }
    wsCtl.innerHTML = parts.join('');
    const backEl = $('[data-ref="back"]', root);
    if (backEl) backEl.hidden = meta.splitMode;
    $('[data-ws-proj]', wsCtl) && ($('[data-ws-proj]', wsCtl).onclick = () => opts.onToggleProject?.(session?.project));
    $('[data-ws-split]', wsCtl) && ($('[data-ws-split]', wsCtl).onclick = () => opts.onSplitAdd?.());
    $('[data-ws-max]', wsCtl) && ($('[data-ws-max]', wsCtl).onclick = () => opts.onMaximize?.());
    $('[data-ws-close]', wsCtl) && ($('[data-ws-close]', wsCtl).onclick = () => opts.onClosePane?.());
  };
  renderWsControls();

  const renderAlerts = () => {
    if (destroyed || !session || !alertsEl.isConnected) return;
    const stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    const gone = Boolean(session.workspace?.gone);
    const folderMissing = !gone && Boolean(session.folderMissing);
    const readOnly = gone || folderMissing;
    const compEl = $('.composer', root);
    if (compEl) compEl.hidden = readOnly;
    const ocKey = outcome?.kind === 'denied' ? String(outcome.at ?? 'denied') : null;
    const prevMore = $('.oc-denied-more-wrap', alertsEl);
    if (prevMore && ocKey && prevMore.dataset.ocAt === ocKey) {
      deniedExpandedKey = prevMore.open ? ocKey : null;
    }
    const parts = [];
    // Its work area (#137) was removed: readable, but Baton won't continue it in the original folder.
    if (gone) parts.push(`<div class="banner warn">${glyph('branch', 'inl')}<span class="bt">${t('이 대화의 작업 공간({branch})은 정리됐어요. 기록은 볼 수 있지만 이어서 보낼 수는 없어요.', { branch: esc(session.workspace.branch) })}</span><button type="button" class="btn sm" data-ws-gone-new>${t('새 세션')}</button></div>`);
    if (folderMissing) parts.push(`<div class="banner warn">${glyph('folder', 'inl')}<span class="bt">${t('이 대화의 폴더는 현재 디스크에 없어요. 이전 기록만 볼 수 있어요.')}</span></div>`);
    if (!readOnly && session.workspace?.moved) {
      const mergedHere = Boolean(wsStatus?.merged && wsStatus?.path === session.workspace.path);
      const movedMsg = mergedHere && wsStatus?.prNumber
        ? t('이 작업 공간은 지금 {current} 브랜치예요 (원래: {branch}) · PR #{n} 머지됨.', { current: esc(session.workspace.current), branch: esc(session.workspace.branch), n: wsStatus.prNumber })
        : t('이 작업 공간은 지금 {current} 브랜치예요 (원래: {branch}). 이어서 보내면 {current}에서 작업해요.', { current: esc(session.workspace.current), branch: esc(session.workspace.branch) });
      const movedActs = !session.workspace.inferred
        ? `<span class="bb"><button type="button" class="btn sm ${mergedHere ? 'ghost' : 'primary'}" data-ws-resolve>${t('브랜치 정리')}</button><button type="button" class="btn sm ${mergedHere ? 'primary' : 'ghost'}" data-ws-rm-banner>${t('작업 공간 정리')}</button></span>`
        : '';
      parts.push(`<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${movedMsg}</span>${movedActs}</div>`);
    } else if (!readOnly && session.workspace && !session.workspace.inferred && wsStatus?.merged && wsStatus?.path === session.workspace.path) {
      const mergedMsg = wsStatus.prNumber
        ? t('PR #{n}이 머지됐어요. 새 작업은 새 작업 공간에서 시작하세요.', { n: wsStatus.prNumber })
        : t('이 작업 공간의 브랜치가 머지됐어요. 새 작업은 새 작업 공간에서 시작하세요.');
      const origBtn = session.project ? `<button type="button" class="btn sm ghost" data-ws-orig-new>${t('새 작업 공간')}</button>` : '';
      parts.push(`<div class="banner ok">${glyph('checkCircle', 'inl')}<span class="bt">${mergedMsg}</span><span class="bb"><button type="button" class="btn sm primary" data-ws-rm-banner>${t('작업 공간 정리')}</button>${origBtn}</span></div>`);
    }
    if (!readOnly && session.terminal) parts.push(session.background
      ? `<div class="banner warn">${t('⏳ 다른 도구가 백그라운드에서 이 세션을 실행 중이에요. 진행 상황은 여기서 볼 수 있고, 끝난 뒤에 보내면 이어서 작업할 수 있어요.')}</div>`
      : `<div class="banner warn">${t('⚠️ 이 세션은 PC 터미널에서도 열려 있어요. 여기서 보내면 기록이 갈라질 수 있으니 PC 쪽이 쉬고 있을 때 보내세요.')}</div>`);
    const deniedOpen = Boolean(ocKey && deniedExpandedKey === ocKey);
    if (!readOnly && !busy && outcome) parts.push(outcomeCard(session, outcome, lim, { deniedOpen }));
    if (!readOnly && !busy && outcome?.kind !== 'limited') parts.push(limitWarn(session, lim));
    alertsEl.innerHTML = parts.join('');
    const moreEl = $('.oc-denied-more-wrap', alertsEl);
    if (moreEl) {
      moreEl.addEventListener('toggle', () => {
        deniedExpandedKey = moreEl.open && ocKey ? ocKey : null;
      });
    }
    $$('[data-handoff]', alertsEl).forEach((b) => (b.onclick = () => handoffSheet(session, links, outcome?.kind === 'limited' ? { reason: t('한도에 걸렸어요. 어디서 이어갈까요?') } : {})));
    $$('[data-newhere], [data-ws-gone-new]', alertsEl).forEach((b) => (b.onclick = () => newSessionHere(session)));
    $$('[data-ws-resolve]', alertsEl).forEach((b) => (b.onclick = () => {
      if (session?.workspace && !session.workspace.inferred) {
        resolveMovedWorkspaceSheet(session.workspace, () => { wsStatus = null; load({ keepScroll: true }); });
      }
    }));
    $$('[data-ws-rm-banner]', alertsEl).forEach((b) => (b.onclick = () => {
      if (session?.workspace && !session.workspace.inferred) {
        removeWorkspaceSheet(session.workspace, () => { wsStatus = null; load({ keepScroll: true }); });
      }
    }));
    $$('[data-ws-orig-new]', alertsEl).forEach((b) => (b.onclick = () => {
      if (!session?.project) return;
      if (WS?.isMounted?.()) WS.openPane({ kind: 'new', cwd: session.project, ws: 'new' });
      else location.hash = `#/new?cwd=${encodeURIComponent(session.project)}&ws=new`;
    }));
    $$('[data-sched-now]', alertsEl).forEach((b) => (b.onclick = async () => { if (await scheduleSheet(session)) load({ keepScroll: true }); }));
    const retryBtns = $$('[data-retryfull], [data-retryfull-session]', alertsEl);
    const runRetry = async (persistSession) => {
      if (busy || sending) return;
      const permVer = comp.getPermVersion();
      retryBtns.forEach((x) => { x.disabled = true; });
      const ok = await send(t('계속해. 방금 권한 때문에 막힌 작업을 이어서 진행해줘.'), { ...comp.getPrefs(), perm: 'full' });
      if (ok) {
        if (persistSession && !destroyed && comp.getPermVersion() === permVer) comp.setPerm('full');
      } else {
        retryBtns.forEach((x) => { if (x.isConnected) x.disabled = false; });
      }
    };
    $$('[data-retryfull]', alertsEl).forEach((b) => (b.onclick = () => runRetry(false)));
    $$('[data-retryfull-session]', alertsEl).forEach((b) => (b.onclick = () => runRetry(true)));
    $$('[data-open-perm-cfg]', alertsEl).forEach((b) => (b.onclick = async () => {
      if (b.disabled || permCfgSheetOpen) return;
      b.disabled = true;
      try {
        await openPermConfigSheet(session.tool, { isAlive: () => !destroyed && alertsEl.isConnected });
      } finally {
        if (b.isConnected) b.disabled = false;
      }
    }));
    $$('[data-oc-close]', alertsEl).forEach((b) => (b.onclick = () => {
      outcome = null; deniedExpandedKey = null; renderAlerts();
      api(`/api/sessions/${tool}/${encodeURIComponent(id)}/outcome`, { method: 'DELETE' }).then(() => loadState()).catch(() => {});
    }));
    if (stick) scroll.scrollTop = scroll.scrollHeight;
  };

  const load = async ({ keepScroll = false, manual = false } = {}) => {
    if (manual && (busy || sending)) return;
    const version = ++loadVersion;
    const keepOlder = manual && loadedOlder;
    const query = keepOlder ? `?from=${start}` : '';
    const d = await api(`/api/sessions/${tool}/${encodeURIComponent(id)}${query}`);
    if (destroyed || !msgsEl.isConnected) return;
    if (manual && (version !== loadVersion || busy || sending)) return;
    const oldScroll = scroll.scrollTop;
    const stickToBottom = !keepScroll || (manual && scroll.scrollHeight - oldScroll - scroll.clientHeight < 80);
    loadedOlder = keepOlder;
    session = d.session; start = d.start; links = d.links || links;
    $('[data-ref="ctitle"]', root).textContent = session.title;
    $('[data-ref="csub"]', root).innerHTML = `<span class="tool-badge ${esc(tool)}">${esc(toolOf(tool).name)}</span><span>${esc(projectName(session.project || session.cwd))}</span>${wsFlag(session.workspace)}${session.model ? `<span>· ${esc(session.model)}</span>` : ''}${session.notify < 0 ? `<span class="flag bell">${t('🔕 알림 꺼짐')}</span>` : ''}<span data-ref="cmcp"></span><span data-ref="cmem"></span>`;
    mcpChip(root, session);
    memoryChip(root, session);
    renderWsControls();
    opts.onProjectLoaded?.(session.project || null);
    const backEl = $('[data-ref="back"]', root);
    if (backEl) backEl.setAttribute('href', session.project ? `#/p/${encodeURIComponent(session.project)}` : '#/sessions');
    outcome = d.outcome || null;
    msgsEl.innerHTML = `${start > 0 ? `<button class="btn sm ghost load-older" data-ref="older">${t('이전 대화 더 보기')}</button>` : ''}<div data-ref="hobanners">${(session.moved ? `<div class="banner">📁 ${t('작업 폴더: {p} (원래 {o})', { p: esc(session.cwd), o: esc(session.origCwd || '') })}</div>` : '') + handoffBanners(links)}</div>${msgsHtml(d.messages)}<div data-ref="schedbanners"></div>`;
    enhanceCodeBlocks(msgsEl);
    enhanceServerCards(msgsEl, {
      sessionCwd: session.cwd,
      projectRoot: session.project || session.cwd,
      insertPrompt: (text) => comp?.insert?.(text),
      isAlive: () => !destroyed,
    });
    renderAlerts();
    if (session.workspace && !session.workspace.gone && !session.workspace.inferred) {
      const stSeq = ++wsStatusSeq;
      const wsPath = session.workspace.path;
      api(`/api/workspaces/status?path=${encodeURIComponent(wsPath)}${manual ? '&fresh=1' : ''}`).then((st) => {
        if (destroyed || stSeq !== wsStatusSeq || session?.workspace?.path !== wsPath) return;
        wsStatus = st;
        renderAlerts();
      }).catch(() => {});
    } else {
      wsStatusSeq++;
      wsStatus = null;
    }
    api(`/api/scheduled?key=${encodeURIComponent(`${tool}:${id}`)}`).then((sd) => {
      if (destroyed) return;
      const box = $('[data-ref="schedbanners"]', msgsEl); if (!box) return;
      box.innerHTML = scheduledBanner(sd.items || []);
      $$('[data-sched-cancel]', box).forEach((b) => (b.onclick = async () => { await api(`/api/scheduled/${b.dataset.schedCancel}/cancel`, { method: 'POST' }); toast(t('예약을 취소했어요')); load({ keepScroll: true }); }));
    }).catch(() => {});
    api('/api/limits').catch(() => ({})).then((l) => { window.dispatchEvent(new CustomEvent('baton:usage', { detail: { limits: l } })); if (!destroyed) { lim = l; renderAlerts(); } });
    if (!d.messages.length) msgsEl.insertAdjacentHTML('beforeend', `<div class="empty">${t('표시할 대화가 없어요')}</div>`);
    const lastMsg = d.messages[d.messages.length - 1];
    const lastAi = [...$$('.msg-ai', msgsEl)].pop();
    const readOnly = Boolean(session.workspace?.gone) || Boolean(session.folderMissing);
    const hasPendingAsk = !readOnly && !busy && !live && Boolean(d.pendingAsk?.questions?.length);
    if (hasPendingAsk) {
      const card = pendingAskCard(
        d.pendingAsk,
        (text, reqId) => send(text, comp.getPrefs(), [], reqId),
        async (reqId) => {
          try {
            const qs = reqId ? `?requestId=${encodeURIComponent(reqId)}` : '';
            await api(`/api/sessions/${tool}/${encodeURIComponent(id)}/ask${qs}`, { method: 'DELETE' });
            loadState();
            return true;
          } catch (e) {
            toast(e.message, true);
            if (e.data?.code === 'STALE_ASK') load({ keepScroll: true });
            return false;
          }
        },
      );
      if (lastAi) lastAi.after(card);
      else $('[data-ref="schedbanners"]', msgsEl)?.before(card);
    }
    const asked = !readOnly && !busy && !live && !hasPendingAsk && lastMsg?.role === 'assistant';
    const strictTextAsk = Boolean(d.askMcpStrict);
    const mq = asked ? parseQuestions(lastMsg.text, { strict: strictTextAsk }) : null;
    const ch = asked && !mq ? parseChoices(lastMsg.text, { strict: strictTextAsk }) : null;
    if (mq && lastAi) lastAi.after(textAskCard(mq, (text) => send(text, comp.getPrefs(), [])));
    if (ch && lastAi) {
      lastAi.insertAdjacentHTML('afterend', `<div class="quick-replies"><span>💬 ${t('눌러서 바로 답하기')}</span><div class="qr-opts">${ch.options.map((o, k) => `<button class="btn sm" data-qr-i="${k}" title="${esc(o.full)}">${esc(o.label)}</button>`).join('')}</div></div>`);
      $$('[data-qr-i]', msgsEl).forEach((b) => (b.onclick = async () => {
        const box = b.closest('.quick-replies');
        $$('button', box).forEach((x) => { x.disabled = true; });
        if (await send(ch.options[Number(b.dataset.qrI)].label, comp.getPrefs(), [])) box.remove();
        else $$('button', box).forEach((x) => { x.disabled = false; });
      }));
    }
    const wireOlder = () => {
      const older = $('[data-ref="older"]', msgsEl);
      if (!older) return;
      older.onclick = async () => {
        older.disabled = true;
        const h0 = scroll.scrollHeight;
        const o = await api(`/api/sessions/${tool}/${encodeURIComponent(id)}?before=${start}&seen=0`).catch((e) => {
          if (older.isConnected) { older.disabled = false; toast(e.message, true); }
        });
        if (!o || destroyed || !older.isConnected) return;
        loadVersion++;
        loadedOlder = true;
        start = o.start; older.remove();
        const hb = $('[data-ref="hobanners"]', msgsEl);
        hb.insertAdjacentHTML('afterend', msgsHtml(o.messages));
        enhanceCodeBlocks(msgsEl);
        enhanceServerCards(msgsEl, {
          sessionCwd: session.cwd,
          projectRoot: session.project || session.cwd,
          insertPrompt: (text) => comp?.insert?.(text),
          isAlive: () => !destroyed,
        });
        if (start > 0) msgsEl.insertAdjacentHTML('afterbegin', `<button class="btn sm ghost load-older" data-ref="older">${t('이전 대화 더 보기')}</button>`);
        scroll.scrollTop = scroll.scrollHeight - h0;
        wireOlder();
      };
    };
    wireOlder();
    if (stickToBottom) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
    else if (manual) scroll.scrollTop = oldScroll;
    if (d.run && !live) attachRun(d.run.id);
  };

  const attachRun = (runId, promptText, imgs) => {
    busy = true; comp.setBusy(true); outcome = null; deniedExpandedKey = null; renderAlerts();
    if (promptText) msgsEl.insertAdjacentHTML('beforeend', userBubble(promptText, imgs));
    live = liveRun(msgsEl, runId, {
      onDone: async (ev) => {
        live = null; busy = false; comp.setBusy(false);
        if (destroyed) return;
        await load({ keepScroll: true });
        const kind = ev.limited ? 'limited' : ev.denied?.length ? 'denied' : ev.ok === false && ev.error ? 'error' : null;
        if (!outcome && kind) {
          outcome = {
            kind,
            error: ev.error || null,
            denied: ev.denied || [],
            deniedDetails: ev.deniedDetails || [],
            perm: ev.perm || null,
            at: Date.now(),
          };
          renderAlerts();
        }
        scroll.scrollTop = scroll.scrollHeight;
        loadState();
      },
    });
    requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
  };

  const send = async (text, prefs, imgs, askRequestId = null) => {
    if (busy || sending) { toast(t('아직 응답 중이에요'), true); return false; }
    sending = true;
    loadVersion++;
    try {
      const body = { tool, sessionId: id, prompt: text, model: prefs.model, effort: prefs.effort, perm: prefs.perm, images: imgPayload(imgs) };
      if (askRequestId) body.askRequestId = askRequestId;
      const { run } = await api('/api/run', { body });
      comp.remember();
      $('.empty', msgsEl)?.remove();
      attachRun(run.id, text, imgs);
      loadState();
      return true;
    } catch (e) {
      if (e.data?.runId) { toast(t('이미 응답 중이에요 — 이어서 보여드릴게요')); attachRun(e.data.runId); return false; }
      toast(e.message, true);
      if (e.data?.code === 'STALE_ASK') load({ keepScroll: true });
      return false;
    } finally { sending = false; }
  };
  const comp = wireComposer(root, tool, send, `draft:${key}`, () => ({ session: id }), {
    sessionId: id,
    onRoutine: (routine) => session && ROUTINES.openRoutineRunSheet(routine, { cwd: session.cwd, originSessionKey: key }),
    routineProject: () => session?.project || session?.cwd || null,
  });
  $('[data-ref="cmore"]', root).onclick = () => session && sessionMenu(session, () => load({ keepScroll: true }), {
    onTrashed: () => {
      if (opts.onClosePane) opts.onClosePane();
      else if (G.navCount > 1) history.back();
      else location.hash = '#/sessions';
    },
  });

  const refreshBtn = $('[data-view-refresh]', root);
  bindRefreshButton(refreshBtn, () => Promise.all([load({ keepScroll: true, manual: true }), loadState()]));
  const ready = load().catch((e) => {
    if (!destroyed && msgsEl.isConnected) msgsEl.innerHTML = `<div class="empty"><b>${t('불러오지 못했어요')}</b>${esc(e.message)}</div>`;
  }).finally(() => { refreshBtn.disabled = false; });
  const onVis = () => { if (!destroyed && document.visibilityState === 'visible' && !live) load({ keepScroll: true }); };
  document.addEventListener('visibilitychange', onVis);
  let following = false;
  // Follow background progress. For a PC terminal, refresh the warning without replacing the message list.
  const follow = setInterval(async () => {
    if (destroyed || following || live || busy || document.visibilityState !== 'visible' || !session?.terminal) return;
    following = true;
    try {
      if (!session.background) {
        const current = session;
        const { session: state } = await api(`/api/sessions/${tool}/${encodeURIComponent(id)}?meta=1`);
        if (destroyed || live || busy || session !== current) return;
        if (!state.running && !(state.terminal && state.background)) {
          if (state.terminal !== current.terminal || state.background !== current.background) {
            session = { ...current, ...state };
            renderAlerts();
          }
          return;
        }
      }
      const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
      await load({ keepScroll: true });
      if (atBottom) scroll.scrollTop = scroll.scrollHeight;
    } catch { /* next tick */ } finally { following = false; }
  }, 5000);

  return {
    ready,
    getSession: () => session,
    getProjectId: () => session?.project || null,
    focusInput: () => comp.focus(),
    insertPrompt: (text) => comp.insert(text),
    reload: (o) => load(o),
    updateWorkspaceMeta(next) { meta = { ...meta, ...next }; renderWsControls(); },
    destroy() {
      destroyed = true;
      live?.close();
      clearInterval(follow);
      document.removeEventListener('visibilitychange', onVis);
    },
  };
}

async function viewChat([tool, id]) {
  if (WS?.canSplit?.()) {
    WS.openFromRoute({ kind: 'chat', tool, id });
    G.cleanup = () => WS.destroy();
    return;
  }
  const cleanVV = setupViewport();
  const ctrl = mountChatPane(app, { tool, id });
  G.cleanup = () => { ctrl.destroy(); cleanVV(); };
  await ctrl.ready;
}

/** Small "MCP n" chip in the chat header: how many servers this CLI loads here; red when one failed. */
async function mcpChip(root, session) {
  const cwd = session.cwd || session.project;
  if (!cwd) return;
  try {
    const d = await api(`/api/mcp/effective?cwd=${encodeURIComponent(cwd)}&tool=${session.tool}&session=${encodeURIComponent(`${session.tool}:${session.id}`)}`);
    const x = d.tools[session.tool];
    const el = $('[data-ref="cmcp"]', root);
    if (!x || !el) return;
    const on = x.servers.filter((s) => s.enabled === true);
    if (!on.length) return;
    const bad = on.some((s) => s.status && (s.status.status === 'fail' || s.status.status === 'auth'));
    const used = on.filter((s) => s.sessionUses).length;
    el.outerHTML = `<button class="flag mcpchip ${bad ? 'bad' : used ? 'used' : ''}" data-ref="cmcp" title="${t('이 세션의 MCP')}">${glyph('plug', 'inl')}${used ? t('MCP {m}/{n}', { m: used, n: on.length }) : t('MCP {n}', { n: on.length })}</button>`;
    $('[data-ref="cmcp"]', root).onclick = () => mcpSessionSheet(session);
  } catch { /* optional */ }
}

// ---------------------------------------------------------------- PROJECT SHARED MEMORY UI
function memSourceLabel(src) {
  if (!src || src === 'user') return t('직접 추가');
  if (src === 'dream') return t('자동 정리');
  return TOOL[src]?.name || src;
}

async function memoryChip(root, session) {
  const el = $('[data-ref="cmem"]', root);
  if (!el || !session?.project) return;
  if (G.state?.settings?.sharedMemory === false) { el.innerHTML = ''; return; }
  try {
    const d = await api(`/api/projects/${encodeURIComponent(session.project)}/memory`);
    const cur = $('[data-ref="cmem"]', root);
    if (!cur) return;
    if (!d.enabled && !d.items.length) { cur.innerHTML = ''; return; }
    const cls = d.enabled ? 'memchip' : 'memchip off';
    const label = d.enabled
      ? (d.items.length ? t('기억 {n}', { n: d.items.length }) : t('기억'))
      : t('기억 꺼짐');
    cur.outerHTML = `<button class="flag ${cls}" data-ref="cmem" title="${t('프로젝트 공유 메모리')}">${glyph('brain', 'inl')}${esc(label)}</button>`;
    $('[data-ref="cmem"]', root).onclick = () => openMemorySheet(session.project, () => memoryChip(root, session));
  } catch { /* optional */ }
}

// What a chat turn actually sent along with the prompt (the memory event carries the exact sections).
const MEM_SECTION_TITLES = [
  [/^Pinned rules/, () => t('고정 규칙')],
  [/^User preferences/, () => t('사용자 선호·규칙')],
  [/^Relevant past/, () => t('요청과 관련된 기억 (회상)')],
  [/^Decisions/, () => t('결정·주의점')],
  [/^Current state/, () => t('진행 중인 작업')],
  [/^Recent activity/, () => t('다른 세션의 최근 활동')],
  [/^Dev servers of other work areas/, () => t('다른 작업 공간의 개발 서버 (재사용 금지)')],
  [/^Dev servers/, () => t('실행 중인 개발 서버')],
  [/^Claude Code auto-memory/, () => t('Claude Code 자동 메모리')],
  [/^New \/ updated/, () => t('새로 바뀐 기억')],
  [/^No longer applies/, () => t('더 이상 유효하지 않은 기억')],
];
function memoryDeliverySheet(ev) {
  const titleOf = (raw) => { const hit = MEM_SECTION_TITLES.find(([re]) => re.test(raw)); return hit ? hit[1]() : raw; };
  const rowOf = (line) => {
    const m = line.match(/^- \[([^\]]+)\]\s*(.*)$/);
    if (m) return `<div class="mem-dlv-row"><div class="mem-dlv-meta">${esc(m[1])}</div><div>${esc(m[2])}</div></div>`;
    if (line.startsWith('- ')) return `<div class="mem-dlv-row"><div>${esc(line.slice(2))}</div></div>`;
    return `<div class="mem-dlv-row muted small">${esc(line)}</div>`;
  };
  const body = ev.sections.map((sec) => {
    const count = sec.lines.filter((l) => l.startsWith('- ')).length;
    return `<div class="mem-dlv"><h3>${esc(titleOf(sec.title))}${count ? ` <span>${count}</span>` : ''}</h3>${sec.lines.map(rowOf).join('')}</div>`;
  }).join('');
  sheet({
    title: t('이번에 AI에게 전달한 내용'),
    body: `<div class="mem-dlv-list">${body}</div>`,
    footer: `${ev.project ? `<button class="btn ghost" id="mdlv-all">${t('전체 메모리 보기')}</button>` : ''}<button class="btn primary" id="mdlv-close">${t('닫기')}</button>`,
    onMount(el, close) {
      $('#mdlv-close', el).onclick = () => close();
      const all = $('#mdlv-all', el);
      if (all) all.onclick = () => { close(); openMemorySheet(ev.project); };
    },
  });
}

function memoryItemSheet(projectId, initial = {}, onSaved = null) {
  const isEdit = Boolean(initial?.id);
  const pinned = initial?.pinned !== undefined ? Boolean(initial.pinned) : !isEdit;
  const isArchived = Boolean(initial?.archived);
  sheet({
    title: isEdit ? t('공유 메모리 수정') : t('공유 메모리에 추가'),
    body: `
      <div class="mem-form">
        ${isArchived ? `<div class="small muted">${t('보관된 기억이에요. 되살리면 다시 모든 AI에게 전달돼요.')}</div>` : ''}
        <textarea id="mtxt" rows="4" maxlength="400" placeholder="${t('예) 로그인은 세션 쿠키 대신 JWT를 사용한다')}">${esc(initial?.text || '')}</textarea>
        <label class="mem-pin-row"><input type="checkbox" id="mpin" ${pinned ? 'checked' : ''}><span>📌 <b>${t('항상 고정')}</b> · ${t('최우선으로 전달하고 자동 정리에서 보호해요')}</span></label>
      </div>`,
    footer: `${isEdit ? `<button class="btn danger-fill" id="mdel">${t('지우기')}</button>` : ''}${isEdit && !isArchived ? `<button class="btn ghost" id="march">${t('보관하기')}</button>` : ''}<button class="btn ghost" id="mcancel">${t('취소')}</button><button class="btn primary" id="msave">${isArchived ? t('되살리기') : t('저장')}</button>`,
    onMount(el, close) {
      $('#mcancel', el).onclick = () => close();
      $('#msave', el).onclick = async () => {
        const text = $('#mtxt', el).value.trim();
        if (!text) { toast(t('내용을 적어주세요'), true); return; }
        const isPinned = $('#mpin', el).checked;
        try {
          if (isEdit) await api(`/api/projects/${encodeURIComponent(projectId)}/memory/${initial.id}`, { method: 'PATCH', body: { text, pinned: isPinned } });
          else await api(`/api/projects/${encodeURIComponent(projectId)}/memory`, { method: 'POST', body: { text, pinned: isPinned, sourceKey: initial?.sourceKey || 'user' } });
          toast(isArchived ? t('되살렸어요') : t('공유 메모리에 저장했어요'));
          close(true);
          onSaved?.();
        } catch (e) { toast(e.message, true); }
      };
      $('#march', el) && ($('#march', el).onclick = async () => {
        try {
          await api(`/api/projects/${encodeURIComponent(projectId)}/memory/${initial.id}`, { method: 'PATCH', body: { archived: true } });
          toast(t('보관했어요'));
          close(true);
          onSaved?.();
        } catch (e) { toast(e.message, true); }
      });
      $('#mdel', el) && ($('#mdel', el).onclick = async () => {
        try {
          await api(`/api/projects/${encodeURIComponent(projectId)}/memory/${initial.id}`, { method: 'DELETE' });
          toast(t('메모리를 지웠어요'));
          close(true);
          onSaved?.();
        } catch (e) { toast(e.message, true); }
      });
      setTimeout(() => $('#mtxt', el)?.focus(), 60);
    },
  });
}

function renderMemoryItems(items, { compact = false } = {}) {
  if (!items.length) return `<div class="muted small mem-empty">${t('아직 저장된 프로젝트 기억이 없어요. Baton에서 대화하면 중요한 내용이 자동으로 쌓여요.')}</div>`;
  return items.map((m) => `
    <button type="button" class="mem-row${compact ? ' compact' : ''}" data-mid="${m.id}">
      <div class="mem-top">
        ${m.pinned ? '<span class="mem-pin" title="Pinned">📌</span>' : ''}
        <span class="mem-src">${esc(memSourceLabel(m.sourceTool))}</span>
        ${m.branch ? `<span class="mem-br">${esc(m.branch)}</span>` : ''}
        <span class="mem-ts">${ago(m.updated)}</span>
      </div>
      <div class="mem-text">${esc(m.text)}</div>
    </button>`).join('');
}

async function renderMemoryPanel(container, projectId, { onChanged = null, inSheet = false, onData = null } = {}) {
  if (!container) return;
  let query = container.dataset.memQuery || '';
  let filter = container.dataset.memFilter || 'all';
  const PAGE_SIZE = 8;
  let limit = PAGE_SIZE;
  const draw = async () => {
    const prevActive = document.activeElement;
    const keepFocus = prevActive && prevActive.id === 'pmem-q' && container.contains(prevActive);
    const selStart = keepFocus ? prevActive.selectionStart : null;
    const selEnd = keepFocus ? prevActive.selectionEnd : null;
    const qs = query ? `?q=${encodeURIComponent(query)}` : '';
    const d = await api(`/api/projects/${encodeURIComponent(projectId)}/memory${qs}`);
    if (!container.isConnected) return;
    if (!query) onData?.(d, { refresh: draw });
    const pinnedCount = d.items.filter((x) => x.pinned).length;
    const autoCount = d.items.length - pinnedCount;
    const archived = d.archived || [];
    if (filter === 'pinned' && !pinnedCount && !query) filter = 'all';
    if (filter === 'archived' && !archived.length && !query) filter = 'all';
    const filtered = filter === 'pinned' ? d.items.filter((x) => x.pinned)
      : filter === 'auto' ? d.items.filter((x) => !x.pinned)
      : filter === 'archived' ? archived
      : d.items;
    const shown = filtered.slice(0, limit);
    const head = inSheet ? '' : `<div class="section-h"><h2>${t('공유 메모리')}${glyph('brain', 'h2i')}</h2><span class="count">${d.items.length}</span>
      <label class="switch sm" title="${t('이 프로젝트의 공유 메모리 켜기/끄기')}"><input type="checkbox" id="pmem-sw" ${!d.memoryOff ? 'checked' : ''}><i></i></label></div>`;
    let body;
    if (!d.globalEnabled) {
      body = `<div class="card mem-card"><div class="muted small">${t('설정에서 프로젝트 공유 메모리가 꺼져 있어요.')} <a href="#/settings">${t('설정으로 이동 ›')}</a></div></div>`;
    } else if (d.memoryOff) {
      body = `<div class="card mem-card"><div class="muted small" style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span>${t('이 프로젝트에서는 공유 메모리가 꺼져 있어요.')}</span>${inSheet ? `<button class="btn sm" id="pmem-on">${t('다시 켜기')}</button>` : ''}</div></div>`;
    } else {
      const showSearch = d.items.length + archived.length >= 5 || Boolean(query);
      const showFilter = pinnedCount > 0 || archived.length > 0 || filter !== 'all';
      const emptyMsg = query || filter !== 'all'
        ? `<div class="muted small mem-empty">${t('조건에 맞는 기억이 없어요.')}</div>`
        : '';
      body = `<div class="card mem-card">
        <div class="mem-bar">
          ${showSearch ? `<input class="mem-search" id="pmem-q" placeholder="${t('기억 검색…')}" value="${esc(query)}">` : `<span class="small muted">${t('모든 AI CLI가 이 기억을 함께 참고해요')}</span>`}
          <div class="mem-btns">
            ${d.items.length >= 2 ? `<button class="btn sm ghost" id="pmem-dream" title="${t('중복·오래된 기억 통합 정리')}">✨ ${t('정리')}</button>` : ''}
            <button class="btn sm" id="pmem-add">+ ${t('추가')}</button>
          </div>
        </div>
        ${showFilter ? `<div class="mem-filters">
          <button type="button" class="mem-f${filter === 'all' ? ' on' : ''}" data-mf="all">${t('전체')} <span>${d.items.length}</span></button>
          <button type="button" class="mem-f${filter === 'pinned' ? ' on' : ''}" data-mf="pinned">📌 ${t('고정')} <span>${pinnedCount}</span></button>
          <button type="button" class="mem-f${filter === 'auto' ? ' on' : ''}" data-mf="auto">${t('자동')} <span>${autoCount}</span></button>
          ${archived.length || filter === 'archived' ? `<button type="button" class="mem-f${filter === 'archived' ? ' on' : ''}" data-mf="archived">${t('보관')} <span>${archived.length}</span></button>` : ''}
        </div>` : ''}
        ${filter === 'archived' && shown.length ? `<div class="small muted mem-empty">${t('보관된 기억은 평소엔 AI에게 전달되지 않고, 요청과 관련 있을 때만 찾아서 전달돼요.')}</div>` : ''}
        <div class="mem-list">${shown.length ? renderMemoryItems(shown) : (emptyMsg || renderMemoryItems([]))}</div>
        ${filtered.length > shown.length ? `<button type="button" class="btn sm ghost block mem-more" id="pmem-more">${t('더 보기 ({n}개 남음)', { n: filtered.length - shown.length })}</button>` : ''}
        ${d.stats?.lastDreamAt ? `<div class="small muted mem-foot">${t('마지막 자동 정리: {ago}', { ago: ago(d.stats.lastDreamAt) })}</div>` : ''}
      </div>`;
    }
    container.innerHTML = `${head}${body}`;
    const sw = $('#pmem-sw', container);
    if (sw) sw.onchange = async () => {
      await api(`/api/projects/${encodeURIComponent(projectId)}/meta`, { body: { memoryOff: !sw.checked } });
      toast(sw.checked ? t('이 프로젝트의 공유 메모리를 켰어요') : t('이 프로젝트의 공유 메모리를 껐어요'));
      await draw();
      onChanged?.();
    };
    const onBtn = $('#pmem-on', container);
    if (onBtn) onBtn.onclick = async () => {
      await api(`/api/projects/${encodeURIComponent(projectId)}/meta`, { body: { memoryOff: false } });
      await draw();
      onChanged?.();
    };
    const qInput = $('#pmem-q', container);
    if (qInput) {
      if (keepFocus) {
        qInput.focus({ preventScroll: true });
        if (selStart != null && selEnd != null) { try { qInput.setSelectionRange(selStart, selEnd); } catch { /* ignore */ } }
      }
      let tm;
      qInput.oninput = () => {
        query = qInput.value;
        limit = PAGE_SIZE;
        container.dataset.memQuery = query;
        clearTimeout(tm);
        tm = setTimeout(() => draw(), 180);
      };
    }
    $$('[data-mf]', container).forEach((b) => (b.onclick = () => {
      filter = b.dataset.mf;
      limit = PAGE_SIZE;
      container.dataset.memFilter = filter;
      draw();
    }));
    const moreBtn = $('#pmem-more', container);
    if (moreBtn) moreBtn.onclick = () => { limit += PAGE_SIZE; draw(); };
    const addBtn = $('#pmem-add', container);
    if (addBtn) addBtn.onclick = () => memoryItemSheet(projectId, { pinned: true }, async () => { await draw(); onChanged?.(); });
    const dreamBtn = $('#pmem-dream', container);
    if (dreamBtn) dreamBtn.onclick = async () => {
      dreamBtn.disabled = true;
      dreamBtn.textContent = `✨ ${t('정리 중…')}`;
      try {
        const r = await api(`/api/projects/${encodeURIComponent(projectId)}/memory/dream`, { method: 'POST' });
        toast(r.changed ? t('기억 {n}건을 정리했어요', { n: r.changed }) : t('이미 깔끔한 상태예요'));
        await draw();
        onChanged?.();
      } catch (e) { toast(e.message, true); }
      if (dreamBtn.isConnected) { dreamBtn.disabled = false; dreamBtn.textContent = `✨ ${t('정리')}`; }
    };
    const byId = new Map([...d.items, ...(d.archived || [])].map((x) => [String(x.id), x]));
    $$('[data-mid]', container).forEach((b) => (b.onclick = () => {
      const it = byId.get(b.dataset.mid);
      if (it) memoryItemSheet(projectId, it, async () => { await draw(); onChanged?.(); });
    }));
  };
  await draw().catch(() => {});
}

function renderMemoryPreview(box, projectId, d, { onOpenAll, onRefresh }) {
  if (!box || !box.isConnected) return;
  const head = `<div class="section-h"><h2>${t('공유 메모리')}${glyph('brain', 'h2i')}</h2><span class="count">${d.items.length}</span>
    <button type="button" class="more" data-mem-all>${t('전체 보기 ›')}</button></div>`;
  let body;
  if (!d.globalEnabled) {
    body = `<div class="card compact-empty"><span>${t('설정에서 공유 메모리가 꺼져 있어요')}</span><a class="btn sm ghost" href="#/settings">${t('설정')} ›</a></div>`;
  } else if (d.memoryOff) {
    body = `<div class="card compact-empty"><span>${t('이 프로젝트에서는 공유 메모리가 꺼져 있어요.')}</span><button type="button" class="btn sm ghost" data-prev-on>${t('다시 켜기')}</button></div>`;
  } else if (!d.items.length) {
    body = `<div class="card compact-empty"><span>${t('아직 저장된 기억이 없어요')}</span><button type="button" class="btn sm ghost" data-prev-add>+ ${t('추가')}</button></div>`;
  } else {
    const top = [...d.items]
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updated || 0) - (a.updated || 0))
      .slice(0, 3);
    const rest = d.items.length - top.length;
    body = `<div class="card mem-card mem-preview-card">
      <div class="mem-list">${renderMemoryItems(top, { compact: true })}</div>
      ${rest > 0 ? `<button type="button" class="mem-preview-more" data-mem-all>${t('외 {n}개 기억 더 보기 ›', { n: rest })}</button>` : ''}
    </div>`;
  }
  box.innerHTML = `${head}${body}`;
  $$('[data-mem-all]', box).forEach((b) => (b.onclick = () => onOpenAll?.()));
  const onBtn = $('[data-prev-on]', box);
  if (onBtn) onBtn.onclick = async () => {
    await api(`/api/projects/${encodeURIComponent(projectId)}/meta`, { body: { memoryOff: false } });
    toast(t('이 프로젝트의 공유 메모리를 켰어요'));
    onRefresh?.();
  };
  const addBtn = $('[data-prev-add]', box);
  if (addBtn) addBtn.onclick = () => memoryItemSheet(projectId, { pinned: true }, () => onRefresh?.());
  const byId = new Map(d.items.map((x) => [String(x.id), x]));
  $$('[data-mid]', box).forEach((b) => (b.onclick = () => {
    const it = byId.get(b.dataset.mid);
    if (it) memoryItemSheet(projectId, it, () => onRefresh?.());
  }));
}

function loadProjectMemory(box, project, { previewEl = null, onCount = null, onOpenAll = null } = {}) {
  if (!box || !project?.id) return;
  renderMemoryPanel(box, project.id, {
    onData: (d, { refresh }) => {
      onCount?.(d.globalEnabled && !d.memoryOff ? d.items.length : 0);
      if (previewEl) renderMemoryPreview(previewEl, project.id, d, { onOpenAll, onRefresh: refresh });
    },
  });
}

function openMemorySheet(projectId, onChanged = null) {
  sheet({
    title: t('프로젝트 공유 메모리'),
    body: `<div id="msheet-body"><div class="skeleton" style="height:100px"></div></div>`,
    onMount(el) {
      renderMemoryPanel($('#msheet-body', el), projectId, { onChanged, inSheet: true });
    },
  });
}

function mountNewChatPane(root, opts = {}) {
  let destroyed = false;
  let live = null;
  let comp = null;
  let tool = opts.tool || store.get('newtool', INSTALLED()[0] || 'claude');
  if (!INSTALLED().includes(tool)) tool = INSTALLED()[0] || 'claude';
  const prefillCwdKey = opts.prefillId ? `baton.prefill.cwd.${opts.prefillId}` : null;
  let cwd = (prefillCwdKey && sessionStorage.getItem(prefillCwdKey)) || opts.cwd || G.state?.settings?.defaultCwd || store.get('newcwd', G.state?.defaultCwd || '~');
  let meta = {
    splitMode: Boolean(opts.splitMode),
    maximized: Boolean(opts.maximized),
    canAddSplit: Boolean(opts.canAddSplit),
    drawerOpen: Boolean(opts.drawerOpen),
  };

  const renderWsControls = () => {
    const wsCtl = $('[data-ref="ws-ctl"]', root);
    if (!wsCtl || !opts.onSplitAdd) return;
    const parts = [];
    if (meta.canAddSplit) parts.push(`<button type="button" class="pane-btn" data-ws-split title="${t('옆 창에 세션 분할 추가')}" aria-label="${t('옆 창에 세션 분할 추가')}">${WS_ICON.splitPlus}</button>`);
    if (meta.splitMode && opts.onMaximize) parts.push(`<button type="button" class="pane-btn" data-ws-max title="${meta.maximized ? t('분할 복원') : t('이 창 최대화')}" aria-label="${meta.maximized ? t('분할 복원') : t('이 창 최대화')}">${meta.maximized ? WS_ICON.restore : WS_ICON.maximize}</button>`);
    if (meta.splitMode && opts.onClosePane) parts.push(`<button type="button" class="pane-btn" data-ws-close title="${t('창 닫기')}" aria-label="${t('창 닫기')}">${WS_ICON.close}</button>`);
    wsCtl.innerHTML = parts.join('');
    const backEl = $('[data-ref="back"]', root);
    if (backEl) backEl.hidden = meta.splitMode;
    $('[data-ws-split]', wsCtl) && ($('[data-ws-split]', wsCtl).onclick = () => opts.onSplitAdd?.());
    $('[data-ws-max]', wsCtl) && ($('[data-ws-max]', wsCtl).onclick = () => opts.onMaximize?.());
    $('[data-ws-close]', wsCtl) && ($('[data-ws-close]', wsCtl).onclick = () => opts.onClosePane?.());
  };

  // Targeted shortcuts keep the ordinary new-chat text draft. Only their folder selection is link-specific.
  const promptId = opts.shortcut ? null : opts.prefillId;
  const sessionDraft = Boolean(promptId || opts.prompt);
  const draftKey = promptId ? `baton.prefill.${promptId}` : (opts.prompt ? 'draft:new:req' : 'draft:new');
  if (opts.prompt && sessionStorage.getItem(draftKey) === null) {
    sessionStorage.setItem(draftKey, opts.prompt);
  }
  const keepDraft = () => {
    const ta = $('[data-ref="input"]', root);
    if (!ta) return;
    if (ta.value) sessionStorage.setItem(draftKey, ta.value);
    else if (sessionDraft) sessionStorage.removeItem(draftKey);
  };
  const pickDir = async () => {
    const selected = await folderPicker(cwd);
    if (!selected || destroyed) return;
    cwd = selected;
    if (prefillCwdKey) {
      sessionStorage.setItem(prefillCwdKey, cwd);
      const m = location.hash.match(/^#\/new\?(.*)$/);
      if (m) {
        const sp = new URLSearchParams(m[1]);
        if (sp.get('prefill') === opts.prefillId) {
          sp.set('cwd', cwd);
          const h = `#/new?${sp.toString()}`;
          G.skipHash = h;
          history.replaceState(history.state, '', h);
        }
      }
    }
    store.set('newcwd', cwd); keepDraft(); render2();
  };
  // Separate work area (#137): offered only for a git project. "This folder" stays the default; users can also
  // join an active worktree / open an existing branch, or create a fresh work area.
  const area = {
    mode: 'here', name: '', prefix: 'auto', base: 'default', baseTouched: false,
    info: null, inspectFailed: false, for: null, seq: 0, creating: false, sending: false, loading: null,
    targets: null, targetsFor: null, targetsSeq: 0, targetsLoading: false, targetsFetching: false,
    targetQuery: '', moreBranches: 0, target: null,
  };
  const effectiveCwd = () => (area.mode === 'existing' && area.target?.kind === 'worktree' && area.target.path ? area.target.path : cwd);
  // The choice is part of the draft: after a reload the message comes back, and so must the chosen workspace mode.
  const areaKey = opts.shortcut ? `${draftKey}:area:${opts.prefillId}` : `${draftKey}:area`;
  const saveArea = () => {
    try {
      sessionStorage.setItem(areaKey, JSON.stringify({
        cwd, mode: area.mode, name: area.name, prefix: area.prefix, base: area.base, baseTouched: area.baseTouched,
        target: area.target ? (area.target.kind === 'worktree'
          ? { kind: 'worktree', path: area.target.path, branch: area.target.branch, detached: Boolean(area.target.detached), name: area.target.name, isMain: Boolean(area.target.isMain) }
          : { kind: 'branch', name: area.target.name, ref: area.target.ref, branchKind: area.target.branchKind, remote: area.target.remote || null }) : null,
      }));
    } catch { /* storage full / private mode */ }
  };
  const savedArea = () => { try { return JSON.parse(sessionStorage.getItem(areaKey) || 'null'); } catch { return null; } };
  const setCreating = (on, label = null) => {
    area.creating = on;
    const bar = $('.newbar', root);
    if (!bar) return;
    $$('button, input, select', bar).forEach((el) => { el.disabled = on; });
    const busyEl = $('[data-ref="nwsbusy"]', bar);
    if (busyEl) {
      if (label) { const sp = $('span', busyEl); if (sp) sp.textContent = label; }
      busyEl.hidden = !on;
    }
  };
  const formatBusyWho = (busyList) => {
    const first = (busyList || [])[0];
    if (!first) return '';
    const firstName = TOOL[first.tool]?.name || first.tool;
    return busyList.length > 1 ? t('{name} 외 {n}개', { name: firstName, n: busyList.length - 1 }) : firstName;
  };
  const sameTarget = (a, b) => Boolean(a && b && a.kind === b.kind && (a.kind === 'worktree' ? a.path === b.path : (a.name === b.name && a.ref === b.ref)));
  const reconcileTarget = (targets) => {
    if (!area.target || !targets) return;
    if (area.target.kind === 'worktree') {
      const hit = (targets.worktrees || []).find((w) => w.path === area.target.path);
      const branchStillMatches = hit && (!area.target.branch || hit.branch === area.target.branch)
        && (area.target.detached === undefined || Boolean(hit.detached) === Boolean(area.target.detached));
      area.target = branchStillMatches
        ? { kind: 'worktree', path: hit.path, branch: hit.branch, detached: Boolean(hit.detached), name: hit.name, isMain: hit.isMain, busy: hit.busy || [] }
        : null;
      if (!area.target) saveArea();
    } else if (area.target.kind === 'branch') {
      const hit = (targets.branches || []).find((b) => b.name === area.target.name && (!area.target.ref || b.ref === area.target.ref));
      if (hit) {
        area.target = { kind: 'branch', name: hit.name, ref: hit.ref, branchKind: hit.kind, remote: hit.remote || null };
      } else if (area.target.branchKind !== 'remote' && !area.info?.subdir) {
        // At the repository root, a local branch can follow its new checkout.
        const wt = (targets.worktrees || []).find((w) => !w.detached && w.branch === area.target.name);
        area.target = wt ? { kind: 'worktree', path: wt.path, branch: wt.branch, detached: false, name: wt.name, isMain: wt.isMain, busy: wt.busy || [] } : null;
        if (!area.target) saveArea();
      } else {
        // Require a fresh choice if switching to a checkout could change the selected ref or subfolder.
        area.target = null;
        saveArea();
      }
    }
  };
  const loadTargets = ({ fetch = false, force = false } = {}) => {
    if (!fetch && !force && area.targetsFor === cwd && (area.targets || area.targetsLoading)) return;
    const isReload = area.targetsFor === cwd && Boolean(area.targets);
    const my = ++area.targetsSeq;
    area.targetsFor = cwd;
    area.targetsLoading = !isReload;
    area.targetsFetching = Boolean(fetch);
    renderExistingBody();
    api(`/api/workspaces/targets?cwd=${encodeURIComponent(cwd)}${fetch ? '&fetch=1' : ''}`)
      .then((res) => {
        if (destroyed || my !== area.targetsSeq) return;
        area.targets = res;
        area.targetsLoading = false;
        area.targetsFetching = false;
        reconcileTarget(res);
        if (area.info && res?.worktrees) {
          area.info.workAreasCount = res.worktrees.filter((w) => !w.isMain).length;
          const cntEl = $('[data-ref="nwsexist-n"]', root);
          if (cntEl) {
            cntEl.textContent = area.info.workAreasCount > 0 ? String(area.info.workAreasCount) : '';
            cntEl.hidden = !(area.info.workAreasCount > 0);
          }
        }
        renderExistingBody();
      })
      .catch(() => {
        if (destroyed || my !== area.targetsSeq) return;
        area.targetsLoading = false;
        area.targetsFetching = false;
        renderExistingBody();
      });
  };
  const loadArea = ({ force = false } = {}) => {
    if (!force && area.for === cwd && !area.inspectFailed) { renderArea(); return area.loading; }
    const my = ++area.seq;
    const firstFolder = area.for === null;
    const isRetry = area.for === cwd;
    area.for = cwd;
    area.inspectFailed = false;
    let wantNewWs = false;
    if (!isRetry) {
      area.info = null; area.mode = 'here'; area.base = 'default'; area.name = ''; area.prefix = 'auto'; area.baseTouched = false;
      area.targetsSeq++; // Discard any pending target list from the previous folder.
      area.targets = null; area.targetsFor = null; area.targetsLoading = false; area.targetsFetching = false; area.targetQuery = ''; area.moreBranches = 0; area.target = null;
      const saved = savedArea();
      if (firstFolder && opts.ws === 'new' && (!opts.cwd || cwd === opts.cwd)) {
        area.mode = 'new';
        wantNewWs = true;
      } else if (saved && saved.cwd === cwd) {
        const m = saved.mode === 'new' || saved.mode === 'existing' ? saved.mode : 'here';
        Object.assign(area, {
          mode: m,
          name: String(saved.name || ''),
          prefix: saved.prefix !== undefined && isValidWsPrefix(String(saved.prefix)) ? String(saved.prefix) : 'auto',
          base: saved.base === 'current' ? 'current' : 'default',
          baseTouched: Boolean(saved.baseTouched),
          target: saved.target && (saved.target.kind === 'worktree' || saved.target.kind === 'branch') ? saved.target : null,
        });
      } else if (firstFolder && opts.shortcut && cwd === opts.cwd) {
        const { branch, path, detached } = opts.shortcut;
        area.mode = 'existing';
        area.targetQuery = branch;
        if (path) area.target = { kind: 'worktree', path, branch, detached };
      }
    }
    renderArea();
    area.loading = (async () => {
      let info = null;
      let failed = false;
      try { info = await api(`/api/workspaces/inspect?cwd=${encodeURIComponent(cwd)}`); }
      catch { failed = true; }
      if (destroyed || my !== area.seq) return;
      area.info = info;
      if (wantNewWs && !failed && (!info?.git || !info?.eligible)) area.mode = 'here';
      // Git inspection can also return a successful HTTP response without eligible workspace data.
      area.inspectFailed = failed || (area.mode !== 'here' && !info?.gone && !info?.eligible);
      // the picked sub-folder only exists on the current branch: start there unless the user chose otherwise
      const sub = info?.subdir;
      if (sub && !sub.inBase && sub.inCurrent && !area.baseTouched) area.base = 'current';
      renderArea();
      if (area.mode === 'existing' && info?.git && info.eligible) loadTargets();
    })();
    return area.loading;
  };
  const renderExistingBody = ({ resetScroll = false } = {}) => {
    const body = $('[data-ref="wsexist-body"]', root);
    if (!body) return;
    const refBtn = $('[data-ref="nwsrefresh"]', root);
    if (refBtn) {
      refBtn.disabled = area.creating || area.targetsFetching;
      refBtn.hidden = Boolean(area.targets && !area.targets.hasRemotes);
      refBtn.classList.toggle('is-spin', area.targetsFetching);
    }
    if (area.targetsLoading && !area.targets) {
      body.innerHTML = `<div class="wsbusy"><i class="spin"></i><span>${t('작업 공간과 브랜치를 불러오는 중…')}</span></div>`;
      return;
    }
    const targets = area.targets;
    if (!targets || !targets.git) {
      body.innerHTML = `<div class="wshint">${t('작업 공간과 브랜치 목록을 불러오지 못했어요.')}</div>`;
      return;
    }
    const q = area.targetQuery.trim().toLowerCase();
    // Hide the main checkout when it is already the folder picked in "이 폴더에서".
    const allWts = (targets.worktrees || []).filter((w) => !(w.isMain && w.current));
    const matchWt = (w) => !q || [w.branch, w.name, w.path, w.isMain ? t('원래 폴더') : ''].filter(Boolean).join(' ').toLowerCase().includes(q);
    const matchBr = (b) => !q || [b.name, b.remote, b.subject].filter(Boolean).join(' ').toLowerCase().includes(q);
    const wts = allWts.filter(matchWt);
    const brs = (targets.branches || []).filter(matchBr);
    if (q) brs.sort((a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q));
    const branchPageSize = 30;
    const shownBrs = brs.slice(0, (q ? branchPageSize : 8) + area.moreBranches);
    const moreCount = Math.min(branchPageSize, brs.length - shownBrs.length);

    const wtRow = (w, i) => {
      const sel = sameTarget(area.target, { kind: 'worktree', path: w.path });
      const who = formatBusyWho(w.busy);
      const label = w.isMain ? `${t('원래 폴더')} · ${w.branch || 'HEAD'}` : (w.branch || w.name);
      const tags = [
        w.current ? `<span class="wstag">${t('현재')}</span>` : '',
        who ? `<span class="wstag warn">${esc(t('{name} 작업 중', { name: who }))}</span>` : '',
        w.merged ? `<span class="wstag ok">${t('머지됨')}</span>` : '',
        w.prNumber ? `<span class="wstag">PR #${w.prNumber}</span>` : '',
      ].filter(Boolean).join('');
      return `<button type="button" class="wsitem${sel ? ' on' : ''}" data-ws-wt="${i}" aria-pressed="${sel}">
        <span class="wsitem-ic">${glyph(w.isMain ? 'folder' : 'branch')}</span>
        <span class="wsitem-main">
          <span class="wsitem-top"><code>${esc(label)}</code>${tags}</span>
          <span class="wsitem-sub">${esc(w.path)}</span>
        </span>
      </button>`;
    };
    const brRow = (b, i) => {
      const sel = sameTarget(area.target, { kind: 'branch', name: b.name, ref: b.ref });
      const tag = b.kind === 'remote'
        ? `<span class="wstag">${esc(t('원격 · {remote}', { remote: b.remote || 'origin' }))}</span>`
        : `<span class="wstag">${t('로컬')}</span>`;
      const subParts = [b.subject, b.updated ? ago(b.updated) : ''].filter(Boolean).join(' · ');
      return `<button type="button" class="wsitem${sel ? ' on' : ''}" data-ws-br="${i}" aria-pressed="${sel}">
        <span class="wsitem-ic">${glyph('branch')}</span>
        <span class="wsitem-main">
          <span class="wsitem-top"><code>${esc(b.name)}</code>${tag}</span>
          ${subParts ? `<span class="wsitem-sub">${esc(subParts)}</span>` : ''}
        </span>
      </button>`;
    };

    const warnBanner = targets.fetchWarning ? `<div class="wshint warn">${glyph('alert', 'inl')}${esc(targets.fetchWarning)}</div>` : '';
    const groups = [];
    if (wts.length) {
      groups.push(`<div class="wsexist-grp"><div class="wsexist-h">${t('열려 있는 작업 공간')} <span>${wts.length}</span></div>${wts.map(wtRow).join('')}</div>`);
    }
    if (shownBrs.length) {
      groups.push(`<div class="wsexist-grp"><div class="wsexist-h">${t('기존 브랜치로 작업 공간 열기')} <span>${brs.length}</span></div>${shownBrs.map(brRow).join('')}${moreCount > 0 ? `<button type="button" class="btn sm ghost wsexist-more" data-ws-more>${t('브랜치 {n}개 더 보기', { n: moreCount })}</button>` : ''}</div>`);
    }
    const emptyMsg = !groups.length
      ? `<div class="wsexist-empty">${q ? t('일치하는 작업 공간이나 브랜치가 없어요') : t('열려 있는 작업 공간이나 다른 브랜치가 아직 없어요')}</div>`
      : '';

    let selHint = '';
    const sel = area.target;
    const settingsNote = area.info?.settings?.length
      ? ' ' + esc(t('설정 파일({files})은 자동으로 복사돼요.', { files: `${area.info.settings.slice(0, 3).join(', ')}${area.info.settings.length > 3 ? ' …' : ''}` }))
      : '';
    if (sel?.kind === 'worktree') {
      const who = formatBusyWho(sel.busy);
      selHint = who
        ? `<div class="wshint warn">${glyph('alert', 'inl')}${t('이 작업 공간({branch})에서 {name}가 작업 중이에요. 읽기 전용(리뷰)은 괜찮지만 동시 수정은 파일이 섞일 수 있어요.', { branch: esc(sel.branch || sel.name), name: esc(who) })}</div>`
        : `<div class="wshint">${glyph('branch', 'inl')}${t('이미 열려 있는 작업 공간({branch})에서 바로 새 세션을 시작해요. 새 폴더를 만들지 않아요.', { branch: esc(sel.branch || sel.name) })}</div>`;
    } else if (sel?.kind === 'branch') {
      const baseMsg = sel.branchKind === 'remote'
        ? t('원격 브랜치({ref})를 새 폴더에 체크아웃해 작업 공간을 열어요. 나중에 정리해도 로컬 브랜치는 삭제되지 않아요.', { ref: esc(`${sel.remote || 'origin'}/${sel.name}`) })
        : t('기존 로컬 브랜치({branch})를 새 폴더에 체크아웃해 작업 공간을 열어요. 나중에 정리해도 로컬 브랜치는 삭제되지 않아요.', { branch: esc(sel.name) });
      selHint = `<div class="wshint">${glyph('branch', 'inl')}${baseMsg}${settingsNote}</div>`;
    } else {
      selHint = `<div class="wshint">${t('열려 있는 작업 공간에서 다른 CLI로 바로 대화하거나, 체크아웃되지 않은 기존 브랜치를 새 작업 공간으로 열 수 있어요.')}</div>`;
    }

    const scrollTop = resetScroll ? 0 : $('[data-ws-target-list]', body)?.scrollTop || 0;
    body.innerHTML = `${warnBanner}<div class="wsexist-list" data-ws-target-list>${groups.join('')}${emptyMsg}</div>${selHint}`;
    $('[data-ws-target-list]', body).scrollTop = scrollTop;
    $$('[data-ws-wt]', body).forEach((btn) => {
      btn.onclick = () => {
        if (area.creating) return;
        const w = wts[Number(btn.dataset.wsWt)];
        if (!w) return;
        area.target = { kind: 'worktree', path: w.path, branch: w.branch, detached: Boolean(w.detached), name: w.name, isMain: w.isMain, busy: w.busy || [] };
        saveArea();
        renderExistingBody();
      };
    });
    $$('[data-ws-br]', body).forEach((btn) => {
      btn.onclick = () => {
        if (area.creating) return;
        const b = shownBrs[Number(btn.dataset.wsBr)];
        if (!b) return;
        area.target = { kind: 'branch', name: b.name, ref: b.ref, branchKind: b.kind, remote: b.remote || null };
        saveArea();
        renderExistingBody();
      };
    });
    const moreBtn = $('[data-ws-more]', body);
    if (moreBtn) moreBtn.onclick = () => {
      const restoreFocus = document.activeElement === moreBtn;
      area.moreBranches += moreCount;
      renderExistingBody();
      if (restoreFocus) $(`[data-ws-br="${shownBrs.length}"]`, body)?.focus();
    };
    if (area.creating) $$('button', body).forEach((el) => { el.disabled = true; });
  };
  const renderArea = () => {
    const box = $('[data-ref="nws"]', root);
    if (!box) return;
    const info = area.info;
    if (area.inspectFailed) {
      box.hidden = false;
      const keepNote = area.mode !== 'here'
        ? t('작업 공간 상태를 확인하지 못했어요. 선택한 작업 공간 설정은 유지하고 있어요.')
        : t('작업 공간 상태를 확인하지 못했어요.');
      box.innerHTML = `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${keepNote}</span><button type="button" class="btn sm" data-ws-retry>${t('다시 확인')}</button>${area.mode !== 'here' ? `<button type="button" class="btn sm ghost" data-ws-here>${t('이 폴더에서 시작')}</button>` : ''}</div>`;
      const retryBtn = $('[data-ws-retry]', box);
      if (retryBtn) retryBtn.onclick = () => { if (!area.creating) loadArea({ force: true }); };
      const hereBtn = $('[data-ws-here]', box);
      if (hereBtn) hereBtn.onclick = () => { if (area.creating) return; area.mode = 'here'; area.target = null; saveArea(); renderArea(); };
      return;
    }
    if (info?.gone) {
      box.hidden = false;
      box.innerHTML = `<div class="banner warn">${glyph('branch', 'inl')}<span class="bt">${t('이 작업 공간({branch})은 정리돼서 새 대화를 열 수 없어요.', { branch: esc(info.branch || '') })}</span>${info.project ? `<button type="button" class="btn sm" data-ws-orig>${t('원래 프로젝트로')}</button>` : ''}</div>`;
      const origBtn = $('[data-ws-orig]', box);
      if (origBtn && info.project) origBtn.onclick = () => { if (area.creating) return; cwd = info.project; store.set('newcwd', cwd); keepDraft(); render2(); };
      return;
    }
    if (!info?.git || !info.eligible) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    const isNew = area.mode === 'new';
    const isExisting = area.mode === 'existing';
    const busyList = info.busy || [];
    const firstBusy = busyList[0];
    const busyWho = formatBusyWho(busyList);
    const cur = info.current?.branch || '';
    const baseName = info.base?.label || cur;
    const defLabel = info.base?.remote ? t('원격 최신 ({base})에서 시작', { base: baseName }) : t('기본 브랜치 ({base})에서 시작', { base: baseName });
    // offered unless it is literally the same start point (e.g. local main = origin/main): unpushed commits differ
    const canCurrent = Boolean(cur) && cur !== baseName && !(baseName.endsWith(`/${cur}`) && info.current?.sameAsBase);
    if (!canCurrent && area.base === 'current') area.base = 'default';
    const baseCtl = canCurrent
      ? `<select data-ref="nwsbase" aria-label="${t('시작 기준')}"><option value="default"${area.base === 'default' ? ' selected' : ''}>${esc(defLabel)}</option><option value="current"${area.base === 'current' ? ' selected' : ''}>${esc(t('지금 작업 중인 브랜치 ({branch})에서 시작', { branch: cur }))}</option></select>`
      : `<span>${esc(defLabel)}</span>`;
    const sub = info.subdir;
    let subHint = '';
    if (sub && !(area.base === 'current' ? sub.inCurrent : sub.inBase)) {
      subHint = `<div class="wshint warn">${glyph('alert', 'inl')}${sub.inCurrent && canCurrent
        ? t('고른 폴더({dir})가 {base}에는 없어요. 지금 브랜치에서 시작하세요', { dir: esc(sub.path), base: esc(baseName) })
        : t('고른 폴더({dir})가 커밋되지 않아 새 작업 공간에 없어요. 프로젝트 최상위 폴더를 골라주세요', { dir: esc(sub.path) })}</div>`;
    } else if (sub && area.base === 'current' && !sub.inBase && !area.baseTouched) {
      subHint = `<div class="wshint">${glyph('folder', 'inl')}${t('고른 폴더({dir})가 지금 브랜치에만 있어서 지금 브랜치에서 시작해요', { dir: esc(sub.path) })}</div>`;
    }
    let hint = '';
    if (area.mode === 'here' && firstBusy) {
      const busyMsg = info.workspace
        ? t('이 작업 공간({branch})에서 {name}가 작업 중이에요. 읽기 전용(리뷰)은 괜찮지만 동시 수정은 파일이 섞일 수 있어요.', { branch: esc(info.workspace.current || info.workspace.branch), name: esc(busyWho) })
        : t('이 폴더에서 {name}가 작업 중이에요. 파일이 섞이지 않게 새 작업 공간을 추천해요', { name: esc(busyWho) });
      hint = `<div class="wshint warn wshint-row"><span>${glyph('alert', 'inl')}${busyMsg}</span><button type="button" class="btn sm" data-ws-switch>${t('새 작업 공간으로')}</button></div>`;
    } else if (area.mode === 'here' && info.workspace) {
      hint = `<div class="wshint">${glyph('branch', 'inl')}${t('작업 공간 {branch}에서 이어서 작업해요', { branch: esc(info.workspace.current || info.workspace.branch) })}</div>`;
    }
    const wtCount = Number(info.workAreasCount || 0);
    const wtBadge = `<span class="wsseg-n" data-ref="nwsexist-n"${wtCount > 0 ? '' : ' hidden'}>${wtCount > 0 ? wtCount : ''}</span>`;
    box.innerHTML = `<div class="seg" data-ref="nwsmode">
        <button type="button" class="${area.mode === 'here' ? 'on' : ''}" data-m="here">${glyph('folder')}${t('이 폴더에서')}</button>
        <button type="button" class="${isExisting ? 'on' : ''}" data-m="existing">${glyph('branch')}${t('기존 작업 공간')}${wtBadge}</button>
        <button type="button" class="${isNew ? 'on' : ''}" data-m="new">${ICON.plus}${t('새 작업 공간')}</button>
      </div>${hint}${isExisting ? `<div class="wsexist">
        <div class="wsexist-bar">
          <label class="search">${ICON.search}<input type="search" data-ref="nwsq" placeholder="${t('브랜치·작업 공간 검색')}" aria-label="${t('브랜치·작업 공간 검색')}" value="${esc(area.targetQuery)}" autocomplete="off"></label>
          <button type="button" class="btn sm ghost wsexist-ref" data-ref="nwsrefresh" title="${t('원격 브랜치 새로고침')}">${glyph('refresh', 'inl')}<span>${t('원격 새로고침')}</span></button>
        </div>
        <div data-ref="wsexist-body"></div>
      </div>` : ''}${isNew ? `<div class="wsnew">
        <div class="wsname-row">
          <select data-ref="nwsprefix" aria-label="${t('브랜치 접두사')}">${wsPrefixOptionsHtml(area.prefix)}</select>
          <input type="text" data-ref="nwsname" maxlength="60" autocomplete="off" placeholder="${t('작업 이름 (예: login-bug)')}" value="${esc(area.name)}">
        </div>
        <div class="wsline"><span class="wsbr">${glyph('branch', 'inl')}<code data-ref="nwsslug"></code></span>${baseCtl}</div>
        ${subHint}
        <div class="wshint" data-ref="nwslugnote" hidden></div>
        <div class="wshint">${area.base === 'current' ? t('커밋하지 않은 변경은 새 작업 공간으로 옮겨지지 않아요.') + ' ' : ''}${t('원래 폴더는 그대로 두고, 새 폴더와 새 브랜치에서 따로 작업해요. 다른 AI와 파일이 섞이지 않아요.')}${info.settings?.length ? ' ' + esc(t('설정 파일({files})은 자동으로 복사돼요.', { files: `${info.settings.slice(0, 3).join(', ')}${info.settings.length > 3 ? ' …' : ''}` })) : ''}</div>
      </div>` : ''}<div class="wsbusy" data-ref="nwsbusy" hidden><i class="spin"></i><span>${t('새 작업 공간을 만드는 중…')}</span></div>`;
    const drawSlug = () => {
      const el = $('[data-ref="nwsslug"]', box);
      const promptText = $('[data-ref="input"]', root)?.value || '';
      const pv = wsPreview(area.name, area.prefix, promptText);
      if (el) el.textContent = pv.branch;
      const preEl = $('[data-ref="nwsprefix"]', box);
      if (preEl && !area.creating) preEl.disabled = pv.explicitPrefix;
      const noteEl = $('[data-ref="nwslugnote"]', box);
      if (noteEl) {
        const msg = wsAutoHint(pv);
        noteEl.textContent = msg;
        noteEl.hidden = !msg;
      }
    };
    drawSlug();
    area.drawSlug = drawSlug;
    const switchMode = (next) => {
      if (area.creating) return;
      area.mode = next;
      saveArea();
      renderArea();
      if (area.mode === 'existing') {
        loadTargets();
        if (DESK_KEYS.matches) $('[data-ref="nwsq"]', box)?.focus();
      } else if (area.mode === 'new' && DESK_KEYS.matches) {
        $('[data-ref="nwsname"]', box)?.focus();
      }
    };
    $$('[data-m]', box).forEach((b) => (b.onclick = () => switchMode(b.dataset.m)));
    const swBtn = $('[data-ws-switch]', box);
    if (swBtn) swBtn.onclick = () => switchMode('new');
    if (isExisting) {
      const qEl = $('[data-ref="nwsq"]', box);
      if (qEl) {
        qEl.oninput = () => {
          area.targetQuery = qEl.value;
          area.moreBranches = 0;
          renderExistingBody({ resetScroll: true });
        };
        qEl.onkeydown = (e) => {
          if (e.key === 'Escape' && qEl.value) { e.preventDefault(); e.stopPropagation(); qEl.value = ''; qEl.oninput(); }
          else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); $('[data-ref="input"]', root)?.focus(); }
        };
      }
      const refBtn = $('[data-ref="nwsrefresh"]', box);
      if (refBtn) refBtn.onclick = () => { if (!area.creating) loadTargets({ fetch: true }); };
      renderExistingBody();
      if (!area.targets && !area.targetsLoading) loadTargets();
    }
    const preEl = $('[data-ref="nwsprefix"]', box);
    if (preEl) preEl.onchange = () => { area.prefix = preEl.value; drawSlug(); saveArea(); };
    const nameEl = $('[data-ref="nwsname"]', box);
    if (nameEl) {
      nameEl.oninput = () => { area.name = nameEl.value; drawSlug(); saveArea(); };
      nameEl.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          $('[data-ref="input"]', root)?.focus();
        }
      };
    }
    const baseEl = $('[data-ref="nwsbase"]', box);
    if (baseEl) baseEl.onchange = () => { area.base = baseEl.value; area.baseTouched = true; saveArea(); renderArea(); };
    if (area.creating) setCreating(true);
  };
  const send = async (text, prefs, imgs) => {
    // One request at a time: editing the message re-enables the send button while a work area is still being made,
    // and a second request would make a second work area (-2) running the same task.
    if (area.sending) { toast(t('아직 보내는 중이에요'), true); return false; }
    area.sending = true;
    try { return await sendOnce(text, prefs, imgs); } finally { area.sending = false; }
  };
  const sendOnce = async (text, prefs, imgs) => {
    // a restored work-area choice must not be dropped because the folder check hasn't answered yet
    const folderSeq = area.seq;
    if (area.for === cwd && area.loading) await area.loading;
    if (destroyed || folderSeq !== area.seq) return false;
    if (area.mode !== 'here' && (area.inspectFailed || !area.info?.eligible || area.for !== cwd)) {
      toast(t('작업 공간 상태를 확인하지 못해 전송을 멈췄어요. 다시 확인 후 보내주세요'), true);
      return false;
    }
    let body = { tool, cwd, prompt: text, model: prefs.model, effort: prefs.effort, perm: prefs.perm, images: imgPayload(imgs) };
    const makingNew = area.mode === 'new' && area.info?.eligible && area.for === cwd;
    const usingExisting = area.mode === 'existing' && area.info?.eligible && area.for === cwd;
    let openingBranch = false;
    let verifyingExisting = false;
    let chosenWorkspace = area.mode === 'here' ? (area.info?.workspace || null) : null;
    if (makingNew) {
      body.workspace = { name: area.name.trim(), prefix: area.prefix, base: area.base };
      setCreating(true, t('새 작업 공간을 만드는 중…'));
    } else if (usingExisting) {
      if (!area.target) {
        toast(t('작업 공간이나 브랜치를 골라주세요'), true);
        $('[data-ref="nwsq"]', root)?.focus();
        return false;
      }
      if (area.target.kind === 'worktree') {
        verifyingExisting = true;
        body.workspace = {
          mode: 'existing',
          path: area.target.path,
          branch: area.target.branch || '',
          detached: Boolean(area.target.detached),
        };
        chosenWorkspace = area.target.isMain
          ? null
          : { branch: area.target.branch, name: area.target.name, path: area.target.path, repo: area.info?.project };
      } else {
        openingBranch = true;
        body.workspace = { mode: 'branch', branch: area.target.name, ref: area.target.ref };
        setCreating(true, t('기존 브랜치로 작업 공간을 여는 중…'));
      }
    }
    const creatingWs = makingNew || openingBranch;
    let r;
    try { r = await api('/api/run', { body }); }
    catch (e) {
      if (creatingWs) setCreating(false);
      const code = e.data?.code;
      if (usingExisting && (code === 'WORKSPACE_CHANGED' || code === 'WORKSPACE_GONE' || code === 'BRANCH_CONFLICT' || code === 'BRANCH_IN_USE')) {
        toast(e.message, true);
        area.target = null;
        saveArea();
        loadTargets({ force: true });
        return false;
      }
      if (code === 'NO_DIR' && !usingExisting) {
        const ok = await pick(`${body.cwd} ${t('폴더가 없어요')}`, [{ value: true, label: t('새로 만들고 시작하기') }, { value: false, label: t('취소') }]);
        if (!ok) return false;
        r = await api('/api/run', { body: { ...body, mkdir: true } });
      } else { toast(e.message, true); return false; }
    }
    if (prefillCwdKey) sessionStorage.removeItem(prefillCwdKey);
    sessionStorage.removeItem(areaKey);
    if (r.workspace && !verifyingExisting) {
      if (openingBranch) {
        toast(r.workspace.reused
          ? t('기존 작업 공간에서 시작했어요 · {branch}', { branch: r.workspace.branch })
          : t('브랜치 작업 공간에서 시작했어요 · {branch}', { branch: r.workspace.branch }));
      } else {
        toast(t('새 작업 공간에서 시작했어요 · {branch}', { branch: r.workspace.branch }));
      }
      for (const w of r.workspace.warnings || []) toast(w, true);
    }
    const liveWs = r.workspace ? (r.workspace.isMain ? null : r.workspace) : chosenWorkspace;
    showLive(r.run, text, imgs, liveWs);
    return true;
  };
  const showLive = (run, text, imgs = [], workspace = null) => {
    $('.newbar', root)?.remove();
    const msgs = $('[data-ref="msgs"]', root);
    const warnBanners = (workspace?.warnings || []).map((w) => `<div class="banner warn">${glyph('alert', 'inl')}<span class="bt">${esc(w)}</span></div>`).join('');
    msgs.innerHTML = (opts.from ? `<div class="banner link">↩ ${t('{name} 세션을 이어받는 중', { name: TOOL[opts.from.split(':')[0]]?.name || '' })}</div>` : '') + warnBanners + userBubble(text, imgs);
    $('[data-ref="ctitle"]', root).textContent = text.slice(0, 60);
    const projLabel = projectName(workspace?.project || workspace?.repo || area.info?.project || cwd);
    $('[data-ref="csub"]', root).innerHTML = `<span class="tool-badge ${tool}">${TOOL[tool].name}</span><span>${esc(projLabel)}</span>${wsFlag(workspace)}`;
    const runCwd = run.cwd || cwd; // a new work area runs in its own folder, not the folder picked above
    let sid = null;
    live = liveRun(msgs, run.id, {
      onSession: (id) => {
        sid = id;
        comp?.remember(id);
        if (opts.onSessionCreated) opts.onSessionCreated(tool, id);
        else { const h = `#/s/${tool}/${encodeURIComponent(id)}`; G.skipHash = h; history.replaceState(null, '', h); }
      },
      onDone: () => {
        if (destroyed) return;
        if (!sid) {
          enhanceServerCards(msgs, { sessionCwd: runCwd, projectRoot: runCwd, insertPrompt: (text) => comp?.insert?.(text), isAlive: () => !destroyed });
          return;
        }
        if (opts.onPromotedToChat) opts.onPromotedToChat(tool, sid);
        else { G.skipHash = null; render(); }
      },
    });
    loadState();
  };
  const render2 = () => {
    chatLayout(root, { backHref: '#/', title: t('새 세션'), subHtml: `<span>${t('프로젝트 폴더와 도구를 고르고 첫 메시지를 보내세요')}</span>`, tool, isNew: true, showBack: !meta.splitMode });
    renderWsControls();
    $('.chat-head', root).insertAdjacentHTML('afterend', `<div class="newbar">
      <div class="seg" data-ref="ntool">${INSTALLED().map((k) => `<button class="${k === tool ? 'on' : ''}" data-t="${k}">${TOOL[k].name}</button>`).join('')}<a class="seg-add" href="#/setup" title="${t('도구 추가')}">+</a></div>
      <button class="dirpick" data-ref="ndir">${ICON.folder}<span class="v">${esc(cwd)}</span>${ICON.down}</button>
      <div class="wsopt" data-ref="nws" hidden></div>
    </div>`);
    $('[data-ref="msgs"]', root).innerHTML = `<div class="empty" style="padding-top:12vh"><b>${t('무엇을 만들어볼까요? 🏃')}</b>${t('보낸 뒤에는 이 화면에서 바로 대화가 이어져요')}</div>`;
    $$('[data-ref="ntool"] [data-t]', root).forEach((b) => (b.onclick = () => { if (area.creating) return; tool = b.dataset.t; store.set('newtool', tool); keepDraft(); render2(); }));
    $('[data-ref="ndir"]', root).onclick = () => { if (!area.creating) pickDir(); };
    comp = wireComposer(root, tool, send, draftKey, () => ({ cwd: effectiveCwd() }), {
      sessionOnly: sessionDraft,
      onRoutine: (routine) => ROUTINES.openRoutineRunSheet(routine, { cwd: effectiveCwd() }),
      routineProject: () => effectiveCwd(),
    });
    $('[data-ref="input"]', root)?.addEventListener('input', () => area.drawSlug?.());
    if (!opts.attach) loadArea();
  };
  render2();
  if (opts.attach) showLive({ id: opts.attach }, opts.label || t('이어서 진행해줘'));
  return {
    getSession: () => null,
    getProjectId: () => null,
    focusInput: () => comp?.focus?.(),
    insertPrompt: (text) => comp?.insert?.(text),
    updateWorkspaceMeta(next) { meta = { ...meta, ...next }; renderWsControls(); },
    destroy() { destroyed = true; live?.close(); G.skipHash = null; },
  };
}

function newChatSpec(params) {
  const prefillId = params.get('prefill') || undefined;
  const prompt = prefillId ? (sessionStorage.getItem(`baton.prefill.${prefillId}`) || undefined) : undefined;
  const branch = params.get('branch');
  return {
    shortcut: branch ? { branch, path: params.get('worktree'), detached: params.get('detached') === '1' } : null,
    kind: 'new',
    tool: params.get('tool') || undefined,
    cwd: params.get('cwd') || undefined,
    ws: params.get('ws') || undefined,
    from: params.get('from') || undefined,
    attach: params.get('attach') || undefined,
    label: params.get('label') || undefined,
    prefillId,
    prompt,
  };
}

async function viewNew(_, params) {
  const spec = newChatSpec(params);
  if (WS?.canSplit?.()) {
    WS.openFromRoute(spec);
    G.cleanup = () => WS.destroy();
    return;
  }
  const cleanVV = setupViewport();
  const ctrl = mountNewChatPane(app, spec);
  G.cleanup = () => { ctrl.destroy(); cleanVV(); };
}

// ---------------------------------------------------------------- SETTINGS
function urlB64ToUint8(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function pushStatus() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return { supported: false };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return { supported: true, sub, permission: Notification.permission };
}
async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast(t('알림 권한이 거부됐어요. 설정 앱에서 허용해주세요'), true); return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(G.state.vapidPublicKey) });
  await api('/api/push/subscribe', { body: sub.toJSON() });
  toast(t('알림을 켰어요 🔔'));
}

// Remember expanded groups during navigation and settings rerenders.
const settingsExpanded = new Set();
function organizeSettings(view) {
  const sections = Object.fromEntries($$('[data-settings]', view).map(el => [el.dataset.settings, el]));
  const setup = sections.general.querySelector('a');
  setup.classList.add('settings-setup', 'card');
  view.prepend(setup);
  const language = sections.general.querySelector('.setting');
  const languageSelect = language.querySelector('select');
  languageSelect.setAttribute('aria-label', 'Language');
  sections.appearance.append(language);
  sections.general.remove();
  const groups = [
    ['appearance', t('화면 · 언어'), t('색상 테마와 화면 밝기, 표시 언어'), ICON.image, ['appearance']],
    ['workspace', t('작업 · 세션'), t('기본 폴더, 실행 권한과 CLI 설정 파일'), ICON.folder, ['workspace', 'sessions', 'cli-perms']],
    ['notifications', t('알림'), t('세션 응답 완료 푸시 알림'), ICON.bell, ['notifications']],
    ['memory', t('프로젝트 공유 메모리'), t('공유 메모리 사용 여부와 정리에 쓸 도구·모델'), ICON.send, ['memory']],
    ['clis', t('AI 도구 지원 버전'), t('Baton이 검증한 CLI 버전과 설치된 버전'), ICON.check, ['clis']],
  ];
  const list = document.createElement('div');
  list.className = 'settings-groups';
  setup.after(list);
  for (const [id, title, description, icon, keys] of groups) {
    const group = document.createElement('details');
    group.className = 'settings-group card';
    group.dataset.group = id;
    group.open = settingsExpanded.has(id);
    group.innerHTML = `<summary><span class="settings-group-icon" aria-hidden="true">${icon}</span><span class="settings-group-label"><b>${title}</b><span ${id === 'appearance' ? 'data-theme-summary' : ''}>${description}</span></span><span class="settings-chevron" aria-hidden="true">${ICON.chev}</span></summary><div class="settings-group-content"></div>`;
    const content = group.querySelector('.settings-group-content');
    for (const key of keys) {
      const section = sections[key];
      if (keys.length === 1) section.querySelector('.section-h')?.remove();
      content.append(section);
    }
    group.addEventListener('toggle', () => {
      if (group.open) settingsExpanded.add(id);
      else settingsExpanded.delete(id);
    });
    list.append(group);
  }
}

async function viewSettings() {
  const v = shell({ title: t('설정'), fab: false });
  v.classList.add('settings-view');
  const s = await api('/api/settings');
  const ps = await pushStatus().catch(() => ({ supported: false }));
  if (!v.isConnected) return;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = /iPhone|iPad/.test(navigator.userAgent);
  const sw = (k) => `<label class="switch"><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}><i></i></label>`;
  const memTool = TOOL[s.memoryTool] ? s.memoryTool : (INSTALLED()[0] || 'claude');
  const memoryModels = (G.state?.catalogs?.[memTool]?.models || []).map((m) => `<option value="${esc(m.id)}" ${m.id === s.memoryModel ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
  v.innerHTML = `
    <div class="section" data-settings="general"><div class="card">
      <a class="setting" href="#/setup"><div class="l"><b>🚀 ${t('시작하기 · 도구 설치/연동')}</b><span>${t('Claude Code·Codex·Antigravity·OpenCode 설치, 로그인, 폰 연결, 자동 시작')}</span></div><span class="muted">›</span></a>
      <div class="setting"><div class="l"><b>Language · 언어</b></div><select data-k="lang" data-reload><option value="en" ${s.lang !== 'ko' ? 'selected' : ''}>English</option><option value="ko" ${s.lang === 'ko' ? 'selected' : ''}>한국어</option></select></div>
    </div></div>
    <div class="section" data-settings="appearance"><div class="section-h"><h2 id="appearance-title">${t('테마')}</h2></div>
      <div class="card appearance-card"><p class="small muted">${t('이 기기에만 적용돼요. 선택하면 바로 바뀌어요.')}</p>
        <h3 class="theme-group-title" id="palette-title">${t('색상 테마')}</h3>
        <div class="palette-options" role="group" aria-labelledby="palette-title">
          ${[
            ['default', t('기본'), t('따뜻한 중성색과 차분한 녹색')],
            ['forest', 'Forest', t('종이 위의 차분한 숲')],
            ['nord', 'Nord', t('시원한 북유럽 블루')],
            ['dracula', 'Dracula', t('보랏빛으로 선명하게')],
            ['tokyo', 'Tokyo Night', t('도시의 푸른 밤')],
            ['monokai', 'Monokai', t('올리브와 라임의 대비')],
            ['rose', 'Rosé Pine', t('부드러운 로즈와 잉크')],
          ].map(([value, name, description]) => `<label class="palette-option">
            <input type="radio" name="palette" value="${value}" ${window.BatonTheme.palette() === value ? 'checked' : ''}>
            <span class="palette-card"><span class="palette-preview" data-palette-preview="${value}" aria-hidden="true"><i></i><span><b></b><em></em><em></em><small></small></span></span>
              <span class="palette-name">${name}<span class="palette-check" aria-hidden="true">✓</span></span><span class="palette-description">${description}</span>
            </span>
          </label>`).join('')}
        </div>
        <h3 class="theme-group-title" id="mode-title">${t('화면 밝기')}</h3>
        <div class="appearance-options" role="group" aria-labelledby="mode-title">
          ${[['system', t('기기 설정에 맞춤')], ['light', t('라이트')], ['dark', t('다크')]].map(([value, label]) => `<label class="appearance-option">
            <input type="radio" name="appearance" value="${value}" ${window.BatonTheme.get() === value ? 'checked' : ''}>
            <span class="appearance-preview ${value}" aria-hidden="true"><i></i><span><b></b><b></b></span></span>
            <span class="appearance-label">${label}</span>
          </label>`).join('')}
        </div>
      </div>
    </div>
    <div class="section" data-settings="workspace"><div class="section-h"><h2>${t('작업 폴더')}</h2></div><div class="card">
      <div class="setting"><div class="l"><b>${t('기본 작업 폴더')}</b><span>${esc(s.defaultCwd || G.state?.defaultCwd || '~')}</span><span>${t('Baton 실행 계정의 홈 폴더 기준이에요. workspace가 있으면 자동 선택하며, 폴더를 자동 생성하지 않아요.')}</span></div><button class="btn sm" id="default-folder">${t('변경')}</button></div>
    </div></div>
    <div class="section" data-settings="notifications"><div class="section-h"><h2>${t('알림')}</h2></div><div class="card">
      ${!ps.supported || (isIOS && !standalone) ? `<div class="setting"><div class="l"><b>${t('홈 화면에 추가해야 알림을 받을 수 있어요')}</b><span>${t('Safari 공유 버튼 → 「홈 화면에 추가」 → 추가된 Baton 앱에서 이 화면을 다시 열어주세요')}</span></div></div>`
        : `<div class="setting"><div class="l"><b>${t('푸시 알림')}</b><span>${ps.sub ? t('이 기기에서 켜져 있어요') : t('세션 응답이 끝날 때 알림을 받아요')}</span></div>
            ${ps.sub ? `<button class="btn sm" id="ptest">${t('테스트')}</button><button class="btn sm ghost" id="poff">${t('끄기')}</button>` : `<button class="btn sm primary" id="pon">${t('켜기')}</button>`}</div>`}
      <div class="setting"><div class="l"><b>${t('응답 완료 알림')}</b><span>${t('세션 응답이 끝날 때마다 알려줘요 (PC 터미널 포함). 세션·프로젝트 ⋯ 메뉴에서 따로 끌 수 있어요')}</span></div>${sw('notifyOnRunDone')}</div>
      <div class="setting"><div class="l"><b>${t('새 버전 알림')}</b><span>${t('새 버전 알림은 비활성화되어 있어요. 아래 버전 항목에서 직접 확인할 수 있어요.')}</span></div><label class="switch"><input type="checkbox" aria-label="${t('새 버전 알림')}" disabled><i></i></label></div>
      ${!IS_MOBILE_UA && osNotifySupported() && Notification.permission === 'denied' ? `<div class="setting"><div class="l"><b>${t('이 브라우저에서 알림이 차단돼 있어요')}</b><span style="color:var(--warn)">${t('주소창 왼쪽 자물쇠 → 알림 → 허용으로 바꾼 뒤 새로고침해주세요')}</span></div></div>` : ''}
    </div></div>
    <div class="section" data-settings="memory"><div class="section-h"><h2>${t('프로젝트 공유 메모리')}${glyph('brain', 'h2i')}</h2></div><div class="card">
      <div class="setting"><div class="l"><b>${t('공유 메모리 사용')}</b><span>${t('같은 프로젝트의 AI CLI끼리 결정·규칙·진행 상태를 자동으로 공유해요. 프로젝트마다 따로 끌 수 있어요')}</span></div>${sw('sharedMemory')}</div>
      <div class="setting"><div class="l"><b>${t('핵심 정리에 쓸 도구')}</b><span>${t('가볍고 빠른 모델을 추천해요')}</span></div><select data-k="memoryTool">${INSTALLED().map((k) => [k, TOOL[k]]).map(([k, tl]) => `<option value="${k}" ${memTool === k ? 'selected' : ''}>${tl.name}</option>`).join('')}</select></div>
      <div class="setting"><div class="l"><b>${t('모델')}</b></div><select data-k="memoryModel">${memoryModels}</select></div>
    </div></div>
    <div class="section" data-settings="sessions"><div class="section-h"><h2>${t('세션')}</h2></div><div class="card">
      <div class="setting"><div class="l"><b>${t('기본 권한')}</b><span>${t('새 세션에 기본으로 적용되는 실행 권한이에요')}</span></div><select data-k="defaultPerm">${Object.entries(PERM).map(([k, p]) => `<option value="${k}" ${s.defaultPerm === k ? 'selected' : ''}>${p.label}</option>`).join('')}</select></div>
      ${(() => {
        const overrides = Object.entries(s.toolPerms || {}).filter(([tid, pid]) => pid && permCatalog(tid).some((o) => o.id === pid));
        if (!overrides.length) return '';
        const summary = overrides.map(([tid, pid]) => `${toolOf(tid).name}: ${permOptionOf(tid, pid)?.simpleLabel || permOptionOf(tid, pid)?.label || pid}`).join(' · ');
        return `<div class="setting perm-tool-row"><div class="l"><b>${t('CLI별 별도 기본 권한 적용 중')}</b><span>${esc(summary)}</span></div><button class="btn sm" id="clear-tool-perms">${t('초기화')}</button></div>`;
      })()}
      ${(() => {
        const pinned = INSTALLED().map((tid) => {
          const p = composerPrefs(tid);
          const def = defaultPermOf(tid);
          return p.permPinned && p.perm !== def ? `${toolOf(tid).name} (${permChipLabel(tid, p.perm)})` : null;
        }).filter(Boolean);
        if (!pinned.length) return '';
        return `<div class="setting perm-tool-row"><div class="l"><b>${t('이 기기에서 따로 고정된 권한')}</b><span>${esc(pinned.join(' · '))}</span></div><button class="btn sm" id="clear-local-perms">${t('기본값으로 맞추기')}</button></div>`;
      })()}
      <a class="setting" href="#/usage"><div class="l"><b>${t('사용량 · 한도')}</b><span>${t('CLI별 남은 한도와 토큰 사용량')}</span></div><span class="muted">›</span></a>
      <div class="setting"><div class="l"><b>${t('목록 새로고침')}</b><span>${t('세션 파일을 다시 읽어요')}</span></div><button class="btn sm" id="reindex">${ICON.refresh}</button></div>
    </div></div>
    <div class="section" data-settings="cli-perms"><div class="section-h"><h2>${t('CLI 권한 설정 파일')}</h2></div><div class="card">
      ${INSTALLED().map((tid) => {
        const cfg = permConfigOf(tid);
        const pathLabel = cfg?.primaryPath || '';
        const extra = cfg?.extraCount ? ` (+ .rules)` : '';
        return `<div class="setting perm-cfg-row"><div class="l"><b>${esc(toolOf(tid).name)}</b><span class="perm-cfg-path">${pathLabel ? `<code>${esc(pathLabel)}</code>${esc(extra)}` : ''}</span></div>
          <div class="perm-cfg-acts">
            <button type="button" class="btn sm" data-perm-open="${esc(tid)}">${t('열기')}</button>
            <button type="button" class="btn sm" data-perm-ai="${esc(tid)}">${t('AI로 설정')}</button>
          </div></div>`;
      }).join('')}
    </div></div>
    <div class="section" data-settings="clis"><div class="section-h"><h2>${t('AI 도구 지원 버전')}</h2></div><div class="card" id="compatbox"></div></div>
    <div class="section" data-settings="version"><div class="section-h"><h2>${t('Baton 버전 · 업데이트')}</h2></div><div class="card" id="verbox"></div></div>
    ${(() => { const ext = renderExtSlot('settings-section', { settings: s }); v._extSettings = ext; return ext.html; })()}
    <p class="small muted" style="text-align:center;margin-top:24px">${t('Baton · 바이브코딩 이어달리기 🏃‍♂️')} · v${esc(G.state?.version || '')}<br>${esc(G.state?.home || '')}</p>`;
  organizeSettings(v);
  v._extSettings?.mount(v);
  compatCard($('#compatbox', v));
  versionCard($('#verbox', v));
  $$('[data-k]', v).forEach((el) => (el.onchange = async () => {
    const k = el.dataset.k;
    const val = el.type === 'checkbox' ? el.checked : el.dataset.num !== undefined ? Number(el.value) : el.value;
    const patch = { [k]: val };
    if (k === 'memoryTool') patch.memoryModel = '';
    await api('/api/settings', { body: patch });
    // Narrower defaults take effect immediately for legacy unpinned prefs; wider defaults keep existing values safe.
    if (k === 'defaultPerm') {
      for (const tid of TOOL_IDS()) {
        const eff = G.state?.settings?.toolPerms?.[tid] || val;
        releaseLegacyPermIfNarrower(tid, eff);
      }
    }
    if (el.dataset.reload !== undefined) { location.reload(); return; }
    await loadState();
    toast(t('저장했어요'));
    if (k === 'memoryTool' || k === 'defaultPerm') viewSettings();
  }));
  $$('[data-perm-open]', v).forEach((b) => (b.onclick = async () => {
    const changed = await openPermConfigSheet(b.dataset.permOpen);
    if (changed && v.isConnected) viewSettings();
  }));
  $$('[data-perm-ai]', v).forEach((b) => (b.onclick = () => openPermAiHelp(b.dataset.permAi)));
  $('#clear-tool-perms', v) && ($('#clear-tool-perms', v).onclick = async () => {
    await api('/api/settings', { body: { toolPerms: {} } });
    await loadState();
    toast(t('CLI별 기본 권한을 초기화했어요'));
    viewSettings();
  });
  $('#clear-local-perms', v) && ($('#clear-local-perms', v).onclick = () => {
    for (const tid of TOOL_IDS()) {
      const raw = rawComposerPrefs(tid);
      if ('perm' in raw || 'permPinned' in raw) {
        delete raw.perm;
        delete raw.permPinned;
        store.set(`prefs:${tid}`, raw);
      }
    }
    toast(t('이 기기의 권한을 기본값으로 맞췄어요'));
    viewSettings();
  });
  $$('[name="appearance"]', v).forEach(input => {
    input.onchange = () => window.BatonTheme.set(input.value);
  });
  $$('[name="palette"]', v).forEach(input => {
    input.onchange = () => window.BatonTheme.setPalette(input.value);
  });
  window.BatonTheme.refresh();
  $('#default-folder').onclick = async () => {
    const cwd = await folderPicker(s.defaultCwd || G.state?.defaultCwd || '~', { allowNew: false });
    if (!cwd) return;
    try { await api('/api/settings', { body: { defaultCwd: cwd } }); store.set('newcwd', cwd); await loadState(); viewSettings(); }
    catch (e) { toast(e.message, true); }
  };
  $('#pon') && ($('#pon').onclick = async () => { try { await enablePush(); viewSettings(); } catch (e) { toast(e.message, true); } });
  $('#poff') && ($('#poff').onclick = async () => { const sub = ps.sub; await api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); toast(t('알림을 껐어요')); viewSettings(); });
  $('#ptest') && ($('#ptest').onclick = async () => { const r = await api('/api/push/test', { method: 'POST' }); toast(t('{n}개 기기로 보냈어요', { n: r.sent })); });
  $('#reindex').onclick = async () => { await api('/api/refresh', { method: 'POST' }); toast(t('새로 읽었어요')); };
}

async function viewInbox() {
  const v = shell({ title: t('알림'), fab: false });
  const d = await api('/api/events');
  if (!v.isConnected) return;
  v.innerHTML = d.items.length ? `<div class="card" style="margin-top:8px">${d.items.map((e) => `<a class="ev ${e.read ? '' : 'unread'}" href="${esc(e.url || '#/')}"><div class="b"><div class="tt">${esc(e.title)}</div>${e.body ? `<div class="bd">${esc(e.body)}</div>` : ''}<div class="tm">${ago(e.ts)}</div></div></a>`).join('')}</div>`
    : `<div class="empty" style="padding-top:20vh"><b>${t('알림이 없어요')}</b>${t('세션 응답 완료나 시스템 알림이 여기에 쌓여요')}</div>`;
  if (d.unread) { await api('/api/events/read', { method: 'POST' }); if (G.state) G.state.unread = 0; if (v.isConnected) $('.badge-dot')?.remove(); }
}

// ---------------------------------------------------------------- USAGE
function fmtTok(n) {
  n = n || 0;
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}K`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}
const tokTotal = (u) => (u.input || 0) + (u.cacheWrite || 0) + (u.cacheRead || 0) + (u.output || 0);
function modelName(tool, id) {
  const m = G.state?.catalogs?.[tool]?.models?.find((x) => x.id === id);
  if (m && m.id) return m.short || m.label;
  const n = String(id).replace(/^.*\//, '').replace(/^(?:us|eu|apac|global|jp|au)\./, '').replace(/^anthropic\./, '').replace(/-v\d+(?::\d+)?$/, '').replace(/@\d{8}$/, '');
  const c = n.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?/);
  return c ? `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? '.' + c[3] : ''}` : id;
}
async function viewUsage(_, params) {
  const period = params.get('p') || 'd7';
  const v = shell({ title: t('사용량'), fab: false, refresh: false, right: `<button class="icon-btn" id="ulrefresh" aria-label="${t('새로고침')}">${ICON.refresh}</button>` });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:220px"></div></div><div class="section"><div class="skeleton" style="height:260px"></div></div>';
  const [lim, d] = await Promise.all([api('/api/limits').catch(() => ({})), api('/api/usage')]);
  window.dispatchEvent(new CustomEvent('baton:usage', { detail: { limits: lim, usage: d } }));
  const P = { today: t('오늘'), d7: t('7일'), d30: t('30일') };
  const parts = [];

  parts.push(`<div class="section"><div class="section-h"><h2>${t('사용 한도')}</h2></div>`);
  for (const tool of INSTALLED()) if (lim[tool]) parts.push(limitCard(tool, lim[tool]));
  parts.push('</div>');

  parts.push(`<div class="section"><div class="section-h"><h2>${t('토큰 사용량')}</h2></div><div class="seg" id="pseg">${Object.entries(P).map(([k, l]) => `<button data-p="${k}" class="${k === period ? 'on' : ''}">${l}</button>`).join('')}</div></div>`);
  for (const tool of INSTALLED()) {
    const td = d.tools[tool];
    if (!td) continue;
    const u = td.periods[period];
    const tot = tokTotal(u);
    const seg = (k, cls) => (tot && u[k] ? `<i class="${cls}" style="width:${(u[k] / tot) * 100}%"></i>` : '');
    const max = Math.max(1, ...td.daily.map(tokTotal));
    const fresh = (x) => (x.input || 0) + (x.cacheWrite || 0) + (x.output || 0);
    const bars = td.daily.map((x) => `<div class="col"><i class="cr" style="height:${(x.cacheRead / max) * 100}%"></i><i class="nw" style="height:${(fresh(x) / max) * 100}%"></i></div>`).join('');
    parts.push(`<div class="section"><div class="card usage-card">
      <div class="uh"><span class="tool-badge ${tool}">${TOOL[tool].name}</span><span class="big">${fmtTok(tot)}</span><span class="muted small">${t('토큰')} · ${P[period]}</span></div>
      ${tot ? `<div class="stack">${seg('input', 'in')}${seg('cacheWrite', 'cw')}${seg('cacheRead', 'cr')}${seg('output', 'out')}</div>
      <div class="legend">
        <span><i class="in"></i>${t('입력')} <b>${fmtTok(u.input)}</b></span>
        ${u.cacheWrite ? `<span><i class="cw"></i>${t('캐시 쓰기')} <b>${fmtTok(u.cacheWrite)}</b></span>` : ''}
        <span><i class="cr"></i>${t('캐시 읽기')} <b>${fmtTok(u.cacheRead)}</b></span>
        <span><i class="out"></i>${t('출력')} <b>${fmtTok(u.output)}</b></span>
      </div>
      <div class="models">${u.models.map((m) => `<div class="mrow"><span>${esc(modelName(tool, m.model))}</span><span class="muted small">${t('출력')} ${fmtTok(m.output)}</span><b>${fmtTok(tokTotal(m))}</b></div>`).join('')}</div>`
        : `<p class="muted small" style="margin:8px 0">${t('{p} 동안 사용 기록이 없어요', { p: P[period] })}</p>`}
      <div class="spark">${bars}</div><div class="spark-l"><span>${td.daily[0].day.slice(5).replace('-', '/')}</span><span>${t('최근 14일')}</span><span>${t('오늘')}</span></div>
    </div></div>`);
  }
  parts.push(`<p class="small muted" style="text-align:center;line-height:1.6">${t('막대: 진한 색 = 새로 처리한 토큰, 연한 색 = 캐시 읽기')}<br>${t('캐시 읽기는 이미 읽은 내용을 재사용한 것이라 한도에 훨씬 적게 반영돼요')}<br>${t('토큰은 세션 기록에서 계산')} · ${d.scanning ? t('다시 계산 중…') : t('{when} 업데이트', { when: ago(d.computedAt) })}</p>`);
  v.innerHTML = parts.join('');
  $$('#pseg button', v).forEach((b) => (b.onclick = () => { location.hash = `#/usage?p=${b.dataset.p}`; }));
  $('#ulrefresh').onclick = async (e) => {
    e.currentTarget.classList.add('spin');
    await api('/api/limits?force=1').catch(() => {});
    render();
  };
}

/** "5:30 PM" today -> "Resets at 5:30 PM"; tomorrow / weekday variants. */
function resetText(ms) {
  if (!ms) return '';
  if (ms <= Date.now()) return t('초기화됨');
  const d = new Date(ms), n = new Date();
  const time = d.toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
  if (days === 0) return t('{time}에 초기화', { time });
  if (days === 1) return t('내일 {time}에 초기화', { time });
  return t('({day}) {time}에 초기화', { day: d.toLocaleDateString(LOCALE, { weekday: 'short' }), time });
}
function whenText(ms) {
  const d = new Date(ms), n = new Date();
  const time = d.toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
  return days === 0 ? time : days === 1 ? t('내일 {time}', { time }) : `${d.toLocaleDateString(LOCALE, { weekday: 'short' })} ${time}`;
}

/** One-line verdict from the weekly window's pace (used % vs. elapsed % of the window). */
function paceText(windows) {
  const live = windows.filter((w) => w.usedPercent != null && !(w.resetsAt && w.resetsAt < Date.now()));
  const hot = live.filter((w) => !w.weekly && w.usedPercent >= 80).sort((a, b) => b.usedPercent - a.usedPercent)[0];
  if (hot) return { lvl: 'hi', text: t('{label} 한도가 거의 찼어요. {reset}돼요.', { label: hot.label, reset: resetText(hot.resetsAt) }) };
  const wk = live.filter((w) => w.weekly && w.resetsAt).sort((a, b) => b.usedPercent - a.usedPercent)[0];
  if (!wk) return { lvl: '', text: t('여유 있어요.') };
  const span = 7 * 864e5;
  const elapsed = Math.min(1, Math.max(0.02, 1 - (wk.resetsAt - Date.now()) / span));
  const u = wk.usedPercent;
  if (u >= 95) return { lvl: 'hi', text: t('주간 한도를 거의 다 썼어요. {reset}돼요.', { reset: resetText(wk.resetsAt) }) };
  const ratio = u / (elapsed * 100);
  if (ratio < 0.85) return { lvl: '', text: t('순조로워요. 초기화 전까지 여유 있게 쓸 수 있어요.') };
  if (ratio < 1.1) return { lvl: 'mid', text: t('적당한 속도예요. 지금 페이스면 초기화 즈음 딱 맞게 써요.') };
  const perMs = u / (elapsed * span);
  const hitAt = Date.now() + (100 - u) / perMs;
  return { lvl: 'hi', text: t('빠르게 쓰고 있어요. 이 속도면 {when}쯤 한도에 닿아요.', { when: whenText(hitAt) }) };
}

function limitCard(tool, L) {
  const head = `<div class="lh"><span class="tool-badge ${tool}">${TOOL[tool].name}</span>${L?.plan ? `<span class="plan">${esc(String(L.plan).toUpperCase())}</span>` : ''}</div>`;
  if (L?.noLimits) {
    return `<div class="card limit-card">${head}<p class="small" style="margin:8px 0 0;line-height:1.5">${t('{p} 사용 중 — 구독 한도가 없는 방식이에요. 사용량과 비용은 그 계정(회사 클라우드·API) 기준으로 확인하세요. 토큰 사용량은 아래에서 볼 수 있어요.', { p: esc(L.provider || L.plan || '') })}</p></div>`;
  }
  if (!L || !L.windows?.length) {
    return `<div class="card limit-card">${head}<p class="muted small" style="margin:6px 0 0">${t('한도 정보를 가져오지 못했어요')}${L?.error ? ` · ${esc(L.error)}` : ''}</p></div>`;
  }
  const pace = paceText(L.windows);
  const rows = L.windows.map((w) => {
    const reset = w.resetsAt && w.resetsAt < Date.now();
    const p = reset ? 0 : (w.usedPercent ?? 0);
    const lvl = p >= 85 ? 'hi' : p >= 60 ? 'mid' : '';
    return `<div class="lrow"><div class="lt"><b>${esc(w.label)}</b><span>${t('{p}% 사용됨', { p })}</span></div>
      <div class="bar ${lvl}"><i style="width:${Math.max(p, 0.5)}%"></i></div>
      <div class="lr">${esc(resetText(w.resetsAt))}${w.sub && !/^\d/.test(w.sub) && w.sub.length <= 48 ? ` · ${esc(w.sub)}` : ''}</div></div>`;
  }).join('');
  const stale = L.error ? `<p class="small stale">⚠️ ${esc(L.error)} · ${t('{when} 기준', { when: ago(L.fetchedAt) })}</p>` : '';
  return `<div class="card limit-card">${head}<p class="pace ${pace.lvl}">${esc(pace.text)}</p>${rows}${stale}</div>`;
}

async function homeUsageCard() {
  const el = $('#home-usage');
  if (!el) return;
  try {
    const [lim, d] = await Promise.all([api('/api/limits').catch(() => ({})), api('/api/usage')]);
    window.dispatchEvent(new CustomEvent('baton:usage', { detail: { limits: lim, usage: d } }));
    const cell = (tid) => {
      const ws = (lim[tid]?.windows || []).filter((w) => !(w.resetsAt && w.resetsAt < Date.now()));
      const top = ws.sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0];
      const p = top?.usedPercent ?? null;
      const lvl = p >= 85 ? 'hi' : p >= 60 ? 'mid' : '';
      if (lim[tid]?.noLimits) return `<div><span class="tool-badge ${tid}">${TOOL[tid].name}</span><b class="small">${esc(lim[tid].provider || '')}</b>
        <span class="small muted">${t('한도 없음')} · ${t('오늘 {n}', { n: fmtTok(tokTotal(d.tools[tid]?.periods.today || {})) })}</span></div>`;
      return `<div><span class="tool-badge ${tid}">${TOOL[tid].name}</span>
        <b>${p == null ? '–' : `${p}%`}</b>
        <div class="bar ${lvl}"><i style="width:${Math.max(p || 0, 0.5)}%"></i></div>
        <span class="small muted">${top ? `${esc(top.weekly ? t('주간') : t('5시간'))} · ` : ''}${t('오늘 {n}', { n: fmtTok(tokTotal(d.tools[tid]?.periods.today || {})) })}</span></div>`;
    };
    el.innerHTML = `<a class="card usage-mini" href="#/usage">
      <div class="h"><b>${t('사용 한도')}</b><span class="more">${t('자세히 ›')}</span></div>
      <div class="row">${INSTALLED().map(cell).join('')}</div>
    </a>`;
  } catch { el.remove(); }
}

// ---------------------------------------------------------------- TOOLS hub
async function viewTools() {
  const v = shell({ title: t('도구'), fab: false });
  const setCardSub = (id, text) => { const sub = $(`#${id}`, v); if (sub) sub.textContent = text; };
  const card = (href, icon, title, sub, id) => `<a class="card tool-card" href="${href}"><div class="ti">${icon}</div><div class="tb"><b>${title}</b><span id="${id}">${sub}</span></div><span class="muted">›</span></a>`;
  v.innerHTML = `<div class="section tool-grid">
    ${card('#/ports', TOOL_ICON.ports, t('서빙 중인 포트'), t('불러오는 중…'), 'tc-ports')}
    ${card('#/repos', TOOL_ICON.repos, t('Git 저장소'), t('프로젝트에 연결된 저장소와 그 저장소를 쓰는 프로젝트'), 'tc-repos')}
    ${routinesOn() ? card('#/routines', TOOL_ICON.routines, t('루틴 (Beta)'), t('CLI·모델·프롬프트를 묶어 반복 작업을 자동 실행'), 'tc-routines') : ''}
    ${card('#/skills', TOOL_ICON.skills, t('스킬'), t('어떤 스킬이 어디 있고 언제 쓰였는지'), 'tc-skills')}
    ${card('#/mcp', TOOL_ICON.mcp, t('MCP 서버'), t('에이전트가 물고 있는 MCP와 실제 호출 기록'), 'tc-mcp')}
    ${card('#/usage', TOOL_ICON.usage, t('사용량 · 한도'), t('CLI별 남은 한도와 토큰'), 'tc-usage')}
    ${card('#/scheduled', TOOL_ICON.sched, t('예약 메시지'), t('한도가 풀리면 보낼 메시지'), 'tc-sched')}
    ${card('#/cleanup', TOOL_ICON.clean, t('세션 정리'), t('테스트·자동 실행·"hi" 세션 한 번에 지우기'), 'tc-clean')}
    ${card('#/trash', TOOL_ICON.trash, t('휴지통'), t('지운 세션 되살리기 (30일 보관)'), 'tc-trash')}
  </div>${(() => { const ext = renderExtSlot('tools-section', {}); v._extTools = ext; return ext.html; })()}`;
  v._extTools?.mount(v);
  api('/api/ports').then((d) => { const sv = d.servers || [], on = sv.filter((s) => s.running).length, off = sv.length - on; setCardSub('tc-ports', t('개발 서버 {n}개 실행 중', { n: on }) + (off ? ` · ${t('꺼진 서버 {n}개', { n: off })}` : '')); }).catch(() => {});
  if (routinesOn()) api('/api/routines').then((d) => {
    const active = (d.runs || []).filter((x) => x.status === 'running' || x.status === 'paused' || x.status === 'interrupted').length;
    const mine = (d.routines || []).length;
    const starters = (d.starters || []).length;
    setCardSub('tc-routines', active
      ? t('진행·확인 필요 {active}개 · 내 루틴 {mine}개', { active, mine })
      : t('내 루틴 {mine}개 · 기본 스타터 {starters}개', { mine, starters }));
  }).catch(() => {});
  api('/api/skills').then((d) => { const mine = d.skills.filter(isMySkill).length, sys = d.skills.length - mine; setCardSub('tc-skills', t('내 스킬 {mine}개 · 자동 제공 {sys}개', { mine, sys })); }).catch(() => {});
  api('/api/mcp').then((d) => { const mine = d.servers.filter(isMyMcp).length, sys = d.servers.length - mine; setCardSub('tc-mcp', t('내 설정 {mine}개 · 자동 제공 {sys}개', { mine, sys })); }).catch(() => {});
  api('/api/cleanup').then((d) => { setCardSub('tc-clean', t('정리 후보 {n}개', { n: d.items.length })); }).catch(() => {});
  api('/api/scheduled').then((d) => { setCardSub('tc-sched', d.items.length ? t('{n}개 대기 중 · 다음: {when}', { n: d.items.length, when: whenFull(d.items[0].runAt) }) : t('대기 중인 예약 없음')); }).catch(() => {});
  api('/api/trash').then((d) => { setCardSub('tc-trash', d.items.length ? t('{n}개 보관 중 · 30일 뒤 완전 삭제', { n: d.items.length }) : t('비어 있어요')); }).catch(() => {});
}

// Every whitespace-separated term must appear somewhere in the fields (case-insensitive).
const matchQ = (q, ...fields) => {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = fields.filter((x) => x != null && x !== '' && x !== false).join(' ').toLowerCase();
  return terms.every((w) => hay.includes(w));
};
const searchBox = (id, value, placeholder) => `<label class="search">${ICON.search}<input id="${id}" type="search" placeholder="${placeholder}" aria-label="${placeholder}" value="${esc(value)}" autocomplete="off"></label>`;

// ---------------------------------------------------------------- DEV SERVERS (remembered per project)
// Registered servers stay listed when they're off, so they can be started again with one tap.
function serverState(s) {
  if (s.running) return { cls: 'on', text: s.startedAt ? t('실행 중 · {when}부터', { when: ago(s.startedAt) }) : t('실행 중') };
  if (s.starting) return { cls: 'wait', text: t('켜는 중…') };
  if (s.busyBy) return { cls: 'warn', text: t(':{port} 포트를 {name}이(가) 쓰는 중', { port: s.port, name: s.busyBy }) };
  if (s.enabled && s.lastError) return { cls: 'warn', text: t('켜지 못했어요') };
  if (s.enabled) return { cls: 'warn', text: t('멈춰 있어요') };
  return { cls: 'off', text: t('꺼둠') };
}
function serverRow(s, { showProject = true } = {}) {
  const st = serverState(s);
  const shareBadge = s.running && s.tailnetServe?.length
    ? (s.tailnetServe.some((x) => x.funnel)
        ? `<span class="flag warn">${glyph('alert', 'inl')}${t('인터넷 공개(Funnel)')}</span>`
        : `<span class="flag">${t('테일넷 공유 중')}</span>`)
    : '';
  const blockedBadge = s.running && s.hostBlocked
    ? `<span class="flag warn">${glyph('alert', 'inl')}${t('원격 접속 차단됨')}</span>`
    : '';
  const unshare = s.running && s.tailnetServe?.length && ![443, 8443].includes(s.tailnetServe[0].port)
    ? `<button type="button" class="btn sm ghost" data-unshare="${s.tailnetServe[0].port}">${t('공유 끄기')}</button>`
    : '';
  const fixHost = s.running && s.hostBlocked
    ? `<button type="button" class="btn sm primary" data-srv-fix-host="${esc(s.hostBlocked)}" data-srv-cwd="${esc(s.rawCwd || s.project || '')}">${glyph('spark')}${t('접속 허용 요청')}</button>`
    : '';
  const open = s.running && s.web ? [
    ON_THIS_PC ? `<a class="btn sm${s.phoneUrl ? '' : ' primary'}" href="http://localhost:${s.port}" target="_blank" rel="noopener">${t('열기')} ↗</a>` : '',
    s.phoneUrl ? `<a class="btn sm${s.hostBlocked ? '' : ' primary'}" href="${esc(s.phoneUrl)}" target="_blank" rel="noopener">${ON_THIS_PC ? t('원격 열기 ↗') : `${t('열기')} ↗`}</a>` : s.local ? `<button class="btn sm${ON_THIS_PC ? '' : ' primary'}" data-share="${s.port}">${t('원격 접속 열기')}</button>` : '',
    fixHost,
    unshare,
  ].join('') : '';
  const saved = s.saved !== false;
  const actions = saved
    ? `${s.running || s.starting
        ? `<button class="btn sm ghost" data-srv-stop="${s.id}">${glyph('pause')}${t('끄기')}</button>`
        : `<button class="btn sm${s.enabled ? ' primary' : ''}" data-srv-start="${s.id}">${glyph('play')}${t('켜기')}</button>`}<button class="btn sm ghost" data-srv-logs="${s.id}">${t('로그')}</button><button class="btn sm ghost danger" data-srv-rm="${s.id}" data-port="${s.port}" data-running="${s.running ? '1' : ''}">${t('삭제')}</button>`
    : `${s.cmd && s.rawCwd ? `<button type="button" class="btn sm" data-srv-pin="${s.port}" data-srv-cwd="${esc(s.rawCwd)}" data-srv-cmd="${esc(s.cmd)}">${glyph('pin')}${t('고정')}</button>` : ''}${s.pid ? `<button type="button" class="btn sm ghost danger" data-srv-kill="${s.pid}" data-port="${s.port}">${glyph('pause')}${t('끄기')}</button>` : ''}`;
  return `<div class="srv ${st.cls}">
    <span class="srv-dot ${st.cls}" aria-hidden="true"></span>
    <div class="body">
      <div class="t"><b class="pn">:${s.port}</b><span class="tt">${showProject ? `<a href="#/p/${encodeURIComponent(s.project)}">${esc(projectName(s.project))}</a>` : esc(projectName(s.project))}${s.title && s.title !== projectName(s.project) ? ` <span class="muted">· ${esc(s.title)}</span>` : ''}</span>${wsFlag(s.workspace)}${!saved ? `<span class="flag">${t('임시')}</span>` : s.auto ? `<span class="flag" title="${t('예전 버전이 자동으로 등록한 서버예요. 계속 쓰려면 켜기, 아니면 삭제하세요')}">${t('예전 자동 등록')}</span>` : ''}${shareBadge}${blockedBadge}${s.portShared ? `<span class="flag warn">${t('포트 겹침')}</span>` : ''}</div>
      <div class="m"><span class="st ${st.cls}">${esc(st.text)}</span> · ${esc(s.cwd)}</div>
      <div class="m"><code>${esc(s.label || s.cmd)}</code></div>
      ${s.agent ? `<div class="m"><a href="#/s/${s.agent.tool}/${encodeURIComponent(s.agent.id)}"><span class="tool-badge ${s.agent.tool}">${TOOL[s.agent.tool]?.name || s.agent.tool}</span> ${t('「{title}」 세션이 띄움', { title: esc(s.agent.title || '') })}</a></div>` : ''}
      <div class="pact">${open}${actions}</div>
    </div>
  </div>`;
}
function buildHostAllowPrompt(host) {
  return [
    t('개발 서버가 원격 주소({host}) 접속을 막고 있어요.', { host }),
    t('이 프로젝트 설정에 {host} 호스트를 허용하도록 수정안을 먼저 diff로 보여주고, 확인 후 적용해줘. 바인딩은 localhost 그대로 유지해줘.', { host }),
  ].join('\n');
}
function buildDevServerPrompt(runningPorts = []) {
  const lines = [
    t('이 프로젝트에 브라우저로 열 수 있는 개발 서버가 있는지 먼저 확인해줘.'),
    t('- 배치 스크립트·CLI·라이브러리처럼 원래 웹 서버가 없는 프로젝트라면 새 서버나 파일을 만들지 말고, baton-server 블록 없이 프로젝트 구조와 실행 방법만 쉽게 설명해줘.'),
    t('- 브라우저로 볼 수 있는 앱이 여러 개라면 임의로 고르지 말고 어느 쪽을 띄울지 먼저 물어봐줘.'),
    t('- 설정 파일 수정이나 패키지 설치가 필요하면 실행 전에 먼저 물어봐줘.'),
    t('- 개발 서버를 직접 실행하지 마. package.json 등 기존 실행 방법을 우선해서 localhost 바인딩 그대로(0.0.0.0으로 바꾸지 말 것) 실행 정보를 찾은 뒤, 쉬운 한두 줄 설명과 함께 답변 맨 끝에 아래 형식의 baton-server 블록 하나만 붙여줘. 실행과 원격 접속 연결은 Baton이 처리할게.'),
    '```baton-server',
    '{"cwd": ".", "cmd": "npm run dev", "port": 5173, "note": "Vite 개발 서버"}',
    '```',
  ];
  if (runningPorts.length) {
    lines.push(t('참고: 이 프로젝트에서 이미 실행 중인 포트가 있어요 ({ports}). 같은 앱이라면 그 포트로 제안해줘.', { ports: runningPorts.map((p) => `:${p}`).join(', ') }));
  }
  return lines.join('\n');
}

/** Replace ```baton-server``` blocks in AI replies with interactive one-tap launch/open cards. */
function enhanceServerCards(root, ctx = {}) {
  if (!root) return;
  for (const code of $$('.msg-ai pre > code.language-baton-server', root)) {
    const pre = code.parentElement;
    if (!pre || pre.dataset.srvCardDone) continue;
    pre.dataset.srvCardDone = '1';
    const parsed = parseServerProposal(code.textContent || '');
    if (!parsed.ok) {
      const box = document.createElement('div');
      box.className = 'srv-card is-warn';
      box.innerHTML = `<div class="sc-head"><span class="sc-title">${glyph('alert', 'inl')}${t('실행 정보를 읽지 못했어요')}</span></div>
        <div class="sc-meta">${t('AI 답변 형식이 맞지 않아 버튼으로 바로 켤 수 없어요.')}</div>
        <div class="sc-acts"><button type="button" class="btn sm primary" data-sc-retry>${glyph('refresh')}${t('실행 방법 다시 찾기')}</button></div>`;
      $('[data-sc-retry]', box).onclick = () => {
        ctx.insertPrompt?.(t('방금 제안한 baton-server 블록 형식이 깨져서 읽지 못했어요. 설명 한 줄과 함께 올바른 JSON 형식의 baton-server 블록을 다시 보내줘.'));
      };
      pre.after(box);
      continue;
    }
    const card = document.createElement('div');
    card.className = 'srv-card';
    pre.replaceWith(card);
    mountServerCard(card, parsed, ctx);
  }
}

function mountServerCard(card, parsed, ctx = {}) {
  const { proposal, safety: initialSafety } = parsed;
  const alive = () => card.isConnected && (ctx.isAlive ? ctx.isAlive() : true);
  let state = 'ready'; // ready | starting | sharing | running | port_busy | failed | blocked
  let serverId = null;
  let existingPid = null;
  let actualPort = proposal.port;
  let cwdResolved = proposal.cwd;
  let cwdShort = proposal.cwd;
  let verifiedScript = false;
  let safety = initialSafety;
  let enabledOnBoot = false;
  let phoneUrl = null;
  let tailnetServe = [];
  let hostBlocked = null;
  let shareError = null;
  let busyBy = null;
  let lastLogLine = '';
  let logsTail = '';
  let errorMsg = '';
  let pollTimer = null;
  let busyAction = false;

  if (!safety.ok) {
    state = 'blocked';
    errorMsg = t('보안상 자동으로 실행할 수 없는 명령이에요.');
  }

  const stopPoll = () => { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } };

  const renderCard = () => {
    if (!card.isConnected) { stopPoll(); return; }
    const title = proposal.note || projectName(cwdResolved || ctx.projectRoot || ctx.sessionCwd);
    const badges = [];
    if (state === 'running') {
      badges.push(`<span class="flag run">${t('실행 중')}</span>`);
      if (tailnetServe?.some((x) => x.funnel)) badges.push(`<span class="flag warn">${glyph('alert', 'inl')}${t('인터넷 공개(Funnel)')}</span>`);
      else if (tailnetServe?.length) badges.push(`<span class="flag">${t('테일넷 공유 중')}</span>`);
    } else if (state === 'starting' || state === 'sharing') {
      badges.push(`<span class="flag">${state === 'sharing' ? t('접속 주소 준비 중…') : t('켜는 중…')}</span>`);
    } else if (state === 'blocked') {
      badges.push(`<span class="flag warn">${t('실행 차단됨')}</span>`);
    } else if (verifiedScript) {
      badges.push(`<span class="flag run">${glyph('checkCircle', 'inl')}${t('프로젝트에 있는 명령')}</span>`);
    } else if (state === 'ready') {
      badges.push(`<span class="flag warn">${glyph('alert', 'inl')}${t('처음 보는 명령이에요')}</span>`);
    }

    const warnLine = safety.warnings?.includes('all_interfaces') && state === 'ready'
      ? `<div class="sc-note warn">${glyph('alert', 'inl')}${t('같은 Wi-Fi의 다른 기기에도 열릴 수 있는 옵션이 포함되어 있어요.')}</div>`
      : '';

    let bodyExtra = '';
    let acts = '';
    if (state === 'blocked') {
      bodyExtra = `<div class="sc-note warn">${glyph('alert', 'inl')}${esc(errorMsg || t('보안상 자동으로 실행할 수 없는 명령이에요.'))}</div>`;
      acts = `<button type="button" class="btn sm" data-sc-retry-ai>${glyph('spark')}${t('안전한 실행 방법 다시 물어보기')}</button>`;
    } else if (state === 'ready') {
      const startCls = verifiedScript && !safety.warnings?.length ? 'primary' : '';
      bodyExtra = !ON_THIS_PC ? `<div class="sc-note">${t('내 기기(Tailscale)끼리만 열려요 (인터넷 공개 아님)')}</div>` : '';
      acts = `<button type="button" class="btn sm ${startCls}" data-sc-launch>${glyph('play')}${t('켜고 열기')}</button>`
        + `<button type="button" class="btn sm ghost" data-sc-edit>${t('고쳐서 등록')}</button>`;
    } else if (state === 'starting' || state === 'sharing') {
      const statusText = state === 'sharing'
        ? t('접속 주소를 준비하는 중이에요…')
        : t('서버를 켜는 중이에요…');
      bodyExtra = `<div class="sc-progress"><span class="srv-dot wait" aria-hidden="true"></span><span>${statusText}</span></div>`
        + (lastLogLine ? `<div class="sc-logline"><code>${esc(lastLogLine)}</code></div>` : '');
      acts = serverId ? `<button type="button" class="btn sm ghost" data-sc-stop>${t('중지')}</button>` : '';
    } else if (state === 'running') {
      if (hostBlocked) {
        bodyExtra = `<div class="sc-note warn">${glyph('alert', 'inl')}${t('이 앱이 원격 주소({host}) 접속을 막고 있어요.', { host: esc(hostBlocked) })}</div>`;
        acts = `<button type="button" class="btn sm primary" data-sc-fix-host>${glyph('spark')}${t('AI에게 접속 허용해달라고 하기')}</button>`
          + (phoneUrl ? `<a class="btn sm" href="${esc(phoneUrl)}" target="_blank" rel="noopener">${glyph('globe')}${ON_THIS_PC ? t('원격 열기 ↗') : `${t('열기')} ↗`}</a>` : '')
          + `<button type="button" class="btn sm ghost" data-sc-stop>${glyph('pause')}${t('끄기')}</button>`;
      } else if (shareError && !phoneUrl && !ON_THIS_PC) {
        bodyExtra = `<div class="sc-note warn">${glyph('alert', 'inl')}${t('서버는 켜졌지만 원격 접속 주소를 만들지 못했어요')}: ${esc(shareError)}</div>`;
        acts = `<button type="button" class="btn sm primary" data-sc-share-retry>${glyph('refresh')}${t('접속 주소 다시 연결')}</button>`
          + `<button type="button" class="btn sm ghost" data-sc-stop>${glyph('pause')}${t('끄기')}</button>`;
      } else {
        const openBtns = [
          ON_THIS_PC ? `<a class="btn sm${phoneUrl ? '' : ' primary'}" href="http://localhost:${actualPort}" target="_blank" rel="noopener">${t('열기')} ↗</a>` : '',
          phoneUrl ? `<a class="btn sm primary" href="${esc(phoneUrl)}" target="_blank" rel="noopener">${glyph('globe')}${ON_THIS_PC ? t('원격 열기 ↗') : `${t('열기')} ↗`}</a>` : `<button type="button" class="btn sm${ON_THIS_PC ? '' : ' primary'}" data-sc-share-retry>${glyph('globe')}${t('원격 접속 열기')}</button>`,
        ].join('');
        const pinBtn = serverId && !enabledOnBoot ? `<button type="button" class="btn sm ghost" data-sc-pin>${glyph('pin')}${t('재부팅 후에도 유지')}</button>` : '';
        acts = `${openBtns}<button type="button" class="btn sm ghost" data-sc-stop>${glyph('pause')}${t('끄기')}</button>${pinBtn}`;
      }
    } else if (state === 'port_busy') {
      bodyExtra = `<div class="sc-note warn">${glyph('alert', 'inl')}${t('다른 프로그램({name})이 같은 자리를 쓰고 있어요.', { name: esc(busyBy || '?') })}</div>`;
      acts = `<button type="button" class="btn sm primary" data-sc-fix-port>${glyph('spark')}${t('다른 포트로 바꿔달라고 하기')}</button>`
        + `<button type="button" class="btn sm ghost" data-sc-launch>${t('다시 시도')}</button>`;
    } else if (state === 'failed') {
      bodyExtra = `<div class="sc-note warn">${glyph('alert', 'inl')}${t('서버를 켜지 못했어요')}${errorMsg ? ` · ${esc(errorMsg)}` : ''}</div>`
        + (logsTail ? `<details class="sc-logs"><summary>${t('오류 로그 보기')}</summary><pre>${esc(logsTail)}</pre></details>` : '');
      acts = `<button type="button" class="btn sm primary" data-sc-fix-err>${glyph('spark')}${t('AI에게 고쳐달라고 하기')}</button>`
        + `<button type="button" class="btn sm ghost" data-sc-launch>${t('다시 시도')}</button>`;
    }

    card.className = `srv-card is-${state}`;
    card.innerHTML = `<div class="sc-head">
        <span class="sc-title">${glyph('server', 'inl')}${esc(title)}</span>
        <span class="sc-badges">${badges.join('')}</span>
      </div>
      <div class="sc-meta">${glyph('folder', 'inl')}${esc(cwdShort)} · <code>${esc(proposal.cmd)}</code></div>
      ${warnLine}${bodyExtra}
      ${acts ? `<div class="sc-acts">${acts}</div>` : ''}`;

    $('[data-sc-launch]', card)?.addEventListener('click', doLaunch);
    $('[data-sc-stop]', card)?.addEventListener('click', doStop);
    $('[data-sc-share-retry]', card)?.addEventListener('click', doPreparePhone);
    $('[data-sc-pin]', card)?.addEventListener('click', doPin);
    $('[data-sc-edit]', card)?.addEventListener('click', () => {
      openAddServerSheet({ cwd: cwdShort, port: actualPort, cmd: proposal.cmd, openAdvanced: true }, () => refreshExisting());
    });
    $('[data-sc-retry-ai]', card)?.addEventListener('click', () => {
      ctx.insertPrompt?.(t('방금 제안한 명령은 보안상 실행할 수 없어요. sudo나 셸 파이프 없이 프로젝트의 기본 개발 서버 명령으로 baton-server 블록을 다시 제안해줘.'));
    });
    $('[data-sc-fix-port]', card)?.addEventListener('click', () => {
      ctx.insertPrompt?.(t(':{port} 포트를 다른 프로그램({name})이 이미 쓰고 있어요. 겹치지 않는 다른 포트로 실행할 수 있게 baton-server 블록을 다시 제안해줘.', { port: actualPort, name: busyBy || '?' }));
    });
    $('[data-sc-fix-host]', card)?.addEventListener('click', () => {
      ctx.insertPrompt?.(buildHostAllowPrompt(hostBlocked));
    });
    $('[data-sc-fix-err]', card)?.addEventListener('click', () => {
      const logPart = logsTail ? `\n\`\`\`\n${logsTail.slice(-1500)}\n\`\`\`` : '';
      ctx.insertPrompt?.(t('제안해준 명령(`{cmd}`)으로 개발 서버를 켜려다 실패했어요. 원인을 확인해서 고쳐주거나 올바른 baton-server 블록을 다시 제안해줘.', { cmd: proposal.cmd }) + logPart);
    });
  };

  const applyServerSnapshot = (srv) => {
    if (!srv) return;
    if (srv.id) serverId = srv.id;
    if (srv.pid) existingPid = srv.pid;
    if (srv.port) actualPort = srv.port;
    enabledOnBoot = Boolean(srv.enabled);
    phoneUrl = srv.phoneUrl || null;
    if ('hostBlocked' in srv) hostBlocked = srv.hostBlocked || null;
    tailnetServe = srv.tailnetServe || [];
  };

  const doPreparePhone = async () => {
    if (busyAction) return;
    busyAction = true;
    shareError = null;
    state = 'sharing';
    renderCard();
    try {
      if (!serverId) {
        const reg = await api('/api/servers/launch-proposal', {
          body: { sessionCwd: ctx.sessionCwd || '', projectRoot: ctx.projectRoot || '', cwd: proposal.cwd, cmd: proposal.cmd, port: actualPort, enableOnBoot: false },
        });
        if (!alive()) return;
        serverId = reg.id;
        if (reg.port) actualPort = reg.port;
      }
      const r = await api(`/api/servers/${encodeURIComponent(serverId)}/prepare-phone`, { method: 'POST' });
      if (!alive()) return;
      if (r.server) applyServerSnapshot(r.server);
      phoneUrl = r.phoneUrl || phoneUrl;
      hostBlocked = r.hostBlocked || null;
      shareError = r.ok ? null : (r.shareError || t('원격 접속 주소를 만들지 못했어요'));
      state = 'running';
    } catch (e) {
      if (!alive()) return;
      shareError = e.message || t('원격 접속 주소를 만들지 못했어요');
      state = 'running';
    } finally {
      busyAction = false;
      renderCard();
    }
  };

  const pollStatus = async () => {
    stopPoll();
    if (!serverId || !alive()) return;
    try {
      const st = await api(`/api/servers/${encodeURIComponent(serverId)}/status`);
      if (!alive()) return;
      applyServerSnapshot(st);
      lastLogLine = st.lastLogLine || lastLogLine;
      logsTail = st.logsTail || logsTail;
      if (st.state === 'running') {
        state = 'running';
        renderCard();
        if (!ON_THIS_PC && !st.phoneUrl && st.local) await doPreparePhone();
        return;
      }
      if (st.state === 'failed') {
        state = 'failed';
        errorMsg = st.error || t('서버가 시작 도중 종료됐어요');
        renderCard();
        return;
      }
      if (st.state === 'starting') {
        state = 'starting';
        renderCard();
        pollTimer = setTimeout(pollStatus, 1200);
        return;
      }
      state = 'ready';
      renderCard();
    } catch (e) {
      if (!alive()) return;
      state = 'failed';
      errorMsg = e.message;
      renderCard();
    }
  };

  const doLaunch = async () => {
    if (busyAction || state === 'blocked') return;
    busyAction = true;
    stopPoll();
    errorMsg = ''; shareError = null; hostBlocked = null; busyBy = null;
    state = 'starting';
    lastLogLine = '';
    renderCard();
    try {
      const r = await api('/api/servers/launch-proposal', {
        body: {
          sessionCwd: ctx.sessionCwd || '',
          projectRoot: ctx.projectRoot || '',
          cwd: proposal.cwd,
          cmd: proposal.cmd,
          port: proposal.port,
          enableOnBoot: false,
        },
      });
      if (!alive()) return;
      serverId = r.id;
      if (r.port) actualPort = r.port;
      busyAction = false;
      await pollStatus();
    } catch (e) {
      busyAction = false;
      if (!alive()) return;
      if (e.data?.code === 'PORT_BUSY') {
        state = 'port_busy';
        busyBy = e.data.busyBy || '?';
        actualPort = e.data.port || actualPort;
      } else {
        state = 'failed';
        errorMsg = e.message;
      }
      renderCard();
    }
  };

  const doStop = async () => {
    if (!serverId && !existingPid) return;
    stopPoll();
    try {
      if (serverId) await api(`/api/servers/${encodeURIComponent(serverId)}/stop`, { method: 'POST' });
      else await api(`/api/pids/${encodeURIComponent(existingPid)}/stop`, { method: 'POST' });
      toast(t('서버를 껐어요'));
    } catch (e) { toast(e.message, true); }
    if (!alive()) return;
    existingPid = null;
    state = 'ready';
    phoneUrl = null; hostBlocked = null; shareError = null;
    renderCard();
  };

  const doPin = async () => {
    if (!serverId) return;
    try {
      await api(`/api/servers/${encodeURIComponent(serverId)}/pin`, { body: { enabled: true } });
      enabledOnBoot = true;
      toast(t('고정했어요. Baton을 다시 시작하면 이 서버도 함께 켜요'));
      renderCard();
    } catch (e) { toast(e.message, true); }
  };

  const refreshExisting = async () => {
    if (state === 'blocked') return;
    try {
      const res = await api('/api/servers/validate-proposal', {
        body: {
          sessionCwd: ctx.sessionCwd || '',
          projectRoot: ctx.projectRoot || '',
          cwd: proposal.cwd,
          cmd: proposal.cmd,
          port: proposal.port,
        },
      });
      if (!alive()) return;
      cwdResolved = res.cwd || cwdResolved;
      cwdShort = res.cwdShort || cwdShort;
      safety = res.safety || safety;
      verifiedScript = Boolean(res.verifiedScript);
      if (!safety.ok) {
        state = 'blocked';
        errorMsg = t('보안상 자동으로 실행할 수 없는 명령이에요.');
      } else if (res.existing) {
        applyServerSnapshot(res.existing);
        if (res.existing.running) state = 'running';
        else if (res.existing.starting && serverId) { state = 'starting'; pollTimer = setTimeout(pollStatus, 1000); }
      }
      renderCard();
    } catch (e) {
      if (!alive()) return;
      state = 'blocked';
      errorMsg = e.message;
      renderCard();
    }
  };

  renderCard();
  refreshExisting();
}

function openPrefilledNewSession(cwd, prompt, tool) {
  const key = Math.random().toString(36).slice(2, 10);
  sessionStorage.setItem(`baton.prefill.${key}`, prompt);
  const q = new URLSearchParams({ cwd: cwd || '~', prefill: key });
  if (tool) q.set('tool', tool);
  location.hash = `#/new?${q.toString()}`;
}
function openPermAiHelp(tool, fileMeta = null) {
  const cfg = permConfigOf(tool);
  const paths = [];
  if (fileMeta?.displayPath) paths.push(fileMeta.displayPath);
  else if (cfg?.primaryPath) paths.push(cfg.primaryPath);
  if (tool === 'codex' && cfg?.rulesDir && !paths.some((p) => p.includes('/rules'))) {
    paths.push(`${cfg.rulesDir}/`);
  }
  const pathDesc = paths.join(', ') || toolOf(tool).name;
  const prompt = [
    t('내 {name} 권한 설정 파일({path})을 확인해 주세요.', { name: toolOf(tool).name, path: pathDesc }),
    t('1. 지금 어떤 권한과 제한이 걸려 있는지 쉬운 말로 설명해 주세요.'),
    t('2. 그다음 제가 원하는 규칙을 말씀드리면 설정을 안전하게 수정해 주세요.'),
  ].join('\n');
  const cwd = G.state?.settings?.defaultCwd || G.state?.defaultCwd || '~';
  openPrefilledNewSession(cwd, prompt, tool);
}
let permCfgSheetOpen = false;
async function openPermConfigSheet(tool, { isAlive = null } = {}) {
  if (permCfgSheetOpen) return false;
  permCfgSheetOpen = true;
  try {
  let data;
  try {
    data = await api(`/api/permissions/config/${encodeURIComponent(tool)}`);
  } catch (e) {
    if (!isAlive || isAlive()) toast(e.message || t('설정 파일을 불러오지 못했어요'));
    return false;
  }
  if (isAlive && !isAlive()) return false;
  let curFile = data.file;
  let files = data.files || [curFile];
  let savedText = curFile.content || '';
  let changed = false;
  const placeholderFor = (fmt) => {
    if (fmt === 'toml') return '# sandbox_mode = "workspace-write"\n# [sandbox_workspace_write]\n# network_access = false';
    if (fmt === 'rules') return '# prefix_rule(pattern=["git", "push"], decision="forbidden")';
    if (tool === 'opencode') return '{\n  "permission": {}\n}';
    return '{\n  "permissions": {\n    "allow": [],\n    "deny": []\n  }\n}';
  };
  await sheet({
    title: t('{name} 권한 설정 파일', { name: toolOf(tool).name }),
    className: 'perm-cfg-sheet',
    closable: true,
    body: `
      <div class="perm-cfg-bar">
        <div class="perm-cfg-meta" data-cfg-meta></div>
        <select class="perm-cfg-select" data-cfg-select hidden></select>
      </div>
      <div class="perm-cfg-note" data-cfg-note hidden>${t('아직 파일이 없어요. 아래에 입력하고 저장하면 새로 만들어요.')}</div>
      <textarea class="sk-text mono perm-cfg-editor" data-cfg-text rows="14" spellcheck="false"></textarea>
      <div class="perm-cfg-err" data-cfg-err hidden></div>
    `,
    footer: `
      <button type="button" class="btn" data-cfg-ai>${glyph('spark')}${t('AI에게 설명·수정 맡기기')}</button>
      <button type="button" class="btn primary" data-cfg-save>${t('저장')}</button>
    `,
    onMount(el, close) {
      const metaEl = $('[data-cfg-meta]', el);
      const selEl = $('[data-cfg-select]', el);
      const noteEl = $('[data-cfg-note]', el);
      const taEl = $('[data-cfg-text]', el);
      const errEl = $('[data-cfg-err]', el);
      const aiBtn = $('[data-cfg-ai]', el);
      const saveBtn = $('[data-cfg-save]', el);

      const syncUi = () => {
        metaEl.innerHTML = `<code>${esc(curFile.displayPath)}</code>`;
        if (files.length > 1) {
          selEl.hidden = false;
          selEl.innerHTML = files.map((f) => `<option value="${esc(f.id)}" ${f.id === curFile.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
        } else {
          selEl.hidden = true;
        }
        noteEl.hidden = Boolean(curFile.exists);
        taEl.value = curFile.content || '';
        taEl.placeholder = placeholderFor(curFile.format);
        savedText = taEl.value;
        errEl.hidden = true;
        errEl.textContent = '';
      };

      syncUi();

      selEl.onchange = async () => {
        const nextId = selEl.value;
        if (taEl.value !== savedText && !confirm(t('저장하지 않은 변경 사항이 사라져요. 다른 파일로 옮길까요?'))) {
          selEl.value = curFile.id;
          return;
        }
        try {
          const next = await api(`/api/permissions/config/${encodeURIComponent(tool)}?file=${encodeURIComponent(nextId)}`);
          curFile = next.file;
          files = next.files || files;
          syncUi();
        } catch (e) {
          toast(e.message || t('설정 파일을 불러오지 못했어요'));
          selEl.value = curFile.id;
        }
      };

      taEl.oninput = () => {
        if (!errEl.hidden) { errEl.hidden = true; errEl.textContent = ''; }
      };

      aiBtn.onclick = () => {
        close();
        openPermAiHelp(tool, curFile);
      };

      saveBtn.onclick = async () => {
        saveBtn.disabled = true;
        selEl.disabled = true;
        errEl.hidden = true;
        errEl.textContent = '';
        try {
          const res = await api(`/api/permissions/config/${encodeURIComponent(tool)}`, {
            body: { file: curFile.id, content: taEl.value },
          });
          curFile = { ...curFile, exists: true, content: taEl.value };
          savedText = taEl.value;
          changed = true;
          noteEl.hidden = true;
          toast(res.backedUp ? t('저장했어요 (기존 파일은 .bak으로 백업됨)') : t('저장했어요'));
          await loadState();
        } catch (e) {
          errEl.textContent = e.message || t('저장하지 못했어요');
          errEl.hidden = false;
        } finally {
          saveBtn.disabled = false;
          selEl.disabled = false;
        }
      };
    },
  });
  return changed;
  } finally {
    permCfgSheetOpen = false;
  }
}
function openAddServerSheet(opts = '', onDone) {
  const cfg = typeof opts === 'string' ? { cwd: opts } : (opts || {});
  const defaultCwd = cfg.cwd || '';
  const defaultPort = cfg.port || '';
  const defaultCmd = cfg.cmd || '';
  const openAdvanced = Boolean(cfg.openAdvanced);
  const runningPorts = cfg.runningPorts || [];
  const needProjectPick = !defaultCwd;
  sheet({
    title: t('개발 서버 띄우기'),
    body: `<p class="small muted">${t('실행 명령을 몰라도 괜찮아요. AI가 프로젝트 구조를 확인해서 실행 버튼을 만들어주고, 누르면 바로 열어볼 수 있어요.')}</p>
      ${needProjectPick ? `<label class="fld"><span>${t('프로젝트')}</span><select data-sproj><option value="">${t('불러오는 중…')}</option></select></label><div class="small muted" data-sproj-msg hidden style="margin:-4px 0 8px"></div>` : ''}
      <div class="srv-ai-box">
        <button type="button" class="btn primary block" data-sai${needProjectPick ? ' disabled' : ''}>${glyph('spark')}${t('AI에게 실행 요청 작성')}</button>
        <p class="small muted" style="margin:6px 0 0;text-align:center">${t('다음 화면에서 요청 내용을 확인하고 보낼 수 있어요')}</p>
      </div>
      <details class="srv-adv"${openAdvanced ? ' open' : ''}>
        <summary>${t('직접 명령 입력 (고급)')}</summary>
        <div class="srv-adv-body">
          <p class="small muted" style="margin:0 0 8px">${t('고정해둘 개발 서버의 폴더, 포트, 실행 명령을 입력해요. Docker 등 어떤 실행 방식이든 등록할 수 있어요.')}</p>
          <label class="fld"><span>${t('폴더')}</span><input type="text" data-scwd value="${esc(defaultCwd)}" placeholder="~/workspace/my-app" autocomplete="off"></label>
          <label class="fld"><span>${t('포트')}</span><input type="number" data-sport value="${esc(defaultPort)}" placeholder="3000" min="1" max="65535" inputmode="numeric"></label>
          <label class="fld"><span>${t('실행 명령')}</span><input type="text" data-scmd value="${esc(defaultCmd)}" placeholder="npm run dev / docker compose up" autocomplete="off"></label>
          <label class="chk" style="margin-top:8px"><input type="checkbox" data-sstart checked> <span>${t('등록하면서 바로 켜기')}</span></label>
          <div style="margin-top:12px;display:flex;justify-content:flex-end"><button type="button" class="btn sm primary" data-ok>${t('등록')}</button></div>
        </div>
      </details>`,
    footer: `<button type="button" class="btn ghost" data-x>${t('닫기')}</button>`,
    onMount: async (sh, close) => {
      const cwdEl = $('[data-scwd]', sh), portEl = $('[data-sport]', sh), cmdEl = $('[data-scmd]', sh), startEl = $('[data-sstart]', sh);
      const projSel = $('[data-sproj]', sh), projMsg = $('[data-sproj-msg]', sh), aiBtn = $('[data-sai]', sh);
      const loadProjects = async () => {
        if (!projSel) return;
        projSel.innerHTML = `<option value="">${t('불러오는 중…')}</option>`;
        if (projMsg) { projMsg.hidden = true; projMsg.innerHTML = ''; }
        aiBtn.disabled = true;
        try {
          const res = await api('/api/projects');
          const items = (res.items || []).filter((p) => !p.archived && !p.missing);
          if (items.length) {
            projSel.innerHTML = `<option value="">${t('프로젝트를 선택하세요')}</option>`
              + items.map((p) => `<option value="${esc(p.path)}" data-pid="${esc(p.id)}">${esc(p.name)} (${esc(p.path)})</option>`).join('');
          } else {
            projSel.innerHTML = `<option value="">${t('선택할 프로젝트가 없어요')}</option>`;
            if (projMsg) {
              projMsg.hidden = false;
              projMsg.textContent = t('먼저 프로젝트를 하나 열거나 새 세션에서 폴더를 선택해 시작해보세요.');
            }
          }
        } catch {
          projSel.innerHTML = `<option value="">${t('프로젝트 목록을 불러오지 못했어요')}</option>`;
          if (projMsg) {
            projMsg.hidden = false;
            projMsg.innerHTML = `${t('프로젝트 목록을 불러오지 못했어요.')} <button type="button" class="btn sm ghost" data-sproj-retry>${t('다시 시도')}</button>`;
            $('[data-sproj-retry]', projMsg)?.addEventListener('click', loadProjects);
          }
        }
      };
      if (projSel) {
        projSel.onchange = () => {
          const val = projSel.value;
          aiBtn.disabled = !val;
          if (val) cwdEl.value = val;
        };
        loadProjects();
      }
      $('[data-x]', sh).onclick = () => close();
      aiBtn.onclick = () => {
        const opt = projSel?.selectedOptions?.[0];
        const targetCwd = projSel ? projSel.value : defaultCwd;
        if (!targetCwd) return;
        const selectedPid = opt?.dataset?.pid || '';
        const ports = cfg.allServers
          ? cfg.allServers.filter((s) => s.running && (selectedPid ? s.project === selectedPid : (s.cwd === targetCwd || s.rawCwd === targetCwd))).map((s) => s.port)
          : runningPorts;
        close();
        openPrefilledNewSession(targetCwd, buildDevServerPrompt(ports));
      };
      const ok = async () => {
        try {
          const startNow = Boolean(startEl.checked);
          await api('/api/servers', { body: { cwd: cwdEl.value.trim(), port: Number(portEl.value), cmd: cmdEl.value.trim(), enabled: startNow, start: startNow } });
          close();
          toast(t('개발 서버를 등록했어요'));
          onDone?.();
        } catch (e) { toast(e.message, true); }
      };
      $('[data-ok]', sh).onclick = ok;
      cmdEl.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) ok(); };
    },
  });
}
function bindServers(el, reload) {
  const act = (sel, fn) => $$(sel, el).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { await fn(b); } catch (e) { toast(e.message, true); }
    setTimeout(reload, 1500);
  }));
  act('[data-srv-start]', async (b) => { const r = await api(`/api/servers/${b.dataset.srvStart}/start`, { method: 'POST' }); toast(r.already ? t('이미 실행 중이에요') : t('켜는 중이에요…')); setTimeout(reload, 4000); });
  act('[data-srv-stop]', async (b) => { await api(`/api/servers/${b.dataset.srvStop}/stop`, { method: 'POST' }); toast(t('껐어요. 목록에는 남아 있어요')); });
  $$('[data-srv-pin]', el).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try {
      await api('/api/servers', { body: { cwd: b.dataset.srvCwd, cmd: b.dataset.srvCmd, port: Number(b.dataset.srvPin), enabled: true, start: false } });
      toast(t('고정했어요. Baton을 다시 시작하면 이 서버도 함께 켜요'));
      reload();
    } catch (e) { toast(e.message, true); b.disabled = false; }
  }));
  $$('[data-srv-kill]', el).forEach((b) => (b.onclick = async () => {
    const ok = await pick(t(':{port} 서버를 멈출까요?', { port: b.dataset.port }), [
      { value: true, label: t('멈추기'), desc: t('프로세스 {pid}에 종료 신호를 보내요', { pid: b.dataset.srvKill }), danger: true },
      { value: false, label: t('취소') }]);
    if (!ok) return;
    try { await api(`/api/pids/${b.dataset.srvKill}/stop`, { method: 'POST' }); toast(t('멈췄어요')); } catch (e) { toast(e.message, true); }
    setTimeout(reload, 800);
  }));
  $$('[data-srv-rm]', el).forEach((b) => (b.onclick = async () => {
    const running = b.dataset.running === '1';
    const actRm = running
      ? await pick(t(':{port} 서버를 목록에서 뺄까요?', { port: b.dataset.port }), [
          { value: 'unpin', label: t('고정만 해제'), desc: t('실행 중인 서버는 그대로 두고 목록에서만 빼요') },
          { value: 'stop', label: t('끄고 삭제'), desc: t('실행 중인 서버를 멈추고 목록에서 삭제해요'), danger: true },
          { value: false, label: t('취소') }])
      : await pick(t(':{port} 서버를 목록에서 삭제할까요?', { port: b.dataset.port }), [
          { value: 'stop', label: t('삭제'), desc: t('고정을 해제하고 목록에서 삭제해요'), danger: true },
          { value: false, label: t('취소') }]);
    if (!actRm) return;
    try {
      await api(`/api/servers/${b.dataset.srvRm}/remove`, { body: { stop: actRm === 'stop' } });
      toast(actRm === 'unpin' ? t('고정을 해제했어요') : t('삭제했어요'));
    } catch (e) { toast(e.message, true); }
    setTimeout(reload, 800);
  }));
  $$('[data-srv-logs]', el).forEach((b) => (b.onclick = async () => {
    let text = '';
    try { text = (await api(`/api/servers/${b.dataset.srvLogs}/logs`)).text; } catch (e) { text = e.message; }
    sheet({ title: t('서버 로그'), body: `<pre class="logbox">${esc(text.trim() || t('Baton이 켠 뒤로 남은 로그가 없어요'))}</pre>` });
  }));
  $$('[data-share]', el).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { const r = await api(`/api/ports/${b.dataset.share}/share`, { method: 'POST' }); toast(t('공유했어요')); if (r.url) window.open(r.url, '_blank'); reload(); }
    catch (e) { toast(e.message, true); b.disabled = false; }
  }));
  $$('[data-unshare]', el).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { await api(`/api/ports/${b.dataset.unshare}/unshare`, { method: 'POST' }); toast(t('공유를 껐어요')); reload(); }
    catch (e) { toast(e.message, true); b.disabled = false; }
  }));
  $$('[data-srv-fix-host]', el).forEach((b) => (b.onclick = () => {
    openPrefilledNewSession(b.dataset.srvCwd || '~', buildHostAllowPrompt(b.dataset.srvFixHost));
  }));
}

// ---------------------------------------------------------------- LINKED SERVICES (dashboards)
// Service logos from Simple Icons (CC0, simpleicons.org). Empty colour = draw in the text colour (dark brand marks).
const BRAND = {
  github: ['', 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12'],
  gitlab: ['#FC6D26', 'm23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z'],
  bitbucket: ['#0052CC', 'M.778 1.213a.768.768 0 00-.768.892l3.263 19.81c.084.5.515.868 1.022.873H19.95a.772.772 0 00.77-.646l3.27-20.03a.768.768 0 00-.768-.891zM14.52 15.53H9.522L8.17 8.466h7.561z'],
  git: ['#F03C2E', 'M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z'],
  vercel: ['', 'm12 1.608 12 20.784H0Z'],
  firebase: ['#DD2C00', 'M19.455 8.369c-.538-.748-1.778-2.285-3.681-4.569-.826-.991-1.535-1.832-1.884-2.245a146 146 0 0 0-.488-.576l-.207-.245-.113-.133-.022-.032-.01-.005L12.57 0l-.609.488c-1.555 1.246-2.828 2.851-3.681 4.64-.523 1.064-.864 2.105-1.043 3.176-.047.241-.088.489-.121.738-.209-.017-.421-.028-.632-.033-.018-.001-.035-.002-.059-.003a7.46 7.46 0 0 0-2.28.274l-.317.089-.163.286c-.765 1.342-1.198 2.869-1.252 4.416-.07 2.01.477 3.954 1.583 5.625 1.082 1.633 2.61 2.882 4.42 3.611l.236.095.071.025.003-.001a9.59 9.59 0 0 0 2.941.568q.171.006.342.006c1.273 0 2.513-.249 3.69-.742l.008.004.313-.145a9.63 9.63 0 0 0 3.927-3.335c1.01-1.49 1.577-3.234 1.641-5.042.075-2.161-.643-4.304-2.133-6.371m-7.083 6.695c.328 1.244.264 2.44-.191 3.558-1.135-1.12-1.967-2.352-2.475-3.665-.543-1.404-.87-2.74-.974-3.975.48.157.922.366 1.315.622 1.132.737 1.914 1.902 2.325 3.461zm.207 6.022c.482.368.99.712 1.513 1.028-.771.21-1.565.302-2.369.273a8 8 0 0 1-.373-.022c.458-.394.869-.823 1.228-1.279zm1.347-6.431c-.516-1.957-1.527-3.437-3.002-4.398-.647-.421-1.385-.741-2.194-.95.011-.134.026-.268.043-.4.014-.113.03-.216.046-.313.133-.689.332-1.37.589-2.025.099-.25.206-.499.321-.74l.004-.008c.177-.358.376-.719.61-1.105l.092-.152-.003-.001c.544-.851 1.197-1.627 1.942-2.311l.288.341c.672.796 1.304 1.548 1.878 2.237 1.291 1.549 2.966 3.583 3.612 4.48 1.277 1.771 1.893 3.579 1.83 5.375-.049 1.395-.461 2.755-1.195 3.933-.694 1.116-1.661 2.05-2.8 2.708-.636-.318-1.559-.839-2.539-1.599.79-1.575.952-3.28.479-5.072zm-2.575 5.397c-.725.939-1.587 1.55-2.09 1.856-.081-.029-.163-.06-.243-.093l-.065-.026c-1.49-.616-2.747-1.656-3.635-3.01-.907-1.384-1.356-2.993-1.298-4.653.041-1.19.338-2.327.882-3.379.316-.07.638-.114.96-.131l.084-.002c.162-.003.324-.003.478 0 .227.011.454.035.677.07.073 1.513.445 3.145 1.105 4.852.637 1.644 1.694 3.162 3.144 4.515z'],
  supabase: ['#3FCF8E', 'M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z'],
  netlify: ['#00C7B7', 'M6.49 19.04h-.23L5.13 17.9v-.23l1.73-1.71h1.2l.15.15v1.2L6.5 19.04ZM5.13 6.31V6.1l1.13-1.13h.23L8.2 6.68v1.2l-.15.15h-1.2L5.13 6.31Zm9.96 9.09h-1.65l-.14-.13v-3.83c0-.68-.27-1.2-1.1-1.23-.42 0-.9 0-1.43.02l-.07.08v4.96l-.14.14H8.9l-.13-.14V8.73l.13-.14h3.7a2.6 2.6 0 0 1 2.61 2.6v4.08l-.13.14Zm-8.37-2.44H.14L0 12.82v-1.64l.14-.14h6.58l.14.14v1.64l-.14.14Zm17.14 0h-6.58l-.14-.14v-1.64l.14-.14h6.58l.14.14v1.64l-.14.14ZM11.05 6.55V1.64l.14-.14h1.65l.14.14v4.9l-.14.14h-1.65l-.14-.13Zm0 15.81v-4.9l.14-.14h1.65l.14.13v4.91l-.14.14h-1.65l-.14-.14Z'],
  cloudflare: ['#F38020', 'M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727'],
  fly: ['', 'M11.987 0c-2.45-.01-5.002.925-6.541 2.897-1.17 1.502-1.664 3.474-1.49 5.356.29 2.112 1.476 3.96 2.676 5.672a41.5 41.5 0 0 0 4.216 4.831c-1.063.832-1.943 2.286-1.357 3.644.821 2.32 4.665 2.05 5.122-.372.39-1.288-.694-2.533-1.428-3.309 2.388-2.431 4.706-5.036 6.17-8.145.595-1.32.902-2.802.614-4.24-.28-2.341-1.823-4.473-3.967-5.46C14.76.266 13.364.016 11.987 0m-.236 1.577v15.534C9.881 13.483 7.724 9.266 8.73 5.069c.35-1.539 1.253-3.309 3.02-3.492m1.996.04c1.534.357 3.031 1.096 3.906 2.48 1.3 1.93 1.318 4.55.1 6.521-1.268 2.395-3.06 4.463-4.916 6.415 1.472-2.974 3.074-6.106 3.182-9.5-.043-2.08-.438-4.612-2.272-5.916M11.97 20.103c.848.342 1.597 1.983.153 2.173-.664.15-1.367-.599-.995-1.222.213-.355.488-.73.842-.95'],
  render: ['', 'M18.263.007c-3.121-.147-5.744 2.109-6.192 5.082-.018.138-.045.272-.067.405-.696 3.703-3.936 6.507-7.827 6.507-1.388 0-2.691-.356-3.825-.979a.2024.2024 0 0 0-.302.178V24H12v-8.999c0-1.656 1.338-3 2.987-3h2.988c3.382 0 6.103-2.817 5.97-6.244-.12-3.084-2.61-5.603-5.682-5.75'],
  railway: ['', 'M.113 10.27A13.026 13.026 0 000 11.48h18.23c-.064-.125-.15-.237-.235-.347-3.117-4.027-4.793-3.677-7.19-3.78-.8-.034-1.34-.048-4.524-.048-1.704 0-3.555.005-5.358.01-.234.63-.459 1.24-.567 1.737h9.342v1.216H.113v.002zm18.26 2.426H.009c.02.326.05.645.094.961h16.955c.754 0 1.179-.429 1.315-.96zm-17.318 4.28s2.81 6.902 10.93 7.024c4.855 0 9.027-2.883 10.92-7.024H1.056zM11.988 0C7.5 0 3.593 2.466 1.531 6.108l4.75-.005v-.002c3.71 0 3.849.016 4.573.047l.448.016c1.563.052 3.485.22 4.996 1.364.82.621 2.007 1.99 2.712 2.965.654.902.842 1.94.396 2.934-.408.914-1.289 1.458-2.353 1.458H.391s.099.42.249.886h22.748A12.026 12.026 0 0024 12.005C24 5.377 18.621 0 11.988 0z'],
  expo: ['', 'M0 20.084c.043.53.23 1.063.718 1.778.58.849 1.576 1.315 2.303.567.49-.505 5.794-9.776 8.35-13.29a.761.761 0 011.248 0c2.556 3.514 7.86 12.785 8.35 13.29.727.748 1.723.282 2.303-.567.57-.835.728-1.42.728-2.046 0-.426-8.26-15.798-9.092-17.078-.8-1.23-1.044-1.498-2.397-1.542h-1.032c-1.353.044-1.597.311-2.398 1.542C8.267 3.991.33 18.758 0 19.77Z'],
  ghpages: ['', 'M14.088 13.126h-.296V9.858h.998c.815 0 1.094.47 1.094.98s-.28.98-1.094.98h-.701v1.308zm0-1.582h.74a.642.642 0 0 0 .733-.705.642.642 0 0 0-.732-.706h-.741zm2.881-.37a1.913 1.913 0 0 0-.653.11v-.262a1.756 1.756 0 0 1 .653-.118c.654 0 .824.297.824.732v1.49h-.17l-.066-.174a1.143 1.143 0 0 1-.657.218.663.663 0 0 1-.763-.702c0-.37.205-.645.776-.68l.575-.035v-.122c0-.318-.113-.457-.519-.457zm-.078.85c-.31.03-.445.192-.445.445 0 .196.048.431.462.431a1.056 1.056 0 0 0 .58-.174v-.758zm1.86.493a.252.252 0 0 0-.083.16c0 .11.053.158.166.17l.74.088c.41.044.598.205.598.584 0 .532-.532.74-1.133.74-.61 0-.976-.178-.976-.657a.609.609 0 0 1 .449-.575v-.005a.321.321 0 0 1-.14-.287.392.392 0 0 1 .166-.297.746.746 0 0 1-.349-.714c0-.449.192-.82.85-.82a1.36 1.36 0 0 1 .349.044h.74v.165l-.365.105a.908.908 0 0 1 .126.505c0 .449-.192.82-.85.82a1.397 1.397 0 0 1-.288-.027zm.127.588c-.288.065-.532.2-.532.48 0 .322.244.413.693.413.435 0 .845-.109.845-.48 0-.221-.105-.309-.37-.34zm.727-1.381c0-.288-.056-.554-.566-.554-.51 0-.567.266-.567.554 0 .288.057.553.567.553.51 0 .566-.266.566-.554zm1.637-.82c.74 0 .828.506.828 1.133v.14h-1.438c.018.379.118.723.61.723a1.665 1.665 0 0 0 .719-.122v.261a1.765 1.765 0 0 1-.719.131c-.736 0-.915-.505-.915-1.133s.179-1.133.915-1.133zm-.61 1.024h1.133c0-.387-.022-.753-.523-.753-.506 0-.597.36-.61.753zm2.601-.052c.619.057.767.266.767.623 0 .336-.213.671-.876.671a2.147 2.147 0 0 1-.649-.109V12.8a1.924 1.924 0 0 0 .654.1c.453 0 .575-.192.575-.397 0-.2-.061-.34-.492-.374-.632-.057-.763-.28-.763-.58 0-.31.2-.645.815-.645a1.627 1.627 0 0 1 .627.11v.26a1.799 1.799 0 0 0-.631-.1c-.432 0-.523.162-.523.376 0 .19.078.29.496.326zm-20.787-.659H1.38a.05.05 0 0 0-.05.05v.522a.05.05 0 0 0 .05.05h.416v.649a1.267 1.267 0 0 1-.351.032c-.305 0-.731-.112-.731-1.048s.443-1.06.86-1.06a1.69 1.69 0 0 1 .614.094.05.05 0 0 0 .06-.05l.12-.504a.047.047 0 0 0-.02-.039 1.715 1.715 0 0 0-.903-.165C.73 9.748 0 10.05 0 11.508s.837 1.675 1.542 1.675a1.736 1.736 0 0 0 .938-.25.043.043 0 0 0 .016-.038v-1.628a.05.05 0 0 0-.05-.05zm5.545-1.294a.05.05 0 0 0-.05-.05H7.34a.05.05 0 0 0-.05.05v1.161h-.936V9.923a.05.05 0 0 0-.05-.05h-.6a.05.05 0 0 0-.05.05v3.145a.05.05 0 0 0 .05.05h.6a.05.05 0 0 0 .05-.05v-1.345h.937l-.002 1.345a.05.05 0 0 0 .05.05h.603a.05.05 0 0 0 .05-.05zm-4.389.412a.388.388 0 1 0-.387.392.39.39 0 0 0 .387-.392zm-.042 2.068v-1.451a.05.05 0 0 0-.05-.05h-.6a.057.057 0 0 0-.051.056v2.08c0 .06.038.079.087.079h.54c.06 0 .074-.03.074-.08zm6.764-1.497h-.597a.05.05 0 0 0-.05.05v1.542a.673.673 0 0 1-.367.11c-.215 0-.272-.097-.272-.307v-1.344a.05.05 0 0 0-.05-.05h-.604a.05.05 0 0 0-.05.05v1.446c0 .626.348.779.828.779a1.398 1.398 0 0 0 .71-.217 1.274 1.274 0 0 0 .022.128.052.052 0 0 0 .044.027l.385-.002a.05.05 0 0 0 .05-.05v-2.112a.05.05 0 0 0-.05-.05zm1.662-.07a1.121 1.121 0 0 0-.569.15V9.923a.05.05 0 0 0-.05-.05h-.602a.05.05 0 0 0-.05.05v3.145a.05.05 0 0 0 .05.05h.418a.05.05 0 0 0 .044-.027.973.973 0 0 0 .025-.144 1.08 1.08 0 0 0 .713.233c.548 0 .862-.278.862-1.248s-.502-1.095-.841-1.095zm-.235 1.771a.716.716 0 0 1-.347-.1v-.996a.793.793 0 0 1 .308-.1c.215-.019.422.046.422.558 0 .54-.094.647-.383.639zm-6.475-1.706h-.45l-.002-.595c0-.023-.011-.034-.037-.034h-.615c-.024 0-.036.01-.036.033v.615l-.33.08a.05.05 0 0 0-.035.048v.387a.05.05 0 0 0 .05.05h.315v.93c0 .692.484.76.812.76a1.375 1.375 0 0 0 .357-.06.046.046 0 0 0 .028-.044l.001-.426a.05.05 0 0 0-.05-.05c-.026 0-.094.01-.163.01-.221 0-.296-.102-.296-.236v-.884h.451a.05.05 0 0 0 .05-.05v-.484a.05.05 0 0 0-.05-.05z'],
  itch: ['#FA5C5C', 'M3.13 1.338C2.08 1.96.02 4.328 0 4.95v1.03c0 1.303 1.22 2.45 2.325 2.45 1.33 0 2.436-1.102 2.436-2.41 0 1.308 1.07 2.41 2.4 2.41 1.328 0 2.362-1.102 2.362-2.41 0 1.308 1.137 2.41 2.466 2.41h.024c1.33 0 2.466-1.102 2.466-2.41 0 1.308 1.034 2.41 2.363 2.41 1.33 0 2.4-1.102 2.4-2.41 0 1.308 1.106 2.41 2.435 2.41C22.78 8.43 24 7.282 24 5.98V4.95c-.02-.62-2.082-2.99-3.13-3.612-3.253-.114-5.508-.134-8.87-.133-3.362 0-7.945.053-8.87.133zm6.376 6.477a2.74 2.74 0 0 1-.468.602c-.5.49-1.19.795-1.947.795a2.786 2.786 0 0 1-1.95-.795c-.182-.178-.32-.37-.446-.59-.127.222-.303.412-.486.59a2.788 2.788 0 0 1-1.95.795c-.092 0-.187-.025-.264-.052-.107 1.113-.152 2.176-.168 2.95v.005l-.006 1.167c.02 2.334-.23 7.564 1.03 8.85 1.952.454 5.545.662 9.15.663 3.605 0 7.198-.21 9.15-.664 1.26-1.284 1.01-6.514 1.03-8.848l-.006-1.167v-.004c-.016-.775-.06-1.838-.168-2.95-.077.026-.172.052-.263.052a2.788 2.788 0 0 1-1.95-.795c-.184-.178-.36-.368-.486-.59-.127.22-.265.412-.447.59a2.786 2.786 0 0 1-1.95.794c-.76 0-1.446-.303-1.948-.793a2.74 2.74 0 0 1-.468-.602 2.738 2.738 0 0 1-.463.602 2.787 2.787 0 0 1-1.95.794h-.16a2.787 2.787 0 0 1-1.95-.793 2.738 2.738 0 0 1-.464-.602zm-2.004 2.59v.002c.795.002 1.5 0 2.373.953.687-.072 1.406-.108 2.125-.107.72 0 1.438.035 2.125.107.873-.953 1.578-.95 2.372-.953.376 0 1.876 0 2.92 2.934l1.123 4.028c.832 2.995-.266 3.068-1.636 3.07-2.03-.075-3.156-1.55-3.156-3.025-1.124.184-2.436.276-3.748.277-1.312 0-2.624-.093-3.748-.277 0 1.475-1.125 2.95-3.156 3.026-1.37-.004-2.468-.077-1.636-3.072l1.122-4.027c1.045-2.934 2.545-2.934 2.92-2.934zM12 12.714c-.002.002-2.14 1.964-2.523 2.662l1.4-.056v1.22c0 .056.56.033 1.123.007.562.026 1.124.05 1.124-.008v-1.22l1.4.055C14.138 14.677 12 12.713 12 12.713z'],
};
const SERVICE = {
  github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', git: 'Git', vercel: 'Vercel', firebase: 'Firebase',
  supabase: 'Supabase', netlify: 'Netlify', cloudflare: 'Cloudflare', fly: 'Fly.io', render: 'Render', railway: 'Railway',
  expo: 'Expo', ghpages: 'GitHub Pages', itch: 'itch.io',
};
const LINK_ICON = '<svg class="brand" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
const brandIcon = (kind) => {
  const b = BRAND[kind];
  return b ? `<svg class="brand" viewBox="0 0 24 24" role="img" aria-label="${esc(SERVICE[kind] || kind)}" fill="${b[0] || 'currentColor'}"><path d="${b[1]}"/></svg>` : LINK_ICON;
};
const REPO_KINDS = new Set(['github', 'gitlab', 'bitbucket', 'git']);
function servicesHtml(list, attr = '') {
  list = list || [];
  const row = (s) => {
    const label = s.custom ? s.name : SERVICE[s.kind] || s.kind;
    const name = !s.custom && s.name && s.name !== label ? s.name : '';
    let host = '';
    try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch { /* keep empty */ }
    const where = s.custom ? `${esc(host)} · ${t('직접 추가')}` : `${s.detail ? `${esc(s.detail)} · ` : ''}${t('{file}에서 찾음', { file: esc(s.source) })}`;
    return `<div class="svc"><span class="si">${brandIcon(s.kind)}</span><div class="body"><b>${esc(label)}</b>${name ? ` <span class="muted">${esc(name)}</span>` : ''}
        <div class="m">${where}</div></div>
      <div class="pact">${s.site ? `<a class="btn sm" href="${esc(s.site)}" target="_blank" rel="noopener">${t('사이트')} ↗</a>` : ''}<a class="btn sm primary" href="${esc(s.url)}" target="_blank" rel="noopener">${s.custom ? t('열기') : REPO_KINDS.has(s.kind) ? t('저장소') : t('대시보드')} ↗</a>${s.custom ? `<button class="btn sm ghost" data-link-rm="${esc(s.linkId)}" aria-label="${t('링크 삭제')}">✕</button>` : ''}</div></div>`;
  };
  return `<div class="section" id="psvc"${attr ? ` ${attr}` : ''}><div class="section-h"><h2>${t('연결된 서비스')}</h2><span class="count">${list.length}</span>${list.length ? `<button class="more" data-link-add>+ ${t('링크 추가')}</button>` : ''}</div>
    ${list.length ? `<div class="card list">${list.map(row).join('')}</div>` : `<div class="card compact-empty"><span>${t('연결된 서비스가 없어요')}</span><button type="button" class="btn sm ghost" data-link-add>+ ${t('링크 추가')}</button></div>`}</div>`;
}
function bindServices(el, root, reload) {
  if (!el) return;
  $$('[data-link-rm]', el).forEach((b) => (b.onclick = async () => {
    try { await api(`/api/projects/${encodeURIComponent(root)}/links/${b.dataset.linkRm}/remove`, { method: 'POST' }); toast(t('삭제했어요')); reload(); } catch (e) { toast(e.message, true); }
  }));
  $$('[data-link-add]', el).forEach((add) => (add.onclick = () => sheet({
    title: t('링크 추가'),
    body: `<p class="small muted">${t('자동으로 못 찾은 서비스(배포 사이트, 관리 콘솔, 기획 문서…)의 주소를 이 프로젝트에 붙여둬요.')}</p>
      <label class="fld"><span>${t('이름')}</span><input type="text" data-ln placeholder="${t('예) 운영 사이트, AWS 콘솔')}" maxlength="60"></label>
      <label class="fld"><span>${t('주소')}</span><input type="url" data-lu placeholder="https://" inputmode="url" autocomplete="off"></label>`,
    footer: `<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${t('추가')}</button>`,
    onMount: (sh, close) => {
      const u = $('[data-lu]', sh);
      setTimeout(() => $('[data-ln]', sh).focus(), 250);
      $('[data-x]', sh).onclick = () => close();
      const ok = async () => {
        try { await api(`/api/projects/${encodeURIComponent(root)}/links`, { body: { name: $('[data-ln]', sh).value, url: u.value } }); close(); toast(t('추가했어요')); reload(); }
        catch (e) { toast(e.message, true); }
      };
      $('[data-ok]', sh).onclick = ok;
      u.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) ok(); };
    },
  })));
}

// ---------------------------------------------------------------- GIT REPOS (every remote used by a project)
async function viewRepos() {
  const v = shell({ title: t('Git 저장소'), fab: false });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
  const d = await api('/api/repos');
  if (!v.isConnected) return;
  let q = sessionStorage.getItem('rq') || '';
  const kindOf = (host) => (/github/.test(host || '') ? 'github' : /gitlab/.test(host || '') ? 'gitlab' : /bitbucket/.test(host || '') ? 'bitbucket' : 'git');
  const badge = (r) => r.mine ? `<span class="flag run">${t('내 저장소')}</span>` : r.org ? `<span class="flag run">${t('내 조직')} · ${esc(r.owner)}</span>` : d.login ? `<span class="flag">${t('외부 저장소')}</span>` : '';
  const repoCard = (r) => `<div class="card repo">
      <div class="rh"><span class="si">${brandIcon(kindOf(r.host))}</span>
        <div class="body"><b>${esc(r.slug)}</b><div class="m">${esc(r.host || '')}${badge(r) ? ` · ${badge(r)}` : ''}</div></div>
        ${r.web ? `<a class="btn sm primary" href="${esc(r.web)}" target="_blank" rel="noopener">${t('열기')} ↗</a>` : ''}</div>
      <div class="rp">${r.projects.map((p) => `<a class="rpp" href="#/p/${encodeURIComponent(p.id)}">${glyph('folder', 'inl')}<b>${esc(p.name)}</b> <span class="muted">${esc(p.path)}${p.remote !== 'origin' ? ` · ${esc(p.remote)}` : ''}</span>${p.worktree ? ` <span class="flag">${t('워크트리')}</span>` : ''}</a>`).join('')}</div>
    </div>`;
  const draw = () => {
    const repos = d.repos.filter((r) => matchQ(q, r.slug, r.host, ...r.projects.map((p) => `${p.name} ${p.path}`)));
    const local = d.noRemote.filter((p) => matchQ(q, p.name, p.path));
    $('#rlist').innerHTML = `<div class="section"><div class="section-h"><h2>${t('연결된 저장소')}</h2><span class="count">${repos.length}</span></div>
        ${repos.length ? `<div class="port-grid">${repos.map(repoCard).join('')}</div>` : `<div class="card empty"><b>${t('원격 저장소가 연결된 프로젝트가 없어요')}</b></div>`}</div>
      ${local.length ? `<div class="section"><div class="section-h"><h2>${t('원격 저장소 없음')}</h2><span class="count">${local.length}</span></div>
        <p class="small muted">${t('git은 쓰지만 GitHub 같은 원격 저장소에 연결되지 않은 프로젝트예요. 이 PC에만 있어요.')}</p>
        <div class="card list">${local.map((p) => `<a class="srow" href="#/p/${encodeURIComponent(p.id)}"><div class="body"><div class="t">${glyph('folder', 'inl')}${esc(p.name)}</div><div class="m">${esc(p.path)}</div></div></a>`).join('')}</div></div>` : ''}`;
  };
  v.innerHTML = `${searchBox('rq', q, t('저장소·프로젝트 검색'))}<div id="rlist"></div>
    <p class="small muted" style="text-align:center;line-height:1.6">${t('Baton 프로젝트 폴더의 git remote를 모은 목록이에요')}<br>${
      d.via === 'gh' ? t('「내 저장소」는 GitHub CLI(gh)에 로그인한 {login} 계정{orgs} 기준이에요', { login: esc(d.login), orgs: d.orgs?.length ? t('과 소속 조직 {n}곳', { n: d.orgs.length }) : '' })
      : d.via === 'git' ? t('「내 저장소」는 git 설정의 github.user({login}) 기준이에요', { login: esc(d.login) })
      : t('GitHub CLI(gh)에 로그인하면 내 저장소와 외부 저장소를 구분해서 보여줘요')}</p>`;
  $('#rq').oninput = (e) => { q = e.target.value; sessionStorage.setItem('rq', q); draw(); };
  draw();
}

// ---------------------------------------------------------------- PORTS
const ON_THIS_PC = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
/**
 * Open a folder as a VS Code window (#179) — meant for a work area's folder, so you can edit what the AI changed.
 * Only offered on this PC: from a phone or another computer the link would open that device's VS Code.
 * If VS Code (or, on WSL, its WSL extension) looks missing, show a short setup guide instead of a dead click.
 */
async function openInVscode(folder) {
  let d;
  try { d = await api(`/api/vscode?path=${encodeURIComponent(folder)}`); } catch (e) { toast(e.message, true); return; }
  const ready = d.url && d.installed !== false && d.installed !== 'nohandler' && d.wslExt !== false;
  if (ready) { location.href = d.url; return; }
  vscodeGuideSheet(folder, d);
}
function vscodeGuideSheet(folder, d) {
  const wsl = d.os === 'wsl';
  const steps = [];
  if (!d.url) steps.push(t('WSL 배포판 이름을 알 수 없어 링크를 만들지 못했어요. Baton을 WSL 터미널에서 다시 켜 주세요.'));
  else if (d.installed === false) {
    steps.push(wsl ? t('Windows에 VS Code를 설치해 주세요 (WSL 안이 아니라 Windows 쪽이에요).') : t('VS Code를 설치해 주세요.'));
    if (wsl) steps.push(t('VS Code에서 Microsoft의 「WSL」 확장을 설치해 주세요.'));
  } else if (d.installed === 'nohandler') {
    steps.push(t('VS Code는 있지만 vscode:// 링크를 열 프로그램으로 등록돼 있지 않아요. 압축 파일로 설치했다면 .deb·.rpm·Snap 패키지로 다시 설치해 주세요.'));
  } else if (d.wslExt === false) {
    steps.push(t('VS Code에서 Microsoft의 「WSL」 확장을 설치해 주세요. WSL 안의 폴더는 이 확장으로 열려요.'));
  }
  steps.push(t('설치한 뒤 다시 누르면 돼요. 처음 한 번은 브라우저와 VS Code가 열어도 되는지 물어봐요.'));
  if (wsl && d.url) steps.push(t('WSL 폴더를 처음 열 때는 VS Code가 WSL 안에 필요한 구성 요소를 받느라 1분쯤 걸릴 수 있어요.'));
  const title = d.installed === false ? t('VS Code가 설치돼 있지 않은 것 같아요') : t('VS Code로 열기 전에 준비가 필요해요');
  sheet({
    title,
    closable: true,
    body: `<ol class="vsc-steps">${steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol><p class="small muted">${glyph('folder', 'inl')}${esc(folder)}</p>`,
    footer: `<a class="btn ghost" href="https://code.visualstudio.com/download" target="_blank" rel="noopener">${t('VS Code 받기')} ↗</a>${d.url ? `<a class="btn primary" href="${esc(d.url)}" data-vsc-anyway>${t('그래도 열기')}</a>` : ''}`,
    onMount: (el, close) => { $('[data-vsc-anyway]', el)?.addEventListener('click', () => close()); },
  });
}

async function viewPorts() {
  const v = shell({ title: t('서빙 중인 포트'), fab: false, refresh: false, right: `<button class="icon-btn" id="prefresh" aria-label="${t('새로고침')}">${ICON.refresh}</button>` });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
  const d = await api('/api/ports');
  const servers = d.servers || [];
  const claimed = new Set(servers.filter((s) => s.running).map((s) => s.port));
  const mine = d.ports.filter((p) => p.mine && !claimed.has(p.port));
  const sys = d.ports.filter((p) => !p.mine);
  const portCard = (p) => {
    const title = p.page?.title || (p.page?.kind === 'api' ? t('API 서버') : p.page?.kind === 'tcp' ? t('HTTP 아님') : '');
    const web = p.page && p.page.kind !== 'tcp';
    // Browsing Baton on this PC: the server is one click away on localhost.
    const openHere = web && ON_THIS_PC ? `<a class="btn sm${p.phoneUrl ? '' : ' primary'}" href="http://localhost:${p.port}" target="_blank" rel="noopener">${t('열기')} ↗</a>` : '';
    const reach = openHere + (p.phoneUrl
      ? `<a class="btn sm primary" href="${esc(p.phoneUrl)}" target="_blank" rel="noopener">${ON_THIS_PC ? t('원격 열기 ↗') : `${t('열기')} ↗`}</a>`
      : web ? `<button class="btn sm" data-share="${p.port}">${t('원격 접속 열기')}</button>` : '');
    const unshare = p.tailnetServe?.length && ![443, 8443].includes(p.tailnetServe[0].port) && !p.baton ? `<button class="btn sm ghost" data-unshare="${p.tailnetServe[0].port}">${t('공유 끄기')}</button>` : '';
    return `<div class="card port-card ${p.baton ? 'baton' : ''}">
      <div class="ph"><span class="pnum">:${p.port}</span><div class="pt"><b>${esc(title || p.name || t('알 수 없음'))}</b><span>${esc(p.name || '')}${p.startedAt ? ` · ${t('{when}부터 실행 중', { when: ago(p.startedAt) })}` : ''}</span></div></div>
      ${p.project ? `<a class="pline" href="#/p/${encodeURIComponent(p.project)}">${glyph('folder', 'inl')}${esc(projectName(p.project))} ${wsFlag(p.workspace)}<span class="muted">${esc(p.cwd || '')}</span></a>` : p.cwd ? `<div class="pline">${glyph('folder', 'inl')}${esc(p.cwd)}</div>` : ''}
      ${p.agent ? `<a class="pline" href="#/s/${p.agent.tool}/${encodeURIComponent(p.agent.id)}"><span class="tool-badge ${esc(p.agent.tool)}">${esc(toolOf(p.agent.tool).name)}</span> ${t('「{title}」 세션이 띄움', { title: esc(p.agent.title || '') })}</a>` : ''}
      <div class="pline small muted">${p.local ? `${glyph('lock', 'inl')}${t('이 PC에서만 접속 (127.0.0.1)')}` : `${glyph('globe', 'inl')}${t('테일넷에서 접속 가능')}`}${p.tailnetServe?.length ? ` · ${p.tailnetServe.some((x) => x.funnel) ? `${glyph('alert', 'inl')}${t('인터넷 공개(Funnel)')}` : t('테일넷 공유 중')}` : ''}</div>
      ${p.cmd ? `<details class="pcmd"><summary>${t('실행 명령')}</summary><code>${esc(p.cmd)}</code></details>` : ''}
      ${p.baton ? '' : `<div class="pact">${reach}${unshare}<button class="btn sm ghost danger" data-stop="${p.pid}" data-port="${p.port}">${t('중지')}</button></div>`}
    </div>`;
  };
  const sysRow = (p) => `<div class="srow"><div class="body"><div class="t"><b>:${p.port}</b>&nbsp;<span class="muted">${esc(p.page?.title || '')}</span></div><div class="m">${p.local ? t('이 PC 전용') : t('외부 접속 가능')} · ${esc(p.addrs.join(', '))}</div></div></div>`;
  let q = sessionStorage.getItem('pq') || '';
  const hit = (p) => matchQ(q, `:${p.port}`, p.page?.title, p.name, p.cwd, p.project && projectName(p.project), p.project, p.cmd, p.agent?.title, p.agent && TOOL[p.agent.tool]?.name, p.addrs?.join(' '));
  v.innerHTML = `${searchBox('pq', q, t('포트·이름·폴더·명령 검색'))}<div id="plist"></div>
    <p class="small muted" style="text-align:center;line-height:1.6">${t('「원격 접속 열기」는 Tailscale로 내 기기에만 공유해요 (인터넷 공개 아님)')}<br>${t('Vite 같은 개발 서버는 외부 주소를 막을 수 있어요 →')} <code>server.allowedHosts</code> ${t('설정 필요')}</p>`;
  const bind = (el) => {
    $$('[data-share]', el).forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { const r = await api(`/api/ports/${b.dataset.share}/share`, { method: 'POST' }); toast(t('공유했어요')); if (r.url) window.open(r.url, '_blank'); render(); }
      catch (e) { toast(e.message, true); b.disabled = false; }
    }));
    $$('[data-unshare]', el).forEach((b) => (b.onclick = async () => { await api(`/api/ports/${b.dataset.unshare}/unshare`, { method: 'POST' }).catch((e) => toast(e.message, true)); render(); }));
    $$('[data-stop]', el).forEach((b) => (b.onclick = async () => {
      const ok = await pick(t(':{port} 서버를 멈출까요?', { port: b.dataset.port }), [{ value: true, label: t('멈추기'), desc: t('프로세스 {pid}에 종료 신호를 보내요', { pid: b.dataset.stop }), danger: true }, { value: false, label: t('취소') }]);
      if (!ok) return;
      try { await api(`/api/pids/${b.dataset.stop}/stop`, { method: 'POST' }); toast(t('멈췄어요')); setTimeout(render, 800); } catch (e) { toast(e.message, true); }
    }));
  };
  const draw = () => {
    const el = $('#plist');
    if (!el) return;
    const searching = Boolean(q.trim()), m = mine.filter(hit), sy = sys.filter(hit);
    const sv = servers.filter((s) => matchQ(q, `:${s.port}`, s.title, s.cmd, s.label, s.cwd, projectName(s.project), s.project));
    el.innerHTML = searching && !m.length && !sy.length && !sv.length
      ? `<div class="empty"><b>${t('검색 결과가 없어요')}</b></div>`
      : `${sv.length || !searching ? `<div class="section" id="srvsec"><div class="section-h"><h2>${t('개발 서버')}</h2><span class="count">${t('켜짐 {on} · 전체 {n}', { on: sv.filter((s) => s.running).length, n: sv.length })}</span><button type="button" class="more" data-srv-add>+ ${t('서버 띄우기')}</button></div>
      <p class="small muted">${t('실행 중인 개발 서버는 떠 있는 동안만 표시돼요. 고정한 서버만 꺼져도 목록에 남고 Baton 재시작 시 다시 떠요.')}</p>
      ${sv.length ? `<div class="card list">${sv.map((s) => serverRow(s)).join('')}</div>` : `<div class="card empty"><b>${t('실행 중이거나 고정된 서버가 없어요')}</b><span>${t('개발 서버를 띄우면 여기에 바로 나타나고, 필요한 서버만 고정할 수 있어요')}</span></div>`}</div>` : ''}
      ${m.length ? `<div class="section"><details class="sysports"${searching ? ' open' : ''}><summary>${t('기타 프로그램 {n}개', { n: m.length })} <span class="muted small">· ${t('개발 서버가 아닌, 이 PC에서 포트를 연 프로그램')}</span></summary>
        <div class="port-grid" style="margin-top:10px">${m.map(portCard).join('')}</div></details></div>` : ''}
    ${sy.length ? `<div class="section"><details class="sysports"${searching ? ' open' : ''}><summary>${t('시스템 서비스 {n}개', { n: sy.length })}</summary>
      <div class="card list">${sy.map(sysRow).join('')}</div></details></div>` : ''}`;
    bind(el);
    if ($('#srvsec')) {
      bindServers($('#srvsec'), render);
      $('[data-srv-add]', $('#srvsec'))?.addEventListener('click', () => openAddServerSheet({ allServers: servers }, render));
    }
  };
  $('#pq').oninput = (e) => { q = e.target.value; sessionStorage.setItem('pq', q); draw(); };
  $('#prefresh').onclick = () => render();
  draw();
}

// ---------------------------------------------------------------- SKILLS
const isMySkill = (s) => s.scope === 'global' || s.scope === 'project';
const SK_SYS_CAT = {
  synced: () => t('계정 동기화'),
  plugin: () => t('플러그인'),
  builtin: () => t('CLI 내장'),
  unlisted: () => t('기록만 남음'),
};
function skillRow(s, { showTool = true } = {}) {
  const origin = s.scope === 'plugin' && s.scopeLabel ? s.scopeLabel.replace(/^[^·]+·\s*/, '') : '';
  return `<a class="srow skrow" href="#/skill/${s.id}">
    <div class="body"><div class="t"><span class="tt">${s.kind === 'command' ? '/' : ''}${esc(s.name)}</span>${s.uses ? `<span class="flag run">${t('{n}회', { n: s.uses })}</span>` : ''}${s.kind === 'command' ? `<span class="flag">${t('명령어')}</span>` : ''}</div>
    ${s.description ? `<div class="p">${esc(s.description)}</div>` : ''}
    <div class="m psk-m">${showTool && TOOL[s.tool] ? `<span class="tool-badge ${s.tool}">${TOOL[s.tool].name}</span>` : ''}${origin ? `<span class="flag">${esc(origin)}</span>` : ''}<span>${s.lastUsed ? t('마지막 사용 {when}', { when: ago(s.lastUsed) }) : t('최근 30일 사용 기록 없음')}</span></div></div></a>`;
}

async function viewSkills(_, params) {
  const v = shell({ title: t('스킬'), fab: false, right: `<a class="icon-btn" href="#/skills/new" aria-label="${t('새 스킬 만들기')}">${ICON.plus}</a>` });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
  const d = await api('/api/skills');
  if (!v.isConnected) return;
  const f = store.get('skfilter', { tool: '', used: false });
  if (f.tool && !TOOL[f.tool]) f.tool = '';
  let q = sessionStorage.getItem('skq') || '';
  const draw = () => {
    const filtered = d.skills.filter((s) => (!f.tool || s.tool === f.tool) && (!f.used || s.uses)
      && matchQ(q, s.name, s.alias, s.kind === 'command' && `/${s.name}`, s.description, s.scopeLabel, s.pathShort, TOOL[s.tool]?.name));
    const mine = filtered.filter(isMySkill);
    const sys = filtered.filter((s) => !isMySkill(s));
    const allMine = d.skills.filter(isMySkill).length;
    const allSys = d.skills.length - allMine;
    const used30 = d.skills.filter((s) => s.uses).length;
    const byRecent = (a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name);

    // Group user-owned skills by location (project or global), not split per CLI
    const mineGroups = new Map();
    for (const s of mine) {
      const k = s.scope === 'project' && s.project ? `project|${s.project}` : 'global|';
      if (!mineGroups.has(k)) mineGroups.set(k, { scope: s.scope, project: s.project, label: s.scope === 'project' && s.project ? t('프로젝트 · {name}', { name: projectName(s.project) }) : t('전역 스킬'), items: [] });
      mineGroups.get(k).items.push(s);
    }
    const mineKeys = [...mineGroups.keys()].sort((a, b) => {
      const ga = mineGroups.get(a), gb = mineGroups.get(b);
      if (ga.scope !== gb.scope) return ga.scope === 'project' ? -1 : 1;
      const ua = Math.max(0, ...ga.items.map((x) => x.lastUsed || 0)), ub = Math.max(0, ...gb.items.map((x) => x.lastUsed || 0));
      return (ub - ua) || ga.label.localeCompare(gb.label);
    });

    // Group auto/system skills cleanly by category (synced / plugin / builtin / unlisted)
    const sysOrder = ['synced', 'plugin', 'builtin', 'unlisted'];
    const sysGroups = sysOrder.map((sc) => ({
      scope: sc,
      label: SK_SYS_CAT[sc](),
      items: sys.filter((s) => s.scope === sc).sort(byRecent),
    })).filter((g) => g.items.length);
    const sysUsed = sys.filter((s) => s.uses).length;
    const autoOpen = Boolean(q.trim() || f.used || store.get('fold:sk-sys', false));

    const mineHtml = mineKeys.length
      ? mineKeys.map((k) => {
        const g = mineGroups.get(k);
        const items = g.items.sort(byRecent);
        return `<div class="section"><div class="section-h"><h2>${esc(g.label)}</h2><span class="count">${items.length}</span></div>
          <div class="card list">${items.map((s) => skillRow(s, { showTool: !f.tool })).join('')}</div></div>`;
      }).join('')
      : (!q.trim() && !f.used && !f.tool
        ? `<div class="section"><div class="card ext-empty"><div class="ext-empty-i">${glyph('spark')}</div><div class="ext-empty-b"><b>${t('직접 만든 스킬이 아직 없어요')}</b><span>${t('자주 반복하는 작업 규칙을 스킬로 만들어 두면 모든 CLI가 필요할 때 자동으로 따라해요.')}</span><div class="pact"><a class="btn sm primary" href="#/skills/new">${glyph('plus')}${t('새 스킬 만들기')}</a></div></div></div></div>`
        : (!sys.length ? `<div class="empty"><b>${t('조건에 맞는 스킬이 없어요')}</b></div>` : ''));

    const sysHtml = sysGroups.length
      ? `<div class="section"><details class="ext-fold" data-extfold="sk-sys" ${autoOpen ? 'open' : ''}>
          <summary>
            <span class="ef-i">${glyph('layers')}</span>
            <div class="ef-main">
              <div class="ef-top"><b>${t('자동·기본 제공 스킬')}</b><span class="count">${sys.length}</span>${sysUsed ? `<span class="flag run">${t('{n}개 쓰임', { n: sysUsed })}</span>` : ''}</div>
              <div class="ef-tags">${sysGroups.map((g) => `<span class="ef-tag">${esc(g.label)} ${g.items.length}</span>`).join('')}</div>
              <span class="small muted">${t('CLI 내장·계정 동기화·플러그인 스킬이에요. 평소엔 접어두고 필요할 때 펼쳐보세요.')}</span>
            </div>
            <span class="ef-chev" aria-hidden="true">›</span>
          </summary>
          <div class="ef-body">
            ${sysGroups.map((g) => `<div class="ef-sub"><div class="section-h"><h3>${esc(g.label)}</h3><span class="count">${g.items.length}</span></div>
              <div class="card list">${g.items.map((s) => skillRow(s, { showTool: !f.tool })).join('')}</div></div>`).join('')}
          </div>
        </details></div>`
      : '';

    $('#sklist').innerHTML = `<p class="small muted ext-summary">${q.trim() ? `${t('{n}개 찾음', { n: filtered.length })} · ` : ''}${t('내 스킬 {mine}개 · 자동·기본 제공 {sys}개 · 최근 30일 {used}개 사용', { mine: allMine, sys: allSys, used: used30 })}</p>`
      + mineHtml + sysHtml;
    const fd = $('[data-extfold="sk-sys"]', v);
    if (fd) fd.ontoggle = () => { if (!q.trim() && !f.used) store.set('fold:sk-sys', fd.open); };
  };
  v.innerHTML = `<a class="card tool-card sk-new" href="#/skills/new"><div class="ti">${glyph('spark')}</div><div class="tb"><b>${t('새 스킬 만들기')}</b><span>${t('하고 싶은 일을 말로 설명하면 AI가 스킬을 써서 등록해줘요')}</span></div><span class="muted">›</span></a>
    <a class="card tool-card sk-new sk-term" href="#/skills" id="skterm"><div class="ti">${glyph('terminal')}</div><div class="tb"><b>${t('터미널에서 스킬 설치')}</b><span>${t('외부 스킬의 설치 명령(npx skills add …, claude plugin install …)을 그대로 입력해요. 설치한 스킬은 이 목록에 바로 나타나요')}</span></div><span class="muted">›</span></a>
    ${searchBox('skq', q, t('스킬 이름·설명·위치 검색'))}<div class="chips" id="skf"></div><div id="sklist"></div>`;
  $('#skq').oninput = (e) => { q = e.target.value; sessionStorage.setItem('skq', q); draw(); };
  $('#skterm').onclick = (e) => { e.preventDefault(); TERM.open(G.state?.defaultCwd || '~'); };
  const chips = () => {
    const has = new Set(d.skills.map((s) => s.tool));
    $('#skf').innerHTML = [['', t('전체')], ...TOOL_IDS().filter((k) => k === f.tool || has.has(k) || INSTALLED().includes(k)).map((k) => [k, TOOL[k].name])].map(([k, l]) => `<button class="chip ${f.tool === k ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')
      + `<button class="chip ${f.used ? 'on' : ''}" id="skused">${t('쓰인 것만')}</button>`;
    $$('[data-t]', v).forEach((b) => (b.onclick = () => { f.tool = b.dataset.t; store.set('skfilter', f); chips(); draw(); }));
    $('#skused').onclick = () => { f.used = !f.used; store.set('skfilter', f); chips(); draw(); };
  };
  chips(); draw();
}

async function viewSkill([id]) {
  const v = shell({ title: t('스킬'), fab: false, right: `<a class="icon-btn" href="#/skills" aria-label="${t('목록')}">${ICON.back}</a>` });
  const s = await api(`/api/skills/${encodeURIComponent(id)}`);
  // your own skill folders (not plugin / synced / built-in) can be edited and deleted here
  const mine = s.kind === 'skill' && ['global', 'project'].includes(s.scope) && s.readers?.length > 0;
  const copyable = s.kind === 'skill' && s.path && s.scope !== 'unlisted' && INSTALLED().some((k) => !(s.readers || []).includes(k));
  const tryTool = [s.tool, ...(s.readers || [])].find((k) => G.state?.tools?.some((x) => x.id === k && x.installed));
  const sessions = s.sessions.length
    ? `<div class="card list">${s.sessions.map((x) => { const [tool, sid] = x.key.split(/:(.+)/); return `<a class="srow" href="#/s/${tool}/${encodeURIComponent(sid)}"><div class="tool-avatar ${tool}">${TOOL[tool]?.short || '?'}</div><div class="body"><div class="t"><span class="tt">${esc(x.cwd ? projectName(x.cwd) : sid.slice(0, 8))}</span></div><div class="m"><span>${ago(x.ts)}</span><span>· ${x.n}${t('회')}</span></div></div></a>`; }).join('')}</div>`
    : `<div class="card empty"><b>${t('최근 30일 동안 쓰인 적이 없어요')}</b>${t('설명(description)이 요청과 잘 맞아야 에이전트가 골라 써요')}</div>`;
  v.innerHTML = `
    <div class="section"><h1 class="sk-title">${s.kind === 'command' ? '/' : ''}${esc(s.name)}</h1>
      <div class="m" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><span class="tool-badge ${s.tool}">${TOOL[s.tool].name}</span><span class="flag">${esc(s.scopeLabel)}</span>${s.kind === 'command' ? `<span class="flag">${t('슬래시 명령어')}</span>` : ''}</div>
      ${s.description ? `<p class="sk-desc">${esc(s.description)}</p>` : ''}
      ${s.pathShort ? `<div class="card sk-path"><b>${t('위치')}</b><code>${esc(s.pathShort)}</code>${s.files?.length ? `<span class="small muted">${t('같은 폴더:')} ${s.files.map(esc).join(', ')}</span>` : ''}</div>` : ''}
      <p class="small muted">${s.scope === 'project' ? t('이 프로젝트 폴더에서 작업할 때만 에이전트가 볼 수 있어요') : s.scope === 'unlisted' ? t('디스크에서 찾지 못한 스킬이에요 (CLI 내장이거나 지워졌어요)') : t('모든 폴더에서 에이전트가 볼 수 있어요')}${s.readers?.length > 1 ? ` · ${t('읽는 CLI: {list}', { list: esc(skToolsLabel(s.readers)) })}` : ''}</p>
      <div class="pact sk-acts">
        ${tryTool ? `<button class="btn sm primary" id="sktry">${glyph('spark')}${t('새 채팅에서 써보기')}</button>` : ''}
        ${mine ? `<a class="btn sm" href="#/skills/new?edit=${encodeURIComponent(s.id)}">${glyph('edit')}${t('고치기')}</a>` : ''}
        ${copyable ? `<button class="btn sm" id="skcopy">${t('다른 CLI에도 추가')}</button>` : ''}
        ${mine ? `<button class="btn sm ghost danger" id="skrm">${t('삭제')}</button>` : ''}
      </div>
    </div>
    <div class="section"><div class="section-h"><h2>${t('쓰인 세션')}</h2><span class="count">${t('{n}회', { n: s.uses })}</span></div>${sessions}</div>
    ${s.content ? `<div class="section"><div class="section-h"><h2>${s.kind === 'command' ? t('명령어 내용') : 'SKILL.md'}</h2></div><div class="card md-card msg-ai">${md(s.content.replace(/^---[\s\S]*?---\s*/, ''))}</div></div>` : ''}`;
  $('#sktry', v) && ($('#sktry', v).onclick = () => skTry(tryTool, `${skillText(tryTool, tryTool === 'claude' && s.alias ? s.alias : s.name)} `, s.project ? shortPath(s.project) : ''));
  $('#skcopy', v) && ($('#skcopy', v).onclick = async () => {
    const targets = INSTALLED().filter((k) => !(s.readers || []).includes(k));
    const tools = await sheet({
      title: t('{name}을(를) 다른 CLI에도 추가', { name: s.name }),
      body: `<div class="pwform"><p class="small muted">${s.scope === 'project' ? t('같은 프로젝트 안에서 고른 CLI가 읽는 폴더로 스킬 폴더를 그대로 복사해요.') : t('고른 CLI의 전역 스킬 폴더로 스킬 폴더를 그대로 복사해요.')}</p><div class="chips wrap">${targets.map((k) => `<label class="chip check"><input type="checkbox" data-tool="${k}" checked>${TOOL[k].name}</label>`).join('')}</div></div>`,
      footer: `<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${t('추가')}</button>`,
      onMount: (el, close) => {
        $('[data-x]', el).onclick = () => close(undefined);
        $('[data-ok]', el).onclick = () => close($$('[data-tool]', el).filter((c) => c.checked).map((c) => c.dataset.tool));
      },
    });
    if (!tools?.length) return;
    try {
      const r = await api('/api/skills/copy', { body: { id: s.id, tools } });
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) toast(bad.map((x) => `${x.dir}: ${x.error}`).join(' · '), true);
      else toast(t('{name} 추가했어요 · {list}', { name: r.name, list: r.results.map((x) => x.dir).join(', ') }));
      render();
    } catch (e) { toast(e.message, true); }
  });
  $('#skrm', v) && ($('#skrm', v).onclick = async () => {
    if (!confirm(t('{name} 스킬을 지울까요? 폴더는 30일 동안 Baton 백업에 남겨둬요.', { name: s.name }))) return;
    try { const r = await api('/api/skills/delete', { body: { id: s.id } }); toast(t('지웠어요 · 백업: {p}', { p: r.backup })); location.hash = '#/skills'; }
    catch (e) { toast(e.message, true); }
  });
}

// ---------------------------------------------------------------- NEW / EDIT SKILL
// Describe it in plain words -> an AI CLI writes SKILL.md (+ helper files) -> review, edit or ask for changes -> save
// into every folder the chosen CLIs read. The whole flow lives in sessionStorage, so leaving the screen loses nothing.
const SKILL_EXAMPLES = () => [
  [t('커밋 메시지'), t('커밋하기 전에 변경 내용을 보고 Conventional Commits 형식으로 커밋 메시지를 써줘. 커밋은 내가 확인한 다음에 해.')],
  [t('PR 준비'), t('PR을 올리기 전에 테스트·린트를 돌리고 남은 TODO와 디버그 코드를 확인한 다음, 변경 내용을 정리한 PR 설명을 써줘.')],
  [t('버그 고치기 순서'), t('버그를 고칠 때 먼저 버그를 재현하는 테스트를 쓰고, 원인을 찾아 고친 다음 그 테스트와 기존 테스트가 통과하는지 확인해줘.')],
  [t('코드 리뷰'), t('내가 리뷰해 달라고 하면 바뀐 코드에서 버그·보안 문제·빠진 테스트를 심각한 것부터 찾아서 파일:줄 번호와 함께 알려줘. 코드는 고치지 마.')],
  [t('릴리스 노트'), t('마지막 태그 이후 커밋을 모아서 사용자가 읽기 쉬운 릴리스 노트(새 기능 / 고친 점 / 주의할 점)를 써줘.')],
];
const SK_KEY = 'sknew';
const skTry = (tool, text, cwd) => { sessionStorage.setItem('draft:new', text); location.hash = `#/new?${new URLSearchParams({ tool, ...(cwd ? { cwd } : {}) })}`; };
const skToolsLabel = (tools) => tools.map((x) => TOOL[x]?.name || x).join(', ');

async function viewSkillNew(_, params) {
  const editId = params.get('edit') || '';
  // opened from a project page (?project=<root>): the skill goes into that project, and back leads there
  const fromProject = params.get('project') || '';
  const backHref = editId ? `#/skill/${editId}` : fromProject ? `#/p/${encodeURIComponent(fromProject)}` : '#/skills';
  const v = shell({ title: editId ? t('스킬 고치기') : t('새 스킬 만들기'), fab: false, refresh: false, right: `<a class="icon-btn" href="${backHref}" aria-label="${t('뒤로')}">${ICON.back}</a>` });
  const title = $('.topbar h1', app);
  const installed = INSTALLED().filter((x) => TOOL[x]);
  let S = null;
  try { S = JSON.parse(sessionStorage.getItem(SK_KEY) || 'null'); } catch { S = null; }
  // a different skill (or new vs. edit) starts over; so does coming back after a save (the result screen is shown once)
  if (S && ((S.editId || '') !== editId || S.stage === 'done')) S = null;
  const fresh = () => ({
    stage: 'ask', request: '', scope: fromProject ? 'project' : store.get('skscope', 'global'), project: fromProject ? shortPath(fromProject) : store.get('skproject', ''),
    tools: store.get('sktools', installed).filter((x) => installed.includes(x)), writer: store.get('skwriter', ''), job: null, draft: null, feedback: '', editId: '', error: '',
  });
  // a draft meant for somewhere else is still open: nothing written yet -> just retarget it; otherwise ask (banner)
  let otherDraft = false;
  if (S && fromProject && !editId && !(S.scope === 'project' && S.project === shortPath(fromProject))) {
    if (S.stage === 'ask' && !S.draft) { S.scope = 'project'; S.project = shortPath(fromProject); }
    else otherDraft = true;
  }
  if (!S) S = fresh();
  if (!S.tools.length) S.tools = installed.slice();
  const keep = () => sessionStorage.setItem(SK_KEY, JSON.stringify(S));
  let projects = null;
  const loadProjects = async () => { if (!projects) { try { projects = (await api('/api/projects')).items.filter((p) => p.id && !p.missing && shortPath(p.id) !== '~'); } catch { projects = []; } } return projects; };
  if (S.scope === 'project' && !S.project) { const ps = await loadProjects(); S.project = ps[0] ? shortPath(ps[0].id) : ''; }

  if (editId && !S.editId) {
    v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
    const src = await api(`/api/skills/${encodeURIComponent(editId)}/source`);
    S = { ...fresh(), stage: 'review', editId, scope: src.scope, project: src.project ? shortPath(src.project) : '', tools: src.readers.length ? src.readers : [src.tool],
      draft: { name: src.name, description: src.description, body: src.body, files: src.files, extraFront: src.extraFront }, edit: { dir: src.dir, readers: src.readers, skipped: src.skipped, orig: src.files.map((f) => f.path) } };
    keep();
  }

  let timer = null;
  let active = true;
  G.cleanup = () => { active = false; clearInterval(timer); };

  // ---- where it goes (asks the server, which owns the folder rules)
  let whereSerial = 0;
  const drawWhere = async (box) => {
    if (!box) return;
    const id = ++whereSerial;
    if (S.editId) { box.innerHTML = `<b>${t('위치')}</b><code>${esc(S.edit.dir)}</code>${S.edit.readers.length ? `<span class="small muted">${t('읽는 CLI: {list}', { list: esc(skToolsLabel(S.edit.readers)) })}</span>` : ''}`; return; }
    if (!S.tools.length) { box.innerHTML = `<span class="warn-text small">${t('스킬을 쓸 CLI를 하나 이상 골라주세요')}</span>`; return; }
    if (S.scope === 'project' && !S.project) { box.innerHTML = `<span class="warn-text small">${t('프로젝트 폴더를 골라주세요')}</span>`; return; }
    try {
      const r = await api(`/api/skills/targets?${new URLSearchParams({ tools: S.tools.join(','), scope: S.scope, project: S.project })}`);
      if (id !== whereSerial) return;
      const nm = S.draft?.name || t('<이름>');
      box.innerHTML = `<b>${t('저장 위치')}</b>${r.targets.map((x) => `<code>${esc(x.dir)}/${esc(nm)}/</code><span class="small muted">${t('읽는 CLI: {list}', { list: esc(skToolsLabel(x.tools)) })}</span>`).join('')}`;
    } catch (e) { if (id === whereSerial) box.innerHTML = `<span class="warn-text small">${esc(e.message)}</span>`; }
  };

  const pickProject = async () => {
    const ps = await loadProjects();
    const opts = [...ps.slice(0, 30).map((p) => ({ value: shortPath(p.id), label: p.name || projectName(p.id), desc: shortPath(p.id), icon: glyph('folder') })), { value: '__other', label: t('다른 폴더 고르기…'), icon: glyph('search') }];
    let val = await pick(t('어느 프로젝트에서 쓸까요?'), opts, S.project);
    if (val === '__other') val = await folderPicker(S.project || G.state?.defaultCwd || '~', { allowNew: false });
    if (!val) return;
    S.project = shortPath(val); store.set('skproject', S.project); keep(); draw();
  };

  // ---- the AI draft job
  let startingJob = false;
  const startJob = async (body, button = $('#skgo', v) || $('#skrefine', v)) => {
    if (startingJob) return;
    startingJob = true;
    S.error = '';
    if (button) button.disabled = true;
    try {
      const j = await api('/api/skills/drafts', { body });
      if (!active) return;
      S.job = { id: j.id, tool: j.tool, startedAt: j.startedAt, back: S.stage }; S.stage = 'writing'; keep(); draw();
    } catch (e) { if (active) toast(e.message, true); }
    finally { startingJob = false; if (button) button.disabled = false; }
  };
  const poll = async () => {
    const job = S.job;
    if (!job) return;
    let j;
    try { j = await api(`/api/skills/drafts/${job.id}`); }
    catch (e) {
      if (active && S.job === job && e.status === 404) { S.error = t('초안 작업이 사라졌어요 (Baton이 다시 시작됐어요). 다시 시도해주세요'); S.stage = job.back || 'ask'; S.job = null; keep(); draw(); }
      return;
    }
    if (!active || S.job !== job || j.status === 'running') return;
    clearInterval(timer);
    if (j.lookup) {
      S.lookup = j.lookup;
      S.stage = 'source';
      S.sourceFile = '';
      if (j.lookup.source?.scope) S.scope = j.lookup.source.scope;
      if (j.lookup.source?.tools) S.tools = j.lookup.source.tools;
    } else if (j.status === 'done') {
      const prevName = S.draft?.name;
      S.draft = { ...j.draft, name: S.editId ? prevName : j.draft.name };
      S.feedback = ''; S.stage = 'review';
    } else { S.error = j.error || t('스킬 초안을 만들지 못했어요'); S.stage = S.job.back || 'ask'; }
    S.job = null; keep(); draw();
  };
  const ctxBody = () => ({ request: S.request, tools: S.tools, scope: S.scope, project: S.project, writer: S.writer });

  const toolChecks = () => `<div class="chips wrap">${installed.map((k) => `<label class="chip check"><input type="checkbox" data-sktool="${k}" ${S.tools.includes(k) ? 'checked' : ''}>${TOOL[k].name}</label>`).join('')}</div>`;
  const bindToolChecks = (root, onChange) => $$('[data-sktool]', root).forEach((c) => (c.onchange = () => {
    S.tools = $$('[data-sktool]', root).filter((x) => x.checked).map((x) => x.dataset.sktool); store.set('sktools', S.tools); keep(); onChange();
  }));
  const errBanner = () => (otherDraft ? `<div class="section"><div class="banner warn"><span>${t('다른 곳({where})에 넣으려던 초안이 있어서 이어서 보여드려요', { where: esc(S.scope === 'project' ? S.project : t('전역')) })}</span><button class="btn sm" id="skfresh">${t('{name}용으로 새로 만들기', { name: esc(projectName(fromProject)) })}</button></div></div>` : '')
    + (S.error ? `<div class="section"><div class="banner warn"><span>${esc(S.error)}</span></div></div>` : '');
  const bindFresh = () => $('#skfresh', v) && ($('#skfresh', v).onclick = () => { otherDraft = false; S = fresh(); keep(); draw(); });

  function drawAsk() {
    v.innerHTML = `${errBanner()}
      <div class="section sknew">
        <p class="sk-desc" style="margin-top:4px">${t('새 스킬에 담을 작업을 설명하거나, 설치할 기존 스킬의 이름이나 GitHub·skills.sh 주소를 입력하세요.')}</p>
        <textarea id="skreq" class="sk-text" rows="5" placeholder="${esc(t('예: 커밋하기 전에 변경 내용을 보고 Conventional Commits 형식으로 커밋 메시지를 써줘. 커밋은 내가 확인한 다음에 해.'))}">${esc(S.request)}</textarea>
        <div class="chips wrap sk-ex">${SKILL_EXAMPLES().map(([l], i) => `<button class="chip" data-ex="${i}">${esc(l)}</button>`).join('')}</div>
        <p class="small muted">${t('잘 만드는 요령: 언제 쓰는지, 어떤 순서로 하는지, 하지 말아야 할 것을 적으면 더 정확해져요.')}</p>
      </div>
      <div class="section">
        <div class="section-h"><h2>${t('어디에서 쓸까요?')}</h2></div>
        <div class="choice-grid">
          <button class="choice ${S.scope === 'global' ? 'on' : ''}" data-scope="global"><span class="ci">${glyph('globe')}</span><b>${t('모든 폴더 (전역)')}</b><span>${t('어느 프로젝트에서 작업하든 에이전트가 쓸 수 있어요')}</span></button>
          <button class="choice ${S.scope === 'project' ? 'on' : ''}" data-scope="project"><span class="ci">${glyph('folder')}</span><b>${t('이 프로젝트에서만')}</b><span>${t('프로젝트 폴더 안에 저장돼요. git에 올리면 팀원도 같이 써요')}</span></button>
        </div>
        ${S.scope === 'project' ? `<div class="card list"><button class="opt-row" id="skproj"><span class="oi">${glyph('folder')}</span><div class="l"><b>${esc(S.project ? projectName(S.project) : t('프로젝트 고르기'))}</b><span>${esc(S.project || t('스킬을 넣을 프로젝트 폴더'))}</span></div><span>›</span></button></div>` : ''}
      </div>
      <div class="section">
        <div class="section-h"><h2>${t('어느 CLI에서 쓸까요?')}</h2></div>
        ${toolChecks()}
        <div class="card sk-path" id="skwhere" style="margin-top:10px"></div>
        <p class="small muted">${t('여러 CLI가 같이 읽는 폴더가 있으면 한 곳에만 저장해서 중복되지 않게 해요.')}</p>
      </div>
      <div class="section">
        <label class="sk-row"><span>${t('초안을 쓸 AI')}</span><select id="skwriter"><option value="">${t('자동 (요약에 쓰는 CLI)')}</option>${installed.map((k) => `<option value="${k}" ${S.writer === k ? 'selected' : ''}>${TOOL[k].name}</option>`).join('')}</select></label>
      </div>
      <div class="section pact sk-actions">
        <button class="btn primary" id="skgo">${glyph('spark')}${t('계속')}</button>
        ${S.lookup ? `<button class="btn" id="sklookup">${t('검색 결과로 돌아가기')}</button>` : ''}
        ${S.draft ? `<button class="btn" id="skdraft">${t('초안으로 돌아가기')}</button>` : `<button class="btn ghost" id="skmanual">${t('직접 쓰기')}</button>`}
      </div>`;
    const req = $('#skreq', v);
    req.oninput = () => { S.request = req.value; keep(); };
    $$('[data-ex]', v).forEach((b) => (b.onclick = () => { req.value = SKILL_EXAMPLES()[+b.dataset.ex][1]; S.request = req.value; keep(); req.focus(); }));
    $$('[data-scope]', v).forEach((b) => (b.onclick = async () => {
      S.scope = b.dataset.scope; store.set('skscope', S.scope);
      if (S.scope === 'project' && !S.project) { const ps = await loadProjects(); S.project = ps[0] ? shortPath(ps[0].id) : ''; }
      keep(); draw();
    }));
    $('#skproj', v) && ($('#skproj', v).onclick = pickProject);
    bindToolChecks(v, () => drawWhere($('#skwhere', v)));
    $('#skwriter', v).onchange = (e) => { S.writer = e.target.value; store.set('skwriter', S.writer); keep(); };
    $('#skgo', v).onclick = () => {
      if (!S.request.trim()) { toast(t('어떤 스킬이 필요한지 적어주세요'), true); req.focus(); return; }
      startJob(ctxBody());
    };
    $('#skdraft', v) && ($('#skdraft', v).onclick = () => { S.stage = 'review'; keep(); draw(); });
    $('#sklookup', v) && ($('#sklookup', v).onclick = () => { S.stage = 'source'; keep(); draw(); });
    $('#skmanual', v) && ($('#skmanual', v).onclick = () => {
      S.draft = { name: '', description: '', body: `# ${t('스킬 이름')}\n\n## ${t('언제 쓰나요')}\n- \n\n## ${t('진행 순서')}\n1. \n2. \n\n## ${t('결과 확인')}\n- \n\n## ${t('하지 말 것')}\n- `, files: [], extraFront: '' };
      S.stage = 'review'; keep(); draw();
    });
    drawWhere($('#skwhere', v));
    bindFresh();
    if (!S.request) setTimeout(() => req.focus(), 50);
  }

  function drawWriting() {
    const tool = TOOL[S.job.tool]?.name || S.job.tool;
    v.innerHTML = `<div class="section"><div class="card sk-writing jobbox">
        <div class="jhead"><div class="spinner"></div><div class="jt"><b>${tool ? t('{tool}가 요청을 처리하는 중…', { tool: esc(tool) }) : t('GitHub에서 스킬을 확인하는 중…')}</b></div><span class="jtime" id="sktime">0:00</span></div>
        ${S.request ? `<p class="small muted sk-quote">${esc(clip1(S.request, 300))}</p>` : ''}
        <div class="pact"><button class="btn sm ghost" id="skcancel">${t('취소')}</button></div>
      </div></div>`;
    const tick = () => { const s = Math.floor((Date.now() - S.job.startedAt) / 1000); const el = $('#sktime'); if (el) el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    tick();
    clearInterval(timer);
    let n = 0;
    timer = setInterval(() => { tick(); if (++n % 2 === 0) poll(); }, 1000);
    $('#skcancel', v).onclick = async () => {
      clearInterval(timer);
      const job = S.job;
      S.stage = job.back || 'ask'; S.job = null; keep(); draw();
      await api(`/api/skills/drafts/${job.id}/cancel`, { body: {} }).catch(() => {});
    };
  }

  function drawSource() {
    const { source, candidates, intent } = S.lookup;
    const install = intent === 'install';
    const repoUrl = source && `https://github.com/${source.repo}/tree/${source.commit}`;
    const sourceLink = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`;
    const optionLabel = (file) => file === 'SKILL.md' ? file : file.slice(0, -'/SKILL.md'.length);
    v.innerHTML = `<div class="section sk-form">
      ${source ? `<div class="card sk-notes">
        <b>${sourceLink(repoUrl, source.repo)}</b>
        ${source.partial ? `<p class="small muted">${t('저장소 파일의 일부를 확인했어요. 원하는 스킬이 없으면 폴더 주소를 입력해보세요.')}</p>` : ''}
        ${source.paths.length ? '' : `<p>${source.design ? t('이 저장소는 디자인 참고용 DESIGN.md 모음이에요. 선택한 DESIGN.md를 프로젝트에 복사해 쓸 수 있어요.') : t('이 위치에서 설치할 수 있는 SKILL.md를 찾지 못했어요.')}</p>`}
        ${source.missingSkill && source.paths.length ? `<p class="small muted">${t('이름이 일치하는 폴더를 찾지 못했어요. 확인할 스킬을 골라주세요.')}</p>` : ''}
      </div>` : ''}
      ${candidates?.length ? `<div class="card list">${candidates.map((c, i) => `<button class="opt-row" data-sksource="${i}"><div class="l"><b>${esc(c.name)}</b><span>${esc(c.repo)}</span></div><span>›</span></button>`).join('')}</div>` : ''}
      ${!source && !candidates?.length ? `<p>${t('스킬 출처를 찾지 못했어요. GitHub나 skills.sh 주소를 붙여넣어 주세요')}</p>` : ''}
      ${source?.paths.length && install ? `<label class="field"><span>${t('설치할 스킬')}</span><select id="skfile">
        <option value="">${t('스킬 고르기')}</option>
        ${source.paths.map((file) => `<option value="${esc(file)}" ${file === S.sourceFile ? 'selected' : ''}>${esc(optionLabel(file))}</option>`).join('')}
      </select></label><div id="skpreview"></div>` : ''}
      ${source?.paths.length && !install ? `<ul>${source.paths.map((file) => `<li>${sourceLink(`https://github.com/${source.repo}/blob/${source.commit}/${file.split('/').map(encodeURIComponent).join('/')}`, optionLabel(file))}</li>`).join('')}</ul>` : ''}
      <div class="pact sk-actions"><button class="btn" id="sksourceback">${install && source?.paths.length ? t('설치 범위·CLI 변경') : t('요청 수정')}</button><a class="btn ghost" href="#/skills">${t('스킬 목록')}</a></div>
    </div>`;
    $('#sksourceback', v).onclick = () => { S.stage = 'ask'; keep(); draw(); };
    $$('[data-sksource]', v).forEach((button) => (button.onclick = () => {
      const candidate = candidates[+button.dataset.sksource];
      if (install) startJob({ ...ctxBody(), request: candidate.url }, button);
      else window.open(candidate.url, '_blank', 'noopener,noreferrer');
    }));
    const select = $('#skfile', v);
    if (!select) return;
    let previewId = 0;
    const preview = async () => {
      const id = ++previewId;
      const box = $('#skpreview', v);
      const file = select.value;
      S.sourceFile = file; keep();
      box.innerHTML = file ? '<span class="spinner sm"></span>' : '';
      if (!file) return;
      try {
        const p = await api('/api/skills/install-preview', { body: { repo: source.repo, commit: source.commit, file, tools: S.tools, scope: S.scope, project: S.project } });
        if (!box.isConnected || id !== previewId) return;
        box.innerHTML = `<div class="card sk-notes">
          <b>${sourceLink(p.url, p.name)}</b><p>${esc(p.description)}</p>
          <p class="small muted">${esc(S.scope === 'project' ? S.project : t('전역'))} · ${esc(skToolsLabel(S.tools))}</p>
          <code style="overflow-wrap:anywhere">${esc(p.command)}</code>
          <p class="small muted">${t('터미널에서 명령을 확인하고 Enter를 누르면 설치가 시작돼요.')}</p>
          <button class="btn primary" id="skinstall">${glyph('terminal')}${t('터미널에서 스킬 설치')}</button>
        </div>`;
        const button = $('#skinstall', box);
        button.onclick = async () => { button.disabled = true; try { await TERM.open(p.cwd, p.command); } finally { button.disabled = false; } };
      } catch (e) {
        if (box.isConnected && id === previewId) box.innerHTML = `<p class="warn-text small">${esc(e.message)}</p>`;
      }
    };
    select.onchange = preview;
    if (!select.value && source.paths.length === 1 && !source.missingSkill) select.value = source.paths[0];
    if (select.value) preview();
  }

  function drawReview() {
    const d = S.draft;
    const fileBox = (f, i) => `<details class="card sk-file" ${f.open ? 'open' : ''} data-fi="${i}"><summary><code>${esc(f.path)}</code><button class="btn sm ghost" data-rmf="${i}">${t('빼기')}</button></summary><textarea class="sk-text mono" data-file="${i}" rows="10" spellcheck="false">${esc(f.content)}</textarea></details>`;
    const call = S.tools.includes('claude') ? `/${d.name || t('<이름>')}` : S.tools.includes('codex') ? `$${d.name || t('<이름>')}` : '';
    v.innerHTML = `${errBanner()}
      ${d.summary || d.similar || d.assumptions?.length ? `<div class="section">
        ${d.summary ? `<div class="banner link"><span>${glyph('spark', 'inl')}${esc(d.summary)}</span></div>` : ''}
        ${d.similar ? `<div class="banner warn" style="margin-top:8px"><span>${t('비슷한 스킬이 이미 있어요: {name}. 겹치면 에이전트가 헷갈릴 수 있어요', { name: esc(d.similar) })}</span></div>` : ''}
        ${d.assumptions?.length ? `<div class="card sk-notes"><b>${t('AI가 정한 것 — 다르면 아래에서 고쳐 달라고 하세요')}</b><ul>${d.assumptions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      </div>` : ''}
      <div class="section sk-form">
        <label class="field"><span>${t('이름')}</span><input id="skname" value="${esc(d.name)}" placeholder="commit-message" autocomplete="off" spellcheck="false" autocapitalize="off" ${S.editId ? 'readonly' : ''}>
          <small class="muted">${S.editId ? t('이름(폴더)은 바꿀 수 없어요') : t('영어 소문자·숫자·하이픈(-)')}${call ? ` · ${t('{call} 으로 직접 부를 수 있어요', { call: `<code>${esc(call)}</code>` })}` : ''}</small></label>
        <label class="field"><span>${t('설명')} <em class="muted" id="skdlen"></em></span><textarea id="skdesc" class="sk-text" rows="5">${esc(d.description)}</textarea>
          <small class="muted">${t('에이전트는 이 설명만 보고 스킬을 쓸지 정해요. 무엇을 하는지와 언제 쓰는지(사용자가 할 법한 말)를 적어주세요.')}</small></label>
        <div class="field"><span>${t('본문 (SKILL.md)')}</span>
          <div class="seg sk-tabs"><button data-tab="edit" class="on">${t('편집')}</button><button data-tab="preview">${t('미리보기')}</button></div>
          <textarea id="skbody" class="sk-text mono" rows="18" spellcheck="false">${esc(d.body)}</textarea>
          <div id="skprev" class="card md-card msg-ai" hidden></div></div>
        <div class="field"><span>${t('함께 넣을 파일')} <em class="muted">${t('스크립트·참고 문서 (선택)')}</em></span>
          ${(d.files || []).map(fileBox).join('')}
          <button class="btn sm ghost" id="skaddf" style="align-self:flex-start">${ICON.plus}${t('파일 추가')}</button>
          ${S.edit?.skipped?.length ? `<small class="muted">${t('그대로 두는 파일: {list}', { list: esc(S.edit.skipped.join(', ')) })}</small>` : ''}</div>
      </div>
      <div class="section">
        <div class="section-h"><h2>${t('AI에게 고쳐 달라고 하기')}</h2></div>
        <textarea id="skfb" class="sk-text" rows="3" placeholder="${esc(t('예: 커밋 전에 테스트도 돌리게 해줘 / 설명을 더 짧게 / 영어로 바꿔줘'))}">${esc(S.feedback || '')}</textarea>
        <div class="pact" style="margin-top:8px"><button class="btn" id="skrefine">${glyph('spark')}${S.editId ? t('AI로 고치기') : t('이대로 다시 쓰기')}</button></div>
      </div>
      <div class="section">
        <div class="section-h"><h2>${t('어디에 저장할까요?')}</h2>${S.editId ? '' : `<button class="more linkish" id="skchange">${t('바꾸기')}</button>`}</div>
        <div class="card sk-path" id="skwhere"></div>
        <div class="pact sk-actions"><button class="btn primary" id="sksave">${S.editId ? t('저장') : t('스킬 등록')}</button><button class="btn ghost" id="skreset">${S.editId ? t('취소') : t('처음부터')}</button></div>
      </div>`;
    const name = $('#skname', v), desc = $('#skdesc', v), body = $('#skbody', v), prev = $('#skprev', v);
    const dlen = () => { const n = desc.value.replace(/\s+/g, ' ').trim().length; $('#skdlen', v).textContent = `${n}/1024`; $('#skdlen', v).classList.toggle('warn-text', n > 1024 || n === 0); };
    dlen();
    name.oninput = () => { d.name = name.value.trim(); keep(); drawWhere($('#skwhere', v)); };
    name.onblur = () => { const c = name.value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, ''); if (c !== name.value) { name.value = c; d.name = c; keep(); drawWhere($('#skwhere', v)); } };
    desc.oninput = () => { d.description = desc.value; keep(); dlen(); };
    body.oninput = () => { d.body = body.value; keep(); };
    $('#skfb', v).oninput = (e) => { S.feedback = e.target.value; keep(); };
    $$('.sk-tabs button', v).forEach((b) => (b.onclick = () => {
      $$('.sk-tabs button', v).forEach((x) => x.classList.toggle('on', x === b));
      const pv = b.dataset.tab === 'preview';
      body.hidden = pv; prev.hidden = !pv;
      if (pv) prev.innerHTML = md(body.value);
    }));
    $$('[data-file]', v).forEach((ta) => (ta.oninput = () => { d.files[+ta.dataset.file].content = ta.value; keep(); }));
    $$('details.sk-file', v).forEach((el) => (el.ontoggle = () => { d.files[+el.dataset.fi].open = el.open; keep(); }));
    $$('[data-rmf]', v).forEach((b) => (b.onclick = (e) => { e.preventDefault(); d.files.splice(+b.dataset.rmf, 1); keep(); drawReview(); }));
    $('#skaddf', v).onclick = async () => {
      const p = await promptSheet(t('파일 경로 (스킬 폴더 기준)'), 'scripts/', { placeholder: 'scripts/check.sh · references/guide.md', okLabel: t('추가') });
      if (!p?.trim()) return;
      const rel = p.trim().replace(/^\.?\/+/, '');
      if (rel.split('/').some((x) => !x || x === '..') || /^skill\.md$/i.test(rel)) { toast(t('파일 경로가 올바르지 않아요: {p}', { p: rel }), true); return; }
      if (d.files.some((f) => f.path === rel)) { toast(t('같은 파일이 두 번 있어요: {p}', { p: rel }), true); return; }
      d.files.push({ path: rel, content: rel.endsWith('.sh') ? '#!/usr/bin/env bash\nset -euo pipefail\n\n' : '', open: true }); keep(); drawReview();
    };
    $('#skrefine', v).onclick = () => {
      if (!S.feedback?.trim() && !S.editId) { toast(t('무엇을 바꿀지 적어주세요'), true); $('#skfb', v).focus(); return; }
      const previous = { name: d.name, description: d.description, body: d.body, files: (d.files || []).map(({ path, content }) => ({ path, content })), extraFront: d.extraFront || '' };
      startJob({ ...ctxBody(), previous, feedback: S.feedback, fixedName: S.editId ? d.name : '' });
    };
    $('#skchange', v) && ($('#skchange', v).onclick = () => { S.stage = 'ask'; keep(); draw(); });
    $('#skreset', v).onclick = () => {
      if (S.editId) { sessionStorage.removeItem(SK_KEY); location.hash = `#/skill/${S.editId}`; return; }
      if (!confirm(t('지금 초안을 버리고 처음부터 할까요?'))) return;
      const req = S.request; S = fresh(); S.request = req; keep(); draw();
    };
    $('#sksave', v).onclick = () => save();
    drawWhere($('#skwhere', v));
    bindFresh();
  }

  async function save(overwrite = false) {
    const d = S.draft;
    const b = $('#sksave', v);
    if (b) { b.disabled = true; b.innerHTML = `<span class="spinner sm"></span>${t('저장하는 중…')}`; }
    const files = (d.files || []).map(({ path, content }) => ({ path, content }));
    const req = S.editId
      ? { editId: S.editId, description: d.description, body: d.body, files, extraFront: d.extraFront || '', remove: (S.edit.orig || []).filter((p) => !files.some((f) => f.path === p)) }
      : { name: d.name, description: d.description, body: d.body, files, extraFront: d.extraFront || '', tools: S.tools, scope: S.scope, project: S.project, overwrite };
    try {
      const r = await api('/api/skills/save', { body: req });
      S.saved = r; S.stage = 'done'; keep(); draw();
      toast(t('{name} 스킬을 저장했어요', { name: r.name }));
    } catch (e) {
      if (b) { b.disabled = false; b.textContent = S.editId ? t('저장') : t('스킬 등록'); }
      if (e.data?.code === 'EXISTS' && confirm(`${e.message}\n\n${t('덮어쓸까요? 지금 있는 스킬은 백업해둬요.')}`)) return save(true);
      if (e.data?.code !== 'EXISTS') toast(e.message, true);
    }
  }

  function drawDone() {
    const r = S.saved, d = S.draft;
    const tool = S.tools.find((x) => installed.includes(x)) || installed[0];
    const cwd = S.scope === 'project' ? S.project : '';
    const tries = d.tryPrompts || [];
    v.innerHTML = `<div class="section"><div class="card sk-done">
        <b class="sk-done-h">${glyph('checkCircle', 'inl st-ok')}${t('{name} 스킬을 저장했어요', { name: esc(r.name) })}</b>
        ${r.written.map((x) => `<div class="kv"><code>${esc(x.dir)}/</code><span class="small muted">${x.tools?.length ? t('읽는 CLI: {list}', { list: esc(skToolsLabel(x.tools)) }) : ''}</span></div>`).join('')}
        ${r.backup || r.backups?.length ? `<span class="small muted">${t('이전 버전 백업: {list}', { list: esc([r.backup, ...(r.backups || [])].filter(Boolean).join(', ')) })}</span>` : ''}
        <p class="small muted">${t('새로 시작하는 세션부터 에이전트가 이 스킬을 봐요.')}</p>
      </div></div>
      ${tool ? `<div class="section"><div class="section-h"><h2>${t('바로 써보기')}</h2></div>
        <div class="card list">
          ${tries.map((p, i) => `<button class="opt-row" data-try="${i}"><span class="oi">${glyph('spark')}</span><div class="l"><b>${esc(p)}</b><span>${t('이렇게 말하면 에이전트가 알아서 스킬을 꺼내 써요')}</span></div><span>›</span></button>`).join('')}
          <button class="opt-row" data-call><span class="oi">${glyph('edit')}</span><div class="l"><b>${esc(skillText(tool, r.name))}</b><span>${t('{tool}에서 이름으로 불러서 써보기', { tool: TOOL[tool].name })}</span></div><span>›</span></button>
        </div>
        <p class="small muted">${t('{tool} 새 채팅이 열려요 · {where}', { tool: TOOL[tool].name, where: esc(cwd || t('기본 작업 폴더')) })}</p></div>` : ''}
      <div class="section pact sk-actions">${r.listed ? `<a class="btn" href="#/skill/${r.id}">${t('스킬 보기')}</a>` : ''}<button class="btn ghost" id="skagain">${t('다른 스킬 만들기')}</button>${fromProject ? `<a class="btn ghost" href="#/p/${encodeURIComponent(fromProject)}">${t('프로젝트로 돌아가기')}</a>` : `<a class="btn ghost" href="#/skills">${t('스킬 목록')}</a>`}</div>
      ${!r.listed ? `<p class="small muted" style="text-align:center">${t('이 폴더는 아직 Baton 프로젝트가 아니라서 스킬 목록에는 안 보여요. 그 폴더에서 세션을 시작하면 나타나요.')}</p>` : ''}`;
    $$('[data-try]', v).forEach((b) => (b.onclick = () => { sessionStorage.removeItem(SK_KEY); skTry(tool, tries[+b.dataset.try], cwd); }));
    $('[data-call]', v) && ($('[data-call]', v).onclick = () => { sessionStorage.removeItem(SK_KEY); skTry(tool, `${skillText(tool, r.name)} `, cwd); });
    $('#skagain', v).onclick = () => { sessionStorage.removeItem(SK_KEY); if (editId) location.hash = '#/skills/new'; else { S = fresh(); keep(); draw(); } };
    $$('.sk-actions a', v).forEach((a) => a.addEventListener('click', () => sessionStorage.removeItem(SK_KEY)));
  }

  let shownStage = null;
  function draw() {
    clearInterval(timer);
    title.textContent = editId ? t('스킬 고치기') : S.stage === 'source' ? t('외부 스킬 확인') : t('새 스킬 만들기');
    if (shownStage && shownStage !== S.stage) setPageScrollY(0); // a new step starts at the top
    shownStage = S.stage;
    if (S.stage === 'writing' && S.job) drawWriting();
    else if (S.stage === 'source' && S.lookup) drawSource();
    else if (S.stage === 'review' && S.draft) drawReview();
    else if (S.stage === 'done' && S.saved) drawDone();
    else { S.stage = 'ask'; drawAsk(); }
  }
  draw();
}

// ---------------------------------------------------------------- MCP
const isMyMcp = (s) => s.scope === 'user' || s.scope === 'local' || s.scope === 'project';
const MCP_SYS_CAT = {
  cloud: () => t('계정 커넥터'),
  plugin: () => t('플러그인'),
  managed: () => t('회사 관리'),
  builtin: () => t('CLI 내장'),
  unlisted: () => t('설정에서 찾지 못한 기록'),
};
const MCP_ST = { ok: ['ok', t('연결됨')], fail: ['fail', t('연결 실패')], auth: ['auth', t('인증 필요')], pending: ['pend', t('연결 중')], unknown: ['pend', t('상태 모름')] };
const mcpDot = (st) => (st ? `<i class="mcp-dot ${(MCP_ST[st.status] || MCP_ST.unknown)[0]}" title="${esc((MCP_ST[st.status] || MCP_ST.unknown)[1])} · ${esc(ago(st.at))}"></i>` : '');
const mcpTransport = (s) => (s.transport === 'stdio' ? t('로컬 실행') : s.transport && s.transport !== '?' ? s.transport.toUpperCase() : '');
const mcpTarget = (s) => (s.url ? s.url : s.command ? [s.command, ...(s.args || [])].join(' ') : '');
const mcpFlags = (s) => [
  s.enabled === false ? `<span class="flag">${t('꺼짐')}</span>` : s.enabled === 'pending' ? `<span class="flag warn">${t('승인 대기')}</span>` : '',
  s.status?.status === 'fail' ? `<span class="flag err">${t('연결 실패')}</span>` : s.status?.status === 'auth' ? `<span class="flag warn">${t('인증 필요')}</span>` : '',
].join('');
/** One row per server. `opts.session` highlights calls made in that session; `opts.here` labels usage as "in this project". */
function mcpRow(s, { session = false, here = false, showTool = false, showOrigin = false } = {}) {
  const top = (s.tools || []).slice(0, 3).map((x) => `${esc(x.name)}${x.n > 1 ? ` ×${x.n}` : ''}`).join(', ');
  const usage = session && s.sessionUses ? `<span class="flag run">${t('이 세션 {n}회', { n: s.sessionUses })}</span>` : s.uses ? `<span class="flag run">${t('{n}회', { n: s.uses })}</span>` : '';
  const target = mcpTarget(s);
  const meta = !s.lastUsed ? t('최근 30일 호출 없음') : here ? t('이 프로젝트에서 마지막 사용 {when}', { when: ago(s.lastUsed) }) : t('마지막 사용 {when}', { when: ago(s.lastUsed) });
  const origin = showOrigin
    ? (s.scope === 'plugin' && s.scopeLabel ? s.scopeLabel.replace(/^[^·]+·\s*/, '')
      : s.scope === 'local' ? t('나만')
        : s.scope === 'project' && s.tool === 'claude' ? t('팀 공유') : '')
    : '';
  return `<a class="srow mcprow ${s.enabled === true ? '' : 'off'}" href="#/mcp/${s.id}">
    <div class="body"><div class="t">${mcpDot(s.status)}<span class="tt">${esc(s.name)}</span>${usage}${mcpFlags(s)}</div>
      ${target ? `<div class="p mono">${esc(target)}</div>` : ''}
      <div class="m psk-m">${showTool && TOOL[s.tool] ? `<span class="tool-badge ${s.tool}">${TOOL[s.tool].name}</span>` : ''}${mcpTransport(s) ? `<span class="flag">${esc(mcpTransport(s))}</span>` : ''}${origin ? `<span class="flag">${esc(origin)}</span>` : ''}${s.why ? `<span>${esc(s.why)}</span>` : `<span>${meta}</span>`}${top ? `<span>· ${top}</span>` : ''}</div></div></a>`;
}

async function viewMcps() {
  const v = shell({ title: t('MCP 서버'), fab: false, refresh: false, right: `<button class="icon-btn" id="madd" aria-label="${t('추가')}">${ICON.plus}</button><button class="icon-btn" id="mcheck" aria-label="${t('연결 확인')}">${ICON.refresh}</button>` });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
  $('#madd').onclick = () => { location.hash = '#/mcp/new'; };
  let d = await api('/api/mcp');
  if (!v.isConnected) return;
  const f = store.get('mcpfilter', { tool: '', used: false });
  if (f.tool && !TOOL[f.tool]) f.tool = '';
  let q = sessionStorage.getItem('mcpq') || '';
  const draw = () => {
    const filtered = d.servers.filter((s) => (!f.tool || s.tool === f.tool) && (!f.used || s.uses)
      && matchQ(q, s.name, s.scopeLabel, mcpTarget(s), s.fileShort, TOOL[s.tool]?.name, ...(s.tools || []).map((x) => x.name)));
    const mine = filtered.filter(isMyMcp);
    const sys = filtered.filter((s) => !isMyMcp(s));
    const allMine = d.servers.filter(isMyMcp).length;
    const allSys = d.servers.length - allMine;
    const used = d.servers.filter((s) => s.uses).length;
    const byRecent = (a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name);

    // Group user-configured MCPs by location (project or global), not split per CLI
    const mineGroups = new Map();
    for (const s of mine) {
      const inProj = (s.scope === 'project' || s.scope === 'local') && s.project;
      const k = inProj ? `project|${s.project}` : 'user|';
      if (!mineGroups.has(k)) mineGroups.set(k, { scope: inProj ? 'project' : 'user', label: inProj ? t('프로젝트 · {name}', { name: projectName(s.project) }) : t('전역 설정'), items: [] });
      mineGroups.get(k).items.push(s);
    }
    const mineKeys = [...mineGroups.keys()].sort((a, b) => {
      const ga = mineGroups.get(a), gb = mineGroups.get(b);
      if (ga.scope !== gb.scope) return ga.scope === 'project' ? -1 : 1;
      const ua = Math.max(0, ...ga.items.map((x) => x.lastUsed || 0)), ub = Math.max(0, ...gb.items.map((x) => x.lastUsed || 0));
      return (ub - ua) || ga.label.localeCompare(gb.label);
    });

    // Group auto/system MCPs cleanly by category (cloud / plugin / managed / builtin / unlisted)
    const sysOrder = ['cloud', 'plugin', 'managed', 'builtin', 'unlisted'];
    const sysGroups = sysOrder.map((sc) => ({
      scope: sc,
      label: MCP_SYS_CAT[sc](),
      items: sys.filter((s) => s.scope === sc).sort(byRecent),
    })).filter((g) => g.items.length);
    const sysUsed = sys.filter((s) => s.uses).length;
    const autoOpen = Boolean(q.trim() || f.used || store.get('fold:mcp-sys', false));

    const mineHtml = mineKeys.length
      ? mineKeys.map((k) => {
        const g = mineGroups.get(k);
        const items = g.items.sort(byRecent);
        return `<div class="section"><div class="section-h"><h2>${esc(g.label)}</h2><span class="count">${items.length}</span></div>
          <div class="card list">${items.map((s) => mcpRow(s, { showTool: !f.tool, showOrigin: true })).join('')}</div></div>`;
      }).join('')
      : (!q.trim() && !f.used && !f.tool
        ? `<div class="section"><div class="card ext-empty"><div class="ext-empty-i">${glyph('plug')}</div><div class="ext-empty-b"><b>${t('직접 추가한 MCP 서버가 아직 없어요')}</b><span>${t('프리셋에서 고르거나 직접 입력하면 여러 CLI에 한 번에 등록돼요.')}</span><div class="pact"><a class="btn sm primary" href="#/mcp/new?tab=preset">${glyph('book')}${t('프리셋에서 고르기')}</a><a class="btn sm" href="#/mcp/new?tab=direct">${glyph('sliders')}${t('직접 입력')}</a></div></div></div></div>`
        : (!sys.length ? `<div class="empty"><b>${d.servers.length ? t('조건에 맞는 MCP 서버가 없어요') : t('설정된 MCP 서버가 없어요')}</b></div>` : ''));

    const sysHtml = sysGroups.length
      ? `<div class="section"><details class="ext-fold" data-extfold="mcp-sys" ${autoOpen ? 'open' : ''}>
          <summary>
            <span class="ef-i">${glyph('layers')}</span>
            <div class="ef-main">
              <div class="ef-top"><b>${t('자동·기본 제공 MCP')}</b><span class="count">${sys.length}</span>${sysUsed ? `<span class="flag run">${t('{n}개 호출', { n: sysUsed })}</span>` : ''}</div>
              <div class="ef-tags">${sysGroups.map((g) => `<span class="ef-tag">${esc(g.label)} ${g.items.length}</span>`).join('')}</div>
              <span class="small muted">${t('계정 커넥터·플러그인·CLI 내장 등 자동으로 연결되는 항목이에요. 필요할 때 펼쳐서 확인하세요.')}</span>
            </div>
            <span class="ef-chev" aria-hidden="true">›</span>
          </summary>
          <div class="ef-body">
            ${sysGroups.map((g) => `<div class="ef-sub"><div class="section-h"><h3>${esc(g.label)}</h3><span class="count">${g.items.length}</span></div>
              <div class="card list">${g.items.map((s) => mcpRow(s, { showTool: !f.tool, showOrigin: true })).join('')}</div></div>`).join('')}
          </div>
        </details></div>`
      : '';

    $('#mcplist').innerHTML = `<p class="small muted ext-summary">${q.trim() ? `${t('{n}개 찾음', { n: filtered.length })} · ` : ''}${t('내 설정 {mine}개 · 자동·기본 제공 {sys}개 · 최근 30일 {used}개 호출', { mine: allMine, sys: allSys, used })}</p>`
      + mineHtml + sysHtml
      + `<p class="small muted" style="text-align:center;line-height:1.6;margin-top:16px">${t('호출 기록은 Claude Code와 Codex 세션에서 읽어요')}<br>${t('↻ 버튼은 claude mcp list로 실제 연결 상태와 claude.ai 커넥터를 확인해요')}</p>`;
    const fd = $('[data-extfold="mcp-sys"]', v);
    if (fd) fd.ontoggle = () => { if (!q.trim() && !f.used) store.set('fold:mcp-sys', fd.open); };
  };
  v.innerHTML = `<a class="card tool-card sk-new" href="#/mcp/new"><div class="ti">${glyph('plug')}</div><div class="tb"><b>${t('MCP 서버 추가')}</b><span>${t('프리셋·직접 입력·AI로 여러 CLI에 한 번에 등록해요')}</span></div><span class="muted">›</span></a>
    <a class="card tool-card sk-new sk-term" href="#/mcp" id="mcpterm"><div class="ti">${glyph('terminal')}</div><div class="tb"><b>${t('터미널 명령으로 MCP 설치')}</b><span>${t('MCP 설치 명령(claude mcp add …, codex mcp add …)을 터미널에서 그대로 실행해요. 등록한 서버는 새로고침하면 목록에 나타나요')}</span></div><span class="muted">›</span></a>
    ${searchBox('mcpq', q, t('서버 이름·도구·명령·위치 검색'))}<div class="chips" id="mcpf"></div><div id="mcplist"></div>`;
  $('#mcpq').oninput = (e) => { q = e.target.value; sessionStorage.setItem('mcpq', q); draw(); };
  $('#mcpterm').onclick = (e) => { e.preventDefault(); TERM.open(G.state?.defaultCwd || '~'); };
  const chips = () => {
    const has = new Set(d.servers.map((s) => s.tool));
    $('#mcpf').innerHTML = [['', t('전체')], ...TOOL_IDS().filter((k) => has.has(k) || INSTALLED().includes(k)).map((k) => [k, TOOL[k].name])].map(([k, l]) => `<button class="chip ${f.tool === k ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')
      + `<button class="chip ${f.used ? 'on' : ''}" id="mcpused">${t('쓰인 것만')}</button>`;
    $$('[data-t]', v).forEach((b) => (b.onclick = () => { f.tool = b.dataset.t; store.set('mcpfilter', f); chips(); draw(); }));
    $('#mcpused').onclick = () => { f.used = !f.used; store.set('mcpfilter', f); chips(); draw(); };
  };
  $('#mcheck').onclick = async () => {
    const b = $('#mcheck'); b.disabled = true; b.classList.add('spin');
    try {
      const r = await api('/api/mcp/check', { body: { tool: 'claude' } });
      if (r.error) toast(r.error, true); else if (r.supported) toast(t('연결 상태를 확인했어요'));
      d = await api('/api/mcp?fresh=1'); chips(); draw();
    } catch (e) { toast(e.message, true); }
    b.disabled = false; b.classList.remove('spin');
  };
  chips(); draw();
}

async function viewMcp([id]) {
  const v = shell({ title: t('MCP 서버'), fab: false, right: `<a class="icon-btn" href="#/mcp" aria-label="${t('목록')}">${ICON.back}</a>` });
  const s = await api(`/api/mcp/${encodeURIComponent(id)}`);
  const kv = (k, val) => (val ? `<div class="kv"><b>${k}</b><code>${val}</code></div>` : '');
  const editable = ['user', 'local', 'project'].includes(s.scope) && Boolean(s.file);
  const scopeHelp = {
    user: t('이 CLI가 어느 폴더에서 작업하든 항상 불러와요'),
    local: t('이 프로젝트 폴더에서만, 이 컴퓨터의 나에게만 적용돼요 (git에 올라가지 않아요)'),
    project: t('이 프로젝트 폴더(와 하위 폴더)에서 작업할 때 불러와요. 설정 파일을 커밋하면 팀원도 같이 써요'),
    plugin: t('플러그인이 켜져 있으면 모든 폴더에서 불러와요'),
    managed: t('회사 관리자가 배포한 설정이라 여기서 바꿀 수 없어요'),
    cloud: t('claude.ai 계정에 연결한 커넥터예요. 로그인한 모든 Claude Code에서 쓸 수 있어요'),
    builtin: t('CLI에 들어 있는 서버예요'),
    unlisted: t('세션 기록에는 있지만 지금 설정 파일에서는 찾지 못했어요 (지워졌거나 다른 곳에서 추가됐어요)'),
  };
  const sessions = s.sessions.length
    ? `<div class="card list">${s.sessions.map((x) => { const [tool, sid] = x.key.split(/:(.+)/); return `<a class="srow" href="#/s/${tool}/${encodeURIComponent(sid)}"><div class="tool-avatar ${tool}">${TOOL[tool]?.short || '?'}</div><div class="body"><div class="t"><span class="tt">${esc(x.cwd ? projectName(x.cwd) : sid.slice(0, 8))}</span></div><div class="m"><span>${ago(x.ts)}</span><span>· ${t('{n}회', { n: x.n })}</span></div></div></a>`; }).join('')}</div>`
    : `<div class="card empty"><b>${t('최근 30일 동안 호출된 적이 없어요')}</b>${s.tool === 'claude' || s.tool === 'codex' ? t('필요 없는 서버라면 꺼두면 컨텍스트(토큰)를 아낄 수 있어요') : t('이 CLI는 호출 기록을 아직 읽지 못해요')}</div>`;
  v.innerHTML = `
    <div class="section"><h1 class="sk-title">${mcpDot(s.status)} ${esc(s.name)}</h1>
      <div class="m mcp-meta"><span class="tool-badge ${s.tool}">${TOOL[s.tool].name}</span><span class="flag">${esc(s.scopeLabel)}</span>${mcpTransport(s) ? `<span class="flag">${esc(mcpTransport(s))}</span>` : ''}${mcpFlags(s)}</div>
      <p class="sk-desc">${esc(scopeHelp[s.scope] || '')}${s.why ? `<br><b>${esc(s.why)}</b>` : ''}</p>
      ${s.status ? `<p class="small muted">${t('마지막 확인: {st} · {when}', { st: (MCP_ST[s.status.status] || MCP_ST.unknown)[1], when: ago(s.status.at) })}${s.status.detail && s.status.status !== 'ok' ? ` — ${esc(s.status.detail)}` : ''}</p>` : ''}
      <div class="card sk-path">
        ${kv(t('실행 명령'), s.command ? esc([s.command, ...(s.args || [])].join(' ')) : '')}
        ${kv('URL', s.url ? esc(s.url) : '')}
        ${kv(t('환경 변수'), s.envKeys?.length ? esc(s.envKeys.join(', ')) + ` <span class="muted">(${t('값은 숨김')})</span>` : '')}
        ${kv(t('헤더'), s.headerKeys?.length ? esc(s.headerKeys.join(', ')) + ` <span class="muted">(${t('값은 숨김')})</span>` : '')}
        ${kv(t('허용 도구'), s.toolsAllow?.length ? esc(s.toolsAllow.join(', ')) : '')}
        ${kv(t('막은 도구'), s.toolsDeny?.length ? esc(s.toolsDeny.join(', ')) : '')}
        ${s.fileShort ? `<div class="kv"><b>${t('설정 파일')}</b><div class="kv-copy"><code>${esc(s.fileShort)}</code><button type="button" class="btn sm ghost" id="mcopypath" aria-label="${t('경로 복사')}">${glyph('copy')}${t('복사')}</button></div></div>` : ''}
        ${s.projectShort ? kv(t('프로젝트'), `<a href="#/p/${encodeURIComponent(s.project)}">${esc(s.projectShort)}</a>`) : ''}
      </div>
      ${s.twins?.length ? `<p class="small muted">${t('같은 이름이 다른 곳에도 설정돼 있어요:')} ${s.twins.map((x) => `<a href="#/mcp/${x.id}">${esc(x.scopeLabel)}</a>`).join(', ')}</p>` : ''}
      ${editable ? `<div class="pact sk-acts">
        <button class="btn sm primary" id="mtest">${glyph('play')}${t('연결 테스트')}</button>
        <a class="btn sm" href="#/mcp/new?edit=${encodeURIComponent(s.id)}">${glyph('edit')}${t('설정 편집')}</a>
        <button class="btn sm" id="mcopy">${glyph('copy')}${t('다른 CLI에도 추가')}</button>
        ${s.tool === 'claude' || /\.(json|toml)$/.test(s.file) ? `<button class="btn sm ghost danger" id="mrm">${glyph('trash')}${t('삭제')}</button>` : ''}
      </div>
      <div id="mtestout"></div>` : ''}
    </div>
    ${s.tools.length ? `<div class="section"><div class="section-h"><h2>${t('호출한 도구')}</h2><span class="count">${t('{n}회', { n: s.uses })}</span></div>
      <div class="card list">${s.tools.map((x) => `<div class="srow"><div class="body"><div class="t"><span class="tt mono">${esc(x.name)}</span><span class="flag run">${t('{n}회', { n: x.n })}</span></div></div></div>`).join('')}</div></div>` : ''}
    <div class="section"><div class="section-h"><h2>${t('쓴 세션')}</h2><span class="count">${s.sessions.length}</span></div>${sessions}</div>`;
  $('#mcopypath', v) && ($('#mcopypath', v).onclick = async () => {
    try { await navigator.clipboard.writeText(s.file || s.fileShort); toast(t('복사했어요')); }
    catch { toast(t('복사하지 못했어요'), true); }
  });
  $('#mtest', v) && ($('#mtest', v).onclick = async () => {
    const b = $('#mtest', v), out = $('#mtestout', v);
    b.disabled = true; b.innerHTML = `<span class="spinner sm"></span>${t('테스트 중…')}`;
    out.innerHTML = s.command && /^(npx|uvx|docker)\b/.test(s.command) ? `<p class="small muted">${t('처음 실행하면 패키지를 내려받느라 1분쯤 걸릴 수 있어요.')}</p>` : '';
    try {
      const r = await api('/api/mcp/test', { body: { id: s.id } });
      out.innerHTML = mcpProbeCardHtml(r);
    } catch (e) { out.innerHTML = ''; toast(e.message, true); }
    b.disabled = false; b.innerHTML = `${glyph('play')}${t('연결 테스트')}`;
  });
  $('#mcopy', v) && ($('#mcopy', v).onclick = async () => {
    const inProject = ['local', 'project'].includes(s.scope) && s.project;
    let scope = inProject ? 'project' : 'global';
    const tools = await sheet({
      title: t('{name}을(를) 다른 CLI에도 추가', { name: s.name }),
      body: `<div class="pwform"><p class="small muted">${t('설정(키·토큰 포함)을 그대로 복사해서 각 CLI 방식에 맞게 넣어요.')}</p>
        ${inProject ? `<div class="seg mn-seg"><button data-sc="project" class="on">${t('이 프로젝트에서만')}</button><button data-sc="global">${t('모든 폴더 (전역)')}</button></div>` : ''}
        <div class="chips" id="mcopytools"></div></div>`,
      footer: `<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${t('추가')}</button>`,
      onMount: (el, close) => {
        const drawTools = () => {
          const same = (scope === 'global') === (s.scope === 'user');
          $('#mcopytools', el).innerHTML = INSTALLED().filter((k) => !(k === s.tool && same)).map((k) => `<label class="chip check"><input type="checkbox" data-tool="${k}" ${k !== s.tool ? 'checked' : ''}>${TOOL[k].name}</label>`).join('');
        };
        $$('[data-sc]', el).forEach((b) => (b.onclick = () => { scope = b.dataset.sc; $$('[data-sc]', el).forEach((x) => x.classList.toggle('on', x === b)); drawTools(); }));
        drawTools();
        $('[data-x]', el).onclick = () => close(undefined);
        $('[data-ok]', el).onclick = () => close($$('[data-tool]', el).filter((c) => c.checked).map((c) => c.dataset.tool));
      },
    });
    if (!tools?.length) return;
    try {
      const r = await api('/api/mcp/copy', { body: { id: s.id, tools, scope } });
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) toast(bad.map((x) => `${TOOL[x.tool].name}: ${x.error}`).join(' · '), true);
      else toast(t('{name} 추가했어요 · {list}', { name: r.name, list: r.results.map((x) => TOOL[x.tool].name).join(', ') }));
    } catch (e) { toast(e.message, true); }
  });
  $('#mrm', v) && ($('#mrm', v).onclick = async () => {
    if (!confirm(t('{name}을(를) {tool} 설정에서 지울까요? (파일은 백업해둬요)', { name: s.name, tool: TOOL[s.tool].name }))) return;
    try { await api('/api/mcp/remove', { body: { id: s.id } }); toast(t('지웠어요')); location.hash = '#/mcp'; }
    catch (e) { toast(e.message, true); }
  });
}

function mcpProbeCardHtml(r, { showAiFix = false } = {}) {
  const head = r.status === 'ok'
    ? `${glyph('checkCircle', 'inl st-ok')}${t('연결됐어요 · 도구 {n}개', { n: (r.tools || []).length })}${r.ms ? ` · ${fmtDur(r.ms)}` : ''}`
    : r.status === 'auth'
      ? `${glyph('key', 'inl st-warn')}${t('서버는 응답했어요 · 처음 쓸 때 로그인이 필요해요')}`
      : `${glyph('xCircle', 'inl st-err')}${esc(r.error || t('연결 실패'))}`;
  return `<div class="card sk-notes mn-probe-res ${r.status === 'ok' ? 'is-ok' : r.status === 'auth' ? 'is-warn' : 'is-fail'}">
    <b class="mn-probe-h">${head}</b>
    ${r.server?.name ? `<span class="small muted">${esc(r.server.name)}${r.server.version ? ` ${esc(r.server.version)}` : ''}</span>` : ''}
    ${r.hint ? `<p class="small" style="margin:6px 0 0">${esc(r.hint)}</p>` : ''}
    ${r.tools?.length ? `<div class="mn-tools">${r.tools.slice(0, 40).map((n) => `<code>${esc(n)}</code>`).join('')}${r.tools.length > 40 ? `<span class="small muted">+${r.tools.length - 40}</span>` : ''}</div>` : ''}
    ${r.log && r.status !== 'ok' ? `<details class="jdetails" style="margin-top:8px"><summary>${t('자세한 로그')}</summary><pre class="jlog">${esc(r.log)}</pre></details>` : ''}
    ${showAiFix && r.status === 'fail' ? `<div class="pact" style="margin-top:8px"><button type="button" class="btn sm" id="mnprobefix">${glyph('spark')}${t('AI에게 원인 분석 맡기기')}</button></div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------- NEW / EDIT MCP SERVER
const MCP_KEY = 'mcpnew';
const MCP_EDIT_KEY = 'mcpedit';
const MCP_SECRETS = {};
const MCP_EDIT_SECRETS = {};
let pendingMcpInstall = null;
const MCP_SECRET_KEY_RE = /(token|secret|password|passwd|api[-_]?key|apikey|access[-_]?key|private[-_]?key|credential|cookie|authorization|auth|bearer)/i;
const MCP_PRESET_CATS = () => [
  ['', t('전체')],
  ['dev', t('개발·문서')],
  ['browser', t('브라우저·디자인')],
  ['work', t('협업·DB')],
  ['util', t('유틸리티')],
];
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const mcpLauncher = (target) => /^(npx|uvx|docker|bunx|pnpm)\b/.test(String(target || '').trim());

function mcpPairsToRows(pairs, http, secretKeys = []) {
  const sk = new Set(secretKeys || []);
  return String(pairs || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const i = http ? (l.includes(':') ? l.indexOf(':') : l.indexOf('=')) : (l.includes('=') ? l.indexOf('=') : l.indexOf(':'));
    const k = (i < 0 ? l : l.slice(0, i)).trim();
    const v = (i < 0 ? '' : l.slice(i + 1)).trim();
    const kept = sk.has(k) && (v === '•••' || v === '');
    return { key: k, value: kept ? '' : v, kept, secret: sk.has(k) || MCP_SECRET_KEY_RE.test(k) };
  }).filter((r) => r.key);
}
function mcpRowsToPairs(rows, http) {
  return (rows || []).map((r) => {
    const k = String(r.key || '').trim();
    if (!k) return '';
    const v = r.kept && !String(r.value || '').trim() ? '•••' : String(r.value ?? '').trim();
    return `${k}${http ? ': ' : '='}${v}`;
  }).filter(Boolean).join('\n');
}
function mcpFormToJson(f) {
  const http = f.transport !== 'stdio';
  const rows = mcpPairsToRows(f.pairs, http);
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (http) {
    const o = { type: f.transport === 'sse' ? 'sse' : 'http', url: String(f.target || '').trim() };
    if (Object.keys(map).length) o.headers = map;
    return JSON.stringify(o, null, 2);
  }
  const parts = (String(f.target || '').trim().match(/"[^"]*"|'[^']*'|\S+/g) || []).map((x) => x.replace(/^(["'])(.*)\1$/, '$2'));
  const o = { command: parts[0] || '', args: parts.slice(1) };
  if (Object.keys(map).length) o.env = map;
  return JSON.stringify(o, null, 2);
}
function mcpJsonToForm(text, prev) {
  const clean = String(text || '').trim().replace(/,(\s*[}\]])/g, '$1');
  const parsed = JSON.parse(clean);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('JSON 객체 형식으로 입력해주세요'));
  let name = prev.name || '';
  let raw = parsed;
  for (const k of ['mcpServers', 'servers', 'mcp', 'mcp_servers']) {
    let m = parsed[k];
    if (k === 'mcp' && m?.servers && typeof m.servers === 'object') m = m.servers;
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      const ents = Object.entries(m).filter(([, v]) => v && typeof v === 'object' && (v.command || v.url || v.serverUrl || v.httpUrl || v.type));
      if (ents.length) { [name, raw] = ents[0]; break; }
    }
  }
  if (!(raw.command || raw.url || raw.serverUrl || raw.httpUrl)) {
    const ents = Object.entries(parsed).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v) && (v.command || v.url || v.serverUrl || v.httpUrl));
    if (ents.length) [name, raw] = ents[0];
  }
  const url = raw.url || raw.serverUrl || raw.httpUrl || '';
  let cmd = raw.command || '', args = Array.isArray(raw.args) ? raw.args.map(String) : [];
  if (Array.isArray(cmd)) { args = cmd.slice(1).map(String); cmd = String(cmd[0] || ''); }
  const quoteA = (a) => (a === '' || /[\s"']/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a);
  if (url && !cmd) {
    const trp = raw.type === 'sse' || raw.transport === 'sse' ? 'sse' : 'http';
    const headers = raw.headers || raw.http_headers || {};
    const pairs = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n');
    return { ...prev, name: name || prev.name, transport: trp, target: String(url), pairs };
  }
  if (!cmd) throw new Error(t('command 또는 url 필드가 필요해요'));
  const env = raw.env || raw.environment || {};
  const pairs = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
  const target = [String(cmd), ...args].filter((x) => x !== '').map(quoteA).join(' ');
  return { ...prev, name: name || prev.name, transport: 'stdio', target, pairs };
}

async function viewMcpNew(_, params) {
  const editId = params.get('edit') || '';
  const fromProject = params.get('project') || '';
  const fromSetup = params.get('from') === 'setup';
  const paramTab = params.get('tab') || '';
  const urlStep = params.get('step') || '';
  const directEntry = Boolean(editId || params.get('preset') || params.get('manual'));
  const origin = ['edit', 'project', 'preset', 'manual', 'tab'].map((k) => params.get(k) || '').join('|');
  const backHref = editId ? `#/mcp/${encodeURIComponent(editId)}` : fromProject ? `#/p/${encodeURIComponent(fromProject)}` : fromSetup ? '#/setup' : '#/mcp';
  const v = shell({ title: editId ? t('MCP 설정 편집') : t('MCP 추가'), fab: false, refresh: false, right: `<button type="button" class="icon-btn" id="mnback" aria-label="${t('뒤로')}">${ICON.back}</button>` });
  $('#mnback') && ($('#mnback').onclick = () => { location.hash = backHref; });
  const installed = INSTALLED().filter((x) => TOOL[x]);
  const sessionKey = editId ? MCP_EDIT_KEY : MCP_KEY;
  const secrets = editId ? MCP_EDIT_SECRETS : MCP_SECRETS;
  const clearSecrets = () => { for (const k of Object.keys(secrets)) delete secrets[k]; };
  const clearSession = () => { sessionStorage.removeItem(sessionKey); clearSecrets(); };
  const buildStepHash = (step = '') => {
    const q = new URLSearchParams();
    if (fromProject) q.set('project', fromProject);
    if (fromSetup) q.set('from', 'setup');
    if (paramTab) q.set('tab', paramTab);
    if (step) q.set('step', step);
    const qs = q.toString();
    return `#/mcp/new${qs ? `?${qs}` : ''}`;
  };
  const pendingInstall = editId ? null : pendingMcpInstall;
  const readSession = (key) => {
    try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; }
  };
  let S = pendingInstall?.state || readSession(sessionKey);
  if (!S && editId) {
    const legacy = readSession(MCP_KEY);
    if (legacy?.editId === editId) {
      S = legacy;
      sessionStorage.removeItem(MCP_KEY);
    }
  }
  const hasInstallState = !editId && (S?.stage === 'submitting' || (S?.stage === 'installing' && S.job?.kind === 'install'));
  if (S && ((S.editId || '') !== editId || (!hasInstallState && origin !== '||||' && S.origin !== origin) || (S.stage === 'result' && S.result?.status === 'done' && mcpOutcome(S.result) === 'ok'))) S = null;
  const fresh = () => ({
    origin, editId: '', edit: null, stage: 'ask', tab: paramTab || (params.get('manual') ? 'direct' : 'preset'),
    presetQ: '', presetCat: '', aiRequest: '', editTab: 'form',
    scope: fromProject ? 'project' : store.get('mcpscope', 'global'), project: fromProject ? shortPath(fromProject) : store.get('mcpproject', ''),
    share: false, tools: store.get('mcptools', installed).filter((x) => installed.includes(x)), writer: store.get('mcpwriter', ''),
    draft: null, values: {}, trustCodex: '', job: null, result: null, feedback: '', error: '', probe: null,
  });
  if (S && (!Array.isArray(S.tools) || (S.draft && !S.draft.form))) S = null;
  if (!S) S = fresh();
  else if (hasInstallState) S.origin = origin;
  if (typeof S.trustCodex !== 'string') S.trustCodex = '';
  const isCodexTrusted = () => S.scope === 'project' && Boolean(S.project) && S.trustCodex === S.project;
  const isJobActive = () => S.stage === 'submitting' || Boolean(S.job && (S.stage === 'writing' || S.stage === 'installing'));
  // Stepping back to #/mcp/new (without step=config) or re-entering fresh discards any non-running draft cleanly.
  if (!directEntry && urlStep !== 'config' && !isJobActive() && (S.stage !== 'ask' || S.draft || S.result)) {
    S.stage = 'ask'; S.draft = null; S.values = {}; S.trustCodex = ''; S.probe = null; S.result = null; S.error = ''; S.feedback = '';
    clearSecrets();
  }
  if (!S.tools.length) S.tools = installed.slice();
  const keep = () => sessionStorage.setItem(sessionKey, JSON.stringify(S));
  let projects = null;
  const loadProjects = async () => { if (!projects) { try { projects = (await api('/api/projects')).items.filter((p) => p.id && !p.missing && shortPath(p.id) !== '~'); } catch { projects = []; } } return projects; };
  if (S.scope === 'project' && !S.project) { const ps = await loadProjects(); if (!v.isConnected) return; S.project = ps[0] ? shortPath(ps[0].id) : ''; }
  let presetList = null, existingRep = null;
  const loadPresets = async () => {
    if (!presetList) {
      const [pr, rep] = await Promise.all([api('/api/mcp/presets'), api('/api/mcp').catch(() => ({ servers: [] }))]);
      presetList = pr.presets;
      existingRep = rep;
      if (presetList.some((p) => !p.form)) { presetList = null; throw new Error(t('Baton 서버가 이 화면보다 예전 버전이에요. Baton을 다시 시작한 뒤 새로고침해주세요')); }
    }
    return presetList;
  };
  const fromPreset = (p) => ({
    form: JSON.parse(JSON.stringify(p.form)),
    origForm: JSON.parse(JSON.stringify(p.form)),
    summary: p.desc, docs: p.docs,
    notes: p.missing ? [t('이 서버는 {x}가 필요해요. 먼저 설치해주세요.', { x: p.missing })] : [],
    assumptions: [], tryPrompts: [], source: 'preset', presetId: p.id,
  });
  const blank = () => ({ form: { name: '', transport: 'stdio', target: '', pairs: '', inputs: [], oauth: false }, source: 'manual', notes: [], assumptions: [], tryPrompts: [] });

  if (editId && !S.editId) {
    v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
    const src = await api(`/api/mcp/${encodeURIComponent(editId)}/source`);
    if (!v.isConnected) return;
    S = {
      ...fresh(), editId, stage: 'review', scope: src.scope === 'user' ? 'global' : 'project',
      project: src.projectShort || '', share: Boolean(src.share), tools: [src.tool],
      edit: { tool: src.tool, scope: src.scope, project: src.project, projectShort: src.projectShort, file: src.file, secretKeys: src.secretKeys || [], origName: src.name, origForm: JSON.parse(JSON.stringify(src.form)) },
      draft: { form: src.form, source: 'edit', notes: [], assumptions: [], tryPrompts: [] },
    };
    keep();
  }
  if (!S.draft && params.get('preset')) {
    const p = (await loadPresets()).find((x) => x.id === params.get('preset'));
    if (!v.isConnected) return;
    if (p) { S.draft = fromPreset(p); S.stage = 'review'; }
  }
  if (!S.draft && params.get('manual')) { S.draft = blank(); S.stage = 'review'; }
  keep();

  let timer = null, polling = false, pushedStep = false, active = true;
  let invalidJson = null;
  const alive = () => active && v.isConnected;
  G.cleanup = () => {
    active = false;
    clearInterval(timer);
    clearTimeout(prevTimer);
    const leftMcpNew = (location.hash || '').split('?')[0] !== '#/mcp/new';
    if (leftMcpNew && !isJobActive()) clearSession();
  };
  const ctx = () => ({ tools: S.tools, scope: S.scope, project: S.project, share: S.share && S.scope === 'project' && S.tools.includes('claude') });

  const enterReview = () => {
    if (!alive()) return;
    S.stage = 'review';
    keep();
    if (!directEntry && !location.hash.includes('step=config')) {
      const next = buildStepHash('config');
      pushedStep = true;
      G.skipHash = next;
      location.hash = next;
    }
    draw();
  };
  const goAsk = () => {
    S.draft = null; S.values = {}; S.trustCodex = ''; S.probe = null; S.result = null; S.error = ''; S.feedback = ''; S.stage = 'ask';
    clearSecrets();
    keep();
    const askHash = buildStepHash('');
    if (pushedStep && location.hash.includes('step=config')) { pushedStep = false; history.back(); return; }
    if (location.hash !== askHash) { location.hash = askHash; return; }
    draw();
  };
  const resetForm = (redraw = drawReview) => {
    const hadErr = Boolean(S.error);
    invalidJson = null;
    S.values = {};
    clearSecrets();
    S.trustCodex = '';
    S.probe = null;
    S.error = '';
    S.feedback = '';
    if (S.editId && S.edit?.origForm) {
      S.draft.form = JSON.parse(JSON.stringify(S.edit.origForm));
      S.editTab = 'form';
      keep();
      redraw();
      toast(t('원래 설정으로 되돌렸어요'));
      return;
    }
    if (S.draft?.source === 'preset' && S.draft.origForm) {
      S.draft.form = JSON.parse(JSON.stringify(S.draft.origForm));
    } else {
      S.draft = blank();
    }
    S.editTab = 'form';
    keep();
    if (hadErr && S.stage === 'ask') drawAsk();
    else redraw();
    toast(t('입력을 초기화했어요'));
  };
  const syncBack = () => {
    const b = $('#mnback');
    if (!b) return;
    const stepBack = S.stage === 'review' && !editId && !directEntry;
    const label = stepBack ? t('방법 다시 고르기') : t('뒤로');
    b.setAttribute('aria-label', label);
    b.title = label;
    b.onclick = () => {
      if (S.stage === 'review' && !editId && !directEntry) { goAsk(); return; }
      if (S.stage === 'result' && (S.result?.status === 'probe-failed' || mcpOutcome(S.result) === 'fail')) { enterReview(); return; }
      if (!isJobActive()) clearSession();
      location.hash = backHref;
    };
  };

  const pickProject = async () => {
    const ps = await loadProjects();
    if (!alive()) return;
    const opts = [...ps.slice(0, 30).map((p) => ({ value: shortPath(p.id), label: p.name || projectName(p.id), desc: shortPath(p.id), icon: glyph('folder') })), { value: '__other', label: t('다른 폴더 고르기…'), icon: glyph('search') }];
    let val = await pick(t('어느 프로젝트에서 쓸까요?'), opts, S.project);
    if (val === '__other') val = await folderPicker(S.project || G.state?.defaultCwd || '~', { allowNew: false });
    if (!val || !alive()) return;
    const next = shortPath(val);
    if (next !== S.project) { S.trustCodex = ''; S.probe = null; }
    S.project = next; store.set('mcpproject', S.project); keep(); draw();
  };

  // ---- background jobs (AI draft, install + test), polled
  const startDraft = async (body) => {
    S.error = '';
    try {
      const j = await api('/api/mcp/drafts', { body });
      if (!alive()) return;
      S.job = { id: j.id, kind: 'draft', tool: j.tool || null, startedAt: j.startedAt, back: S.stage === 'result' ? 'review' : S.stage, fixing: Boolean(body.failure), refining: Boolean(body.previous) };
      if (j.status !== 'running') { settle(j); return; }
      S.stage = 'writing'; keep(); draw();
    } catch (e) { if (alive()) toast(e.message, true); }
  };
  const watchInstall = (request) => {
    request.done.then(() => { if (alive()) draw(); });
  };
  const submitInstall = (body) => {
    if (pendingMcpInstall || S.stage === 'installing') return;
    S.stage = 'submitting'; S.error = ''; S.result = null;
    keep();
    // The submission belongs to the wizard session even when its screen unmounts.
    const state = S;
    const done = api('/api/mcp/install', { body }).then((j) => {
      state.job = { id: j.id, kind: 'install', startedAt: j.startedAt, back: 'review' };
      state.result = j;
      state.stage = 'installing';
    }).catch((e) => {
      if (e.status >= 400 && e.status < 500) state.error = e.message;
    }).finally(() => {
      pendingMcpInstall = null;
      sessionStorage.setItem(MCP_KEY, JSON.stringify(state));
    });
    pendingMcpInstall = { state, done };
    draw();
    watchInstall(pendingMcpInstall);
  };
  const poll = async () => {
    if (!alive() || !S.job || polling) return;
    polling = true;
    const jobId = S.job.id;
    let j;
    try { j = await api(`/api/mcp/jobs/${jobId}`); }
    catch (e) {
      polling = false;
      if (!alive() || !S.job || S.job.id !== jobId) return;
      if (e.status === 404) {
        S.error = t('작업이 사라졌어요 (Baton이 다시 시작됐어요). 다시 시도해주세요');
        S.stage = S.job.back || 'ask'; S.job = null;
        if (S.stage === 'review') enterReview();
        else { keep(); draw(); }
      }
      return;
    }
    polling = false;
    if (!alive() || !S.job || S.job.id !== jobId) return;
    if (S.stage === 'installing') { S.result = j; keep(); drawSteps(); }
    if (j.status === 'running') return;
    settle(j);
  };
  const settle = (j) => {
    clearInterval(timer);
    if (!alive()) return;
    const job = S.job;
    if (!job) return;
    let toReview = false;
    if (job.kind === 'draft') {
      if (j.status === 'done') {
        const prev = job.refining ? S.draft?.form : null;
        const { prefill = {}, ...draft } = j.draft;
        if (!job.refining) { S.values = {}; S.trustCodex = ''; clearSecrets(); }
        S.draft = { ...draft, source: draft.pasted ? 'pasted' : 'ai', fixed: job.fixing };
        for (const i of S.draft.form.inputs) if (prefill[i.key]) { if (i.secret) secrets[i.key] = prefill[i.key]; else S.values[i.key] = prefill[i.key]; }
        if (prev) for (const i of prev.inputs || []) if (!S.draft.form.inputs.some((x) => x.key === i.key)) { delete S.values[i.key]; delete secrets[i.key]; }
        S.feedback = ''; S.probe = null; toReview = true;
      } else if (j.status === 'cancelled') { S.stage = job.back || 'ask'; }
      else { S.error = j.error || t('MCP 설정을 만들지 못했어요'); S.stage = job.back || 'ask'; }
    } else if (j.status === 'cancelled') { S.stage = job.back || 'review'; }
    else if (j.status === 'error') { S.error = j.error; S.stage = 'review'; }
    else S.stage = 'result';
    S.job = null; keep();
    try {
      if (toReview || S.stage === 'review') enterReview();
      else draw();
    } catch (e) {
      console.error(e);
      S.error = e.message || t('화면을 표시하지 못했어요');
      S.stage = S.draft?.form ? 'review' : 'ask';
      keep();
      draw();
    }
  };
  const tick = (el) => { if (!S.job) return; const s = Math.floor((Date.now() - S.job.startedAt) / 1000); if (el) el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const runPoll = () => {
    clearInterval(timer);
    let n = 0;
    poll();
    timer = setInterval(() => { tick($('#mntime')); if (++n % 2 === 0) poll(); }, 1000);
  };

  const values = () => {
    const out = {};
    for (const i of S.draft?.form.inputs || []) out[i.key] = i.secret ? (secrets[i.key] || '') : (S.values[i.key] ?? '');
    return out;
  };
  const missingInputs = () => (S.draft?.form.inputs || []).filter((i) => i.required && !String(values()[i.key] || i.default || '').trim());
  const hasSecrets = () => (S.draft?.form.inputs || []).some((i) => i.secret && secrets[i.key]) || /(token|secret|password|key|authorization)\s*[=:]\s*(?!\{\{|•••)\S/i.test(S.draft?.form.pairs || '');
  const isFormVisible = () => S.stage === 'review' || (S.stage === 'ask' && S.tab === 'direct');
  const validateBasic = (root = v) => {
    const jsonEl = $('#mnjson', root);
    if (jsonEl?.validity.customError) {
      toast(jsonEl.validationMessage, true);
      jsonEl.focus();
      return false;
    }
    const fm = S.draft?.form || {};
    if (!String(fm.name || '').trim()) {
      toast(t('서버 이름을 입력해주세요 (영어·숫자·-·_)'), true);
      $('#mnname', root)?.focus();
      return false;
    }
    if (!String(fm.target || '').trim()) {
      toast(t('실행 명령 또는 URL을 입력해주세요'), true);
      ($('#mntarget', root) || jsonEl)?.focus();
      return false;
    }
    return true;
  };
  const install = (force = false) => {
    if (isFormVisible() && !validateBasic()) return;
    const miss = missingInputs();
    if (miss.length && !isFormVisible()) enterReview();
    if (miss.length) { toast(t('{name}을(를) 입력해주세요', { name: miss[0].label }), true); $(`[data-in="${miss[0].key}"]`, v)?.focus(); return; }
    if (!S.tools.length) { toast(t('추가할 CLI를 하나 이상 골라주세요'), true); return; }
    if (S.scope === 'project' && !S.project) { toast(t('프로젝트 폴더를 골라주세요'), true); return; }
    submitInstall({ ...ctx(), form: S.draft.form, values: values(), trustCodex: isCodexTrusted(), force });
  };
  const askFix = (failure) => {
    if (!failure && !S.feedback?.trim()) { toast(t('무엇을 바꿀지 적어주세요'), true); $('#mnfb', v)?.focus(); return; }
    startDraft({ ...ctx(), request: S.aiRequest || '', writer: S.writer, previous: S.draft.form, feedback: S.feedback || '', failure: failure || '' });
  };

  const toolChecks = () => `<div class="chips wrap">${installed.map((k) => `<label class="chip check"><input type="checkbox" data-mntool="${k}" ${S.tools.includes(k) ? 'checked' : ''}>${TOOL[k].name}</label>`).join('')}</div>`;
  const bindToolChecks = (root, onChange) => $$('[data-mntool]', root).forEach((c) => (c.onchange = () => {
    S.tools = $$('[data-mntool]', root).filter((x) => x.checked).map((x) => x.dataset.mntool); store.set('mcptools', S.tools); keep(); onChange();
  }));
  const errBanner = () => (S.error ? `<div class="section"><div class="banner warn"><span>${glyph('alert', 'inl')}${esc(S.error)}</span></div></div>` : '');
  const whereHtml = () => `
    <div class="choice-grid">
      <button class="choice ${S.scope === 'global' ? 'on' : ''}" data-scope="global"><span class="ci">${glyph('globe')}</span><b>${t('모든 폴더 (전역)')}</b><span>${t('어느 프로젝트에서 작업하든 에이전트가 쓸 수 있어요')}</span></button>
      <button class="choice ${S.scope === 'project' ? 'on' : ''}" data-scope="project"><span class="ci">${glyph('folder')}</span><b>${t('이 프로젝트에서만')}</b><span>${t('그 프로젝트 폴더에서 작업할 때만 불러와요')}</span></button>
    </div>
    ${S.scope === 'project' ? `<div class="card list"><button class="opt-row" id="mnproj"><span class="oi">${glyph('folder')}</span><div class="l"><b>${esc(S.project ? projectName(S.project) : t('프로젝트 고르기'))}</b><span>${esc(S.project || t('MCP를 넣을 프로젝트 폴더'))}</span></div><span>›</span></button></div>
      ${S.tools.includes('claude') ? `<label class="chip check mn-share"><input type="checkbox" id="mnshare" ${S.share ? 'checked' : ''}>${t('Claude Code: 팀과 공유 (.mcp.json으로 git에 올리기)')}</label>` : ''}` : ''}`;
  const bindWhere = (after) => {
    $$('[data-scope]', v).forEach((b) => (b.onclick = async () => {
      if (S.scope !== b.dataset.scope) S.probe = null;
      S.scope = b.dataset.scope; store.set('mcpscope', S.scope);
      if (S.scope !== 'project') S.trustCodex = '';
      if (S.scope === 'project' && !S.project) { const ps = await loadProjects(); if (!alive()) return; S.project = ps[0] ? shortPath(ps[0].id) : ''; }
      keep(); after();
    }));
    $('#mnproj', v) && ($('#mnproj', v).onclick = pickProject);
    $('#mnshare', v) && ($('#mnshare', v).onchange = (e) => { S.share = e.target.checked; keep(); drawPlan(); drawPreview(); });
  };

  let planSerial = 0;
  async function drawPlan() {
    const box = $('#mnplan', v);
    if (!box) return;
    const id = ++planSerial;
    if (!S.tools.length) { box.innerHTML = `<span class="warn-text small">${t('추가할 CLI를 하나 이상 골라주세요')}</span>`; return; }
    if (S.scope === 'project' && !S.project) { box.innerHTML = `<span class="warn-text small">${t('프로젝트 폴더를 골라주세요')}</span>`; return; }
    try {
      const c = ctx();
      const r = await api(`/api/mcp/targets?${new URLSearchParams({ tools: c.tools.join(','), scope: c.scope, project: c.project, share: c.share ? '1' : '', name: S.draft?.form.name || '' })}`);
      if (!alive() || id !== planSerial) return;
      const secret = hasSecrets();
      box.innerHTML = r.targets.map((x) => `<div class="mn-target">
          <div class="t"><span class="tool-badge ${x.tool}">${TOOL[x.tool].name}</span><code>${esc(x.file)}</code>${x.replaces ? `<span class="flag warn">${t('기존 설정을 바꿔요')}</span>` : ''}</div>
          ${x.error ? `<span class="small warn-text">${esc(x.error)}</span>` : x.note ? `<span class="small muted">${esc(x.note)}</span>` : ''}
          ${x.tool === 'codex' && x.trusted === false ? `<label class="chip check"><input type="checkbox" id="mntrust" ${isCodexTrusted() ? 'checked' : ''}>${t('Codex에서 이 폴더를 신뢰한다고 표시하기 (Codex가 이 폴더의 설정·훅을 따르게 돼요)')}</label>` : ''}
          ${secret && x.git && !x.git.ignored ? `<span class="small warn-text">${t('이 파일은 git이 무시하지 않아요. 커밋하면 키·토큰이 같이 올라가요')}</span>` : ''}
        </div>`).join('');
      $('#mntrust', box) && ($('#mntrust', box).onchange = (e) => { S.trustCodex = e.target.checked ? S.project : ''; keep(); });
    } catch (e) { if (alive() && id === planSerial) box.innerHTML = `<span class="warn-text small">${esc(e.message)}</span>`; }
  }

  // ---- Stage 1: Choose how to add (Preset Catalog | Direct Config | AI Assistant)
  async function drawAsk() {
    const tab = ['preset', 'direct', 'ai'].includes(S.tab) ? S.tab : 'preset';
    S.tab = tab;
    v.innerHTML = `${errBanner()}
      <div class="section">
        <div class="seg mn-mode" role="tablist">
          <button type="button" data-mtab="preset" class="${tab === 'preset' ? 'on' : ''}">${t('인기 프리셋')}</button>
          <button type="button" data-mtab="direct" class="${tab === 'direct' ? 'on' : ''}">${t('직접 입력')}</button>
          <button type="button" data-mtab="ai" class="${tab === 'ai' ? 'on' : ''}">${t('AI로 찾기')}</button>
        </div>
      </div>
      <div id="mntabbody"></div>`;
    $$('[data-mtab]', v).forEach((b) => (b.onclick = () => {
      if (S.tab === b.dataset.mtab) return;
      clearTimeout(prevTimer);
      S.error = '';
      S.tab = b.dataset.mtab;
      keep();
      drawAsk();
    }));

    const body = $('#mntabbody', v);
    if (tab === 'preset') {
      body.innerHTML = `<div class="section"><div class="skeleton" style="height:260px"></div></div>`;
      let ps;
      try { ps = await loadPresets(); }
      catch (e) { if (v.isConnected) body.innerHTML = `<div class="section"><div class="banner warn"><span>${esc(e.message)}</span></div></div>`; return; }
      if (!v.isConnected || S.stage !== 'ask' || S.tab !== 'preset') return;
      const whereInstalled = (id) => [...new Set((existingRep?.servers || []).filter((s) => s.name === id && isMyMcp(s)).map((s) => s.tool))];
      body.innerHTML = `<div class="section">
          ${searchBox('mnpq', S.presetQ || '', t('프리셋 이름·기능 검색'))}
          <div class="chips" id="mnpcats">${MCP_PRESET_CATS().map(([k, l]) => `<button type="button" class="chip ${(S.presetCat || '') === k ? 'on' : ''}" data-pcat="${k}">${l}</button>`).join('')}</div>
          <div id="mnpgrid"></div>
        </div>`;
      const drawGrid = () => {
        const list = ps.filter((p) => (!S.presetCat || p.cat === S.presetCat) && matchQ(S.presetQ || '', p.name, p.id, p.desc, p.target));
        $('#mnpgrid', body).innerHTML = list.length
          ? `<div class="preset-grid">${list.map((p) => {
            const w = whereInstalled(p.id);
            return `<button type="button" class="preset ${w.length ? 'added' : ''}" data-preset="${p.id}">
              <span class="pi">${glyph(p.icon)}</span>
              <span class="pb">
                <b>${esc(p.name)}</b>
                <span>${esc(p.desc)}</span>
                <span class="ptags">
                  <em>${p.transport === 'http' ? 'HTTP' : t('로컬 실행')}</em>
                  ${w.length ? `<em class="ok">${w.map((x) => esc(TOOL[x]?.name || x)).join(', ')}</em>` : ''}
                  ${p.oauth ? `<em>${t('로그인 필요')}</em>` : ''}
                  ${p.fields.some((f) => f.secret && !f.optional) ? `<em>${t('토큰 필요')}</em>` : ''}
                  ${p.missing ? `<em class="warn">${t('{x} 필요', { x: p.missing })}</em>` : ''}
                </span>
              </span>
            </button>`;
          }).join('')}</div>`
          : `<div class="empty"><b>${t('조건에 맞는 프리셋이 없어요')}</b><span>${t('“직접 입력” 탭에서 서버 정보를 직접 입력하거나 JSON을 붙여넣을 수 있어요.')}</span></div>`;
        $$('[data-preset]', body).forEach((b) => (b.onclick = () => {
          const p = ps.find((x) => x.id === b.dataset.preset);
          if (!p) return;
          S.draft = fromPreset(p); S.values = {}; S.trustCodex = ''; clearSecrets(); S.probe = null; enterReview();
        }));
      };
      $('#mnpq', body).oninput = (e) => { S.presetQ = e.target.value; keep(); drawGrid(); };
      $$('[data-pcat]', body).forEach((b) => (b.onclick = () => {
        S.presetCat = b.dataset.pcat; keep();
        $$('[data-pcat]', body).forEach((x) => x.classList.toggle('on', x === b));
        drawGrid();
      }));
      drawGrid();
      return;
    }

    if (tab === 'direct') {
      if (!S.draft || !S.draft.form) { S.draft = blank(); keep(); }
      body.innerHTML = `<div id="mndirectform"></div>`;
      const directForm = $('#mndirectform', body);
      const drawDirectForm = () => {
        if (!alive() || !directForm.isConnected) return;
        drawConfigEditor(directForm, { inline: true, redraw: drawDirectForm });
      };
      drawDirectForm();
      return;
    }

    // tab === 'ai'
    body.innerHTML = `
      <div class="section sknew">
        <p class="sk-desc" style="margin-top:0">${t('설정 파일이나 설치 명령이 없을 때, 필요한 기능이나 GitHub·문서 주소를 적어주세요. AI가 설정 초안을 찾아주고, 저장 전에 직접 확인하고 테스트할 수 있어요.')}</p>
        <textarea id="mnaireq" class="sk-text" rows="5" placeholder="${esc(t('예: PostgreSQL 데이터베이스를 읽기 전용으로 조회하는 MCP / https://github.com/...'))}">${esc(S.aiRequest || '')}</textarea>
        <div class="mn-ai-meta"><p class="small muted" style="margin:0">${t('토큰처럼 보이는 값은 AI에게 보내기 전에 자동으로 가려요.')}</p><button type="button" class="btn sm ghost" id="mnclearai" ${(S.aiRequest || '').trim() ? '' : 'hidden'}>${t('지우기')}</button></div>
      </div>
      <div class="section"><div class="section-h"><h2>${t('어디에서 쓸까요?')}</h2></div>${whereHtml()}</div>
      <div class="section"><div class="section-h"><h2>${t('어느 CLI에 추가할까요?')}</h2></div>${toolChecks()}</div>
      <div class="section"><label class="sk-row"><span>${t('설정을 찾을 AI')}</span><select id="mnwriter"><option value="">${t('자동 (요약에 쓰는 CLI)')}</option>${installed.map((k) => `<option value="${k}" ${S.writer === k ? 'selected' : ''}>${TOOL[k].name}</option>`).join('')}</select></label></div>
      <div class="section pact sk-actions">
        <button type="button" class="btn primary" id="mngo">${glyph('spark')}${t('AI로 설정 찾기')}</button>
      </div>`;
    const req = $('#mnaireq', body);
    const clearAiBtn = $('#mnclearai', body);
    req.oninput = () => { S.aiRequest = req.value; keep(); if (clearAiBtn) clearAiBtn.hidden = !req.value.trim(); };
    clearAiBtn && (clearAiBtn.onclick = () => { req.value = ''; S.aiRequest = ''; keep(); clearAiBtn.hidden = true; req.focus(); });
    bindWhere(drawAsk);
    bindToolChecks(body, drawAsk);
    $('#mnwriter', body).onchange = (e) => { S.writer = e.target.value; store.set('mcpwriter', S.writer); keep(); };
    $('#mngo', body).onclick = () => {
      if (!req.value.trim()) { toast(t('어떤 MCP가 필요한지 적어주세요'), true); req.focus(); return; }
      if (!S.tools.length) { toast(t('추가할 CLI를 하나 이상 골라주세요'), true); return; }
      startDraft({ ...ctx(), request: req.value, writer: S.writer, useAi: true });
    };
    if (!S.aiRequest) setTimeout(() => req.focus(), 50);
  }

  function drawWriting() {
    const tool = TOOL[S.job.tool]?.name || S.job.tool || 'AI';
    const quote = S.job.fixing ? '' : (S.job.refining ? (S.feedback || '') : (S.aiRequest || ''));
    v.innerHTML = `<div class="section"><div class="card sk-writing jobbox">
        <div class="jhead"><div class="spinner"></div><div class="jt"><b>${S.job.fixing ? t('{tool}가 테스트 결과를 보고 고치는 중…', { tool: esc(tool) }) : t('{tool}가 MCP 설정을 찾는 중…', { tool: esc(tool) })}</b><span class="jsub">${t('보통 30초~2분 걸려요. 다른 화면에 다녀와도 계속해요.')}</span></div><span class="jtime" id="mntime">0:00</span></div>
        ${quote ? `<p class="small muted sk-quote">${esc(clip1(quote, 300))}</p>` : ''}
        <div class="pact"><button type="button" class="btn sm ghost" id="mncancel">${t('취소')}</button></div>
      </div></div>`;
    tick($('#mntime'));
    runPoll();
    $('#mncancel', v).onclick = async () => {
      if (!S.job) return;
      const jobId = S.job.id, back = S.job.back || 'ask';
      clearInterval(timer);
      await api(`/api/mcp/jobs/${jobId}/cancel`, { body: {} }).catch(() => {});
      if (!alive() || S.job?.id !== jobId) return;
      S.stage = back; S.job = null;
      if (back === 'review') enterReview();
      else { keep(); draw(); }
    };
  }

  // ---- Stage 2 (and Direct tab inline): Transparent Config Editor (Form + JSON + Inline Probe + Save)
  function drawConfigEditor(root, { inline = false, redraw = drawReview } = {}) {
    const d = S.draft, f = d.form;
    const isEdit = !inline && Boolean(S.editId);
    const http = f.transport !== 'stdio';
    const inputs = f.inputs || [];
    const editTab = S.editTab === 'json' ? 'json' : 'form';
    const jsonDraft = invalidJson?.form === f ? invalidJson : null;
    const secretKeys = S.edit?.secretKeys || [];
    const rows = mcpPairsToRows(f.pairs, http, secretKeys);
    const isDirectDirty = () => Boolean(
      f.name?.trim() || f.target?.trim() || f.pairs?.trim()
      || f.transport !== 'stdio' || inputs.length
      || d.source === 'pasted' || S.probe || invalidJson?.form === f
      || Object.values(S.values || {}).some((x) => String(x || '').trim())
      || Object.keys(secrets).some((k) => String(secrets[k] || '').trim())
    );

    const inputHtml = (i) => `<label class="field"><span>${esc(i.label)}${i.required ? '' : ` <em class="muted">${t('선택')}</em>`}</span>
        <div class="mn-in-wrap"><input data-in="${esc(i.key)}" type="${i.secret ? 'password' : 'text'}" value="${esc(i.secret ? (secrets[i.key] || '') : (S.values[i.key] ?? i.default ?? ''))}" placeholder="${esc(i.ph || '')}" autocomplete="off" spellcheck="false" autocapitalize="off">${i.secret ? `<button type="button" class="icon-btn sm mn-eye" data-eye aria-label="${t('값 보기')}">${glyph('eye')}</button>` : ''}</div>
        ${i.help ? `<small class="muted">${linkify(i.help)}</small>` : ''}</label>`;

    const kvRowHtml = (r, idx) => `<div class="mn-kv" data-kvi="${idx}">
        <input class="mn-kv-k mono" data-kvk="${idx}" value="${esc(r.key)}" placeholder="${http ? 'Authorization' : 'API_KEY'}" autocomplete="off" spellcheck="false" autocapitalize="off">
        <div class="mn-kv-vw">
          <input class="mn-kv-v mono" data-kvv="${idx}" type="${r.secret && !r.value.startsWith('{{') ? 'password' : 'text'}" value="${esc(r.value)}" placeholder="${r.kept ? t('저장된 값 유지 (바꾸려면 입력)') : (http ? 'Bearer …' : t('값'))}" autocomplete="off" spellcheck="false" autocapitalize="off">
          ${r.kept && !r.value ? `<span class="flag mn-kept">${t('유지됨')}</span>` : ''}
        </div>
        <button type="button" class="icon-btn sm mn-kv-rm" data-kvrm="${idx}" aria-label="${t('삭제')}">×</button>
      </div>`;

    root.innerHTML = `${inline ? '' : `${errBanner()}
      <div class="mn-stepbar">
        ${isEdit ? '<span></span>' : `<button type="button" class="btn sm ghost" id="mnbackstep">${ICON.back}${t('방법 다시 고르기')}</button>`}
        <button type="button" class="btn sm ghost" id="mnclearform">${glyph('refresh')}${isEdit ? t('원래대로') : t('초기화')}</button>
      </div>`}
      ${(d.fixed && d.diagnosis) || d.summary || d.confidence === 'low' || d.notes?.length || d.assumptions?.length || d.docs ? `<div class="section">
        ${d.fixed && d.diagnosis ? `<div class="banner ${d.fixable === false ? 'warn' : 'link'}"><span>${glyph(d.fixable === false ? 'alert' : 'wrench', 'inl')}${esc(d.diagnosis)}</span></div>` : ''}
        ${d.summary ? `<div class="banner link" style="margin-top:8px"><span>${glyph(d.source === 'ai' ? 'spark' : d.source === 'pasted' ? 'clipboard' : 'plug', 'inl')}${esc(d.summary)}</span></div>` : ''}
        ${d.confidence === 'low' ? `<div class="banner warn" style="margin-top:8px"><span>${glyph('alert', 'inl')}${t('AI가 이 서버를 확실히 알지 못해요. 등록 전에 연결 테스트로 확인해보세요')}</span></div>` : ''}
        ${d.notes?.length ? `<div class="card sk-notes"><b>${t('알아둘 것')}</b><ul>${d.notes.map((x) => `<li>${linkify(x)}</li>`).join('')}</ul></div>` : ''}
        ${d.assumptions?.length ? `<div class="card sk-notes"><b>${t('AI가 정한 것 — 다르면 아래에서 직접 고칠 수 있어요')}</b><ul>${d.assumptions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        ${d.docs ? `<p class="small" style="margin-top:8px"><a href="${esc(d.docs)}" target="_blank" rel="noopener">${t('공식 문서')} ↗</a></p>` : ''}
      </div>` : ''}
      ${inputs.length ? `<div class="section sk-form"><div class="section-h"><h2>${t('입력할 값')}</h2></div>${inputs.map(inputHtml).join('')}
        <small class="muted">${t('키·토큰은 이 화면에만 있다가 CLI 설정 파일에 바로 저장돼요. AI에게는 보내지 않아요.')}</small></div>` : ''}
      <div class="section">
        <div class="section-h mn-sh"><h2>${t('서버 설정')}</h2>
          <div class="mn-ed-head">
            ${inline ? `<button type="button" class="btn sm ghost" id="mnclearform" ${isDirectDirty() ? '' : 'hidden'}>${glyph('refresh')}${t('초기화')}</button>` : ''}
            <div class="seg mn-edtabs">
              <button type="button" data-edtab="form" class="${editTab === 'form' ? 'on' : ''}">${t('양식')}</button>
              <button type="button" data-edtab="json" class="${editTab === 'json' ? 'on' : ''}">JSON</button>
            </div>
          </div>
        </div>
        <div class="card mn-editor">
          ${editTab === 'form' ? `<div class="sk-form">
            <label class="field"><span>${t('서버 이름')}</span><input id="mnname" value="${esc(f.name)}" placeholder="my-server" autocomplete="off" spellcheck="false" autocapitalize="off"><small class="muted">${t('영어·숫자·-·_ · 에이전트가 이 이름으로 서버를 불러요')}</small></label>
            <div class="field"><span>${t('연결 방식')}</span>
              <div class="seg mn-trp">
                <button type="button" data-trp="stdio" class="${f.transport === 'stdio' ? 'on' : ''}">${t('로컬 실행')}</button>
                <button type="button" data-trp="http" class="${f.transport === 'http' ? 'on' : ''}">HTTP</button>
                <button type="button" data-trp="sse" class="${f.transport === 'sse' ? 'on' : ''}">SSE</button>
              </div>
            </div>
            <label class="field"><span>${http ? t('서버 URL') : t('실행 명령')}</span><input id="mntarget" class="mono" value="${esc(f.target)}" placeholder="${http ? 'https://example.com/mcp' : 'npx -y @scope/server'}" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
            <div class="field"><span>${http ? t('HTTP 헤더') : t('환경 변수')}</span>
              <div class="mn-kvs" id="mnkvs">${rows.map(kvRowHtml).join('')}</div>
              <button type="button" class="btn sm ghost" id="mnkvadd" style="align-self:flex-start">${ICON.plus}${http ? t('헤더 추가') : t('환경 변수 추가')}</button>
              ${inputs.length ? `<small class="muted">${t('{{KEY}}는 위 “입력할 값”으로 바뀌어요')}</small>` : ''}
            </div>
          </div>` : `<div class="sk-form">
            <label class="field"><span>${t('서버 이름')}</span><input id="mnname" value="${esc(f.name)}" placeholder="my-server" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
            <label class="field"><span>${t('서버 설정 JSON')}</span>
              <textarea id="mnjson" class="sk-text mono" rows="10" spellcheck="false" aria-describedby="mnjsonerr">${esc(jsonDraft?.text ?? mcpFormToJson(f))}</textarea>
              <small class="muted" id="mnjsonerr">${isEdit ? t('••• 로 표시된 항목은 기존 비밀 값을 그대로 유지해요. 값을 바꾸려면 새 값을 입력하세요.') : t('Cursor·Claude Desktop용 mcpServers JSON이나 command/args/env, url/headers 형식을 그대로 붙여넣거나 편집할 수 있어요.')}</small>
            </label>
          </div>`}
        </div>
        ${mcpLauncher(f.target) && !http ? `<p class="small muted" style="margin-top:6px">${t('처음 실행하면 패키지를 내려받느라 테스트가 1분쯤 걸릴 수 있어요.')}</p>` : ''}
      </div>
      <div class="section">
        <div class="section-h"><h2>${t('연결 확인')}</h2><button type="button" class="btn sm" id="mnprobe">${glyph('play')}${t('연결 테스트')}</button></div>
        <div id="mnprobeout">${S.probe ? mcpProbeCardHtml(S.probe, { showAiFix: !isEdit }) : `<p class="small muted" style="margin:0 2px">${t('저장하기 전에 실제 서버 응답과 도구 목록을 미리 확인해볼 수 있어요.')}</p>`}</div>
      </div>
      ${isEdit ? `<div class="section">
        <div class="section-h"><h2>${t('저장 위치')}</h2></div>
        <div class="card sk-path">
          <div class="t" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tool-badge ${S.edit.tool}">${TOOL[S.edit.tool].name}</span><code>${esc(S.edit.file || '')}</code></div>
          <span class="small muted">${S.edit.projectShort ? t('{p} 프로젝트 설정을 수정해요 (기존 파일은 백업해둬요)', { p: esc(S.edit.projectShort) }) : t('전역 설정을 수정해요 (기존 파일은 백업해둬요)')}</span>
        </div>
      </div>
      <div class="section pact sk-actions">
        <button type="button" class="btn primary" id="mnsaveedit">${t('저장')}</button>
        <a class="btn ghost" href="#/mcp/${encodeURIComponent(S.editId)}">${t('취소')}</a>
      </div>` : `<div class="section">
        <div class="section-h"><h2>${t('어디에 넣을까요?')}</h2></div>
        ${whereHtml()}
        <div style="margin-top:10px">${toolChecks()}</div>
        <div class="card sk-path" id="mnplan" style="margin-top:10px"></div>
      </div>
      <div class="section">
        <details class="card mn-adv" id="mnprevwrap"><summary><b>${t('CLI별로 들어갈 설정 미리보기')}</b><span class="small muted">${t('형식 확인')}</span></summary>
          <div class="mn-advb"><div id="mnprev"><div class="skeleton" style="height:60px"></div></div></div>
        </details>
      </div>
      <div class="section">
        <details class="card mn-adv"><summary><b>${t('AI에게 설정 수정 요청하기')}</b><span class="small muted">${t('선택')}</span></summary>
          <div class="mn-advb">
            <textarea id="mnfb" class="sk-text" rows="2" placeholder="${esc(t('예: 읽기 전용으로 해줘 / 원격 서버 말고 로컬로 / 다른 패키지로'))}">${esc(S.feedback || '')}</textarea>
            <div class="pact" style="margin-top:8px"><button type="button" class="btn sm" id="mnrefine">${glyph('spark')}${t('AI로 고치기')}</button></div>
          </div>
        </details>
      </div>
      <div class="section pact sk-actions">
        <button type="button" class="btn primary" id="mninstall">${t('테스트 후 등록')}</button>
        <button type="button" class="btn" id="mninstallfast">${t('바로 등록')}</button>
      </div>`} `;

    $('#mnbackstep', root) && ($('#mnbackstep', root).onclick = () => goAsk());
    const clearFormBtn = $('#mnclearform', root);
    const syncClearBtn = () => { if (inline && clearFormBtn) clearFormBtn.hidden = !isDirectDirty(); };
    clearFormBtn && (clearFormBtn.onclick = () => resetForm(redraw));

    const probeButton = $('#mnprobe', root), probeOut = $('#mnprobeout', root);
    const defaultProbeHint = `<p class="small muted" style="margin:0 2px">${t('저장하기 전에 실제 서버 응답과 도구 목록을 미리 확인해볼 수 있어요.')}</p>`;
    let probeSerial = 0;
    const resetProbeButton = () => {
      probeButton.disabled = false;
      probeButton.innerHTML = `${glyph('play')}${t('연결 테스트')}`;
    };
    const invalidateProbe = () => {
      const had = Boolean(S.probe || probeButton.disabled);
      probeSerial++;
      S.probe = null;
      if (had) {
        probeOut.innerHTML = defaultProbeHint;
        if (probeButton.disabled) resetProbeButton();
      }
      syncClearBtn();
    };

    // Eye toggle on password inputs
    $$('[data-eye]', root).forEach((b) => (b.onclick = () => {
      const inp = b.previousElementSibling;
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      b.innerHTML = glyph(show ? 'eyeOff' : 'eye');
    }));

    // Guided inputs
    $$('[data-in]', root).forEach((el) => (el.oninput = () => {
      const i = inputs.find((x) => x.key === el.dataset.in);
      if (i?.secret) secrets[i.key] = el.value; else S.values[el.dataset.in] = el.value;
      invalidateProbe();
      keep();
      if (i?.secret) drawPlan(); else schedulePreview();
    }));

    // Form / JSON mode switcher
    $$('[data-edtab]', root).forEach((b) => (b.onclick = () => {
      S.editTab = b.dataset.edtab;
      if (S.editTab === 'form') invalidJson = null;
      keep(); redraw();
    }));

    // Name field (in both form and json modes)
    const nameEl = $('#mnname', root);
    if (nameEl) {
      nameEl.oninput = (e) => { f.name = e.target.value; invalidateProbe(); keep(); drawPlan(); schedulePreview(); };
      nameEl.onblur = (e) => {
        const c = e.target.value.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
        if (c !== e.target.value) { e.target.value = c; f.name = c; invalidateProbe(); keep(); drawPlan(); }
      };
    }

    if (editTab === 'form') {
      $$('[data-trp]', root).forEach((b) => (b.onclick = () => { f.transport = b.dataset.trp; invalidateProbe(); keep(); redraw(); }));
      $('#mntarget', root).oninput = (e) => { f.target = e.target.value; invalidateProbe(); keep(); schedulePreview(); };

      const syncRows = () => {
        f.pairs = mcpRowsToPairs(rows, http);
        invalidateProbe();
        keep();
        drawPlan();
        schedulePreview();
      };
      const bindKvs = () => {
        $$('[data-kvk]', root).forEach((el) => (el.oninput = () => { rows[+el.dataset.kvk].key = el.value; syncRows(); }));
        $$('[data-kvv]', root).forEach((el) => (el.oninput = () => {
          const r = rows[+el.dataset.kvv];
          r.value = el.value;
          if (el.value) r.kept = false;
          const badge = el.parentElement?.querySelector('.mn-kept');
          if (badge) badge.hidden = Boolean(el.value);
          syncRows();
        }));
        $$('[data-kvrm]', root).forEach((b) => (b.onclick = () => {
          rows.splice(+b.dataset.kvrm, 1);
          f.pairs = mcpRowsToPairs(rows, http);
          invalidateProbe();
          keep();
          redraw();
        }));
      };
      bindKvs();
      $('#mnkvadd', root).onclick = () => {
        rows.push({ key: '', value: '', kept: false, secret: false });
        $('#mnkvs', root).insertAdjacentHTML('beforeend', kvRowHtml(rows[rows.length - 1], rows.length - 1));
        bindKvs();
        $(`[data-kvk="${rows.length - 1}"]`, root)?.focus();
      };
    } else {
      const jsonEl = $('#mnjson', root);
      const errEl = $('#mnjsonerr', root);
      const showJsonStatus = (error) => {
        jsonEl.setCustomValidity(error);
        jsonEl.setAttribute('aria-invalid', String(Boolean(error)));
        errEl.classList.toggle('warn-text', Boolean(error));
        errEl.textContent = error || t('형식이 올바르게 반영됐어요');
      };
      if (jsonDraft) showJsonStatus(jsonDraft.error);
      jsonEl.oninput = () => {
        let next;
        try {
          next = mcpJsonToForm(jsonEl.value, f);
        } catch (e) {
          invalidJson = { form: f, text: jsonEl.value, error: e.message };
          showJsonStatus(e.message);
          invalidateProbe();
          return;
        }
        invalidJson = null;
        Object.assign(f, next);
        if (nameEl && next.name && nameEl.value !== next.name) nameEl.value = next.name;
        showJsonStatus('');
        invalidateProbe();
        keep(); drawPlan(); schedulePreview();
      };
    }

    // Inline live probe
    const bindProbeFix = () => {
      $('#mnprobefix', root) && ($('#mnprobefix', root).onclick = () => {
        const p = S.probe;
        if (!p) return;
        const txt = [`test: ${p.status}${p.error ? ` — ${p.error}` : ''}${p.hint ? ` (${p.hint})` : ''}`, p.log ? `server output:\n${p.log}` : ''].filter(Boolean).join('\n');
        askFix(txt);
      });
    };
    bindProbeFix();
    probeButton.onclick = async () => {
      if (!validateBasic(root)) return;
      const miss = missingInputs();
      if (miss.length) { toast(t('{name}을(를) 입력해주세요', { name: miss[0].label }), true); $(`[data-in="${miss[0].key}"]`, root)?.focus(); return; }
      const id = ++probeSerial;
      const { scope, project } = S;
      const isCurrent = () => alive() && probeButton.isConnected && id === probeSerial && scope === S.scope && project === S.project;
      probeButton.disabled = true; probeButton.innerHTML = `<span class="spinner sm"></span>${t('테스트 중…')}`;
      probeOut.innerHTML = `<p class="small muted" style="margin:0 2px">${t('서버를 실행해서 도구 목록을 받아보는 중…')}</p>`;
      try {
        const r = await api('/api/mcp/probe', { body: { ...ctx(), form: S.draft.form, values: values(), editId: S.editId || '', keepKeys: S.edit?.secretKeys || [] } });
        if (!isCurrent()) return;
        S.probe = r; keep(); syncClearBtn();
        probeOut.innerHTML = mcpProbeCardHtml(r, { showAiFix: !isEdit });
        bindProbeFix();
      } catch (e) {
        if (!isCurrent()) return;
        probeOut.replaceChildren(); toast(e.message, true);
      } finally {
        if (isCurrent()) resetProbeButton();
      }
    };

    if (isEdit) {
      $('#mnsaveedit', root).onclick = async () => {
        if (!validateBasic(root)) return;
        const b = $('#mnsaveedit', root);
        b.disabled = true; b.innerHTML = `<span class="spinner sm"></span>${t('저장하는 중…')}`;
        try {
          const r = await api('/api/mcp/update', { body: { id: S.editId, form: S.draft.form, values: values(), keepKeys: S.edit?.secretKeys || [] } });
          if (!alive()) return;
          clearSession();
          toast(t('{name} 설정을 저장했어요', { name: r.name }));
          location.hash = `#/mcp/${encodeURIComponent(r.id)}`;
        } catch (e) {
          if (alive()) toast(e.message, true);
          b.disabled = false; b.textContent = t('저장');
        }
      };
    } else {
      $('#mnfb', root).oninput = (e) => { S.feedback = e.target.value; keep(); };
      bindWhere(redraw);
      bindToolChecks(root, redraw);
      $('#mnrefine', root).onclick = () => askFix('');
      $('#mninstall', root).onclick = () => install(false);
      $('#mninstallfast', root).onclick = () => install(true);
      drawPlan();
      $('#mnprevwrap', root).ontoggle = (e) => { if (e.target.open) drawPreview(); };
      if ($('#mnprevwrap', root).open) drawPreview();
    }
  }
  function drawReview() {
    drawConfigEditor(v, { inline: false, redraw: drawReview });
  }

  let prevSerial = 0, prevTimer = null;
  async function drawPreview() {
    const box = $('#mnprev', v);
    if (!box || (box.closest('details') && !box.closest('details').open)) return;
    const id = ++prevSerial;
    try {
      const r = await api('/api/mcp/preview', { body: { ...ctx(), form: S.draft.form, values: { ...S.values } } });
      if (!alive() || id !== prevSerial) return;
      box.innerHTML = r.items.map((x, i) => `<details class="card mn-prev" ${i === 0 ? 'open' : ''}><summary><span class="tool-badge ${x.tool}">${TOOL[x.tool].name}</span>${x.file ? `<code>${esc(x.file)}</code>` : ''}${x.error ? `<span class="flag err">${t('넣을 수 없어요')}</span>` : x.problems.length ? `<span class="flag err">${t('형식 오류')}</span>` : `<span class="flag ok">${t('형식 확인')}</span>`}</summary>
        ${x.error ? `<p class="small warn-text">${esc(x.error)}</p>` : `${x.command ? `<p class="small muted">${t('Claude Code 명령으로 넣어요:')}</p><pre class="mn-code">${esc(x.command)}</pre><p class="small muted">${t('→ 들어가는 내용')}</p>` : ''}<pre class="mn-code">${esc(x.text)}</pre>${x.problems.length ? `<p class="small warn-text">${esc(x.problems.join(', '))}</p>` : ''}`}</details>`).join('') || `<span class="small muted">${t('추가할 CLI를 하나 이상 골라주세요')}</span>`;
    } catch (e) { if (alive() && id === prevSerial) box.innerHTML = `<p class="small muted">${esc(e.message)}</p>`; }
  }
  const schedulePreview = () => { clearTimeout(prevTimer); prevTimer = setTimeout(drawPreview, 400); };

  // ---- install progress / result (zero emojis — crisp SVG glyphs)
  const ST_ICON = {
    ok: glyph('checkCircle', 'st-ok'),
    warn: glyph('alert', 'st-warn'),
    fail: glyph('xCircle', 'st-err'),
    run: '<span class="spinner sm"></span>',
    wait: glyph('circle', 'st-mute'),
    skip: glyph('minusCircle', 'st-mute'),
  };
  const probeLine = (p) => {
    if (!p) return '';
    if (p.status === 'ok') return t('연결됐어요 · 도구 {n}개{server} · {s}', { n: p.tools.length, server: p.server?.name ? ` · ${p.server.name}${p.server.version ? ` ${p.server.version}` : ''}` : '', s: fmtDur(p.ms || 0) });
    if (p.status === 'auth') return t('서버는 응답했어요 · 처음 쓸 때 로그인이 필요해요');
    return `${p.error || t('연결 실패')}${p.hint ? ` — ${p.hint}` : ''}`;
  };
  const toolState = (x, probe) => {
    if (!x.write) return 'wait';
    if (!x.write.ok) return 'fail';
    if (!x.verify) return 'run';
    if (x.verify.status !== 'ok') return x.verify.status;
    return probe?.status === 'fail' ? 'warn' : 'ok';
  };
  function stepsHtml(j) {
    const p = j.probe;
    const stepP = !p ? 'run' : p.status === 'ok' ? 'ok' : p.status === 'auth' ? 'warn' : 'fail';
    const rows = j.results.map((x) => {
      const st = j.status === 'probe-failed' ? 'skip' : toolState(x, p);
      const detail = !x.write ? (j.status === 'probe-failed' ? t('테스트에 실패해서 등록하지 않았어요') : t('기다리는 중')) : !x.write.ok ? x.write.error
        : x.verify ? x.verify.detail : t('{tool}에게 확인하는 중…', { tool: TOOL[x.tool].name });
      return `<div class="mn-step"><span class="st">${ST_ICON[st] || ''}</span><div class="l"><b><span class="tool-badge ${x.tool}">${TOOL[x.tool].name}</span>${x.write?.replaced ? ` <span class="flag">${t('기존 설정을 바꿨어요')}</span>` : ''}</b>
        ${x.write?.file ? `<code>${esc(x.write.file)}</code>` : ''}<span class="small ${st === 'fail' ? 'warn-text' : 'muted'}">${esc(detail || '')}${x.verify?.how === 'file' && x.verify.status === 'ok' ? ` · ${t('설정 파일로 확인')}` : ''}</span></div></div>`;
    }).join('');
    return `<div class="mn-step"><span class="st">${ST_ICON[stepP]}</span><div class="l"><b>${t('연결 테스트')}</b><span class="small ${stepP === 'fail' ? 'warn-text' : 'muted'}">${p ? esc(probeLine(p)) : t('서버를 실행해서 도구 목록을 받아보는 중…')}</span>
      ${p?.tools?.length ? `<div class="mn-tools">${p.tools.slice(0, 40).map((n) => `<code>${esc(n)}</code>`).join('')}${p.tools.length > 40 ? `<span class="small muted">+${p.tools.length - 40}</span>` : ''}</div>` : ''}
      ${p?.log && p.status !== 'ok' ? `<details class="jdetails"><summary>${t('자세한 로그')}</summary><pre class="jlog">${esc(p.log)}</pre></details>` : ''}</div></div>${rows}`;
  }
  function drawSteps() {
    const box = $('#mnsteps', v);
    if (box && S.result) box.innerHTML = stepsHtml(S.result);
    const cbtn = $('#mncancelinst', v);
    if (cbtn) cbtn.hidden = Boolean(S.result?.step && S.result.step !== 'probe');
  }

  function drawInstalling() {
    const canCancel = !S.result?.step || S.result.step === 'probe';
    v.innerHTML = `<div class="section"><div class="card jobbox mn-run">
        <div class="jhead"><div class="spinner"></div><div class="jt"><b>${t('{name} 등록하고 테스트하는 중…', { name: esc(S.draft.form.name) })}</b><span class="jsub">${t('서버를 직접 실행해 보고, CLI마다 등록한 뒤 잘 보이는지 확인해요')}</span></div><span class="jtime" id="mntime">0:00</span></div>
        <div id="mnsteps" class="mn-steps">${S.result ? stepsHtml(S.result) : ''}</div>
        <div class="pact" id="mncancelinst" ${canCancel ? '' : 'hidden'} style="margin-top:10px"><button type="button" class="btn sm ghost" id="mncancelinstbtn">${t('취소')}</button></div>
      </div></div>`;
    tick($('#mntime'));
    $('#mncancelinstbtn', v).onclick = async () => {
      if (!S.job) return;
      const jobId = S.job.id, back = S.job.back || 'review';
      const b = $('#mncancelinstbtn', v);
      b.disabled = true;
      const r = await api(`/api/mcp/jobs/${jobId}/cancel`, { body: {} }).catch(() => ({ ok: false }));
      if (!alive() || S.job?.id !== jobId) return;
      if (r?.ok) {
        S.stage = back; S.job = null;
        enterReview();
      }
      else { b.disabled = false; }
    };
    runPoll();
  }

  const failureText = (j) => [
    `test: ${j.probe?.status || '?'}${j.probe?.error ? ` — ${j.probe.error}` : ''}${j.probe?.hint ? ` (${j.probe.hint})` : ''}`,
    j.probe?.log ? `server output:\n${j.probe.log}` : '',
    ...j.results.filter((x) => x.write && (!x.write.ok || (x.verify && x.verify.status !== 'ok'))).map((x) => `${TOOL[x.tool].name}: ${x.write.ok ? x.verify.detail : `write failed — ${x.write.error}`}`),
  ].filter(Boolean).join('\n');

  function drawResult() {
    const j = S.result, d = S.draft;
    const out = mcpOutcome(j);
    const okTools = j.results.filter((x) => x.write?.ok).map((x) => x.tool);
    const tryTool = okTools.find((x) => installed.includes(x));
    const cwd = j.where?.project || '';
    const tries = d.tryPrompts?.length ? d.tryPrompts : [`${mcpText(j.name)} `];
    const head = j.status === 'probe-failed' ? `${glyph('xCircle', 'inl st-err')}${t('연결 테스트에 실패해서 아직 아무 데도 등록하지 않았어요')}`
      : out === 'ok' ? `${glyph('checkCircle', 'inl st-ok')}${t('{name} 연결됐어요', { name: esc(j.name) })}`
      : out === 'auth' ? `${glyph('key', 'inl st-warn')}${t('{name} 등록했어요 · 처음 쓸 때 로그인이 필요해요', { name: esc(j.name) })}`
      : `${glyph('alert', 'inl st-warn')}${t('{name} 등록했지만 확인할 게 있어요', { name: esc(j.name) })}`;
    const auth = j.probe?.status === 'auth' || j.results.some((x) => x.verify?.code === 'auth');
    const configProblem = j.status === 'probe-failed' || j.probe?.status === 'fail' || j.results.some((x) => (x.write && !x.write.ok) || x.verify?.status === 'fail');
    const trustWarn = j.results.some((x) => x.verify?.code === 'trust');
    v.innerHTML = `<div class="section"><div class="card sk-done">
        <b class="sk-done-h">${head}</b>
        <span class="small muted">${j.where?.scope === 'project' ? t('{p} 프로젝트에서만', { p: esc(j.where.project) }) : t('모든 폴더 (전역)')}${j.forced ? ` · ${t('테스트 실패를 무시하고 등록함')}` : ''}</span>
        <div class="mn-steps">${stepsHtml(j)}</div>
        ${(j.warnings || []).map((w) => `<span class="small warn-text">${glyph('alert', 'inl')}${t('{file}은(는) git이 무시하지 않아요. 커밋하면 키·토큰이 같이 올라가요 — .gitignore에 넣는 걸 권해요', { file: esc(w.file) })}</span>`).join('')}
        ${auth && j.status === 'done' ? `<div class="card sk-notes"><b>${t('로그인하는 법')}</b><ul>
          ${okTools.includes('claude') ? `<li>${t('Claude Code: 터미널에서 claude → /mcp → {name} 골라서 로그인', { name: esc(j.name) })}</li>` : ''}
          ${okTools.includes('codex') ? `<li>${t('Codex: 터미널에서 {cmd}', { cmd: `<code>codex mcp login ${esc(j.name)}</code>` })}</li>` : ''}
          ${okTools.some((x) => !['claude', 'codex'].includes(x)) ? `<li>${t('다른 CLI는 처음 쓸 때 로그인 창이 떠요')}</li>` : ''}</ul></div>` : ''}
      </div></div>
      ${configProblem ? `<div class="section pact sk-actions">
        <button type="button" class="btn primary" id="mnedit">${glyph('edit')}${t('설정 직접 고치기')}</button>
        <button type="button" class="btn" id="mnfix">${glyph('spark')}${t('AI에게 고쳐 달라고 하기')}</button>
        ${j.status === 'probe-failed' ? `<button type="button" class="btn ghost" id="mnforce">${t('그래도 등록')}</button>` : `<button type="button" class="btn ghost" id="mnretry">${t('다시 테스트')}</button>`}
      </div>` : out !== 'ok' ? `<div class="section pact sk-actions">
        ${trustWarn ? `<button type="button" class="btn primary" id="mntrustfix">${t('Codex에서 이 폴더를 신뢰하고 다시 확인')}</button>` : ''}
        <button type="button" class="btn ${trustWarn ? '' : 'primary'}" id="mnretry">${t('다시 확인')}</button>
      </div>` : ''}
      ${tryTool && j.status === 'done' && out !== 'fail' ? `<div class="section"><div class="section-h"><h2>${t('바로 써보기')}</h2></div><div class="card list">
        ${tries.map((p, i) => `<button type="button" class="opt-row" data-try="${i}"><span class="oi">${glyph('spark')}</span><div class="l"><b>${esc(p)}</b><span>${t('{tool} 새 채팅이 열려요 · {where}', { tool: TOOL[tryTool].name, where: esc(cwd || t('기본 작업 폴더')) })}</span></div><span>›</span></button>`).join('')}
        </div><p class="small muted">${t('새로 시작하는 세션부터 이 MCP를 불러와요.')}</p></div>` : ''}
      <div class="section pact sk-actions"><a class="btn ghost" href="#/mcp">${t('MCP 목록')}</a><button type="button" class="btn ghost" id="mnagain">${t('다른 MCP 추가')}</button>${fromProject ? `<a class="btn ghost" href="#/p/${encodeURIComponent(fromProject)}">${t('프로젝트로 돌아가기')}</a>` : fromSetup ? `<a class="btn ghost" href="#/setup">${t('설정으로 돌아가기')}</a>` : ''}</div>`;
    $('#mnfix', v) && ($('#mnfix', v).onclick = () => askFix(failureText(j)));
    $('#mnedit', v) && ($('#mnedit', v).onclick = () => enterReview());
    $('#mnforce', v) && ($('#mnforce', v).onclick = () => { if (confirm(t('연결 테스트에 실패했지만 그래도 CLI 설정에 넣을까요? (예: 아직 켜지 않은 앱의 서버)'))) install(true); });
    $('#mnretry', v) && ($('#mnretry', v).onclick = () => install(false));
    $('#mntrustfix', v) && ($('#mntrustfix', v).onclick = () => {
      if (!confirm(t('Codex에서 {p} 폴더를 신뢰한다고 표시할까요? Codex가 이 폴더의 설정·훅을 따르게 돼요.', { p: j.where.project }))) return;
      S.trustCodex = S.project || j.where?.project || ''; keep(); install(false);
    });
    $$('[data-try]', v).forEach((b) => (b.onclick = () => { clearSession(); skTry(tryTool, tries[+b.dataset.try], cwd); }));
    $$('.sk-actions a', v).forEach((a) => a.addEventListener('click', () => clearSession()));
    $('#mnagain', v).onclick = () => {
      clearSession();
      const target = buildStepHash('');
      if (location.hash !== target) location.hash = target;
      else { S = fresh(); keep(); draw(); }
    };
  }

  let shownStage = null;
  function draw() {
    clearInterval(timer);
    if (shownStage && shownStage !== S.stage) setPageScrollY(0);
    shownStage = S.stage;
    if (S.stage === 'submitting') {
      if (pendingMcpInstall?.state !== S) {
        S.error ||= t('등록 요청 결과를 받지 못했어요. 다시 시도하기 전에 MCP 목록을 확인해주세요.');
        enterReview();
        return;
      }
      v.innerHTML = `<div class="section"><div class="card jobbox" role="status">
        <div class="jhead"><div class="spinner"></div><div class="jt"><b>${t('MCP 등록 요청을 보내는 중…')}</b></div></div>
      </div></div>`;
    } else if (S.stage === 'writing' && S.job) drawWriting();
    else if (S.stage === 'installing' && S.job) drawInstalling();
    else if (S.stage === 'review' && S.draft?.form) drawReview();
    else if (S.stage === 'result' && S.result && S.draft?.form) drawResult();
    else {
      S.stage = 'ask';
      if (!directEntry && location.hash.includes('step=config')) history.replaceState(history.state, '', buildStepHash(''));
      drawAsk();
    }
    syncBack();
  }
  draw();
  if (pendingInstall) watchInstall(pendingInstall);
}
/** ok: test passed and every CLI sees it · auth: needs sign-in · fail / partial otherwise. */
function mcpOutcome(j) {
  if (!j || j.status !== 'done') return 'fail';
  const w = j.results.filter((x) => x.write);
  if (!w.length || w.every((x) => !x.write.ok)) return 'fail';
  if (j.probe?.status === 'fail' || w.some((x) => !x.write.ok || x.verify?.status === 'fail')) return 'partial';
  if (j.probe?.status === 'auth' || w.some((x) => x.verify?.code === 'auth')) return 'auth';
  return w.every((x) => x.verify?.status === 'ok') ? 'ok' : 'partial';
}

/** "Which MCP servers does each CLI load here?" — used on the project page and in the chat sheet. */
/** `pick` keeps only some servers (e.g. project-only ones); with `hideEmpty`, CLIs left with none are skipped. */
function mcpEffectiveHtml(d, { session = false, only, pick = null, hideEmpty = false } = {}) {
  const tools = Object.entries(d.tools).filter(([k]) => !only || k === only);
  const html = tools.map(([tool, x]) => {
    const list = pick ? x.servers.filter(pick) : x.servers;
    if (hideEmpty && !list.length) return '';
    const on = list.filter((s) => s.enabled === true);
    const rest = list.filter((s) => s.enabled !== true);
    const ordered = [...on, ...rest];
    const mine = ordered.filter(isMyMcp);
    const sys = ordered.filter((s) => !isMyMcp(s));
    const sysUsed = sys.filter((s) => (session ? s.sessionUses : s.uses)).length;
    const rowsHtml = !pick && sys.length
      ? `${mine.length ? `<div class="card list">${mine.map((s) => mcpRow(s, { session, here: true, showOrigin: true })).join('')}</div>` : ''}
         <details class="ext-fold compact" ${sysUsed || !mine.length ? 'open' : ''}>
           <summary><span class="ef-i">${glyph('layers')}</span><div class="ef-main"><div class="ef-top"><b>${t('자동·기본 제공')}</b><span class="count">${sys.length}</span>${sysUsed ? `<span class="flag run">${t('{n}개 호출', { n: sysUsed })}</span>` : ''}</div></div><span class="ef-chev" aria-hidden="true">›</span></summary>
           <div class="ef-body"><div class="card list">${sys.map((s) => mcpRow(s, { session, here: true, showOrigin: true })).join('')}</div></div>
         </details>`
      : (ordered.length ? `<div class="card list">${ordered.map((s) => mcpRow(s, { session, here: true, showOrigin: true })).join('')}</div>` : '');
    return `<div class="mcp-tool">
      <div class="mcp-th"><span class="tool-badge ${tool}">${TOOL[tool].name}</span><span class="small muted">${on.length ? t('{n}개 불러옴', { n: on.length }) : t('MCP 없음')}${x.checkedAt ? ` · ${t('확인 {when}', { when: ago(x.checkedAt) })}` : ''}</span>
        ${tool === 'claude' ? `<button class="btn sm ghost" data-mcpcheck="${tool}">${t('연결 확인')}</button>` : ''}</div>
      ${rowsHtml}
    </div>`;
  }).join('');
  return html || (hideEmpty ? '' : `<div class="card empty"><b>${t('설치된 CLI가 없어요')}</b></div>`);
}
// A folded block whose open/closed state is remembered per key (the same for every project).
const fold = (key, summary, inner) => `<details class="fold" data-fold="${key}" ${store.get(`fold:${key}`, false) ? 'open' : ''}><summary>${summary}</summary><div class="fold-b">${inner}</div></details>`;
const bindFolds = (root) => $$('details[data-fold]', root).forEach((d) => (d.ontoggle = () => store.set(`fold:${d.dataset.fold}`, d.open)));
// project-only config (Claude local scope, .mcp.json and the like) vs. servers every folder gets
const mcpIsLocal = (s) => s.scope === 'local' || s.scope === 'project';
function bindMcpCheck(el, cwd, reload) {
  $$('[data-mcpcheck]', el).forEach((b) => (b.onclick = async (e) => {
    e.preventDefault();
    b.disabled = true; b.textContent = t('확인 중…');
    try { const r = await api('/api/mcp/check', { body: { tool: b.dataset.mcpcheck, cwd } }); if (r.error) toast(r.error, true); }
    catch (err) { toast(err.message, true); }
    reload();
  }));
}
async function loadProjectMcp(box, cwd, pid = cwd) {
  if (!box) return;
  const draw = async () => {
    try {
      const d = await api(`/api/mcp/effective?cwd=${encodeURIComponent(cwd)}`);
      const all = Object.values(d.tools).flatMap((x) => x.servers);
      const localOn = all.filter((s) => mcpIsLocal(s) && s.enabled === true).length;
      const glob = all.filter((s) => !mcpIsLocal(s));
      const globOn = glob.filter((s) => s.enabled === true).length, globUsed = glob.filter((s) => s.uses).length;
      const localHtml = mcpEffectiveHtml(d, { pick: mcpIsLocal, hideEmpty: true });
      const addHref = `#/mcp/new?project=${encodeURIComponent(pid)}`;
      box.innerHTML = `<div class="section-h"><h2>${t('MCP 서버')}</h2><span class="count">${localOn}</span><a class="more" href="#/mcp">${t('전체 ›')}</a></div>
        ${localHtml
          ? `${localHtml}<a class="btn sm ghost sk-padd" href="${addHref}">${ICON.plus}${t('이 프로젝트용 MCP 추가')}</a>`
          : `<div class="card compact-empty"><span>${t('이 프로젝트 전용 MCP가 없어요')}</span><a class="btn sm ghost" href="${addHref}">+ ${t('추가')}</a></div>`}
        ${glob.length ? fold('pmcp-global', `<b>${t('전역 MCP {n}개', { n: globOn })}</b>${globUsed ? `<span class="flag run">${t('이 프로젝트에서 호출 {n}개', { n: globUsed })}</span>` : ''}<span class="small muted">${t('모든 폴더에서 불러와요')}</span>`, mcpEffectiveHtml(d, { pick: (s) => !mcpIsLocal(s), hideEmpty: true })) : ''}`;
      bindMcpCheck(box, cwd, draw);
      bindFolds(box);
    } catch { box.remove(); }
  };
  await draw();
}
// Project page: the project's own skills up front, the global ones folded away.
function pskRow(s, global = false) {
  const all = (global ? [s.tool] : s.readers).filter((k) => TOOL[k]);
  const mine = all.filter((k) => INSTALLED().includes(k)); // CLIs not on this machine are just noise
  const badges = (mine.length ? mine : all).map((k) => `<span class="tool-badge ${k}">${TOOL[k].name}</span>`).join('');
  return `<a class="srow skrow" href="#/skill/${s.id}">
    <div class="body"><div class="t"><span class="tt">${s.kind === 'command' ? '/' : ''}${esc(s.name)}</span>${s.uses ? `<span class="flag run">${t('{n}회', { n: s.uses })}</span>` : ''}</div>
      ${s.description ? `<div class="p">${esc(s.description)}</div>` : ''}
      <div class="m psk-m">${badges}${global ? `<span>${esc(s.scopeLabel)}</span>` : ''}<span>${s.lastUsed ? t('이 프로젝트에서 마지막 사용 {when}', { when: ago(s.lastUsed) }) : t('이 프로젝트에서 쓴 기록 없음')}</span></div></div></a>`;
}
async function loadProjectSkills(box, p) {
  if (!box) return;
  try {
    const d = await api(`/api/projects/${encodeURIComponent(p.id)}/skills`);
    const usedG = d.global.filter((s) => s.uses).length;
    const addHref = `#/skills/new?project=${encodeURIComponent(p.id)}`;
    box.innerHTML = `<div class="section-h"><h2>${t('스킬')}</h2><span class="count">${d.local.length}</span><a class="more" href="#/skills">${t('전체 ›')}</a></div>
      ${d.local.length
        ? `<div class="card list">${d.local.map((s) => pskRow(s)).join('')}</div><a class="btn sm ghost sk-padd" href="${addHref}">${ICON.plus}${t('이 프로젝트용 스킬 만들기')}</a>`
        : `<div class="card compact-empty"><span>${t('이 프로젝트 전용 스킬이 없어요')}</span><a class="btn sm ghost" href="${addHref}">+ ${t('만들기')}</a></div>`}
      ${d.global.length ? fold('pskills-global', `<b>${t('전역 스킬 {n}개', { n: d.global.length })}</b>${usedG ? `<span class="flag run">${t('이 프로젝트에서 쓰인 것 {n}개', { n: usedG })}</span>` : ''}<span class="small muted">${t('모든 폴더에서 불러와요')}</span>`,
        `<div class="card list">${d.global.map((s) => pskRow(s, true)).join('')}</div>`) : ''}`;
    bindFolds(box);
  } catch { box.remove(); }
}
async function mcpSessionSheet(session) {
  const cwd = session.cwd || session.project;
  const body = `<div id="mcpsheet"><div class="skeleton" style="height:120px"></div></div>`;
  return sheet({
    title: t('이 세션의 MCP'), body,
    onMount: async (el) => {
      const box = $('#mcpsheet', el);
      const draw = async () => {
        try {
          const d = await api(`/api/mcp/effective?cwd=${encodeURIComponent(cwd)}&tool=${session.tool}&session=${encodeURIComponent(`${session.tool}:${session.id}`)}`);
          const x = d.tools[session.tool];
          box.innerHTML = `<p class="small muted" style="margin:0 2px 10px">${t('{name}가 {p} 폴더에서 불러오는 MCP예요', { name: TOOL[session.tool].name, p: esc(shortPath(cwd)) })}${x && !x.tracked ? `<br>${t('이 CLI는 호출 기록을 아직 읽지 못해요')}` : ''}</p>${mcpEffectiveHtml(d, { session: true, only: session.tool })}`;
          bindMcpCheck(box, cwd, draw);
        } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
      };
      draw();
    },
  });
}

// ---------------------------------------------------------------- CLEANUP / TRASH
async function viewCleanup() {
  const v = shell({ title: t('세션 정리'), fab: false, refresh: false });
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:300px"></div></div>';
  const d = await api('/api/cleanup');
  const REASON = { '테스트 폴더': t('테스트용 폴더에서 만든 세션'), '짧은 한마디': t('"hi" 같은 한 줄로 끝난 대화'), '빈 대화': t('대화 내용이 거의 없음'), '테스트 메시지': t('AI가 테스트로 보낸 메시지'), '자동 실행': t('스크립트·다른 AI가 CLI로 호출한 세션') };
  const order = [t('테스트 폴더'), t('테스트 메시지'), t('짧은 한마디'), t('빈 대화'), t('자동 실행')];
  const sel = new Set(d.items.filter((s) => s.reason !== t('자동 실행')).map((s) => s.key));
  const groups = order.map((r) => [r, d.items.filter((s) => s.reason === r)]).filter(([, l]) => l.length);
  const shown = {};
  const draw = () => {
    $('#cl').innerHTML = groups.length ? groups.map(([r, list]) => {
      const n = shown[r] || 30;
      const all = list.every((s) => sel.has(s.key));
      return `<div class="section"><div class="section-h"><label class="ck"><input type="checkbox" data-all="${r}" ${all ? 'checked' : ''}><h2>${t(r)}</h2></label><span class="count">${list.length}</span></div>
        <p class="small muted" style="margin:-4px 2px 8px">${REASON[r]}${r === t('자동 실행') ? t(' · 목록에서만 빼려면 「숨기기」, 지우면 프로젝트 활동 기록에서도 빠져요') : ''}</p>
        <div class="card list">${list.slice(0, n).map((s) => `<label class="srow ckrow"><input type="checkbox" data-k="${esc(s.key)}" ${sel.has(s.key) ? 'checked' : ''}>
          <div class="body"><div class="t"><span class="tt">${esc(s.title)}</span></div><div class="m"><span class="tool-badge ${esc(s.tool)}">${esc(toolOf(s.tool).name)}</span><span>${esc(projectName(s.project || s.cwd))}</span><span>· ${ago(s.updated)}</span></div></div></label>`).join('')}
        ${list.length > n ? `<button class="btn block ghost" data-more="${r}">${t('{n}개 더 보기', { n: list.length - n })}</button>` : ''}</div></div>`;
    }).join('') : `<div class="empty" style="padding-top:20vh"><b>${t('정리할 세션이 없어요 ✨')}</b></div>`;
    $('#clbar').hidden = !sel.size;
    $('#clcount').textContent = sel.size;
    $$('[data-k]', v).forEach((c) => (c.onchange = () => { c.checked ? sel.add(c.dataset.k) : sel.delete(c.dataset.k); draw(); }));
    $$('[data-all]', v).forEach((c) => (c.onchange = () => { for (const s of d.items.filter((x) => x.reason === c.dataset.all)) c.checked ? sel.add(s.key) : sel.delete(s.key); draw(); }));
    $$('[data-more]', v).forEach((b) => (b.onclick = () => { shown[b.dataset.more] = (shown[b.dataset.more] || 30) + 200; draw(); }));
  };
  v.innerHTML = `<div id="cl"></div><div class="bulkbar" id="clbar" hidden><span>${t('{n}개 선택', { n: '<b id="clcount">0</b>' })}</span><button class="btn sm" id="clhide">${t('숨기기')}</button><button class="btn primary danger-fill" id="cldo">${t('휴지통으로')}</button></div>`;
  draw();
  $('#clhide').onclick = async () => {
    $('#clhide').disabled = true;
    if (await hideMany([...sel])) render();
    else $('#clhide').disabled = false;
  };
  $('#cldo').onclick = async () => {
    const keys = [...sel];
    const ok = await pick(t('{n}개 세션을 휴지통으로 옮길까요?', { n: keys.length }), [{ value: true, label: t('옮기기'), desc: t('30일 안에는 휴지통에서 되살릴 수 있어요'), danger: true }, { value: false, label: t('취소') }]);
    if (!ok) return;
    $('#cldo').disabled = true; $('#cldo').innerHTML = '<div class="spinner"></div>';
    const r = await api('/api/sessions/trash', { body: { keys } });
    toast(t('{n}개를 휴지통으로 옮겼어요', { n: r.moved }) + (r.errors.length ? ` · ${t('{n}개는 건너뜀', { n: r.errors.length })}` : ''));
    render();
  };
}

async function viewTrash() {
  const v = shell({ title: t('휴지통'), fab: false });
  const d = await api('/api/trash');
  if (!v.isConnected) return;
  v.innerHTML = d.items.length ? `
    <p class="small muted" style="margin:4px 2px 12px">${t('지운 지 30일이 지나면 완전히 삭제돼요')}</p>
    <div class="card list">${d.items.map((s) => `<div class="srow"><div class="tool-avatar ${esc(s.tool)}">${esc(toolOf(s.tool).short)}</div>
      <div class="body"><div class="t"><span class="tt">${esc(s.title || s.id)}</span></div><div class="m"><span>${esc(projectName(s.project || ''))}</span><span>· ${t('{when} 지움', { when: ago(s.deletedAt) })}</span></div></div>
      <button class="btn sm" data-restore="${esc(s.key)}">${t('되살리기')}</button></div>`).join('')}</div>
    <button class="btn block ghost danger" id="tempty" style="margin-top:16px">${t('휴지통 비우기 ({n}개 완전 삭제)', { n: d.items.length })}</button>`
    : `<div class="empty" style="padding-top:20vh"><b>${t('휴지통이 비어 있어요')}</b></div>`;
  $$('[data-restore]', v).forEach((b) => (b.onclick = async () => { await api('/api/trash/restore', { body: { keys: [b.dataset.restore] } }); toast(t('되살렸어요')); render(); }));
  $('#tempty') && ($('#tempty').onclick = async () => {
    const ok = await pick(t('휴지통을 비울까요?'), [{ value: true, label: t('{n}개 완전 삭제', { n: d.items.length }), desc: t('되돌릴 수 없어요'), danger: true }, { value: false, label: t('취소') }]);
    if (!ok) return;
    await api('/api/trash/empty', { method: 'POST' }); toast(t('비웠어요')); render();
  });
}

async function trashOne(s, after) {
  const ok = await pick(t('「{title}」을(를) 휴지통으로 옮길까요?', { title: s.title }), [{ value: true, label: t('휴지통으로'), desc: t('30일 안에는 되살릴 수 있어요'), danger: true }, { value: false, label: t('취소') }]);
  if (!ok) return false;
  const r = await api('/api/sessions/trash', { body: { keys: [`${s.tool}:${s.id}`] } });
  if (r.errors.length) { toast(r.errors[0], true); return false; }
  toast(t('휴지통으로 옮겼어요'));
  after?.();
  return true;
}

// ---------------------------------------------------------------- SETUP (onboarding)
const OS_LABEL = { windows: 'Windows', macos: 'macOS', linux: 'Linux', wsl: 'WSL (Windows Subsystem for Linux)' };

async function viewSetup() {
  const v = shell({ title: t('시작하기'), fab: false, refresh: false, right: `<button class="icon-btn" id="surefresh" aria-label="${t('새로고침')}">${ICON.refresh}</button>` });
  v.classList.add('setup-view');
  v.innerHTML = '<div class="section"><div class="skeleton" style="height:120px"></div></div><div class="section"><div class="skeleton" style="height:320px"></div></div>';
  const st = await api('/api/setup?fresh=1');
  const ok = (b) => `<span class="pill ${b ? 'ok' : 'no'}">${b ? '✓' : '✕'}</span>`;
  const ready = (x) => x.installed && (x.loggedIn || x.optionalLogin);
  const anyReady = st.tools.some(ready);
  const ts = st.tailscale;
  const pcOk = st.node.ok && st.git.installed;
  const phoneOk = Boolean(ts.url);
  const remote = !st.local;
  const steps = [
    ['pc', t('컴퓨터 준비'), pcOk],
    ['ai', t('AI 연결'), anyReady],
    ['mcp', t('도구 붙이기'), null],
    ['phone', t('폰 연결'), phoneOk || remote],
    ['auto', t('자동 시작'), st.autostart.enabled],
  ];
  const stepH = (i, id, title, sub, optional) => `<div class="section-h step-h" id="step-${id}"><h2><span class="stepnum ${steps[i][2] ? 'done' : ''}">${steps[i][2] ? '✓' : i + 1}</span>${title}${optional ? ` <span class="opt">${t('선택')}</span>` : ''}</h2></div>${sub ? `<p class="small muted step-sub">${sub}</p>` : ''}`;

  const LOGIN_LABEL = { claude: t('Claude 계정으로 로그인'), codex: t('ChatGPT 계정으로 로그인'), agy: t('Google 계정으로 로그인') };
  const LOGIN_HINT = {
    claude: t('Pro·Max 구독 계정으로 바로 연결돼요. 버튼을 누르고 「로그인 페이지 열기」에서 승인한 뒤, 화면에 나온 코드를 붙여넣으면 끝이에요. API 키는 필요 없어요.'),
    codex: t('ChatGPT Plus·Pro 계정으로 바로 연결돼요. 로그인 페이지를 열고 화면에 보이는 코드를 입력하면 끝이에요.'),
    agy: t('Google 계정으로 바로 연결돼요. 로그인 페이지를 열어 승인하면 끝이에요.'),
  };
  const toolCard = (x) => {
    const state = !x.installed ? 'missing' : x.loggedIn ? 'ready' : x.optionalLogin ? 'ready' : 'login';
    const badge = x.provider && x.installed ? `<span class="pill ${x.loggedIn ? 'ok' : 'warn'}">${esc(x.provider)}</span>` : state === 'ready' ? `<span class="pill ok">${x.loggedIn ? t('사용 준비 완료') : t('설치됨')}</span>`
      : state === 'login' ? `<span class="pill warn">${x.loginExpired ? t('로그인 만료') : t('로그인 필요')}</span>` : `<span class="pill">${t('설치 안 됨')}</span>`;
    const btns = [];
    if (!x.installed && x.canInstall) btns.push(`<button class="btn sm primary" data-job="install" data-tool="${x.id}">${t('원클릭 설치')}</button>`);
    if (x.installed && !x.loggedIn && x.loginKind !== 'terminal') btns.push(`<button class="btn sm ${state === 'login' ? 'primary' : ''}" data-job="login" data-tool="${x.id}">${LOGIN_LABEL[x.id] || t('구독 계정으로 로그인')}</button>`);
    if (x.installed && compatAction(x).button) btns.push(compatAction(x).button);
    if (x.installed && (x.loggedIn || x.optionalLogin)) btns.push(`<button class="btn sm ghost" data-test="${x.id}">${t('연결 테스트')}</button>`);
    btns.push(`<a class="btn sm ghost" href="${esc(x.docs)}" target="_blank" rel="noopener">${t('문서')} ↗</a>`);
    return `<div class="card setup-tool" data-tool-card="${x.id}">
      <div class="sh"><span class="tool-avatar ${x.id}">${esc(TOOL[x.id]?.short || x.name[0])}</span>
        <div class="st"><b>${esc(x.name)}</b><span>${esc(x.vendor)}${x.version ? ` · v${esc(x.version)}` : ''}</span></div>${badge}</div>
      ${x.note ? `<p class="small muted">${esc(x.note)}</p>` : ''}
      ${(() => { const cv = compatView(x), act = compatAction(x); if (act.note) cv.note = act.note; return `<p class="small ${cv.cls === 'warn' ? 'warn-text' : 'muted'}">${compatLines(cv)}</p>`; })()}
      ${x.loginExpired ? `<p class="small warn-text">${t('저장된 로그인이 만료됐어요. 다시 로그인하면 한도도 다시 보여요.')}</p>` : ''}
      ${state === 'login' && LOGIN_HINT[x.id] ? `<p class="small login-hint">${LOGIN_HINT[x.id]}</p>` : ''}
      ${!x.installed && x.installCmd ? `<details class="pcmd"><summary>${t('실행될 명령')}</summary><code>${esc(x.installCmd)}</code></details>` : ''}
      ${!x.installed && !x.canInstall ? `<p class="small warn-text">${t('이 OS에서는 자동 설치를 지원하지 않아요. 문서를 참고해주세요.')}</p>` : ''}
      ${x.installed && !x.loggedIn && x.loginKind === 'terminal' ? `<p class="small muted">${t('터미널에서 이 명령을 실행해 로그인하세요:')}</p><code class="copy" data-copy="${esc(x.loginCmd)}">${esc(x.loginCmd)}</code>` : ''}
      <div class="pact">${btns.join('')}</div>
      <div class="jobbox" hidden></div>
    </div>`;
  };
  const toolStrip = () => `<div class="tool-strip">${st.tools.map((x) => `<span class="ts-item ${ready(x) ? 'on' : x.installed ? 'half' : ''}"><span class="tool-avatar ${x.id}">${esc(TOOL[x.id]?.short || '?')}</span>${esc(x.name)}<em>${ready(x) ? (x.provider ? esc(x.provider) : '✓') : x.installed ? t('로그인 필요') : t('없음')}</em></span>`).join('')}</div>`;

  const AI_MODES = [
    ['sub', glyph('card'), t('구독 계정'), t('Claude Pro·Max, ChatGPT Plus, Google')],
    ['key', glyph('key'), t('API 키'), t('키를 붙여넣으면 맞는 도구에 알아서 연결해요')],
    ['local', glyph('server'), t('내 컴퓨터·서버의 모델'), t('Ollama · LM Studio · vLLM 같은 자체 서빙')],
  ];
  let aiMode = sessionStorage.getItem('setup.ai') || 'sub';
  if (!AI_MODES.some(([id]) => id === aiMode)) aiMode = 'sub';

  const phoneSteps = () => {
    const isPhone = /iPhone|iPad|Android/.test(navigator.userAgent);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const phones = ts.phones || [];
    const li = (done, title, body) => `<li class="pstep ${done ? 'done' : ''}"><span class="pdot">${done ? '✓' : ''}</span><div><b>${title}</b>${body ? `<div class="pbody">${body}</div>` : ''}</div></li>`;
    if (remote) {
      return `<div class="card pad"><div class="banner ok-banner">${glyph('checkCircle')} ${t('이 기기는 Baton에 연결돼 있어요')}</div><ol class="psteps">
        ${li(standalone, t('홈 화면에 추가하기'), standalone ? t('앱처럼 열려 있어요') : isPhone && /iPhone|iPad/.test(navigator.userAgent) ? t('Safari 아래쪽 공유 버튼 → 「홈 화면에 추가」. 아이폰은 이렇게 해야 알림을 받을 수 있어요') : t('Chrome ⋮ 메뉴 → 「앱 설치」 또는 「홈 화면에 추가」'))}
        ${li(false, t('알림 켜기'), `${t('응답이 끝나면 폰이 울려요')} <a class="btn sm" href="#/settings">${t('설정에서 켜기')} ›</a>`)}
      </ol></div>`;
    }
    const tsInstall = st.os === 'linux' || st.os === 'wsl' ? `<code class="copy" data-copy="curl -fsSL https://tailscale.com/install.sh | sh">curl -fsSL https://tailscale.com/install.sh | sh</code>` : '';
    const tsLogin = st.os === 'linux' || st.os === 'wsl' ? `<code class="copy" data-copy="sudo tailscale up">sudo tailscale up</code>` : t('Tailscale 앱을 열고 로그인하세요 (Google·Microsoft·GitHub 계정)');
    return `<div class="card pad"><ol class="psteps">
      ${li(ts.installed && ts.online, t('이 PC에 Tailscale 설치·로그인'), ts.installed && ts.online ? esc(ts.host || '') : `${t('내 기기끼리만 연결되는 무료 앱이에요. 인터넷에 공개되지 않아요.')}<div class="pact">${!ts.installed ? `<a class="btn sm primary" href="https://tailscale.com/download" target="_blank" rel="noopener">${t('다운로드')} ↗</a>` : ''}</div>${!ts.installed ? tsInstall : tsLogin}`)}
      ${li(phones.length > 0, t('폰에도 Tailscale 앱 설치 → 같은 계정으로 로그인'), phones.length ? phones.map((p) => esc(`${p.name} (${p.os})`)).join(', ')
        : `<div class="qrrow"><div class="qr" data-qr="https://tailscale.com/download"></div><span>${t('폰 카메라로 찍으면 앱 설치 페이지가 열려요. 설치 후 PC와 같은 계정으로 로그인하세요.')}</span></div>`)}
      ${li(Boolean(ts.url), t('Baton을 내 기기에 공유'), ts.url ? `<div class="qrrow"><div class="qr big" data-qr="${esc(ts.url)}"></div><span><b>${t('폰 카메라로 이 QR을 찍으세요')}</b><br>${t('Tailscale이 켜진 내 기기에서만 열려요')}<br><code class="copy" data-copy="${esc(ts.url)}">${esc(ts.url)}</code></span></div>`
        : ts.online ? `<button class="btn sm primary" data-job="tailscale-share">${t('내 기기에 공유')}</button><div class="jobbox" hidden data-for="tailscale-share"></div>` : t('위 단계를 먼저 끝내주세요'))}
      ${li(false, t('폰에서 마무리: 홈 화면에 추가 + 알림 켜기'), t('아이폰: Safari 공유 버튼 → 「홈 화면에 추가」 → 추가된 앱의 설정에서 알림 켜기. 안드로이드: Chrome ⋮ → 「앱 설치」'))}
    </ol></div>`;
  };

  v.innerHTML = `
    <div class="section setup-hero">
      <h2>${remote ? t('Baton 설정') : t('PC에서 한 번만 설정하면 돼요')}</h2>
      <p class="muted">${remote ? t('지금 폰(다른 기기)에서 보고 있어요. 설치·로그인은 Baton이 켜진 PC에서 실행되고, 로그인 링크는 이 기기에서 열려요.') : t('AI 도구를 연결하고, 원하면 폰에서도 이어서 쓸 수 있게 해요. 5분이면 끝나요.')}</p>
      <div class="stepbar">${steps.map(([id, title, done], i) => `<a href="#step-${id}" data-jump="${id}" class="${done ? 'done' : ''}"><i>${done ? '✓' : i + 1}</i>${esc(title)}</a>`).join('')}</div>
      <div class="setting lang-row"><div class="l"><b>Language · 언어</b></div>
        <select id="slang"><option value="en" ${LANG === 'en' ? 'selected' : ''}>English</option><option value="ko" ${LANG === 'ko' ? 'selected' : ''}>한국어</option></select></div>
    </div>

    <div class="section">${stepH(0, 'pc', t('컴퓨터 준비'), pcOk ? t('필요한 건 다 있어요') : t('AI 도구를 돌리는 데 필요한 것들이에요'))}
      <details class="card env" ${pcOk ? '' : 'open'}><summary class="setting"><div class="l"><b>${esc(OS_LABEL[st.os] || st.os)} · Node.js v${esc(st.node.version)}${st.git.installed ? ` · Git v${esc(st.git.version || '')}` : ''}</b></div>${ok(pcOk)}</summary>
      <div class="setting"><div class="l"><b>Node.js</b><span>v${esc(st.node.version)}${st.node.ok ? '' : ` — ${t('22.13 이상이 필요해요')}`}</span></div>${ok(st.node.ok)}</div>
      <div class="setting"><div class="l"><b>Git</b><span>${st.git.installed ? `v${esc(st.git.version || '')}` : t('AI 도구가 코드 변경을 관리할 때 필요해요')}</span></div>
        ${st.git.installed ? ok(true) : st.git.canInstall ? `<button class="btn sm primary" data-job="git">${t('설치')}</button>` : `<code class="copy" data-copy="${esc(st.git.hint || '')}">${esc(st.git.hint || '')}</code>`}</div>
      ${st.os === 'windows' ? `<div class="setting"><div class="l"><b>${t('WSL 추천')}</b><span>${t('Codex·Antigravity는 WSL(리눅스)에서 가장 잘 동작해요. WSL 안에서 Baton을 실행하면 모든 도구를 쓸 수 있어요.')}</span></div><a class="btn sm ghost" href="https://learn.microsoft.com/windows/wsl/install" target="_blank" rel="noopener">${t('안내')} ↗</a></div>` : ''}
      <div class="jobbox" hidden data-for="git"></div>
    </details></div>

    <div class="section">${stepH(1, 'ai', t('AI 연결'), t('AI를 어떻게 쓰고 있나요? 하나만 있어도 충분해요.'))}
      <div class="choice-grid" id="aimodes">${AI_MODES.map(([id, icon, title, desc]) => `<button class="choice ${aiMode === id ? 'on' : ''}" data-mode="${id}"><span class="ci">${icon}</span><b>${title}</b><span>${desc}</span></button>`).join('')}</div>
      <div id="aipanel"></div>
      <p class="small muted panel-help" style="margin-top:10px">${t('Bedrock·Vertex·사내 게이트웨이·프록시 등 회사 환경은 터미널에서 각 CLI를 설정해 두면 Baton이 자동으로 인식해 그대로 써요.')}</p></div>

    <div class="section">${stepH(2, 'mcp', t('AI에 도구 붙이기 (MCP)'), t('브라우저 조작, 최신 문서 검색, GitHub·노션 연동 같은 능력을 더해줘요. 고르면 실제로 연결되는지 테스트까지 하고 CLI마다 맞게 추가해요.'), true)}
      <div id="mcppresets"><div class="skeleton" style="height:140px"></div></div></div>

    <div class="section">${stepH(3, 'phone', t('폰에서 쓰기'), remote ? '' : t('PC에서 돌아가는 AI를 밖에서도 폰으로 이어서 써요. 순서대로 따라 하면 돼요.'), true)}${phoneSteps()}</div>

    <div class="section">${stepH(4, 'auto', t('자동 시작'), '', true)}<div class="card">
      <div class="setting"><div class="l"><b>${t('컴퓨터를 켜면 Baton도 켜기')}</b><span>${st.autostart.supported ? (st.autostart.enabled ? t('켜져 있어요') : t('폰에서 언제든 접속하려면 켜두세요')) : t('이 환경에서는 지원하지 않아요 (systemd 없음). 터미널에서 npm start로 실행하세요.')}</span></div>
        ${st.autostart.supported ? `<button class="btn sm ${st.autostart.enabled ? 'ghost' : 'primary'}" data-job="${st.autostart.enabled ? 'autostart-off' : 'autostart-on'}">${st.autostart.enabled ? t('끄기') : t('켜기')}</button>` : ''}</div>
      <div class="jobbox" hidden data-for="autostart"></div>
    </div></div>

    <div class="section"><button class="btn block ${anyReady ? 'primary' : 'ghost'}" id="sdone">${anyReady ? t('대시보드로 가기 →') : t('나중에 할게요')}</button></div>`;

  // ---- AI panel
  const drawAi = () => {
    const box = $('#aipanel', v);
    $$('#aimodes .choice', v).forEach((b) => b.classList.toggle('on', b.dataset.mode === aiMode));
    if (aiMode === 'sub') {
      box.innerHTML = `<p class="small muted panel-help">${t('도구를 설치하고 구독 계정으로 로그인하세요. 설치하면 그 도구의 세션이 자동으로 Baton에 나타나요.')}</p><div class="setup-tools">${st.tools.map(toolCard).join('')}</div>`;
    } else if (aiMode === 'key') {
      box.innerHTML = `<div class="card pad"><label class="field"><span>${t('API 키 붙여넣기')}</span><input type="password" id="akey" placeholder="sk-ant-… · sk-… · sk-or-… · gsk_…" autocomplete="off" spellcheck="false"></label>
        <div id="akeyout" class="small muted">${t('Anthropic(Claude), OpenAI, OpenRouter, Groq 키를 알아봐요. 키는 이 PC의 CLI 설정 파일에만 저장돼요.')}</div></div>${toolStrip()}`;
      $('#akey', box).oninput = (e) => keyDetect(e.target.value.trim(), $('#akeyout', box));
    } else {
      box.innerHTML = `<div class="card pad" id="llmscan"><div class="row-h"><b>${t('이 PC에서 실행 중인 모델 서버')}</b><button class="btn sm ghost" id="llmre">${t('다시 찾기')}</button></div><div id="llmlist"><div class="skeleton" style="height:60px"></div></div></div>${toolStrip()}`;
      const scan = async () => {
        const list = $('#llmlist', box);
        list.innerHTML = `<div class="small muted">${t('찾는 중…')}</div>`;
        const d = await api('/api/setup/local-llms').catch(() => ({ servers: [] }));
        list.innerHTML = d.servers.length ? d.servers.map((s, i) => `<div class="llm" data-i="${i}"><div class="l"><b>${esc(s.name)}</b><span class="mono">${esc(s.baseUrl)}</span></div>
            ${s.models.length ? `<select data-model>${s.models.map((m) => `<option>${esc(m)}</option>`).join('')}</select>` : `<input data-model placeholder="${t('모델 이름')}">`}
            <div class="pact"><button class="btn sm primary" data-llm="opencode">${t('OpenCode로 연결')}</button><button class="btn sm ghost" data-llm="claude">Claude Code</button><button class="btn sm ghost" data-llm="codex">Codex</button></div></div>`).join('')
            + `<p class="small muted">${t('OpenCode가 로컬 모델과 가장 잘 맞아요. Claude Code는 서버가 Anthropic API를, Codex는 Responses API를 지원해야 해요 (연결 후 바로 테스트해요).')}</p>`
          : `<div class="empty-mini"><b>${t('실행 중인 모델 서버를 못 찾았어요')}</b><span>${t('Ollama를 설치하고 모델을 받아두면 (예: ollama pull qwen3-coder) 여기서 바로 보여요.')}</span>
            <div class="pact"><a class="btn sm" href="https://ollama.com/download" target="_blank" rel="noopener">${t('Ollama 받기')} ↗</a><button class="btn sm ghost" data-connect="opencode">${t('주소 직접 입력')}</button></div></div>`;
        $$('[data-llm]', list).forEach((b) => (b.onclick = () => {
          const row = b.closest('.llm'), s = d.servers[Number(row.dataset.i)], model = $('[data-model]', row).value.trim();
          const tool = b.dataset.llm;
          if (!st.tools.find((x) => x.id === tool)?.installed) { toast(t('{name}를 먼저 설치해주세요 (구독 계정 탭)', { name: TOOL[tool].name }), true); return; }
          const base = tool === 'claude' ? s.baseUrl.replace(/\/v1$/, '') : s.baseUrl;
          connectSheet(tool, () => setTimeout(render, 400), { kind: tool === 'claude' ? 'gateway' : 'server', values: { name: s.name, baseUrl: base, model } });
        }));
        bindSetupButtons(list);
      };
      $('#llmre', box).onclick = scan;
      scan();
    }
    bindSetupButtons(box);
  };
  // ---- API key detection
  const keyDetect = (key, out) => {
    const has = (id) => st.tools.find((x) => x.id === id)?.installed;
    const go = (label, tool, opts) => `<div class="keyhit"><span>✓ ${label}</span>${has(tool) ? `<button class="btn sm primary" data-keygo="${tool}" data-opts='${esc(JSON.stringify(opts))}'>${t('{name}에 연결', { name: TOOL[tool].name })}</button>` : `<button class="btn sm" data-job="install" data-tool="${tool}">${t('{name} 설치', { name: TOOL[tool].name })}</button>`}</div>`;
    if (!key) { out.innerHTML = t('Anthropic(Claude), OpenAI, OpenRouter, Groq 키를 알아봐요. 키는 이 PC의 CLI 설정 파일에만 저장돼요.'); return; }
    if (/^sk-ant-/.test(key)) out.innerHTML = go(t('Anthropic 키예요'), 'claude', { kind: 'apikey' });
    else if (/^sk-or-/.test(key)) out.innerHTML = go(t('OpenRouter 키예요 — 수백 개 모델을 OpenCode로 쓸 수 있어요'), 'opencode', { kind: 'server', values: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' } });
    else if (/^gsk_/.test(key)) out.innerHTML = go(t('Groq 키예요'), 'opencode', { kind: 'server', values: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' } });
    else if (/^sk-/.test(key)) out.innerHTML = go(t('OpenAI 키예요'), 'codex', { kind: 'apikey' });
    else if (/^AIza/.test(key)) out.innerHTML = `<span class="warn-text">${t('Google AI 키는 지금 CLI 연동을 지원하지 않아요. Antigravity는 Google 계정 로그인으로 써요.')}</span>`;
    else out.innerHTML = `<span>${t('어느 회사 키인지 모르겠어요. 골라주세요:')}</span><div class="pact"><button class="btn sm" data-keygo="claude" data-opts='{"kind":"apikey"}'>Anthropic</button><button class="btn sm" data-keygo="codex" data-opts='{"kind":"apikey"}'>OpenAI</button><button class="btn sm" data-keygo="opencode" data-opts='{"kind":"server"}'>${t('기타 (OpenAI 호환)')}</button></div>`;
    $$('[data-keygo]', out).forEach((b) => (b.onclick = async () => {
      const opts = JSON.parse(b.dataset.opts);
      const tool = b.dataset.keygo;
      if (!has(tool)) { toast(t('{name}를 먼저 설치해주세요 (구독 계정 탭)', { name: TOOL[tool].name }), true); return; }
      if (opts.kind === 'apikey') {
        b.disabled = true;
        try { const r = await api('/api/setup/connect', { body: { tool, kind: 'apikey', fields: { apiKey: key } } }); toast(t('저장했어요: {file}', { file: r.file })); await testConnectionUi(tool); render(); }
        catch (e) { toast(e.message, true); b.disabled = false; }
      } else connectSheet(tool, () => setTimeout(render, 400), { kind: opts.kind, values: { ...(opts.values || {}), apiKey: key } });
    }));
    bindSetupButtons(out);
  };

  // ---- MCP presets
  const drawMcp = async () => {
    const box = $('#mcppresets', v);
    if (!box) return;
    const [{ presets }, rep] = await Promise.all([api('/api/mcp/presets'), api('/api/mcp').catch(() => ({ servers: [] }))]);
    const where = (id) => [...new Set(rep.servers.filter((s) => s.name === id && s.scope === 'user').map((s) => s.tool))];
    const all = store.get('setup.mcpall', false);
    const list = all ? presets : presets.slice(0, 6);
    box.innerHTML = `<div class="preset-grid">${list.map((p) => { const w = where(p.id); return `<button class="preset ${w.length ? 'added' : ''}" data-preset="${p.id}">
        <span class="pi">${glyph(p.icon)}</span><span class="pb"><b>${esc(p.name)}</b><span>${esc(p.desc)}</span>
        <span class="ptags">${w.length ? `<em class="ok">✓ ${w.map((x) => esc(TOOL[x]?.name || x)).join(', ')}</em>` : ''}${p.oauth ? `<em>${t('로그인 필요')}</em>` : ''}${p.fields.some((f) => f.secret && !f.optional) ? `<em>${t('토큰 필요')}</em>` : ''}${p.missing ? `<em class="warn">${t('{x} 필요', { x: p.missing })}</em>` : ''}</span></span></button>`; }).join('')}</div>
      <div class="pact center">${!all ? `<button class="btn sm ghost" id="mcpmore">${t('더 보기 ({n})', { n: presets.length - list.length })}</button>` : ''}<button class="btn sm ghost" id="mcpcustom">${t('직접 추가')}</button><a class="btn sm ghost" href="#/mcp">${t('설치된 MCP 보기')} ›</a></div>`;
    $$('[data-preset]', box).forEach((b) => (b.onclick = () => { location.hash = `#/mcp/new?preset=${encodeURIComponent(b.dataset.preset)}&from=setup`; }));
    $('#mcpmore', box) && ($('#mcpmore', box).onclick = () => { store.set('setup.mcpall', true); drawMcp(); });
    $('#mcpcustom', box).onclick = () => { location.hash = '#/mcp/new?from=setup'; };
  };

  const jobBoxFor = (b, action, tool) => (tool && $(`[data-tool-card="${tool}"] .jobbox`, v)) || $(`.jobbox[data-for="${action.replace(/-(on|off)$/, '')}"]`, v) || b.closest('.card, .section')?.querySelector('.jobbox') || (() => { const d = document.createElement('div'); d.className = 'jobbox'; b.after(d); return d; })();
  /** Show a job's progress under its button; the button reads "…ing" and can't be tapped twice. */
  function follow(b, job) {
    const label = b.textContent.replace(/ · .*$/, '');
    b.disabled = true;
    b.innerHTML = `<span class="spinner sm"></span>${job.action === 'login' ? t('로그인 중…') : job.action === 'install' ? t('설치 중…') : t('진행 중…')}`;
    runJobBox(jobBoxFor(b, job.action, job.tool), job, (ev) => {
      b.disabled = false;
      if (ev.ok) { toast(t('{x} 완료', { x: job.label })); setTimeout(() => render(), 1500); }
      else b.textContent = `${label} · ${t('다시 시도')}`;
    });
  }

  function bindSetupButtons(root) {
    $$('code.copy', root).forEach((c) => (c.onclick = () => { navigator.clipboard?.writeText(c.dataset.copy); toast(t('복사했어요')); }));
    $$('[data-connect]', root).forEach((b) => (b.onclick = () => connectSheet(b.dataset.connect, () => setTimeout(render, 400))));
    $$('[data-test]', root).forEach((b) => (b.onclick = async () => { b.disabled = true; await testConnectionUi(b.dataset.test); b.disabled = false; }));
    $$('[data-batonupdate]', root).forEach((b) => (b.onclick = () => updateSheet()));
    $$('[data-job]', root).forEach((b) => (b.onclick = async () => {
      const action = b.dataset.job, tool = b.dataset.tool || null;
      b.disabled = true;
      try { follow(b, (await api('/api/setup/jobs', { body: { action, tool } })).job); }
      catch (e) { toast(e.message, true); b.disabled = false; }
    }));
    $$('.qr[data-qr]', root).forEach(async (q) => { try { q.innerHTML = (await api(`/api/qr?text=${encodeURIComponent(q.dataset.qr)}`)).svg; } catch { q.remove(); } });
  }

  $('#surefresh').onclick = () => render();
  $('#slang').onchange = async (e) => { await api('/api/settings', { body: { lang: e.target.value } }); location.reload(); };
  $('#sdone').onclick = async () => { await api('/api/settings', { body: { setupDone: true } }); await loadState(); location.hash = '#/'; };
  $$('[data-jump]', v).forEach((a) => (a.onclick = (e) => { e.preventDefault(); $(`#step-${a.dataset.jump}`, v)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  $$('#aimodes .choice', v).forEach((b) => (b.onclick = () => { aiMode = b.dataset.mode; sessionStorage.setItem('setup.ai', aiMode); drawAi(); }));
  bindSetupButtons(v);
  drawAi();
  api('/api/setup/jobs').then(({ jobs }) => jobs.forEach((job) => {
    const b = $(`[data-job="${job.action}"]${job.tool ? `[data-tool="${job.tool}"]` : ''}`, v);
    if (b && !b.disabled) follow(b, job);
  })).catch(() => {});
  drawMcp().catch(() => { $('#mcppresets', v).innerHTML = ''; });
}

/** Streams a setup job into a box: live log, sign-in link button, device code, and a code/answer input. */
function runJobBox(box, job, onEnd) {
  box.hidden = false;
  box.classList.remove('ok', 'fail');
  const isLogin = job.action === 'login';
  box.innerHTML = `<div class="jhead"><div class="spinner"></div><div class="jt"><b>${esc(job.label)} · ${job.action === 'install' ? t('설치하는 중') : t('진행 중')}</b><span class="jsub"></span></div><span class="jtime">0:00</span><button class="btn sm ghost" data-stop>${t('중지')}</button></div>
    <div class="jlinks"></div>
    <form class="jinput" hidden><input type="text" placeholder="${t('코드나 답을 붙여넣고 Enter')}" autocomplete="off"><button class="btn sm">${t('보내기')}</button></form>
    <details class="jdetails"><summary>${t('자세한 로그')}</summary><pre class="jlog"></pre></details>`;
  const log = $('.jlog', box), links = $('.jlinks', box), form = $('.jinput', box), sub = $('.jsub', box), time = $('.jtime', box);
  const t0 = job.startedAt || Date.now();
  let lastLine = Date.now(), lastErr = '', seen = -1, ended = false, stopped = false;
  const tick = () => {
    const sec = Math.max(0, Math.floor((Date.now() - t0) / 1000));
    time.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    const quiet = (Date.now() - lastLine) / 1000;
    sub.textContent = isLogin ? (links.childElementCount ? t('로그인 페이지에서 승인한 뒤, 코드가 보이면 아래 칸에 붙여넣으세요') : t('로그인 준비 중이에요…'))
      : quiet > 20 ? t('아직 진행 중이에요. 인터넷 속도에 따라 몇 분 걸릴 수 있어요 — 다시 누르지 않아도 돼요')
      : job.action === 'install' ? t('다운로드하고 설치하는 중이에요. 이 화면을 나가도 계속 진행돼요') : '';
  };
  const es = new EventSource(`/api/setup/jobs/${job.id}/stream`);
  tick();
  const timer = setInterval(() => { if (!box.isConnected) { clearInterval(timer); es.close(); return; } tick(); }, 1000);
  $('[data-stop]', box).onclick = () => { stopped = true; api(`/api/setup/jobs/${job.id}/stop`, { method: 'POST' }); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const inp = $('input', form);
    if (!inp.value.trim()) return;
    await api(`/api/setup/jobs/${job.id}/input`, { body: { text: inp.value.trim() } });
    inp.value = '';
  };
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.i != null) { if (ev.i <= seen) return; seen = ev.i; } // a reconnect replays from the start
    if (ev.t === 'line') {
      lastLine = Date.now();
      if (ev.stream === 'err' || /error|fail|denied|not found|실패|오류/i.test(ev.text)) lastErr = ev.text;
      log.textContent += `${ev.text}\n`;
      log.scrollTop = log.scrollHeight;
      if (/paste|code|코드|enter|입력/i.test(ev.text) && ev.stream !== 'cmd') form.hidden = false;
    } else if (ev.t === 'url') {
      links.insertAdjacentHTML('beforeend', `<a class="btn sm primary" href="${esc(ev.url)}" target="_blank" rel="noopener">${t('로그인 페이지 열기')} ↗</a>`);
      form.hidden = false; tick();
    } else if (ev.t === 'code') {
      links.insertAdjacentHTML('beforeend', `<div class="devcode"><span>${t('이 코드를 입력하세요')}</span><b>${esc(ev.code)}</b></div>`);
    } else if (ev.t === 'end') {
      ended = true;
      es.close(); clearInterval(timer);
      links.innerHTML = '';
      if (stopped && !ev.ok) {
        $('.jhead', box).innerHTML = `<div class="jt"><b>${esc(job.label)} · ${t('중지했어요')}</b></div>`;
        form.hidden = true;
        onEnd?.(ev);
        return;
      }
      box.classList.add(ev.ok ? 'ok' : 'fail');
      const why = ev.ok ? '' : ev.code == null || ev.code === -1 ? t('실행하지 못했어요') : lastErr ? esc(lastErr.slice(0, 200)) : t('종료 코드 {code}', { code: ev.code });
      $('.jhead', box).innerHTML = `${ev.ok ? glyph('checkCircle') : glyph('alert')}<div class="jt"><b>${esc(job.label)} · ${ev.ok ? t('완료했어요') : t('실패했어요')}</b><span class="jsub">${ev.ok ? '' : `${why} · ${t('아래 「자세한 로그」를 확인하고 다시 시도해보세요')}`}</span></div>`;
      if (!ev.ok) $('.jdetails', box).open = true;
      form.hidden = true;
      onEnd?.(ev);
    }
  };
  es.onerror = () => { if (ended) es.close(); };
}

// ---------------------------------------------------------------- HANDOFF (continue a session in another CLI)
/** Highest current usage % for a tool from /api/limits (null if unknown). */
function toolUsage(lim, id) {
  const ws = (lim?.[id]?.windows || []).filter((w) => w.usedPercent != null && !(w.resetsAt && w.resetsAt < Date.now()));
  if (!ws.length) return null;
  return ws.reduce((a, w) => (w.usedPercent > a.usedPercent ? w : a));
}

/**
 * Sheet: pick where to continue `session` — another installed CLI (new session with a handoff note),
 * or back to a linked session it came from. Then send.
 */
async function handoffSheet(session, links = { from: [], to: [] }, { reason = '' } = {}) {
  const lim = await api('/api/limits').catch(() => ({}));
  const others = INSTALLED().filter((id) => id !== session.tool);
  const scored = others.map((id) => ({ id, u: toolUsage(lim, id) })).sort((a, b) => (a.u?.usedPercent ?? 50) - (b.u?.usedPercent ?? 50));
  const best = scored[0]?.id;
  const back = (links.from || []).find((l) => l.tool !== session.tool);
  const options = [];
  if (back) options.push({ value: `back:${back.tool}:${back.id}`, label: t('↩ 원래 {name} 세션으로 돌아가기', { name: TOOL[back.tool]?.name || back.tool }), desc: back.title || '' });
  for (const { id, u } of scored) {
    const usage = u ? t('{label} {p}% 사용', { label: u.weekly ? t('주간') : t('5시간'), p: u.usedPercent }) : t('한도 정보 없음');
    options.push({ value: `new:${id}`, label: `${TOOL[id].name}${id === best ? ` · ${t('추천')}` : ''}`, desc: `${usage} · ${t('새 세션에서 이어서')}` });
  }
  if (!options.length) { toast(t('다른 CLI가 설치되어 있지 않아요. 시작하기에서 설치할 수 있어요'), true); return; }
  const pickV = await pick(reason || t('어느 CLI에서 이어갈까요?'), options);
  if (!pickV) return;
  const [kind, toTool, ...rest] = pickV.split(':');
  const toSessionId = kind === 'back' ? rest.join(':') : null;
  // how to carry the context over: the source agent summarizes itself (like /compact) or Baton extracts it
  let mode = 'extract';
  if (['claude', 'codex'].includes(session.tool)) {
    const srcU = toolUsage(lim, session.tool);
    const exhausted = Boolean(reason) || (srcU && srcU.usedPercent >= 98);
    const opts = [
      { value: 'summary', label: t('{name}가 직접 요약 (compact처럼)', { name: TOOL[session.tool].name }) + (exhausted ? '' : ` · ${t('추천')}`), desc: t('대화 전체를 아는 원래 CLI가 결정·시도·현재 상태를 정리해요. 가장 정확하지만 원래 CLI 토큰을 한 번 써요 (30~90초). 실패하면 자동 정리로 넘어가요') },
      { value: 'extract', label: t('기록에서 자동 정리 (토큰 0)') + (exhausted ? ` · ${t('추천')}` : ''), desc: t('이미 한도에 걸렸을 때. 세션 기록·할 일 목록·파일·git에서 Baton이 뽑아요') },
    ];
    if (exhausted) opts.reverse();
    const m = await pick(t('맥락을 어떻게 넘길까요?'), opts);
    if (!m) return;
    mode = m;
  }
  const prefs = composerPrefs(toTool, toSessionId);
  // Preserve read-only intent using the session's server-recorded lastPerm (falling back to composer only if never run via Baton).
  const srcPerm = session.lastPerm || composerPrefs(session.tool, session.id).perm;
  const srcReadOnly = permOptionOf(session.tool, srcPerm)?.tier === 'plan';
  const handoffPerm = (srcReadOnly && permOptionOf(toTool, prefs.perm)?.tier !== 'plan') ? 'plan' : prefs.perm;
  const handoffPermLabel = permChipLabel(toTool, handoffPerm);
  // Empty by default: the user may want to ask something new, not only "continue" (blank = continue).
  const typed = await promptSheet(t('{name}에게 보낼 메시지', { name: TOOL[toTool].name }), '', { multiline: true, placeholder: t('하고 싶은 말을 적어요. 비워두면 「이어서 진행해줘」로 보내요'), okLabel: `${t('넘기기')} · ${handoffPermLabel}` });
  if (typed === undefined || typed === null) return;
  const msg = typed.trim() || t('이어서 진행해줘');
  let r;
  if (mode === 'summary') toast(t('{name}가 지금까지를 정리하는 중… (최대 2분)', { name: TOOL[session.tool].name }));
  try {
    r = await api('/api/handoff', { body: { fromTool: session.tool, fromId: session.id, toTool, toSessionId, prompt: msg, model: prefs.model, effort: prefs.effort, perm: handoffPerm, mode } });
  } catch (e) { toast(e.message, true); return; }
  if (r.summaryFailed) toast(t('원래 CLI가 요약하지 못해서 기록에서 자동 정리했어요'), true);
  else toast(t('{name}로 넘겼어요 · 정리 노트: {note}', { name: TOOL[toTool].name, note: r.note }));
  if (toSessionId) location.hash = `#/s/${toTool}/${encodeURIComponent(toSessionId)}`;
  else location.hash = `#/new?tool=${toTool}&attach=${r.run.id}&from=${encodeURIComponent(`${session.tool}:${session.id}`)}&label=${encodeURIComponent(msg)}`;
}

/** Move a session to the folder it really works in (suggested from the files it edited). */
async function moveSessionSheet(s) {
  const d = await api(`/api/sessions/${s.tool}/${encodeURIComponent(s.id)}/folders`);
  const opts = d.suggestions.filter((x) => x.short !== d.current).map((x) => ({ value: x.short, label: projectName(x.short), desc: `${x.short} · ${t('이 세션이 {n}번 작업한 폴더', { n: x.uses })}` }));
  if (d.moved) opts.push({ value: d.original, label: t('↩ 원래 폴더로 되돌리기'), desc: d.original });
  const cwd = await folderPicker(d.current, { suggestions: opts, allowNew: false });
  if (!cwd) return false;
  try {
    const r = await api(`/api/sessions/${s.tool}/${encodeURIComponent(s.id)}/move`, { body: { cwd } });
    const msg = {
      moved: t('{p}로 옮겼어요. Baton과 터미널(claude --resume) 모두 새 폴더 기준이에요', { p: cwd }),
      pending: t('{p}로 옮겼어요. 지금 실행 중이라 터미널 목록은 끝나면 자동으로 옮길게요', { p: cwd }),
      same: t('{p}로 옮겼어요', { p: cwd }),
      unsupported: t('{p}로 옮겼어요. Baton에서 이어가면 새 폴더에서 작업해요', { p: cwd }),
    }[r.terminal] || t('{p}로 옮겼어요', { p: cwd });
    toast(msg);
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

/** New session in the same project folder with any installed CLI (no context carried over). */
async function newSessionHere(session) {
  const lim = await api('/api/limits').catch(() => ({}));
  const scored = INSTALLED().map((id) => ({ id, u: toolUsage(lim, id) }));
  const best = [...scored].filter((x) => x.u).sort((a, b) => a.u.usedPercent - b.u.usedPercent)[0]?.id;
  const opts = scored.map(({ id, u }) => ({
    value: id,
    label: `${TOOL[id].name}${id === session.tool ? ` · ${t('지금 CLI')}` : ''}${id === best && id !== session.tool ? ` · ${t('여유 많음')}` : ''}`,
    desc: u ? t('{label} {p}% 사용', { label: u.weekly ? t('주간') : t('5시간'), p: u.usedPercent }) : t('한도 정보 없음'),
  }));
  const title = session.workspace && !session.workspace.gone
    ? t('{branch} 작업 공간에서 어떤 CLI로 열까요?', { branch: session.workspace.current || session.workspace.branch })
    : t('어떤 CLI로 새 세션을 열까요?');
  const tool = await pick(title, opts);
  if (!tool) return;
  // same folder (in a work area: same branch, e.g. a reviewer); a removed work area -> the original project
  const cwd = (session.workspace?.gone ? session.project : session.cwd) || session.project || '~';
  location.hash = `#/new?cwd=${encodeURIComponent(cwd)}&tool=${tool}`;
}

/** Banners at the top of a chat: where this session came from / continued to. */
function handoffBanners(links) {
  const out = [];
  for (const l of links.from || []) out.push(`<a class="banner link" href="#/s/${l.tool}/${encodeURIComponent(l.id)}">↩ ${t('{name} 세션에서 이어받았어요', { name: TOOL[l.tool]?.name || l.tool })}${l.title ? ` · ${esc(l.title)}` : ''}</a>`);
  for (const l of (links.to || []).slice(0, 2)) out.push(`<a class="banner link" href="#/s/${l.tool}/${encodeURIComponent(l.id)}">→ ${t('{name}에서 이어서 진행 중', { name: TOOL[l.tool]?.name || l.tool })}${l.title ? ` · ${esc(l.title)}` : ''}</a>`);
  return out.join('');
}

/** Nudge above the composer when this session's CLI is near its limit (with when it resets). */
function limitWarn(session, lim) {
  const u = toolUsage(lim, session.tool);
  if (!u || u.usedPercent < 80) return '';
  const others = INSTALLED().some((id) => id !== session.tool);
  const full = u.usedPercent >= 100; // already used up: offer to queue the next message even if the error wording wasn't recognized
  const reset = u.resetsAt ? ` · ${resetText(u.resetsAt)}` : '';
  const btns = `${full ? `<button class="btn sm" data-sched-now>${t('⏰ 예약')}</button>` : ''}${others ? `<button class="btn sm" data-newhere>${t('새 세션')}</button><button class="btn sm" data-handoff>${t('다른 CLI로')}</button>` : ''}`;
  return `<div class="banner warn"><span class="bt">⚡ ${t('{name} {label} 한도 {p}% 사용', { name: TOOL[session.tool].name, label: u.weekly ? t('주간') : t('5시간'), p: u.usedPercent })}${reset}</span>
    ${btns ? `<span class="bb">${btns}</span>` : ''}</div>`;
}

/** How the session's last run ended (limit hit / tools blocked / error): stays until the next run or ✕. */
function outcomeCard(session, o, lim, { deniedOpen = false } = {}) {
  const name = TOOL[session.tool].name;
  const when = `<span class="muted"> · ${ago(o.at)}</span>`;
  const close = `<button class="oc-x" data-oc-close aria-label="${t('닫기')}" title="${t('닫기')}">✕</button>`;
  if (o.kind === 'limited') {
    const u = toolUsage(lim, session.tool);
    const others = INSTALLED().some((id) => id !== session.tool);
    return `<div class="done-card denied oc">${close}<div>⏳ ${t('{name} 사용 한도에 걸린 것 같아요.', { name })}${u?.resetsAt ? ` ${esc(resetText(u.resetsAt))}` : ''}${when}</div>
      <div class="row"><button class="btn sm primary" data-sched-now>${t('⏰ 한도 풀리면 보내기')}</button>${others ? `<button class="btn sm" data-handoff>${t('다른 CLI로 이어가기')}</button>` : ''}</div></div>`;
  }
  if (o.kind === 'denied') {
    const details = Array.isArray(o.deniedDetails) ? o.deniedDetails.filter((d) => d && typeof d === 'object' && (d.tool || d.summary || d.reason)) : [];
    const fallbackTools = (o.denied || []).join(', ');
    const renderItem = (d) => {
      const toolName = d.tool || 'tool';
      return `<div class="oc-denied-item"><div class="oc-denied-top"><span class="oc-denied-tool">${esc(toolName)}</span>${d.summary ? `<code class="oc-denied-cmd">${esc(d.summary)}</code>` : ''}</div>${d.reason ? `<div class="oc-denied-reason">${esc(d.reason)}</div>` : ''}</div>`;
    };
    const shown = details.slice(0, 4);
    const extra = details.slice(4);
    const detailList = shown.length
      ? `<div class="oc-denied-list">${shown.map(renderItem).join('')}${extra.length ? `<details class="oc-denied-more-wrap" data-oc-at="${esc(String(o.at ?? 'denied'))}"${deniedOpen ? ' open' : ''}><summary class="oc-denied-more">${t('외 {n}건 더 보기', { n: extra.length })}</summary><div class="oc-denied-extra">${extra.map(renderItem).join('')}</div></details>` : ''}</div>`
      : '';
    const effectivePerm = o.perm || session?.lastPerm || null;
    const hasCfg = Boolean(permConfigOf(session.tool));
    if (effectivePerm === 'full') {
      const fullHint = session.tool === 'claude'
        ? t('실행 중 승인 창을 띄울 수 없는 CLI 보호 정책이나 거부(deny) 규칙에 의해 차단됐어요. 사용자 전역 설정이나 이 프로젝트 폴더의 설정 규칙을 확인해 주세요.')
        : t('Baton은 아직 실행 중 개별 승인 팝업을 띄우지 못해요. 사용자 전역 설정이나 이 프로젝트 폴더의 설정 규칙·보호 경로를 확인하거나, 터미널에서 직접 실행해 주세요.');
      return `<div class="done-card denied oc">${close}<div>${t('🔒 전체 허용 모드에서도 CLI 보호 정책이나 설정 규칙에 막힌 작업이 있어요')}${!detailList && fallbackTools ? `: <b>${esc(fallbackTools)}</b>` : ''}${when}</div>${detailList}
        <div class="oc-hint">${fullHint}</div>
        ${hasCfg ? `<div class="row"><button class="btn sm" data-open-perm-cfg>${t('사용자 전역 설정 파일 보기')}</button></div>` : ''}</div>`;
    }
    if (!effectivePerm) {
      return `<div class="done-card denied oc">${close}<div>${t('🔒 지난 실행에서 막힌 작업이 있어요')}${!detailList && fallbackTools ? `: <b>${esc(fallbackTools)}</b>` : ''}${when}</div>${detailList}
        <div class="oc-hint">${t('이전 기록이라 당시 권한 설정을 확인할 수 없어요. 아래 버튼으로 다시 시도하거나 설정 규칙을 확인해 주세요.')}</div>
        <div class="row"><button class="btn sm primary" data-retryfull>${t('한 턴만 전체 허용으로 계속')}</button><button class="btn sm" data-retryfull-session>${t('이 세션 계속 전체 허용')}</button>${hasCfg ? `<button class="btn sm" data-open-perm-cfg>${t('사용자 전역 설정 파일 보기')}</button>` : ''}</div></div>`;
    }
    return `<div class="done-card denied oc">${close}<div>${t('🔒 권한이 없어 실행하지 못한 작업이 있어요')}${!detailList && fallbackTools ? `: <b>${esc(fallbackTools)}</b>` : ''}${when}</div>${detailList}
      <div class="row"><button class="btn sm primary" data-retryfull>${t('한 턴만 전체 허용으로 계속')}</button><button class="btn sm" data-retryfull-session>${t('이 세션 계속 전체 허용')}</button></div></div>`;
  }
  return `<div class="done-card err oc">${close}<div class="oc-err">⚠️ ${esc(o.error || t('실패했어요'))}</div>${when}</div>`;
}

// ---------------------------------------------------------------- CONNECT (API keys, own servers)
const CONNECT = {
  claude: [
    { kind: 'apikey', label: () => t('Anthropic API 키'), desc: () => t('console.anthropic.com에서 만든 키로 사용량만큼 결제'),
      fields: [{ k: 'apiKey', label: 'API key', type: 'password', ph: 'sk-ant-…' }] },
    { kind: 'gateway', label: () => t('내 서버 · 호환 게이트웨이'), desc: () => t('Anthropic Messages API(/v1/messages)를 지원하는 주소. LiteLLM 등으로 자체 서빙 모델을 연결할 때'),
      fields: [{ k: 'baseUrl', label: 'Base URL', ph: 'http://localhost:4000' }, { k: 'apiKey', label: t('토큰 (선택)'), type: 'password' }, { k: 'model', label: t('모델 이름'), ph: 'my-model' }] },
    { kind: 'subscription', label: () => t('Claude 구독으로 되돌리기'), desc: () => t('위 설정을 지우고 claude.ai 로그인으로 (필요하면 로그인 버튼을 눌러주세요)'), fields: [] },
  ],
  codex: [
    { kind: 'apikey', label: () => t('OpenAI API 키'), desc: () => t('platform.openai.com 키로 사용량만큼 결제 (codex login --with-api-key)'),
      fields: [{ k: 'apiKey', label: 'API key', type: 'password', ph: 'sk-…' }] },
    { kind: 'server', label: () => t('내 서버 · 호환 서버'), desc: () => t('OpenAI Responses API(/v1/responses)를 지원해야 해요. chat 전용 서버는 LiteLLM 같은 프록시를 앞에 두세요'),
      fields: [{ k: 'name', label: t('이름'), ph: 'Local LLM', value: 'Custom server' }, { k: 'baseUrl', label: 'Base URL', ph: 'http://localhost:4000/v1' }, { k: 'apiKey', label: t('API 키 (선택)'), type: 'password' }, { k: 'model', label: t('모델 이름'), ph: 'gpt-oss-120b' }] },
    { kind: 'subscription', label: () => t('ChatGPT 계정으로 되돌리기'), desc: () => t('Baton이 추가한 사용자 지정 서버 설정을 끄고 기본(OpenAI)으로'), fields: [] },
  ],
  opencode: [
    { kind: 'server', label: () => t('OpenAI 호환 서버 (Ollama·vLLM·LM Studio 등)'), desc: () => t('chat completions(/v1/chat/completions)만 지원해도 돼요. 자체 서빙 모델에 가장 잘 맞아요'),
      fields: [{ k: 'name', label: t('이름'), ph: 'Local LLM', value: 'Local LLM' }, { k: 'baseUrl', label: 'Base URL', ph: 'http://localhost:11434/v1' }, { k: 'apiKey', label: t('API 키 (선택)'), type: 'password' }, { k: 'model', label: t('모델 이름'), ph: 'qwen2.5-coder:32b' }] },
  ],
};

async function connectSheet(tool, after, preset = {}) {
  const opts = CONNECT[tool];
  if (!opts) return;
  const kind = preset.kind || await pick(t('{name}를 어떻게 연결할까요?', { name: TOOL[tool].name }), opts.map((o) => ({ value: o.kind, label: o.label(), desc: o.desc() })));
  if (!kind) return;
  const o = opts.find((x) => x.kind === kind);
  if (!o) return;
  const pre = preset.values || {};
  let fields = {};
  if (o.fields.length) {
    const hasProbe = o.fields.some((f) => f.k === 'baseUrl') && o.fields.some((f) => f.k === 'model');
    fields = await sheet({
      title: o.label(),
      body: `<div class="pwform connect-form"><p class="small muted">${esc(o.desc())}</p>${o.fields.map((f) => `<label><span>${esc(f.label)}</span>
        <input data-f="${f.k}" type="${f.type || 'text'}" placeholder="${esc(f.ph || '')}" value="${esc(pre[f.k] ?? f.value ?? '')}" autocomplete="off" spellcheck="false" ${f.k === 'model' && hasProbe ? 'list="cmodels"' : ''}></label>
        ${f.k === 'model' && hasProbe ? `<datalist id="cmodels"></datalist><div class="small muted" id="cprobe">${t('주소를 넣으면 쓸 수 있는 모델 목록을 불러와요')}</div>` : ''}`).join('')}
        <p class="small muted">${t('CLI 자체 설정 파일에 저장돼서 터미널에서도 똑같이 동작해요. 기존 파일은 백업해둬요.')}</p></div>`,
      footer: `<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${t('연결')}</button>`,
      onMount: (el, close) => {
        $('[data-x]', el).onclick = () => close(undefined);
        $('[data-ok]', el).onclick = () => close(Object.fromEntries($$('[data-f]', el).map((i) => [i.dataset.f, i.value])));
        if (!hasProbe) return;
        const val = (k) => $(`[data-f="${k}"]`, el)?.value.trim() || '';
        let seq = 0;
        const probe = async () => {
          const base = val('baseUrl');
          if (!/^https?:\/\/./i.test(base)) return;
          const my = ++seq, out = $('#cprobe', el);
          out.textContent = t('모델 목록을 불러오는 중…');
          const r = await api('/api/setup/probe', { body: { baseUrl: base, apiKey: val('apiKey') } }).catch((e) => ({ ok: false, error: e.message }));
          if (my !== seq) return;
          if (r.ok) {
            $('#cmodels', el).innerHTML = r.models.map((m) => `<option value="${esc(m)}">`).join('');
            const mi = $('[data-f="model"]', el);
            if (!mi.value && r.models.length === 1) mi.value = r.models[0];
            out.innerHTML = `✓ ${t('모델 {n}개를 찾았어요. 모델 칸을 누르면 골라요', { n: r.models.length })}`;
          } else out.innerHTML = `<span class="warn-text">${esc(r.error)}</span>`;
        };
        let timer;
        $$('[data-f="baseUrl"], [data-f="apiKey"]', el).forEach((i) => (i.oninput = () => { clearTimeout(timer); timer = setTimeout(probe, 600); }));
        probe();
      },
    });
    if (!fields) return;
  }
  try {
    const r = await api('/api/setup/connect', { body: { tool, kind, fields } });
    toast(t('저장했어요: {file}', { file: r.file }));
  } catch (e) { toast(e.message, true); return; }
  await testConnectionUi(tool);
  after?.();
}

async function testConnectionUi(tool) {
  toast(t('{name} 연결을 확인하는 중…', { name: TOOL[tool].name }));
  try {
    const r = await api('/api/setup/test', { body: { tool } });
    if (r.ok) toast(t('✅ 연결됐어요 ({s}초) · 답: {reply}', { s: (r.ms / 1000).toFixed(1), reply: r.reply.slice(0, 40) }));
    else toast(t('⚠️ 연결 실패: {e}', { e: r.error.slice(0, 160) }), true);
    return r;
  } catch (e) { toast(e.message, true); return null; }
}

// ---------------------------------------------------------------- SCHEDULED MESSAGES
function whenFull(ms) {
  const d = new Date(ms);
  return d.toLocaleString(LOCALE, { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/** Queue a message for `session`: when its CLI's limit resets, or at a chosen time. */
async function scheduleSheet(session, { prompt = '' } = {}) {
  const r = await api(`/api/scheduled/reset/${session.tool}`).catch(() => ({}));
  const opts = [];
  if (r.reset) opts.push({ value: 'reset', icon: glyph('hourglass'), label: t('한도가 풀리면 바로'), desc: t('{when} · {label} 초기화 직후', { when: whenFull(r.reset.at), label: r.reset.label }) });
  opts.push({ value: 'time', icon: glyph('clock'), label: t('시간 정해서'), desc: t('원하는 날짜·시각에 보내요') });
  const when = await pick(t('언제 보낼까요?'), opts);
  if (!when) return false;
  let at = null;
  if (when === 'time') {
    const def = new Date(Date.now() + 3600_000); def.setSeconds(0, 0);
    const local = new Date(def.getTime() - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const v = await sheet({
      title: t('보낼 시각'),
      body: `<div class="pwform"><input type="datetime-local" id="schedat" value="${local}"></div>`,
      footer: `<button class="btn ghost" data-x>${t('취소')}</button><button class="btn primary" data-ok>${t('다음')}</button>`,
      onMount: (el, close) => { $('[data-x]', el).onclick = () => close(undefined); $('[data-ok]', el).onclick = () => close($('#schedat', el).value); },
    });
    if (!v) return false;
    at = new Date(v).getTime();
  }
  const msg = await promptSheet(t('보낼 메시지'), prompt || t('계속해줘. 한도 때문에 멈춘 작업을 이어서 진행해줘.'), { multiline: true, okLabel: t('예약') });
  if (!msg || !msg.trim()) return false;
  const prefs = composerPrefs(session.tool, session.id);
  try {
    const { item } = await api('/api/scheduled', { body: { tool: session.tool, sessionId: session.id, prompt: msg.trim(), model: prefs.model, effort: prefs.effort, perm: prefs.perm, when, at } });
    toast(t('⏰ {when}에 보낼게요', { when: whenFull(item.runAt) }));
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

function scheduledBanner(items) {
  return items.filter((x) => x.status === 'pending').map((x) => `<div class="banner sched">⏰ <span>${t('{when}에 보낼 예정', { when: whenFull(x.runAt) })}${x.whenType === 'reset' ? ` · ${t('한도 초기화 후')}` : ''}<br><b>${esc(clip1(x.prompt, 80))}</b></span>
    <button class="btn sm ghost" data-sched-cancel="${x.id}">${t('취소')}</button></div>`).join('');
}
const clip1 = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

async function viewScheduled() {
  const v = shell({ title: t('예약 메시지'), fab: false });
  const d = await api('/api/scheduled?all=1');
  const pending = d.items.filter((x) => x.status === 'pending');
  const done = d.items.filter((x) => x.status !== 'pending').slice(-20).reverse();
  const row = (x) => `<a class="srow" href="#/s/${x.tool}/${encodeURIComponent(x.sessionId)}"><div class="tool-avatar ${x.tool}">${TOOL[x.tool]?.short || '?'}</div>
    <div class="body"><div class="t"><span class="tt">${esc(x.title || x.sessionId)}</span></div>
    <div class="m"><span>${x.status === 'pending' ? t('{when}에 보낼 예정', { when: whenFull(x.runAt) }) : x.status === 'sent' ? t('보냈어요') : x.status === 'canceled' ? t('취소됨') : t('실패: {e}', { e: esc(x.error || '') })}</span></div>
    <div class="p">${esc(x.prompt)}</div></div>${x.status === 'pending' ? `<button class="btn sm ghost" data-sched-cancel="${x.id}">${t('취소')}</button>` : ''}</a>`;
  v.innerHTML = `${pending.length ? `<div class="card list">${pending.map(row).join('')}</div>` : `<div class="empty" style="padding-top:12vh"><b>${t('예약된 메시지가 없어요')}</b>${t('대화 화면 ⋯ 메뉴나 한도 초과 안내에서 예약할 수 있어요')}</div>`}
    ${done.length ? `<div class="section"><div class="section-h"><h2>${t('지난 예약')}</h2></div><div class="card list">${done.map(row).join('')}</div></div>` : ''}`;
  $$('[data-sched-cancel]', v).forEach((b) => (b.onclick = async (e) => { e.preventDefault(); await api(`/api/scheduled/${b.dataset.schedCancel}/cancel`, { method: 'POST' }); toast(t('예약을 취소했어요')); render(); }));
}

// ---------------------------------------------------------------- extension host (#187)
const extSlots = new Map();
const extRenderHooks = [];
const extLoadedUrls = new Set();

function renderExtSlot(name, ctx) {
  const fns = extSlots.get(name);
  if (!fns?.length) return { html: '', mount: () => {} };
  const htmls = [];
  const mounts = [];
  for (const fn of fns) {
    try {
      const out = fn(ctx);
      if (typeof out === 'string' && out) htmls.push(out);
      else if (out && typeof out === 'object') {
        if (out.html) htmls.push(String(out.html));
        if (typeof out.onMount === 'function') mounts.push(out.onMount);
      }
    } catch (e) { console.error(`[ext] slot "${name}" error:`, e); }
  }
  return {
    html: htmls.join(''),
    mount(el) {
      if (!el || !mounts.length) return;
      for (const m of mounts) { try { m(el, ctx); } catch (e) { console.error(`[ext] slot "${name}" onMount error:`, e); } }
    },
  };
}

function runExtRenderHooks(info) {
  if (!extRenderHooks.length) return;
  for (const fn of extRenderHooks) { try { fn(info); } catch (e) { console.error('[ext] onRender error:', e); } }
}

async function loadExtensionAssets(assets) {
  if (!assets) return;
  for (const href of assets.css || []) {
    if (!href || extLoadedUrls.has(href)) continue;
    extLoadedUrls.add(href);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
  for (const src of assets.js || []) {
    if (!src || extLoadedUrls.has(src)) continue;
    extLoadedUrls.add(src);
    try { await import(src); } catch (e) { console.error(`[ext] failed to load ${src}:`, e); }
  }
}

window.BatonExt = Object.freeze({
  apiVersion: 1,
  getState: () => G.state,
  getUser: () => G.state?.extensions?.user || null,
  api, toast, sheet, pick, promptSheet, shell, esc, t, render, loadState,
  registerRoute(pattern, handler, tab = 'tools', sideTab = null) {
    const re = pattern instanceof RegExp ? pattern : new RegExp(`^#?${String(pattern).startsWith('/') ? '' : '/'}${String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    routes.push([re, handler, tab, sideTab]);
  },
  registerSlot(name, fn) {
    if (typeof fn !== 'function') return;
    const key = String(name || '');
    if (!extSlots.has(key)) extSlots.set(key, []);
    extSlots.get(key).push(fn);
  },
  onRender(fn) {
    if (typeof fn === 'function') extRenderHooks.push(fn);
  },
});

// ---------------------------------------------------------------- boot
WS = createDesktopWorkspace({
  app, G, TOOL, ICON, glyph, t, esc, ago, projectName, api, toast, sheet, pick, searchPick, folderPicker, store,
  mountChatPane, mountNewChatPane, mountProjectDrawer, drawRunPill, render, isKeyboardField,
});
TERM = createTerminalDock({
  $, esc, t, api, toast, pick,
  defaultCwd: () => G.state?.defaultCwd || '~',
  // skills installed from the terminal show up as soon as it closes
  onClosed: () => { if (/^#\/skills$/.test((location.hash || '').split('?')[0])) render(); },
});
window.addEventListener('baton:terminal', () => TERM.toggle());
ROUTINES = createRoutinesUI({
  G, $, $$, esc, t, api, toast, shell, sheet, pick, promptSheet, folderPicker,
  TOOL, toolOf, INSTALLED, TOOL_IDS, ICON, glyph, md, ago, fmtDur, shortPath, projectName,
  permCatalog, permChipLabel, permTierClass, defaultPermOf, pickPermSheet, effectiveOpts, EFFORT_DESC,
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'navigate' && e.data.url) {
    // Tapping a notification while Baton is already open: go to that chat inside this page. Assigning the
    // same URL (or only its hash) would otherwise do nothing, or reload the whole app.
    if (isKeyboardField(document.activeElement)) document.activeElement.blur();
    while (sheetStack.length) sheetStack[sheetStack.length - 1](undefined);
    const u = new URL(e.data.url, location.href);
    if (u.origin !== location.origin) location.href = e.data.url;
    else if ((u.hash || '#/') === (location.hash || '#/')) render();
    else location.hash = u.hash || '#/';
    settleViewport({ force: true });
  }
  if (e.data?.type === 'desk-cards?') e.ports[0]?.postMessage({ cards: deskNotifyOn() && document.visibilityState === 'visible' });
});
pushStatus().then((p) => { desk.pushOn = Boolean(p.sub); }).catch(() => {});
(async () => {
  $$('[data-t]', $('#tabbar')).forEach((el) => { el.textContent = t(el.dataset.t); });
  // If launched directly into a chat (e.g. from a phone notification), enter chat-mode immediately so the
  // tab bar doesn't flash or skew viewport height before loadState() finishes.
  const bootHash = (location.hash || '#/').split('?')[0];
  const bootRoute = routes.find(([re]) => bootHash.match(re));
  if (bootRoute && bootRoute[2] === null) document.body.classList.add('chat-mode');
  syncViewport();
  await loadState();
  await loadExtensionAssets(G.state?.extensions?.assets);
  // first run: nothing set up yet -> onboarding
  if (G.state && !G.state.settings?.setupDone && !(G.state.tools || []).some((x) => x.installed) && !location.hash.startsWith('#/setup')) location.hash = '#/setup';
  await render();
  settleViewport({ force: true });
  TERM.restore().catch(() => {});
})();
