// User-customizable Routines UI (Stage 1: presets, multi-step sequential runs, recovery & inspection).
export function createRoutinesUI(ctx) {
  const {
    G, $, $$, esc, t, api, toast, shell, sheet, pick, promptSheet, folderPicker,
    TOOL, toolOf, INSTALLED, TOOL_IDS, ICON, glyph, md, ago, fmtDur, shortPath, projectName,
    permCatalog, permChipLabel, permTierClass, defaultPermOf, pickPermSheet, effectiveOpts, EFFORT_DESC,
  } = ctx;

  const STATUS_META = {
    running: { cls: 'run', label: () => t('실행 중') },
    paused: { cls: 'warn', label: () => t('확인 필요') },
    interrupted: { cls: 'warn', label: () => t('중단됨 · 확인 필요') },
    completed: { cls: 'ok', label: () => t('완료') },
    failed: { cls: 'err', label: () => t('실패') },
    canceled: { cls: 'muted', label: () => t('중단됨') },
    pending: { cls: 'muted', label: () => t('대기 중') },
  };

  const INPUT_KIND_OPTS = () => [
    { value: 'text', label: t('한 줄 텍스트'), desc: t('짧은 키워드, 브랜치 이름, 참고 사항 등') },
    { value: 'textarea', label: t('여러 줄 텍스트 (로그·에러)'), desc: t('스택 트레이스, 콘솔 로그, 긴 설명을 붙여넣을 때') },
    { value: 'pr', label: t('PR 번호 (자동 감지)'), desc: t('현재 브랜치의 GitHub PR 번호를 자동으로 채워줘요') },
    { value: 'path', label: t('파일 · 폴더 경로'), desc: t('분석하거나 수정할 대상 경로') },
    { value: 'select', label: t('선택지 목록'), desc: t('미리 정한 옵션 중 하나를 고르게 해요') },
  ];

  const SESSION_MODE_OPTS = () => [
    { value: 'new', label: t('새 세션에서 시작'), desc: t('독립된 새 세션에서 깔끔하게 실행해요') },
    { value: 'current', label: t('실행한 채팅 세션 이어가기'), desc: t('채팅 화면에서 실행했을 때 그 세션의 맥락을 이어받아요 (같은 CLI일 때)') },
    { value: 'reuse', label: t('루틴 내 같은 CLI 세션 유지'), desc: t('앞 단계에서 같은 CLI가 만든 세션을 이어서 실행해요') },
  ];

  const statusPill = (status) => {
    const m = STATUS_META[status] || { cls: 'muted', label: () => status };
    return `<span class="rt-pill ${m.cls}">${esc(m.label())}</span>`;
  };

  const sessionModeLabel = (mode) => (mode === 'current' ? t('현재 세션 이어가기') : mode === 'reuse' ? t('루틴 내 세션 유지') : t('새 세션'));

  const stepFlowHtml = (steps = []) => steps.map((st, i) => {
    const info = toolOf(st.tool);
    return `<span class="rt-flow-item"><span class="tool-badge ${esc(st.tool)}">${esc(info.name)}</span>${st.model ? `<span class="muted">${esc(st.model)}</span>` : ''}<span class="rt-perm-tag ${permTierClass(st.tool, st.perm)}">${esc(permChipLabel(st.tool, st.perm))}</span></span>${i < steps.length - 1 ? '<span class="rt-arrow">→</span>' : ''}`;
  }).join('');

  // ---------------- Preflight Run Sheet (Codex #1) ----------------
  async function openRoutineRunSheet(routine, { cwd = null, originSessionKey = null, onStarted = null } = {}) {
    let curCwd = cwd || G.state?.defaultCwd || '~';
    let curSessionKey = originSessionKey || '';
    let contextData = null;
    const needsCurrentSession = (routine.steps || []).some((s) => s.sessionMode === 'current');
    const stepOverrides = (routine.steps || []).map((st) => ({
      tool: st.tool, model: st.model || '', effort: st.effort || '', perm: st.perm, sessionMode: st.sessionMode || 'new',
    }));
    const values = {};
    for (const inp of routine.inputs || []) values[inp.key] = inp.defaultValue || '';
    let prManuallyEdited = false;
    const prInputs = (routine.inputs || []).filter((x) => x.kind === 'pr');
    const hasPrInput = prInputs.length > 0;

    const actionText = routine.actionLabel || t('루틴 실행');
    const hasWriteStep = (routine.steps || []).some((s) => s.perm !== 'plan');

    return sheet({
      title: routine.name,
      closable: true,
      className: 'rt-run-sheet',
      body: `
        ${routine.description ? `<p class="small muted" style="margin:0 0 12px">${esc(routine.description)}</p>` : ''}
        <div class="rt-preflight" data-preflight>
          <div class="small muted">${t('실행 대상을 확인하는 중…')}</div>
        </div>
        <div class="rt-form-fields" data-inputs></div>
        <div class="rt-preview-box">
          <div class="rt-preview-h"><span>${t('실행 단계')} (${(routine.steps || []).length})</span>${hasWriteStep ? `<span class="flag warn">${t('쓰기/명령 실행 포함')}</span>` : `<span class="flag">${t('읽기 전용')}</span>`}</div>
          <div class="rt-flow" data-flow>${stepFlowHtml(stepOverrides)}</div>
        </div>`,
      footer: `<button type="button" class="btn ghost" data-cancel>${t('취소')}</button><button type="button" class="btn primary" data-go>${glyph('play', 'inl')}${esc(actionText)}</button>`,
      onMount: (el, close) => {
        const preEl = $('[data-preflight]', el);
        const inpEl = $('[data-inputs]', el);
        const goBtn = $('[data-go]', el);
        $('[data-cancel]', el).onclick = () => close(null);

        // The detected PR line describes the current branch; say so when the typed number points elsewhere.
        const updatePrNote = () => {
          const note = $('[data-pr-note]', preEl);
          if (!note) return;
          const typed = prInputs.map((x) => String(values[x.key] || '').trim().replace(/^#/, '')).find(Boolean) || '';
          note.textContent = typed && contextData?.pr?.number && typed !== String(contextData.pr.number)
            ? t('입력한 PR #{n}은 현재 브랜치의 PR과 달라요. 입력한 번호로 실행해요', { n: typed })
            : '';
        };

        const drawInputs = () => {
          const list = routine.inputs || [];
          if (!list.length) {
            inpEl.innerHTML = '';
            return;
          }
          inpEl.innerHTML = list.map((inp) => {
            const val = values[inp.key] ?? '';
            const req = inp.required ? ' <span class="rt-req">*</span>' : '';
            if (inp.kind === 'textarea') {
              return `<label class="rt-field"><span>${esc(inp.label)}${req}</span><textarea rows="5" data-inp="${esc(inp.key)}" placeholder="${esc(inp.placeholder || '')}">${esc(val)}</textarea></label>`;
            }
            if (inp.kind === 'select' && inp.options?.length) {
              return `<label class="rt-field"><span>${esc(inp.label)}${req}</span><select data-inp="${esc(inp.key)}">${inp.options.map((o) => `<option value="${esc(o)}"${o === val ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
            }
            const inputMode = inp.kind === 'pr' ? ' inputmode="numeric"' : '';
            return `<label class="rt-field"><span>${esc(inp.label)}${req}</span><input type="text"${inputMode} data-inp="${esc(inp.key)}" value="${esc(val)}" placeholder="${esc(inp.placeholder || '')}" autocomplete="off"></label>`;
          }).join('');
          $$('[data-inp]', inpEl).forEach((field) => {
            const key = field.dataset.inp;
            const def = list.find((x) => x.key === key);
            field.oninput = () => {
              values[key] = field.value;
              if (def?.kind === 'pr') { prManuallyEdited = true; updatePrNote(); }
            };
          });
        };

        const drawPreflight = () => {
          const c = contextData;
          if (!c) {
            preEl.innerHTML = `<div class="small muted">${t('실행 대상을 확인하는 중…')}</div>`;
            return;
          }
          const gitLine = [
            c.repo ? `<b>${esc(c.repo)}</b>` : '',
            c.branch ? `<code>${esc(c.branch)}</code>` : '',
            c.dirtyCount ? `<span class="muted">${t('변경 {n}개', { n: c.dirtyCount })}</span>` : '',
          ].filter(Boolean).join(' · ');
          const prLine = c.pr
            ? `<div class="rt-pf-row"><span class="rt-pf-k">${t('감지된 PR')}</span><span class="rt-pf-v"><a href="${esc(c.pr.url)}" target="_blank" rel="noopener">#${esc(c.pr.number)} ${esc(c.pr.title)}</a><div class="small muted" data-pr-note></div></span></div>`
            : '';
          const noRepoWarn = hasPrInput && !c.repo
            ? `<div class="rt-pf-row"><span class="rt-pf-k"></span><span class="rt-pf-v small rt-warn-text">${glyph('alert', 'inl')}${t('이 폴더는 GitHub 저장소가 아니에요. PR 단계가 실패할 수 있으니 저장소 폴더로 바꿔 주세요')}</span></div>`
            : '';

          let sessionHtml = '';
          if (needsCurrentSession) {
            const opts = c.sessions || [];
            const bound = c.originSession || opts.find((s) => s.key === curSessionKey) || null;
            const currentStep = (routine.steps || []).find((s) => s.sessionMode === 'current');
            const toolMismatch = bound && currentStep && bound.tool !== currentStep.tool;
            sessionHtml = `<div class="rt-pf-row rt-pf-session">
              <span class="rt-pf-k">${t('대상 세션')}</span>
              <div class="rt-pf-v">
                <select data-sess-pick>
                  <option value="">${t('새 세션으로 시작')}</option>
                  ${opts.map((s) => `<option value="${esc(s.key)}"${s.key === curSessionKey ? ' selected' : ''}>[${esc(toolOf(s.tool).name)}] ${esc(s.title)}${s.running ? ` (${t('실행 중')})` : ''}</option>`).join('')}
                  ${bound && !opts.some((s) => s.key === bound.key) ? `<option value="${esc(bound.key)}" selected>[${esc(toolOf(bound.tool).name)}] ${esc(bound.title)}</option>` : ''}
                </select>
                ${toolMismatch ? `<div class="small muted" style="margin-top:4px">${t('선택한 세션({a})과 단계 CLI({b})가 달라 새 {b} 세션으로 시작해요', { a: toolOf(bound.tool).name, b: toolOf(currentStep.tool).name })}</div>` : ''}
              </div>
            </div>`;
          }

          preEl.innerHTML = `
            <div class="rt-pf-row">
              <span class="rt-pf-k">${t('작업 폴더')}</span>
              <span class="rt-pf-v"><code>${esc(c.cwdDisplay || shortPath(curCwd))}</code></span>
              <button type="button" class="btn sm ghost" data-pick-cwd>${t('변경')}</button>
            </div>
            ${gitLine ? `<div class="rt-pf-row"><span class="rt-pf-k">Git</span><span class="rt-pf-v">${gitLine}</span></div>` : ''}
            ${prLine}
            ${noRepoWarn}
            ${sessionHtml}`;
          updatePrNote();

          $('[data-pick-cwd]', preEl).onclick = async () => {
            const picked = await folderPicker(curCwd, { allowNew: false });
            if (!picked) return;
            curCwd = picked;
            curSessionKey = '';
            prManuallyEdited = false;
            await loadContext();
          };
          const sessSel = $('[data-sess-pick]', preEl);
          if (sessSel) {
            sessSel.onchange = () => {
              curSessionKey = sessSel.value;
              drawPreflight();
            };
          }
        };

        const loadContext = async () => {
          preEl.innerHTML = `<div class="small muted">${t('실행 대상을 확인하는 중…')}</div>`;
          try {
            const qs = new URLSearchParams({ cwd: curCwd });
            if (curSessionKey) qs.set('sessionKey', curSessionKey);
            contextData = await api(`/api/routines/context?${qs}`);
            if (contextData.cwd) curCwd = contextData.cwd;
            // Auto-fill `pr` input if detected and user hasn't typed a custom PR number
            if (contextData.pr?.number && !prManuallyEdited) {
              for (const inp of routine.inputs || []) {
                if (inp.kind === 'pr' && !String(values[inp.key] || '').trim()) {
                  values[inp.key] = contextData.pr.number;
                }
              }
            }
            drawPreflight();
            drawInputs();
          } catch (e) {
            preEl.innerHTML = `<div class="small muted">${esc(e.message)}</div>`;
          }
        };

        drawInputs();
        loadContext();

        goBtn.onclick = async () => {
          for (const inp of routine.inputs || []) {
            if (inp.required && !String(values[inp.key] || '').trim()) {
              toast(t('필수 입력값을 채워주세요: {label}', { label: inp.label }), true);
              $(`[data-inp="${CSS.escape(inp.key)}"]`, inpEl)?.focus();
              return;
            }
          }
          goBtn.disabled = true;
          try {
            const res = await api(`/api/routines/${encodeURIComponent(routine.id)}/run`, {
              body: {
                cwd: curCwd,
                originSessionKey: curSessionKey || null,
                inputs: values,
                stepOverrides,
              },
            });
            close(res.run);
            if (onStarted) onStarted(res.run);
            else location.hash = `#/routines/run/${encodeURIComponent(res.run.id)}`;
          } catch (e) {
            goBtn.disabled = false;
            toast(e.message, true);
          }
        };
      },
    });
  }

  // ---------------- Quick picker from Chat Session menu ----------------
  async function pickAndRunRoutine({ cwd, sessionKey = null, project = null } = {}) {
    try {
      const qs = project ? `?project=${encodeURIComponent(project)}` : '';
      const d = await api(`/api/routines${qs}`);
      const all = [...(d.routines || []), ...(d.starters || [])];
      if (!all.length) {
        location.hash = '#/routines/new';
        return;
      }
      const pickedId = await pick(t('실행할 루틴 선택'), [
        ...all.map((r) => ({
          value: r.id,
          icon: glyph(r.builtin ? 'spark' : 'steps'),
          label: r.name,
          desc: `${r.steps.length}${t('단계')} · ${r.steps.map((s) => toolOf(s.tool).name).join(' → ')}${r.description ? ` · ${r.description}` : ''}`,
        })),
        { value: '__manage', icon: glyph('sliders'), label: t('루틴 관리 · 새로 만들기'), desc: t('나만의 반복 작업 루틴을 추가하거나 편집해요') },
      ]);
      if (!pickedId) return;
      if (pickedId === '__manage') { location.hash = '#/routines'; return; }
      const target = all.find((r) => r.id === pickedId);
      if (target) await openRoutineRunSheet(target, { cwd, originSessionKey: sessionKey });
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------------- Routines Hub (#/routines) ----------------
  async function viewRoutines() {
    const v = shell({
      title: t('루틴'),
      fab: false,
      right: `<a class="icon-btn" href="#/routines/new" aria-label="${t('새 루틴 만들기')}" title="${t('새 루틴 만들기')}">${ICON.plus}</a>`,
    });
    const d = await api('/api/routines');
    const routines = d.routines || [];
    const starters = d.starters || [];
    const runs = d.runs || [];

    const runRow = (r) => {
      const stepTxt = r.totalSteps ? `${Math.min(r.currentStep + (r.status === 'completed' ? 0 : 1), r.totalSteps)}/${r.totalSteps}${t('단계')}` : '';
      return `<a class="srow" href="#/routines/run/${encodeURIComponent(r.id)}">
        <div class="tool-avatar ${esc(r.lastStep?.tool || 'claude')}">${r.status === 'running' ? '<span class="live-dot busy"></span>' : ''}${esc(toolOf(r.lastStep?.tool || 'claude').short)}</div>
        <div class="body">
          <div class="t"><span class="tt">${esc(r.routineName)}</span>${statusPill(r.status)}</div>
          <div class="m"><span>${esc(r.projectName || r.cwdDisplay)}</span>${stepTxt ? `<span>· ${esc(stepTxt)}</span>` : ''}<span>· ${ago(r.updated || r.created)}</span></div>
          ${r.error ? `<div class="p muted">${esc(r.error)}</div>` : ''}
        </div>
        <span class="muted">›</span>
      </a>`;
    };

    const routineCard = (r) => `<div class="card rt-card" data-rt="${esc(r.id)}">
      <div class="rt-card-top">
        <div class="rt-card-title">
          <b>${esc(r.name)}</b>
          ${r.builtin ? `<span class="flag">${t('기본 스타터')}</span>` : (r.scope === 'project' ? `<span class="flag">${esc(r.projectName || t('프로젝트'))}</span>` : `<span class="flag">${t('전역')}</span>`)}
        </div>
        ${r.description ? `<p class="small muted rt-card-desc">${esc(r.description)}</p>` : ''}
      </div>
      <div class="rt-flow">${stepFlowHtml(r.steps)}</div>
      <div class="rt-card-actions">
        <button type="button" class="btn sm primary" data-run="${esc(r.id)}">${glyph('play', 'inl')}${esc(r.actionLabel || t('실행'))}</button>
        ${r.builtin
          ? `<button type="button" class="btn sm ghost" data-clone="${esc(r.id)}">${glyph('copy', 'inl')}${t('내 루틴으로 복제')}</button>`
          : `<a class="btn sm ghost" href="#/routines/edit/${encodeURIComponent(r.id)}">${glyph('edit', 'inl')}${t('편집')}</a>
             <button type="button" class="btn sm ghost" data-clone="${esc(r.id)}">${glyph('copy', 'inl')}${t('복제')}</button>
             <button type="button" class="btn sm ghost danger" data-del="${esc(r.id)}">${glyph('trash', 'inl')}${t('삭제')}</button>`}
      </div>
    </div>`;

    v.innerHTML = `
      <a class="card tool-card sk-new" href="#/routines/new">
        <div class="ti">${glyph('steps')}</div>
        <div class="tb"><b>${t('새 루틴 만들기')}</b><span>${t('CLI · 모델 · 권한 · 프롬프트를 묶어 반복 작업을 원클릭으로 실행해요')}</span></div>
        <span class="muted">›</span>
      </a>
      ${runs.length ? `<div class="section"><div class="section-h"><h2>${t('최근 실행')}</h2><span class="count">${runs.length}</span></div><div class="card list">${runs.slice(0, 8).map(runRow).join('')}</div></div>` : ''}
      <div class="section">
        <div class="section-h"><h2>${t('내 루틴')}</h2><span class="count">${routines.length}</span></div>
        ${routines.length
          ? `<div class="rt-grid">${routines.map(routineCard).join('')}</div>`
          : `<div class="card empty"><b>${t('직접 만든 루틴이 아직 없어요')}</b>${t('아래 기본 스타터를 바로 실행하거나 복제해서 원하는 CLI·모델로 바꿔보세요')}</div>`}
      </div>
      <div class="section">
        <div class="section-h"><h2>${t('기본 스타터')}</h2><span class="count">${starters.length}</span></div>
        <div class="rt-grid">${starters.map(routineCard).join('')}</div>
      </div>`;

    const allById = new Map([...routines, ...starters].map((r) => [r.id, r]));
    $$('[data-run]', v).forEach((b) => (b.onclick = () => {
      const r = allById.get(b.dataset.run);
      if (r) openRoutineRunSheet(r, { cwd: r.project || G.state?.defaultCwd || '~' });
    }));
    $$('[data-clone]', v).forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try {
        const res = await api(`/api/routines/${encodeURIComponent(b.dataset.clone)}/clone`, { body: {} });
        toast(t('내 루틴으로 복제했어요'));
        location.hash = `#/routines/edit/${encodeURIComponent(res.routine.id)}`;
      } catch (e) { b.disabled = false; toast(e.message, true); }
    }));
    $$('[data-del]', v).forEach((b) => (b.onclick = async () => {
      const r = allById.get(b.dataset.del);
      if (!r) return;
      const ok = await pick(t('「{name}」 루틴을 지울까요?', { name: r.name }), [
        { value: 'yes', icon: glyph('trash'), label: t('삭제하기'), desc: t('이전 실행 기록은 남아 있어요'), danger: true },
        { value: 'no', label: t('취소') },
      ]);
      if (ok !== 'yes') return;
      try {
        await api(`/api/routines/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
        toast(t('루틴을 지웠어요'));
        viewRoutines();
      } catch (e) { toast(e.message, true); }
    }));
  }

  // ---------------- Routine Editor (#/routines/new, #/routines/edit/:id) ----------------
  async function viewRoutineEdit(editId = null) {
    const isEdit = Boolean(editId);
    const v = shell({
      title: isEdit ? t('루틴 편집') : t('새 루틴 만들기'),
      fab: false,
      refresh: false,
      right: `<a class="icon-btn" href="#/routines" aria-label="${t('목록')}">${ICON.back}</a>`,
    });

    const firstTool = INSTALLED()[0] || 'claude';
    let state = {
      name: '',
      description: '',
      actionLabel: '',
      scope: 'global',
      project: '',
      inputs: [],
      steps: [{
        id: 'step-1',
        name: t('1단계'),
        tool: firstTool,
        model: '',
        effort: '',
        perm: defaultPermOf(firstTool),
        sessionMode: 'new',
        prompt: '',
      }],
    };

    if (isEdit) {
      try {
        const d = await api(`/api/routines/${encodeURIComponent(editId)}`);
        const r = d.routine;
        state = {
          name: r.name || '',
          description: r.description || '',
          actionLabel: r.actionLabel || '',
          scope: r.scope || 'global',
          project: r.project || '',
          inputs: (r.inputs || []).map((x) => ({ ...x, optionsText: (x.options || []).join(', ') })),
          steps: (r.steps || []).map((s) => ({ ...s })),
        };
      } catch (e) {
        v.innerHTML = `<div class="empty"><b>${t('루틴을 불러오지 못했어요')}</b>${esc(e.message)}</div>`;
        return;
      }
    }

    const draw = () => {
      const chipsFor = (idx) => [
        ...state.inputs.filter((x) => x.key?.trim()).map((x) => ({ token: `{{${x.key.trim()}}}`, label: x.label || x.key })),
        ...(idx > 0 ? [{ token: '{{prev.output}}', label: t('이전 단계 결과') }] : []),
        ...Array.from({ length: Math.max(0, idx - 1) }, (_, j) => ({ token: `{{steps.${j + 1}.output}}`, label: t('{n}단계 결과', { n: j + 1 }) })),
        { token: '{{cwd}}', label: t('작업 폴더') },
        { token: '{{project}}', label: t('프로젝트 이름') },
        { token: '{{branch}}', label: t('현재 브랜치') },
      ];

      v.innerHTML = `
        <div class="card rt-ed-sec">
          <h3>${t('기본 정보')}</h3>
          <label class="rt-field"><span>${t('루틴 이름')} <span class="rt-req">*</span></span>
            <input type="text" id="rt-name" value="${esc(state.name)}" placeholder="${t('예: PR 꼼꼼 리뷰 · 서버 에러 로그 분석')}">
          </label>
          <label class="rt-field"><span>${t('설명 (선택)')}</span>
            <input type="text" id="rt-desc" value="${esc(state.description)}" placeholder="${t('이 루틴이 어떤 작업을 자동화하는지 간단히 적어주세요')}">
          </label>
          <label class="rt-field"><span>${t('실행 버튼 문구 (선택)')}</span>
            <input type="text" id="rt-act" value="${esc(state.actionLabel)}" placeholder="${t('예: 리뷰하고 PR에 댓글 남기기 · 로그 분석 시작')}">
          </label>
          <div class="rt-row-inline">
            <label class="rt-field" style="flex:1"><span>${t('적용 범위')}</span>
              <select id="rt-scope">
                <option value="global"${state.scope === 'global' ? ' selected' : ''}>${t('모든 프로젝트 (전역)')}</option>
                <option value="project"${state.scope === 'project' ? ' selected' : ''}>${t('특정 프로젝트 전용')}</option>
              </select>
            </label>
            ${state.scope === 'project' ? `<div class="rt-field" style="flex:1"><span>${t('프로젝트 폴더')}</span>
              <div class="rt-proj-pick"><code>${esc(shortPath(state.project) || t('선택 안 됨'))}</code><button type="button" class="btn sm ghost" id="rt-proj-btn">${t('선택')}</button></div>
            </div>` : ''}
          </div>
        </div>

        <div class="card rt-ed-sec">
          <div class="rt-sec-h">
            <div><h3>${t('입력 변수')}</h3><p class="small muted">${t('실행할 때 매번 달라지는 값(예: PR 번호, 에러 로그)을 받아 프롬프트에 넣어요')}</p></div>
            <button type="button" class="btn sm ghost" id="rt-add-inp">${glyph('plus', 'inl')}${t('변수 추가')}</button>
          </div>
          <div class="rt-inp-list">
            ${state.inputs.length ? state.inputs.map((inp, idx) => `
              <div class="rt-subcard" data-inp-idx="${idx}">
                <div class="rt-subcard-top">
                  <b>${t('변수')} #${idx + 1}</b>
                  <button type="button" class="btn sm ghost danger" data-del-inp="${idx}">${t('삭제')}</button>
                </div>
                <div class="rt-row-inline">
                  <label class="rt-field" style="flex:1"><span>${t('변수 키 (영문)')}</span><input type="text" data-ik="key" value="${esc(inp.key)}" placeholder="pr / log / target"></label>
                  <label class="rt-field" style="flex:1.4"><span>${t('화면에 보일 이름')}</span><input type="text" data-ik="label" value="${esc(inp.label)}" placeholder="${t('예: PR 번호')}"></label>
                </div>
                <div class="rt-row-inline">
                  <label class="rt-field" style="flex:1"><span>${t('입력 형식')}</span>
                    <select data-ik="kind">${INPUT_KIND_OPTS().map((o) => `<option value="${o.value}"${inp.kind === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
                  </label>
                  <label class="rt-field" style="flex:1"><span>${t('안내 문구 (선택)')}</span><input type="text" data-ik="placeholder" value="${esc(inp.placeholder || '')}" placeholder="${t('입력 예시')}"></label>
                </div>
                ${inp.kind === 'select' ? `<label class="rt-field"><span>${t('선택지 (쉼표로 구분)')}</span><input type="text" data-ik="optionsText" value="${esc(inp.optionsText || (inp.options || []).join(', '))}" placeholder="옵션1, 옵션2, 옵션3"></label>` : ''}
                <label class="small rt-check"><input type="checkbox" data-ik="required"${inp.required ? ' checked' : ''}> ${t('필수 입력')}</label>
              </div>`).join('') : `<p class="small muted" style="margin:6px 0 0">${t('입력 변수가 없으면 실행 버튼만 눌러 바로 시작해요')}</p>`}
          </div>
        </div>

        <div class="card rt-ed-sec">
          <div class="rt-sec-h">
            <div><h3>${t('실행 단계')} (${state.steps.length})</h3><p class="small muted">${t('1개면 단발 실행, 2개 이상이면 이전 단계 결과를 다음 단계로 넘기며 순서대로 실행해요')}</p></div>
            <button type="button" class="btn sm ghost" id="rt-add-step">${glyph('plus', 'inl')}${t('단계 추가')}</button>
          </div>
          <div class="rt-step-list">
            ${state.steps.map((st, idx) => {
              const { model, effort } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
              return `<div class="rt-subcard rt-step-ed" data-st-idx="${idx}">
                <div class="rt-subcard-top">
                  <b>${t('{n}단계', { n: idx + 1 })}</b>
                  <div class="rt-subcard-btns">
                    ${idx > 0 ? `<button type="button" class="btn sm ghost" data-mv-step="${idx}:-1" aria-label="${t('위로')}">↑</button>` : ''}
                    ${idx < state.steps.length - 1 ? `<button type="button" class="btn sm ghost" data-mv-step="${idx}:1" aria-label="${t('아래로')}">↓</button>` : ''}
                    ${state.steps.length > 1 ? `<button type="button" class="btn sm ghost danger" data-del-step="${idx}">${t('삭제')}</button>` : ''}
                  </div>
                </div>
                <label class="rt-field"><span>${t('단계 이름')}</span><input type="text" data-sk="name" value="${esc(st.name)}" placeholder="${t('예: 로그 패턴 분석 · PR 리뷰 코멘트')}"></label>
                <div class="rt-opt-bar">
                  <button type="button" class="opt" data-spick="tool">${esc(toolOf(st.tool).name)}</button>
                  <button type="button" class="opt" data-spick="model">${esc(model?.short || st.model || t('기본 모델'))}</button>
                  <button type="button" class="opt" data-spick="effort">${t('노력')} ${esc(st.effort || effort || t('기본'))}</button>
                  <button type="button" class="opt ${permTierClass(st.tool, st.perm)}" data-spick="perm">${esc(permChipLabel(st.tool, st.perm))}</button>
                  <button type="button" class="opt" data-spick="sessionMode">${esc(sessionModeLabel(st.sessionMode))}</button>
                </div>
                <label class="rt-field"><span>${t('프롬프트')} <span class="rt-req">*</span></span>
                  <textarea rows="5" data-sk="prompt" placeholder="${t('이 단계에서 CLI에게 시킬 일을 적어주세요. 아래 변수 칩을 누르면 커서 위치에 들어가요.')}">${esc(st.prompt)}</textarea>
                </label>
                <div class="rt-token-chips">
                  ${chipsFor(idx).map((c) => `<button type="button" class="rt-tok" data-ins="${esc(c.token)}">${esc(c.token)} <span class="muted">${esc(c.label)}</span></button>`).join('')}
                </div>
              </div>`;
            }).join('')}
          </div>
        </div>

        <div class="rt-ed-footer">
          <a class="btn ghost" href="#/routines">${t('취소')}</a>
          <button type="button" class="btn primary" id="rt-save">${isEdit ? t('변경 저장') : t('루틴 저장')}</button>
        </div>`;

      // Bind base fields
      $('#rt-name', v).oninput = (e) => { state.name = e.target.value; };
      $('#rt-desc', v).oninput = (e) => { state.description = e.target.value; };
      $('#rt-act', v).oninput = (e) => { state.actionLabel = e.target.value; };
      $('#rt-scope', v).onchange = (e) => { state.scope = e.target.value; draw(); };
      $('#rt-proj-btn', v)?.addEventListener('click', async () => {
        const p = await folderPicker(state.project || G.state?.defaultCwd || '~', { allowNew: false });
        if (p) { state.project = p; draw(); }
      });

      // Bind inputs
      $('#rt-add-inp', v).onclick = () => {
        state.inputs.push({ key: `var${state.inputs.length + 1}`, label: '', kind: 'text', required: false, defaultValue: '', placeholder: '', optionsText: '' });
        draw();
      };
      $$('[data-del-inp]', v).forEach((b) => (b.onclick = () => { state.inputs.splice(+b.dataset.delInp, 1); draw(); }));
      $$('[data-inp-idx]', v).forEach((card) => {
        const idx = +card.dataset.inpIdx;
        $$('[data-ik]', card).forEach((f) => {
          const k = f.dataset.ik;
          // the key re-renders the variable chips, so it commits on change (blur) instead of every keystroke
          const ev = f.type === 'checkbox' || f.tagName === 'SELECT' || k === 'key' ? 'onchange' : 'oninput';
          f[ev] = () => {
            state.inputs[idx][k] = f.type === 'checkbox' ? f.checked : f.value;
            if (k === 'kind' || k === 'key') draw();
          };
        });
      });

      // Bind steps
      $('#rt-add-step', v).onclick = () => {
        const tId = INSTALLED()[0] || 'claude';
        state.steps.push({ id: `step-${state.steps.length + 1}`, name: t('{n}단계', { n: state.steps.length + 1 }), tool: tId, model: '', effort: '', perm: defaultPermOf(tId), sessionMode: 'new', prompt: '' });
        draw();
      };
      $$('[data-del-step]', v).forEach((b) => (b.onclick = () => { state.steps.splice(+b.dataset.delStep, 1); draw(); }));
      $$('[data-mv-step]', v).forEach((b) => (b.onclick = () => {
        const [i, d] = b.dataset.mvStep.split(':').map(Number);
        const j = i + d;
        if (j < 0 || j >= state.steps.length) return;
        [state.steps[i], state.steps[j]] = [state.steps[j], state.steps[i]];
        draw();
      }));

      $$('[data-st-idx]', v).forEach((card) => {
        const idx = +card.dataset.stIdx;
        const st = state.steps[idx];
        $$('[data-sk]', card).forEach((f) => {
          f.oninput = () => { st[f.dataset.sk] = f.value; };
        });
        const promptEl = $('[data-sk="prompt"]', card);
        $$('[data-ins]', card).forEach((b) => (b.onclick = () => {
          const tok = b.dataset.ins;
          const start = promptEl.selectionStart ?? promptEl.value.length;
          const end = promptEl.selectionEnd ?? promptEl.value.length;
          promptEl.value = promptEl.value.slice(0, start) + tok + promptEl.value.slice(end);
          st.prompt = promptEl.value;
          promptEl.focus();
          promptEl.setSelectionRange(start + tok.length, start + tok.length);
        }));
        $$('[data-spick]', card).forEach((b) => (b.onclick = async () => {
          const what = b.dataset.spick;
          if (what === 'tool') {
            const val = await pick(t('CLI 선택'), TOOL_IDS().map((id) => ({
              value: id,
              label: toolOf(id).name,
              desc: INSTALLED().includes(id) ? t('설치됨') : t('미설치'),
            })), st.tool);
            if (!val) return;
            st.tool = val;
            st.model = '';
            st.effort = '';
            const allowedPerms = permCatalog(val).map((o) => o.id);
            if (!allowedPerms.includes(st.perm)) st.perm = defaultPermOf(val);
            draw();
          } else if (what === 'model') {
            const { cat, model } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
            const opts = cat.models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }));
            if (st.model && !cat.models.some((m) => m.id === st.model)) opts.push({ value: st.model, label: st.model, desc: t('직접 입력한 모델') });
            opts.push({ value: '__custom', icon: glyph('edit'), label: t('모델 ID 직접 입력'), desc: t('사내 게이트웨이·Bedrock·로컬 모델 등') });
            let val = await pick(t('모델'), opts, model?.id || st.model);
            if (val === undefined) return;
            if (val === '__custom') {
              val = await promptSheet(t('모델 ID'), st.model || '');
              if (val === undefined || val === null) return;
              val = val.trim();
            }
            st.model = val;
            draw();
          } else if (what === 'effort') {
            const { cat, model, defEffort } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
            const allowed = model?.efforts;
            const list = cat.efforts.filter((e) => !e || !allowed || allowed.includes(e));
            const val = await pick(t('추론 노력 (effort)'), list.map((e) => (e
              ? { value: e, label: e, desc: EFFORT_DESC[e] }
              : { value: '', label: `${t('기본값 ·')} ${defEffort || t('알 수 없음')}` })), st.effort);
            if (val === undefined) return;
            st.effort = val;
            draw();
          } else if (what === 'perm') {
            const val = await pickPermSheet(st.tool, st.perm, true);
            if (val === undefined) return;
            st.perm = val || defaultPermOf(st.tool);
            draw();
          } else if (what === 'sessionMode') {
            const val = await pick(t('세션 실행 방식'), SESSION_MODE_OPTS(), st.sessionMode);
            if (!val) return;
            st.sessionMode = val;
            draw();
          }
        }));
      });

      $('#rt-save', v).onclick = async () => {
        const saveBtn = $('#rt-save', v);
        saveBtn.disabled = true;
        const payload = {
          name: state.name,
          description: state.description,
          actionLabel: state.actionLabel,
          scope: state.scope,
          project: state.scope === 'project' ? state.project : null,
          inputs: state.inputs.map((inp) => ({
            key: inp.key,
            label: inp.label || inp.key,
            kind: inp.kind,
            required: Boolean(inp.required),
            defaultValue: inp.defaultValue || '',
            placeholder: inp.placeholder || '',
            ...(inp.kind === 'select' ? { options: String(inp.optionsText || '').split(',').map((s) => s.trim()).filter(Boolean) } : {}),
          })),
          steps: state.steps,
        };
        try {
          if (isEdit) {
            await api(`/api/routines/${encodeURIComponent(editId)}`, { method: 'PUT', body: payload });
            toast(t('루틴을 저장했어요'));
          } else {
            await api('/api/routines', { body: payload });
            toast(t('새 루틴을 만들었어요'));
          }
          location.hash = '#/routines';
        } catch (e) {
          saveBtn.disabled = false;
          toast(e.message, true);
        }
      };
    };

    draw();
  }

  // ---------------- Routine Run Timeline & Recovery (#/routines/run/:id) ----------------
  async function viewRoutineRun(runId) {
    const v = shell({
      title: t('루틴 실행'),
      fab: false,
      right: `<a class="icon-btn" href="#/routines" aria-label="${t('목록')}">${ICON.back}</a>`,
    });

    let timer = null;
    let dead = false;
    let busy = false;        // an action request is in flight: buttons stay disabled
    let lastSig = '';
    const openFolds = new Set();
    const bodyCache = new Map(); // step row id -> { key, renderedPrompt, outputText }
    let initializedDefaults = false;
    G.cleanup = () => { dead = true; clearTimeout(timer); };
    const sessHref = (key) => `#/s/${esc(key.split(':')[0])}/${encodeURIComponent(key.split(':').slice(1).join(':'))}`;
    const runUrl = (suffix = '') => `/api/routine-runs/${encodeURIComponent(runId)}${suffix}`;

    // Full prompt/output bodies are fetched only when their fold is opened (polls stay small).
    const fillFold = async (el) => {
      const stepId = el.dataset.stepId;
      const kind = el.dataset.kind;
      const key = el.dataset.key;
      const box = $('[data-body]', el);
      if (!stepId || !box) return;
      let cached = bodyCache.get(stepId);
      if (!cached || cached.key !== key) {
        box.innerHTML = `<div class="small muted">${t('불러오는 중…')}</div>`;
        try {
          const d = await api(runUrl(`/steps/${encodeURIComponent(stepId)}`));
          cached = { key, renderedPrompt: d.step.renderedPrompt || '', outputText: d.step.outputText || '' };
          bodyCache.set(stepId, cached);
        } catch (e) {
          box.innerHTML = `<div class="small muted">${esc(e.message)}</div>`;
          return;
        }
      }
      if (!el.isConnected) return;
      box.innerHTML = kind === 'prompt'
        ? `<pre class="rt-code-full">${esc(cached.renderedPrompt)}</pre>`
        : `<div class="rt-out-body msg-ai">${md(cached.outputText)}</div>`;
    };

    const paint = async ({ force = false } = {}) => {
      if (dead) return;
      let run;
      try {
        const d = await api(runUrl('?lite=1'));
        run = d.run;
      } catch (e) {
        v.innerHTML = `<div class="empty"><b>${t('실행 기록을 찾을 수 없어요')}</b>${esc(e.message)}</div>`;
        return;
      }
      if (dead) return;
      const schedule = () => {
        clearTimeout(timer);
        if (run.status === 'running' && !dead) timer = setTimeout(() => paint(), 2500);
      };

      // Skip the repaint when nothing changed, so text selection and scroll inside open folds survive polling.
      const sig = JSON.stringify([run.status, run.pauseReason, run.pauseDetail, run.currentStep, run.pauseRequested, run.error,
        (run.steps || []).map((s) => [s.id, s.status, s.outputLength, s.promptLength, s.error, s.sessionKey, s.artifacts.length, s.ended])]);
      if (!force && sig === lastSig) { schedule(); return; }
      lastSig = sig;

      const snapSteps = run.snapshot?.steps || [];
      $$('details[data-fold]', v).forEach((el) => {
        if (el.open) openFolds.add(el.dataset.fold);
        else openFolds.delete(el.dataset.fold);
      });
      if (!initializedDefaults && run.status === 'completed' && snapSteps.length) {
        openFolds.add(`step-${snapSteps.length - 1}-out`);
        initializedDefaults = true;
      }
      const attemptsByStep = new Map();
      for (const st of run.steps || []) {
        if (!attemptsByStep.has(st.stepIndex)) attemptsByStep.set(st.stepIndex, []);
        attemptsByStep.get(st.stepIndex).push(st);
      }
      const curAttempts = attemptsByStep.get(run.currentStep) || [];
      const stepStarted = curAttempts.length > 0;

      // Context-sensitive recovery / action banner (Codex #2, #3, #4)
      let bannerHtml = '';
      const det = run.pauseDetail || {};
      if (run.status === 'paused') {
        if (run.pauseReason === 'conflict_busy') {
          const who = det.title || det.sessionKey || toolOf(det.tool).name;
          const isTarget = det.reason === 'target_session';
          const msg = isTarget
            ? t('대상 세션({who})이 아직 응답 중이라 {n}단계 앞에서 잠시 멈췄어요.', { who, n: run.currentStep + 1 })
            : t('같은 작업 폴더에서 다른 세션({who})이 실행 중이라 {n}단계 앞에서 잠시 멈췄어요.', { who, n: run.currentStep + 1 });
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${t('작업 충돌 확인 필요')}</b>
            <p class="small">${esc(msg)} ${esc(t('그 작업이 끝나면 자동으로 이어서 실행해요.'))}</p>
            <div class="rt-banner-acts">
              ${det.sessionKey ? `<a class="btn sm ghost" href="${sessHref(det.sessionKey)}">${t('실행 중인 세션 보기')}</a>` : ''}
              ${isTarget
                ? `<button type="button" class="btn sm primary" data-act="continue">${t('지금 다시 확인')}</button>`
                : `<button type="button" class="btn sm primary" data-act="force_continue">${t('작업 확인 후 계속')}</button>`}
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'conflict_dirty') {
          const files = (det.changed || []).slice(0, 8);
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${t('작업 폴더 외부 변경 감지')}</b>
            <p class="small">${t('이전 단계 이후 루틴 바깥에서 작업 폴더가 변경되어 {n}단계 앞에서 멈췄어요.', { n: run.currentStep + 1 })}</p>
            ${files.length ? `<pre class="rt-code-mini">${esc(files.join('\n'))}</pre>` : ''}
            <div class="rt-banner-acts">
              <button type="button" class="btn sm primary" data-act="force_continue">${t('작업 확인 후 계속')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'output_too_large') {
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${t('이전 단계 결과가 길어요')}</b>
            <p class="small">${t('이전 단계 결과({chars}자)가 권장 전달 크기({budget}자)를 넘었어요. 다음 단계로 어떻게 넘길지 골라주세요.', { chars: (det.outputChars || 0).toLocaleString(), budget: (det.budgetChars || 48000).toLocaleString() })}</p>
            ${det.fullAllowed === false ? `<p class="small muted">${t('{name}는 프롬프트를 명령줄로 받아서 전체를 그대로 넘길 수 없어요.', { name: toolOf(det.tool).name })}</p>` : ''}
            <div class="rt-banner-acts">
              <button type="button" class="btn sm primary" data-act="out_head_tail">${t('앞·뒤 핵심만 전달')}</button>
              <button type="button" class="btn sm ghost" data-act="out_summary">${t('AI 요약해서 전달')}</button>
              ${det.fullAllowed === false ? '' : `<button type="button" class="btn sm ghost" data-act="out_full">${t('전체 그대로 전달')}</button>`}
            </div>
          </div>`;
        } else if (run.pauseReason === 'needs_answer') {
          const sk = det.sessionKey || '';
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('helpCircle', 'inl')}${t('AI가 답변을 기다리고 있어요')}</b>
            ${det.question ? `<p class="small">${esc(det.question)}</p>` : ''}
            <p class="small muted">${t('세션에서 답하면 그 답을 반영한 결과로 다음 단계를 자동으로 이어가요.')}</p>
            <div class="rt-banner-acts">
              ${sk ? `<a class="btn sm primary" href="${sessHref(sk)}">${t('세션에서 답변하기')}</a>` : ''}
              <button type="button" class="btn sm ghost" data-act="retry">${t('이 단계 다시 실행')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else {
          bannerHtml = `<div class="card rt-banner">
            <b>${glyph('pause', 'inl')}${t('일시정지됨')}</b>
            <p class="small">${t('{n}단계 실행을 기다리고 있어요.', { n: run.currentStep + 1 })}</p>
            <div class="rt-banner-acts">
              <button type="button" class="btn sm primary" data-act="continue">${t('이어서 실행')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        }
      } else if (run.status === 'running' && run.pauseReason === 'waiting_answer') {
        const sk = det.sessionKey || '';
        bannerHtml = `<div class="card rt-banner warn">
          <b>${glyph('helpCircle', 'inl')}${t('AI가 답변을 기다리고 있어요')}</b>
          ${det.question ? `<p class="small">${esc(det.question)}</p>` : ''}
          <p class="small muted">${t('세션에서 답하면 이 단계가 계속 진행돼요.')}</p>
          ${sk ? `<div class="rt-banner-acts"><a class="btn sm primary" href="${sessHref(sk)}">${t('세션에서 답변하기')}</a></div>` : ''}
        </div>`;
      } else if (run.status === 'interrupted' || run.status === 'failed') {
        const latest = curAttempts.at(-1);
        const links = latest?.artifacts || [];
        bannerHtml = `<div class="card rt-banner ${run.status === 'failed' ? 'err' : 'warn'}">
          <b>${glyph('alert', 'inl')}${run.status === 'interrupted' ? t('실행이 중단되어 결과 확인이 필요해요') : t('단계 실행에 실패했어요')}</b>
          <p class="small">${esc(run.error || (stepStarted ? t('댓글 게시나 파일 수정이 이미 끝났는지 확인한 뒤, 중복 실행을 피하려면 「이미 완료됨 · 다음 단계로」를 선택해 주세요.') : t('{n}단계는 아직 시작되지 않았어요.', { n: run.currentStep + 1 })))}</p>
          ${links.length ? `<div class="rt-artifacts">${links.map((a) => `<a class="rt-art" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)} ↗</a>`).join('')}</div>` : ''}
          <div class="rt-banner-acts">
            ${stepStarted ? `<button type="button" class="btn sm primary" data-act="skip_as_done">${t('이미 완료됨 · 다음 단계로')}</button>` : ''}
            <button type="button" class="btn sm ${stepStarted ? 'ghost' : 'primary'}" data-act="retry">${stepStarted ? t('이 단계 다시 실행') : t('이 단계 실행')}</button>
            <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
          </div>
        </div>`;
      }

      // Render each step card
      const stepCards = snapSteps.map((def, i) => {
        const attempts = attemptsByStep.get(i) || [];
        const latest = attempts.at(-1) || null;
        const stStatus = latest ? latest.status : (run.status === 'canceled' ? 'canceled' : 'pending');
        const info = toolOf(def.tool);
        const dur = latest?.started && latest?.ended ? fmtDur(latest.ended - latest.started) : '';
        const arts = latest?.artifacts || [];
        const fold = (kind, label, len) => {
          const id = `step-${i}-${kind === 'prompt' ? 'prompt' : 'out'}`;
          return `<details class="rt-fold" data-fold="${id}" data-kind="${kind}" data-step-id="${esc(latest.id)}" data-key="${latest.promptLength}:${latest.outputLength}:${esc(latest.status)}"${openFolds.has(id) ? ' open' : ''}>
            <summary>${label}</summary><div data-body></div></details>`;
        };

        return `<div class="card rt-step-card ${stStatus}">
          <div class="rt-step-head">
            <span class="rt-step-num">${i + 1}</span>
            <div class="rt-step-meta">
              <div class="rt-step-title"><b>${esc(def.name)}</b>${statusPill(stStatus)}</div>
              <div class="m">
                <span class="tool-badge ${esc(def.tool)}">${esc(info.name)}</span>
                ${def.model ? `<span>${esc(def.model)}</span>` : ''}
                <span class="rt-perm-tag ${permTierClass(def.tool, def.perm)}">${esc(permChipLabel(def.tool, def.perm))}</span>
                ${dur ? `<span>· ${esc(dur)}</span>` : ''}
                ${attempts.length > 1 ? `<span>· ${t('{n}회 시도', { n: attempts.length })}</span>` : ''}
              </div>
            </div>
            ${latest?.sessionKey ? `<a class="btn sm ghost" href="${sessHref(latest.sessionKey)}">${t('세션 열기')}</a>` : ''}
          </div>
          ${latest?.error ? `<p class="small rt-step-err">${esc(latest.error)}</p>` : ''}
          ${arts.length ? `<div class="rt-artifacts">${arts.map((a) => `<a class="rt-art" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)} ↗</a>`).join('')}</div>` : ''}
          ${latest?.promptLength ? fold('prompt', `${t('이 단계에 전달된 프롬프트 보기')} (${latest.promptLength.toLocaleString()}${t('자')})`) : ''}
          ${latest?.outputLength ? fold('output', `${t('단계 결과 전체 보기')} (${latest.outputLength.toLocaleString()}${t('자')}${latest.outputClipped ? ` · ${t('저장 한도로 일부 생략')}` : ''})`) : ''}
        </div>`;
      }).join('');

      const inputsEntries = Object.entries(run.inputs || {}).filter(([, val]) => String(val || '').trim());

      v.innerHTML = `
        <div class="card rt-run-head">
          <div class="rt-run-top">
            <div>
              <div class="rt-run-title"><b>${esc(run.routineName)}</b>${statusPill(run.status)}</div>
              <div class="m small muted">
                <span><code>${esc(run.cwdDisplay)}</code></span>
                <span>· ${t('{done}/{total}단계', { done: Math.min(run.currentStep, run.totalSteps), total: run.totalSteps })}</span>
                <span>· ${ago(run.created)}</span>
              </div>
            </div>
            <div class="rt-run-btns">
              ${run.status === 'running' ? `<button type="button" class="btn sm ghost" data-act="pause" ${run.pauseRequested ? 'disabled' : ''}>${run.pauseRequested ? t('단계 후 일시정지 예정') : t('일시정지')}</button>` : ''}
              ${run.status === 'running' ? `<button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>` : ''}
              ${['completed', 'failed', 'canceled'].includes(run.status) ? `<button type="button" class="btn sm ghost" data-act="rerun">${glyph('refresh', 'inl')}${t('다시 실행')}</button>` : ''}
            </div>
          </div>
          ${inputsEntries.length ? `<details class="rt-fold" data-fold="run-inputs"${openFolds.has('run-inputs') ? ' open' : ''}><summary>${t('실행 입력값')} (${inputsEntries.length})</summary><div class="rt-kv">${inputsEntries.map(([k, val]) => `<div><code>${esc(k)}</code><pre>${esc(val)}</pre></div>`).join('')}</div></details>` : ''}
        </div>
        ${bannerHtml}
        <div class="section">
          <div class="section-h"><h2>${t('단계 타임라인')}</h2><span class="count">${snapSteps.length}</span></div>
          <div class="rt-timeline">${stepCards}</div>
        </div>`;

      $$('details[data-step-id]', v).forEach((el) => {
        el.addEventListener('toggle', () => { if (el.open) fillFold(el); });
        if (el.open) fillFold(el);
      });

      // Bind actions: one request at a time, buttons disabled until it returns (a double tap must not launch twice)
      const actBtns = () => $$('[data-act]', v).filter((b) => b.dataset.act !== 'rerun');
      if (busy) actBtns().forEach((b) => { b.disabled = true; });
      const callAct = async (endpoint, body = {}) => {
        if (busy) return;
        busy = true;
        actBtns().forEach((b) => { b.disabled = true; });
        try {
          await api(endpoint, { method: 'POST', body });
        } catch (e) { toast(e.message, true); }
        busy = false;
        await paint({ force: true });
      };
      const on = (act, fn) => $$(`[data-act="${act}"]`, v).forEach((b) => b.addEventListener('click', fn));
      on('pause', () => callAct(runUrl('/pause')));
      on('stop', () => callAct(runUrl('/stop')));
      on('continue', () => callAct(runUrl('/continue'), { mode: 'continue' }));
      on('force_continue', () => callAct(runUrl('/continue'), { mode: 'continue', forceContinue: true }));
      on('out_head_tail', () => callAct(runUrl('/continue'), { mode: 'continue', outputMode: 'head_tail' }));
      on('out_summary', () => callAct(runUrl('/continue'), { mode: 'continue', outputMode: 'summary' }));
      on('out_full', () => callAct(runUrl('/continue'), { mode: 'continue', outputMode: 'full' }));
      on('skip_as_done', () => callAct(runUrl('/continue'), { mode: 'skip_as_done', forceContinue: true }));
      on('retry', () => callAct(runUrl('/continue'), { mode: 'retry', forceContinue: true }));
      on('rerun', async () => {
        try {
          const d = await api(`/api/routines/${encodeURIComponent(run.routineId)}`);
          await openRoutineRunSheet(d.routine, { cwd: run.cwd, originSessionKey: run.originSessionKey });
        } catch (e) { toast(e.message, true); }
      });

      schedule();
    };

    await paint({ force: true });
  }

  return { viewRoutines, viewRoutineEdit, viewRoutineRun, openRoutineRunSheet, pickAndRunRoutine };
}
