// PC-first Visual Flow Routines UI: natural-language AI drafting, 2-column visual flow editor,
// one-click CLI swap in preflight sheet, and 2-column live run workspace.
export function createRoutinesUI(ctx) {
  const {
    G, $, $$, esc, t, api, toast, shell, sheet, pick, promptSheet, folderPicker,
    TOOL, toolOf, INSTALLED, TOOL_IDS, ICON, glyph, md, ago, fmtDur, shortPath, projectName,
    permCatalog, permChipLabel, permTierClass, defaultPermOf, pickPermSheet, effectiveOpts, EFFORT_DESC,
  } = ctx;

  // Carries an AI-generated draft from the Hub hero bar straight into #/routines/new.
  let pendingDraft = null;

  const STATUS_META = {
    running: { cls: 'run', label: () => t('실행 중') },
    paused: { cls: 'warn', label: () => t('확인 필요') },
    interrupted: { cls: 'warn', label: () => t('중단됨 · 확인 필요') },
    completed: { cls: 'ok', label: () => t('완료') },
    failed: { cls: 'err', label: () => t('실패') },
    canceled: { cls: 'muted', label: () => t('중단됨') },
    pending: { cls: 'muted', label: () => t('대기 중') },
    skipped: { cls: 'muted', label: () => t('건너뜀') },
    unexecuted: { cls: 'warn', label: () => t('미실행') },
  };

  const PAUSE_PILL_LABELS = {
    awaiting_approval: () => t('승인 대기'),
    approval_stale: () => t('새 커밋 확인'),
    commit_unavailable: () => t('커밋 확인 필요'),
    loop_exhausted: () => t('반복 한도 도달'),
    verdict_unclear: () => t('판정 확인 필요'),
    loop_needs_user: () => t('판단 필요'),
    missing_artifact: () => t('댓글 게시 필요'),
  };

  const statusPill = (status) => {
    const m = STATUS_META[status] || { cls: 'muted', label: () => status };
    return `<span class="rt-pill ${m.cls}">${esc(m.label())}</span>`;
  };

  const runStatusPill = (run) => {
    if (run?.status === 'paused' && run.pauseReason && PAUSE_PILL_LABELS[run.pauseReason]) {
      return `<span class="rt-pill warn">${esc(PAUSE_PILL_LABELS[run.pauseReason]())}</span>`;
    }
    if (run?.status === 'completed' && run.loopBypassed) {
      return `<span class="rt-pill warn">${esc(t('통과 판정 없이 완료'))}</span>`;
    }
    return statusPill(run?.status || 'pending');
  };

  const verdictPill = (verdict, source = null) => {
    if (!verdict) return '';
    const map = {
      PASS: { cls: 'ok', label: t('통과') },
      RETRY: { cls: 'warn', label: t('수정 요청') },
      NEEDS_USER: { cls: 'warn', label: t('판단 필요') },
      UNCLEAR: { cls: 'muted', label: t('판정 불명') },
    };
    const m = map[verdict] || { cls: 'muted', label: verdict };
    const srcTxt = source === 'ai_fallback' ? ` · ${t('AI 분류')}` : source === 'manual' ? ` · ${t('수동')}` : '';
    return `<span class="rt-pill ${m.cls}">${esc(m.label)}${esc(srcTxt)}</span>`;
  };

  const INPUT_KIND_OPTS = () => [
    { value: 'text', label: t('한 줄 텍스트'), desc: t('짧은 키워드, 이슈 번호, 업로드 위치 등') },
    { value: 'textarea', label: t('여러 줄 텍스트 (로그·에러)'), desc: t('스택 트레이스, 콘솔 로그, 긴 설명을 붙여넣을 때') },
    { value: 'pr', label: t('PR 번호 (자동 감지)'), desc: t('현재 브랜치의 GitHub PR 번호를 자동으로 채워줘요') },
    { value: 'path', label: t('파일 · 폴더 경로'), desc: t('분석하거나 업로드할 대상 경로') },
    { value: 'select', label: t('선택지 목록'), desc: t('미리 정한 옵션 중 하나를 고르게 해요') },
  ];

  const INPUT_PRESETS = () => [
    { baseKey: 'pr', label: t('PR 번호'), kind: 'pr', required: true, placeholder: t('예: 189 (비워두면 자동 감지)'), chip: t('PR 번호 (자동)') },
    { baseKey: 'issue', label: t('이슈 번호 · 링크'), kind: 'text', required: true, placeholder: t('예: PROJ-1234 또는 이슈 URL'), chip: t('이슈 번호') },
    { baseKey: 'uploadPath', label: t('업로드 위치 · 경로'), kind: 'text', required: true, placeholder: t('예: Confluence 페이지 또는 docs/report.md'), chip: t('경로 · 업로드 위치') },
    { baseKey: 'log', label: t('에러 로그 · 긴 내용'), kind: 'textarea', required: true, placeholder: t('로그나 참고 내용을 붙여넣으세요'), chip: t('로그 · 긴 글') },
    { baseKey: 'note', label: t('추가 요청 사항'), kind: 'text', required: false, placeholder: t('예: 중점 확인 사항, 사용할 MCP 툴 등'), chip: t('짧은 텍스트') },
  ];

  const SESSION_MODE_OPTS = () => [
    { value: 'new', label: t('새 세션에서 시작'), desc: t('독립된 새 세션에서 깔끔하게 실행해요') },
    { value: 'current', label: t('실행한 채팅 세션 이어가기'), desc: t('채팅 화면에서 실행했을 때 그 세션의 맥락을 이어받아요 (같은 CLI일 때)') },
    { value: 'reuse', label: t('루틴 내 같은 CLI 세션 유지'), desc: t('반복할 때는 이 단계가 이전 라운드에 쓴 세션을, 처음에는 앞 단계에서 같은 CLI가 쓴 세션을 이어서 실행해요') },
  ];

  const sessionModeLabel = (mode) => (mode === 'current' ? t('현재 채팅 이어서') : mode === 'reuse' ? t('루틴 맥락 유지') : t('새 세션'));

  const permSimpleLabel = (tool, perm) => {
    const cls = permTierClass(tool, perm);
    if (cls === 'perm-plan') return t('읽기만');
    if (cls === 'perm-full') return t('전체 허용');
    return t('수정 가능');
  };

  const nextUniqueKey = (baseKey, inputs) => {
    const used = new Set((inputs || []).map((x) => String(x.key || '').trim()));
    if (!used.has(baseKey)) return baseKey;
    let n = 2;
    while (used.has(`${baseKey}${n}`)) n++;
    return `${baseKey}${n}`;
  };

  const stepFlowHtml = (steps = [], loop = null, { interactive = false } = {}) => {
    const items = steps.map((st, i) => {
      const info = toolOf(st.tool);
      const { model } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
      const gateTag = st.approval?.required
        ? `<span class="rt-gate-tag${st.approval.autoApprove ? ' auto' : ''}">${glyph('lock', 'inl')}${esc(st.approval.autoApprove ? t('자동 승인') : t('승인'))}</span>`
        : '';
      const cls = interactive ? 'rt-flow-item rt-flow-btn' : 'rt-flow-item';
      const tag = interactive ? 'button' : 'span';
      const attrs = interactive ? ` type="button" data-swap-step="${i}" title="${esc(t('클릭해서 이번 실행의 AI·모델 변경'))}"` : '';
      return `<${tag} class="${cls}"${attrs}><span class="tool-badge ${esc(st.tool)}">${esc(info.name)}</span>${st.model ? `<span class="muted">${esc(model?.short || st.model)}</span>` : ''}<span class="rt-perm-tag ${permTierClass(st.tool, st.perm)}">${esc(permSimpleLabel(st.tool, st.perm))}</span>${gateTag}</${tag}>${i < steps.length - 1 ? '<span class="rt-arrow">→</span>' : ''}`;
    }).join('');
    const loopTag = loop?.enabled
      ? `<span class="rt-loop-tag">${glyph('refresh', 'inl')}${esc(loop.fromStep === loop.toStep
        ? t('{from}단계 · 최대 {n}회', { from: loop.fromStep + 1, n: loop.maxRounds || 3 })
        : t('{from}~{to}단계 · 최대 {n}회', { from: loop.fromStep + 1, to: loop.toStep + 1, n: loop.maxRounds || 3 }))}</span>`
      : '';
    return `${items}${loopTag}`;
  };

  // Human-readable one-line summary of the entire routine so users can verify intent at a glance.
  const summarizeRoutineFlow = (steps = [], loop = null) => {
    if (!steps.length) return t('아직 실행 단계가 없어요. 아래에서 첫 AI 작업을 추가해 주세요.');
    const parts = [];
    const hasLoop = Boolean(loop?.enabled);
    const labelStep = (st, i) => {
      const who = toolOf(st.tool).name;
      const name = (st.name || t('{n}단계', { n: i + 1 })).trim();
      const chat = st.sessionMode === 'current' ? `(${t('현재 채팅')})` : '';
      return `${who}${chat} · ${name}`;
    };
    let i = 0;
    while (i < steps.length) {
      if (hasLoop && i === loop.fromStep) {
        const inner = [];
        for (let j = loop.fromStep; j <= Math.min(loop.toStep, steps.length - 1); j++) {
          if (steps[j].approval?.required) inner.push(t('사람 확인'));
          inner.push(labelStep(steps[j], j));
        }
        parts.push(`[${inner.join(' ⇄ ')} · ${t('최대 {n}회 반복', { n: loop.maxRounds || 3 })}]`);
        i = loop.toStep + 1;
      } else {
        if (steps[i].approval?.required) parts.push(t('사람 확인'));
        parts.push(labelStep(steps[i], i));
        i++;
      }
    }
    return parts.join(' → ');
  };

  async function pickModelForStep(st) {
    const { cat, model } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
    const opts = cat.models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }));
    if (st.model && !cat.models.some((m) => m.id === st.model)) opts.push({ value: st.model, label: st.model, desc: t('직접 입력한 모델') });
    opts.push({ value: '__custom', icon: glyph('edit'), label: t('모델 ID 직접 입력'), desc: t('사내 게이트웨이·Bedrock·로컬 모델 등') });
    let val = await pick(t('모델'), opts, model?.id || st.model);
    if (val === undefined) return false;
    if (val === '__custom') {
      val = await promptSheet(t('모델 ID'), st.model || '');
      if (val === undefined || val === null) return false;
      val = val.trim();
    }
    st.model = val;
    return true;
  }

  // ---------------- Preflight Run Sheet (with 1-click CLI swap + plain summary) ----------------
  async function openRoutineRunSheet(routine, { cwd = null, originSessionKey = null, onStarted = null } = {}) {
    let curCwd = cwd || G.state?.defaultCwd || '~';
    let curSessionKey = originSessionKey || '';
    let contextData = null;
    const needsCurrentSession = (routine.steps || []).some((s) => s.sessionMode === 'current');
    const stepOverrides = (routine.steps || []).map((st) => ({
      name: st.name, tool: st.tool, model: st.model || '', effort: st.effort || '', perm: st.perm, sessionMode: st.sessionMode || 'new', approval: st.approval || null,
    }));
    const values = {};
    for (const inp of routine.inputs || []) values[inp.key] = inp.defaultValue || '';
    let prManuallyEdited = false;
    const prInputs = (routine.inputs || []).filter((x) => x.kind === 'pr');
    const hasPrInput = prInputs.length > 0;

    const origSteps = routine.steps || [];
    const actionText = routine.actionLabel || t('루틴 실행');
    const loopInfo = routine.loop?.enabled ? routine.loop : null;
    const stepChangedFromSaved = (st, i) => {
      const orig = origSteps[i];
      if (!orig) return true;
      return st.tool !== orig.tool || (st.model || '') !== (orig.model || '') || (st.effort || '') !== (orig.effort || '')
        || st.perm !== orig.perm || (st.sessionMode || 'new') !== (orig.sessionMode || 'new');
    };
    const effectiveDisplaySteps = () => stepOverrides.map((st, i) => (
      st.approval?.required && st.approval.autoApprove && stepChangedFromSaved(st, i)
        ? { ...st, approval: { ...st.approval, autoApprove: false } }
        : st
    ));
    const flagsHtml = (dispSteps) => {
      const hasWrite = dispSteps.some((s) => permTierClass(s.tool, s.perm) !== 'perm-plan');
      const hasGate = dispSteps.some((s) => s.approval?.required);
      const hasAuto = dispSteps.some((s) => s.approval?.required && s.approval?.autoApprove);
      return [
        loopInfo ? `<span class="flag">${t('최대 {n}회 반복', { n: loopInfo.maxRounds })}</span>` : '',
        hasAuto ? `<span class="flag warn">${t('자동 승인 켜짐')}</span>` : (hasGate ? `<span class="flag">${t('사람 확인 포함')}</span>` : ''),
        hasWrite ? `<span class="flag warn">${t('수정·명령 실행 포함')}</span>` : `<span class="flag">${t('읽기 전용')}</span>`,
      ].join('');
    };
    const initialDisp = effectiveDisplaySteps();

    return sheet({
      title: routine.name,
      closable: true,
      className: 'rt-run-sheet',
      body: `
        <div class="rt-pf-summary" data-summary>${esc(summarizeRoutineFlow(initialDisp, loopInfo))}</div>
        <div class="rt-preflight" data-preflight>
          <div class="small muted">${t('실행 대상을 확인하는 중…')}</div>
        </div>
        <div class="rt-form-fields" data-inputs></div>
        <div class="rt-preview-box">
          <div class="rt-preview-h">
            <span>${t('실행 단계')} (${(routine.steps || []).length}) <span class="muted" style="font-weight:500">· ${t('AI를 눌러 이번 실행만 바꿀 수 있어요')}</span></span>
            <span class="rt-preview-flags" data-flags>${flagsHtml(initialDisp)}</span>
          </div>
          <div class="rt-flow" data-flow>${stepFlowHtml(initialDisp, loopInfo, { interactive: true })}</div>
        </div>`,
      footer: `<button type="button" class="btn ghost" data-cancel>${t('취소')}</button><button type="button" class="btn primary" data-go>${glyph('play', 'inl')}${esc(actionText)}</button>`,
      onMount: (el, close) => {
        const preEl = $('[data-preflight]', el);
        const inpEl = $('[data-inputs]', el);
        const flowEl = $('[data-flow]', el);
        const flagsEl = $('[data-flags]', el);
        const sumEl = $('[data-summary]', el);
        const goBtn = $('[data-go]', el);
        $('[data-cancel]', el).onclick = () => close(null);

        let swapping = false;
        const redrawFlow = () => {
          const disp = effectiveDisplaySteps();
          flowEl.innerHTML = stepFlowHtml(disp, loopInfo, { interactive: true });
          if (flagsEl) flagsEl.innerHTML = flagsHtml(disp);
          sumEl.textContent = summarizeRoutineFlow(disp, loopInfo);
          $$('[data-swap-step]', flowEl).forEach((btn) => {
            btn.onclick = async () => {
              if (swapping) return;
              const i = Number(btn.dataset.swapStep);
              const st = stepOverrides[i];
              if (!st) return;
              swapping = true;
              try {
                const { model } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
                const choice = await pick(`${i + 1}. ${st.name || t('{n}단계', { n: i + 1 })}`, [
                  ...TOOL_IDS().map((id) => ({
                    value: `tool:${id}`,
                    label: toolOf(id).name,
                    desc: INSTALLED().includes(id) ? t('설치됨') : t('미설치'),
                  })),
                  { value: '__model', icon: glyph('sliders'), label: t('모델 바꾸기'), desc: `${toolOf(st.tool).name} · ${model?.short || st.model || t('기본 모델')}` },
                ], `tool:${st.tool}`);
                if (!choice) return;
                if (choice === '__model') {
                  if (await pickModelForStep(st)) redrawFlow();
                } else if (choice.startsWith('tool:')) {
                  const nextTool = choice.slice(5);
                  if (nextTool !== st.tool) {
                    const allowedPerms = permCatalog(nextTool).map((o) => o.id);
                    let nextPerm = st.perm;
                    // Never silently escalate permissions when a CLI-specific mode (e.g. sandbox-offline) doesn't exist on the target CLI.
                    if (!allowedPerms.includes(nextPerm)) {
                      const safeFallback = allowedPerms.includes('plan') ? 'plan' : allowedPerms[0];
                      const pickedPerm = await pickPermSheet(nextTool, safeFallback, true);
                      if (pickedPerm === undefined) return;
                      nextPerm = pickedPerm || safeFallback;
                    }
                    st.tool = nextTool;
                    st.model = '';
                    st.effort = '';
                    st.perm = nextPerm;
                    redrawFlow();
                    drawPreflight();
                  }
                }
              } finally {
                swapping = false;
              }
            };
          });
        };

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
              return `<label class="rt-field"><span>${esc(inp.label)}${req}</span><textarea rows="4" data-inp="${esc(inp.key)}" placeholder="${esc(inp.placeholder || '')}">${esc(val)}</textarea></label>`;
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
            ? `<div class="rt-pf-row"><span class="rt-pf-k">${t('감지된 PR')}</span><span class="rt-pf-v"><a href="${esc(c.pr.url)}" target="_blank" rel="noopener">#${esc(c.pr.number)} ${esc(c.pr.title)}</a>${c.pr.headShort ? ` <code>${esc(c.pr.headShort)}</code>` : ''}<div class="small muted" data-pr-note></div></span></div>`
            : '';
          const noRepoWarn = hasPrInput && !c.repo
            ? `<div class="rt-pf-row"><span class="rt-pf-k"></span><span class="rt-pf-v small rt-warn-text">${glyph('alert', 'inl')}${t('이 폴더는 GitHub 저장소가 아니에요. PR 단계가 실패할 수 있으니 저장소 폴더로 바꿔 주세요')}</span></div>`
            : '';

          let sessionHtml = '';
          if (needsCurrentSession) {
            const opts = c.sessions || [];
            const bound = c.originSession || opts.find((s) => s.key === curSessionKey) || null;
            const currentStep = stepOverrides.find((s) => s.sessionMode === 'current');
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
            if (swapping) return;
            swapping = true;
            try {
              const picked = await folderPicker(curCwd, { allowNew: false });
              if (!picked) return;
              curCwd = picked;
              curSessionKey = '';
              prManuallyEdited = false;
              await loadContext();
            } finally { swapping = false; }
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

        redrawFlow();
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
            const overridesPayload = stepOverrides.map(({ tool, model, effort, perm, sessionMode, approval }) => ({
              tool, model, effort, perm, sessionMode, approval,
            }));
            const res = await api(`/api/routines/${encodeURIComponent(routine.id)}/run`, {
              body: {
                cwd: curCwd,
                originSessionKey: curSessionKey || null,
                inputs: values,
                stepOverrides: overridesPayload,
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
        { value: '__manage', icon: glyph('sliders'), label: t('루틴 관리 · 새로 만들기'), desc: t('자연어로 새 루틴을 만들거나 흐름을 편집해요') },
      ]);
      if (!pickedId) return;
      if (pickedId === '__manage') { location.hash = '#/routines'; return; }
      const target = all.find((r) => r.id === pickedId);
      if (target) await openRoutineRunSheet(target, { cwd, originSessionKey: sessionKey });
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------------- Concise Guide ----------------
  function openRoutineGuide() {
    const b = (x) => `<b>${esc(x)}</b>`;
    const li = (items) => items.map((x) => `<li>${x}</li>`).join('');
    return sheet({
      title: t('루틴 빠른 안내'),
      closable: true,
      className: 'rt-guide-sheet',
      body: `<div class="rt-guide">
        <p class="rt-guide-lead">${t('루틴은 여러 AI와 도구(MCP·CLI)를 원하는 순서대로 엮어 실행하는 자동화 흐름이에요.')}</p>

        <h4>${t('1. 말로 시작하고 그림으로 다듬기')}</h4>
        <ul>${li([
          t('루틴 화면 위쪽 입력창에 하고 싶은 일을 평범한 말로 적고 {btn}를 누르면 AI가 단계·반복·승인 흐름을 바로 짜줘요.', { btn: b(t('AI로 흐름 만들기')) }),
          t('왼쪽 흐름도에서 바꾸고 싶은 단계를 눌러 담당 AI, 지시사항, 권한만 고치면 끝이에요.'),
        ])}</ul>

        <h4>${t('2. 신경 쓰지 않아도 자동으로 해 주는 것')}</h4>
        <ul>${li([
          t('{a}: 앞 단계가 만든 결과는 다음 단계로 자동 전달돼요. 별도 변수를 외워 넣지 않아도 돼요.', { a: b(t('결과 자동 전달')) }),
          t('{a}: 반복 루프의 검사 단계에는 통과·수정 판정 형식을 Baton이 실행 시 자동으로 붙여줘요.', { a: b(t('반복 판정 자동 처리')) }),
          t('{a}: 실행 창에서 단계의 AI 칩을 누르면 이번 실행만 다른 CLI·모델로 바로 바꿔 돌릴 수 있어요.', { a: b(t('실행 직전 AI 교체')) }),
        ])}</ul>

        <h4>${t('3. 안전하게 멈추는 지점 (사람 확인)')}</h4>
        <ul>${li([
          t('PR 머지, 위키·경로 업로드처럼 외부에 반영되는 단계 앞에는 {gate}을 켜 두세요.', { gate: b(t('사람 확인')) }),
          t('실행 중 확인이나 판단이 필요하면 노란 배너가 뜨고, 오른쪽 패널에서 결과를 보고 바로 승인·계속·중단을 고를 수 있어요.'),
        ])}</ul>
      </div>`,
    });
  }

  // ---------------- Routines Hub (#/routines) ----------------
  async function viewRoutines() {
    const v = shell({
      title: t('루틴 (Beta)'),
      fab: false,
      right: `<button type="button" class="icon-btn" data-rt-guide aria-label="${t('루틴 빠른 안내')}" title="${t('루틴 빠른 안내')}">${glyph('helpCircle')}</button><a class="btn sm ghost" href="#/routines/new">${glyph('plus', 'inl')}${t('직접 만들기')}</a>`,
    });
    v.classList.add('rt-wide');
    document.querySelector('[data-rt-guide]')?.addEventListener('click', () => openRoutineGuide());

    const d = await api('/api/routines');
    const routines = d.routines || [];
    const starters = d.starters || [];
    const runs = d.runs || [];

    const aiExamples = [
      {
        label: t('Jira 이슈 → MCP 분석 → 업로드'),
        prompt: t('Jira 이슈 번호를 입력받아서 이슈 내용과 첨부 파일을 다운로드하고, 분석 MCP 툴로 원인 리포트를 작성한 뒤 내 확인을 거쳐 지정한 경로에 업로드해줘'),
      },
      {
        label: t('작업 내용 문서화 → 업로드'),
        prompt: t('지금 작업한 내용을 바탕으로 팀 공유용 마크다운 문서 초안을 작성하고, 내 확인을 거친 뒤 지정한 위치나 위키에 업로드해줘'),
      },
      {
        label: t('PR 교차 리뷰 · 수정 & 머지'),
        prompt: t('PR이 올라오면 다른 AI가 리뷰 댓글을 달고, 수정할 게 있으면 현재 채팅 AI가 고쳐서 푸시하는 걸 최대 3번 반복하다가 통과하면 내 승인 후 머지해줘'),
      },
      {
        label: t('테스트 실패 자동 수정 루프'),
        prompt: t('테스트 명령을 실행해서 실패하면 원인을 분석하고 코드를 고쳐서 다시 테스트하는 걸 통과할 때까지 최대 3회 반복해줘'),
      },
    ];

    const runRow = (r) => {
      const stepTxt = r.totalSteps ? `${Math.min(r.currentStep + (r.status === 'completed' ? 0 : 1), r.totalSteps)}/${r.totalSteps}${t('단계')}` : '';
      const roundTxt = r.hasLoop ? `${t('{cur}/{max}라운드', { cur: r.currentRound || 1, max: r.maxRounds || 1 })}` : '';
      return `<a class="srow" href="#/routines/run/${encodeURIComponent(r.id)}">
        <div class="tool-avatar ${esc(r.lastStep?.tool || 'claude')}">${r.status === 'running' ? '<span class="live-dot busy"></span>' : ''}${esc(toolOf(r.lastStep?.tool || 'claude').short)}</div>
        <div class="body">
          <div class="t"><span class="tt">${esc(r.routineName)}</span>${runStatusPill(r)}</div>
          <div class="m"><span>${esc(r.projectName || r.cwdDisplay)}</span>${roundTxt ? `<span>· ${esc(roundTxt)}</span>` : ''}${stepTxt ? `<span>· ${esc(stepTxt)}</span>` : ''}<span>· ${ago(r.updated || r.created)}</span></div>
          ${r.error ? `<div class="p muted">${esc(r.error)}</div>` : ''}
        </div>
        <span class="muted">›</span>
      </a>`;
    };

    const routineCard = (r) => `<div class="card rt-card" data-rt="${esc(r.id)}">
      <div class="rt-card-top">
        <div class="rt-card-title">
          <b>${esc(r.name)}</b>
          ${r.builtin ? `<span class="flag">${t('스타터')}</span>` : (r.scope === 'project' ? `<span class="flag">${esc(r.projectName || t('프로젝트'))}</span>` : `<span class="flag">${t('전역')}</span>`)}
        </div>
        ${r.description ? `<p class="small muted rt-card-desc">${esc(r.description)}</p>` : ''}
      </div>
      <div class="rt-flow">${stepFlowHtml(r.steps, r.loop)}</div>
      <div class="rt-card-actions">
        <button type="button" class="btn sm primary" data-run="${esc(r.id)}">${glyph('play', 'inl')}${esc(r.actionLabel || t('실행'))}</button>
        ${r.builtin
          ? `<button type="button" class="btn sm ghost" data-clone="${esc(r.id)}">${glyph('copy', 'inl')}${t('복제해서 고치기')}</button>`
          : `<a class="btn sm ghost" href="#/routines/edit/${encodeURIComponent(r.id)}">${glyph('edit', 'inl')}${t('편집')}</a>
             <button type="button" class="btn sm ghost" data-clone="${esc(r.id)}">${glyph('copy', 'inl')}${t('복제')}</button>
             <button type="button" class="btn sm ghost danger" data-del="${esc(r.id)}">${glyph('trash', 'inl')}${t('삭제')}</button>`}
      </div>
    </div>`;

    v.innerHTML = `
      <div class="card rt-ai-hero">
        <div class="rt-ai-hero-h">
          <div>
            <b>${glyph('spark', 'inl')}${t('말로 설명하면 루틴 흐름을 만들어 드려요')}</b>
            <p class="small muted">${t('PR 교차 리뷰, 작업 문서화·업로드, Jira 이슈→MCP 분석 리포트 등 반복할 일을 자연어로 적어 주세요')}</p>
          </div>
          <a class="btn sm ghost" href="#/routines/new">${glyph('plus', 'inl')}${t('빈 흐름으로 직접 만들기')}</a>
        </div>
        <div class="rt-ai-input-row">
          <textarea id="rt-ai-goal" rows="2" placeholder="${esc(t('예: Jira 이슈 확인해서 첨부파일 다운로드하고, 분석 MCP로 리포트 작성해서 확인 후 지정 경로에 업로드해줘'))}"></textarea>
          <button type="button" class="btn primary rt-ai-go" id="rt-ai-go">${glyph('spark', 'inl')}${t('AI로 흐름 만들기')}</button>
        </div>
        <div class="rt-ai-examples">
          <span class="small muted">${t('예시 눌러보기')}</span>
          ${aiExamples.map((ex, i) => `<button type="button" class="rt-ex-chip" data-ex="${i}">${esc(ex.label)}</button>`).join('')}
        </div>
        <div class="small muted rt-ai-status" id="rt-ai-status" hidden>${t('AI가 단계와 입력값을 설계하는 중이에요… (10~30초 정도 걸릴 수 있어요)')}</div>
      </div>

      ${runs.length ? `<div class="section"><div class="section-h"><h2>${t('최근 실행')}</h2><span class="count">${runs.length}</span></div><div class="card list">${runs.slice(0, 6).map(runRow).join('')}</div></div>` : ''}

      <div class="section">
        <div class="section-h"><h2>${t('내 루틴')}</h2><span class="count">${routines.length}</span></div>
        ${routines.length
          ? `<div class="rt-grid rt-grid-2">${routines.map(routineCard).join('')}</div>`
          : `<div class="card empty"><b>${t('직접 만든 루틴이 아직 없어요')}</b>${t('위에서 말로 새 흐름을 만들거나, 아래 스타터를 바로 실행·복제해 보세요')}</div>`}
      </div>

      <div class="section">
        <div class="section-h"><h2>${t('바로 쓰는 스타터')}</h2><span class="count">${starters.length}</span></div>
        <div class="rt-grid rt-grid-2">${starters.map(routineCard).join('')}</div>
      </div>`;

    const goalEl = $('#rt-ai-goal', v);
    const goAiBtn = $('#rt-ai-go', v);
    const aiStatusEl = $('#rt-ai-status', v);
    const exBtns = $$('[data-ex]', v);
    exBtns.forEach((btn) => {
      btn.onclick = () => {
        const ex = aiExamples[Number(btn.dataset.ex)];
        if (!ex) return;
        goalEl.value = ex.prompt;
        goalEl.focus();
      };
    });
    const setDraftBusy = (on) => {
      goAiBtn.disabled = on;
      goalEl.disabled = on;
      exBtns.forEach((b) => { b.disabled = on; });
      if (aiStatusEl) aiStatusEl.hidden = !on;
      goAiBtn.innerHTML = on
        ? `${glyph('hourglass', 'inl')}${esc(t('흐름 만드는 중…'))}`
        : `${glyph('spark', 'inl')}${esc(t('AI로 흐름 만들기'))}`;
    };
    const runAiDraft = async () => {
      const description = goalEl.value.trim();
      if (!description) {
        toast(t('만들고 싶은 작업을 한 줄 이상 적어 주세요'), true);
        goalEl.focus();
        return;
      }
      setDraftBusy(true);
      const navAt = G.navCount;
      try {
        const res = await api('/api/routines/draft', { body: { description } });
        if (!v.isConnected || !goalEl.isConnected || G.navCount !== navAt) return;
        pendingDraft = res.draft;
        toast(t('AI가 루틴 초안을 만들었어요. 흐름을 확인하고 저장해 주세요'));
        location.hash = '#/routines/new';
      } catch (e) {
        if (!v.isConnected || !goalEl.isConnected || G.navCount !== navAt) return;
        setDraftBusy(false);
        toast(e.message, true);
      }
    };
    goAiBtn.onclick = runAiDraft;
    goalEl.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); runAiDraft(); }
    });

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

  // ---------------- PC 2-Column Visual Flow Editor (#/routines/new, #/routines/edit/:id) ----------------
  async function viewRoutineEdit(editId = null) {
    const isEdit = Boolean(editId);
    const v = shell({
      title: isEdit ? t('루틴 편집') : t('새 루틴 만들기'),
      fab: false,
      refresh: false,
      right: `<button type="button" class="icon-btn" data-rt-guide aria-label="${t('루틴 빠른 안내')}" title="${t('루틴 빠른 안내')}">${glyph('helpCircle')}</button><a class="icon-btn" href="#/routines" aria-label="${t('목록')}">${ICON.back}</a>`,
    });
    v.classList.add('rt-wide', 'rt-editor-page');
    document.querySelector('[data-rt-guide]')?.addEventListener('click', () => openRoutineGuide());

    const installed = INSTALLED();
    const firstTool = installed[0] || 'claude';
    const secondTool = installed.find((id) => id !== firstTool) || firstTool;

    const effectiveAutoHandoff = (s) => (
      typeof s?.autoHandoff === 'boolean' ? s.autoHandoff : !(s?.approval?.required && s?.approval?.autoApprove)
    );
    const stepSig = (s) => JSON.stringify([
      s.tool, s.model || '', s.effort || '', s.perm, s.sessionMode || 'new', s.prompt || '', s.approval?.guardCommit !== false, effectiveAutoHandoff(s),
    ]);
    const makeStep = (n, tool, overrides = {}) => ({
      id: `step-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`,
      name: t('{n}단계', { n }),
      tool,
      model: '',
      effort: '',
      perm: defaultPermOf(tool),
      sessionMode: n === 1 ? 'new' : 'reuse',
      expectArtifact: '',
      autoHandoff: true,
      approval: { required: false, autoApprove: false, guardCommit: false, label: '' },
      prompt: '',
      ...overrides,
    });
    const normStepForEdit = (s, i) => {
      const appr = s.approval?.required
        ? { required: true, autoApprove: Boolean(s.approval.autoApprove), guardCommit: s.approval.guardCommit !== false, label: s.approval.label || '' }
        : { required: false, autoApprove: false, guardCommit: false, label: '' };
      return {
        ...s,
        id: s.id || `step-${i + 1}`,
        expectArtifact: s.expectArtifact || '',
        autoHandoff: effectiveAutoHandoff(s),
        approval: appr,
        _origAutoApprove: Boolean(appr.required && appr.autoApprove),
        _origSig: stepSig(s),
        _autoApproveReset: false,
        _confirmedSig: null,
      };
    };

    const loadIntoState = (r) => {
      const loadedSteps = (r.steps || []).map(normStepForEdit);
      const l = r.loop?.enabled ? r.loop : null;
      return {
        name: r.name || '',
        description: r.description || '',
        actionLabel: r.actionLabel || '',
        scope: r.scope || 'global',
        project: r.project || '',
        inputs: (r.inputs || []).map((x) => ({ ...x, optionsText: (x.options || []).join(', ') })),
        steps: loadedSteps.length ? loadedSteps : [makeStep(1, firstTool)],
        loop: l
          ? { enabled: true, fromStep: l.fromStep || 0, toStep: l.toStep ?? Math.max(0, loadedSteps.length - 1), checkStep: l.checkStep ?? (l.fromStep || 0), maxRounds: l.maxRounds || 3, useAiFallback: l.useAiFallback !== false }
          : { enabled: false, fromStep: 0, toStep: Math.max(0, loadedSteps.length - 1), checkStep: 0, maxRounds: 3, useAiFallback: true },
      };
    };

    let state = {
      name: '',
      description: '',
      actionLabel: '',
      scope: 'global',
      project: '',
      inputs: [],
      steps: [makeStep(1, firstTool, { name: t('작업 실행') })],
      loop: { enabled: false, fromStep: 0, toStep: 0, checkStep: 0, maxRounds: 3, useAiFallback: true },
    };

    if (isEdit) {
      try {
        const d = await api(`/api/routines/${encodeURIComponent(editId)}`);
        state = loadIntoState(d.routine);
      } catch (e) {
        v.innerHTML = `<div class="empty"><b>${t('루틴을 불러오지 못했어요')}</b>${esc(e.message)}</div>`;
        return;
      }
    } else if (pendingDraft) {
      state = loadIntoState(pendingDraft);
      pendingDraft = null;
    }

    // Current inspector focus: { kind: 'step', index } | { kind: 'start' } | { kind: 'gate', index }
    let sel = { kind: 'step', index: 0 };
    let advOpen = false;
    let inputAdvOpen = false;
    let aiBusy = false;

    const clampLoop = () => {
      const maxIdx = Math.max(0, state.steps.length - 1);
      state.loop.fromStep = Math.max(0, Math.min(state.loop.fromStep, maxIdx));
      state.loop.toStep = Math.max(state.loop.fromStep, Math.min(state.loop.toStep, maxIdx));
      if (state.loop.checkStep === null || state.loop.checkStep < state.loop.fromStep || state.loop.checkStep > state.loop.toStep) {
        state.loop.checkStep = state.loop.fromStep;
      }
    };

    const clampSel = () => {
      if ((sel.kind === 'step' || sel.kind === 'gate') && (sel.index < 0 || sel.index >= state.steps.length)) {
        sel = { kind: 'step', index: Math.max(0, state.steps.length - 1) };
      }
      if (sel.kind === 'gate' && !state.steps[sel.index]?.approval?.required) {
        sel = { kind: 'step', index: sel.index };
      }
    };

    const changeStepOrder = (change) => {
      const { enabled, fromStep, toStep, checkStep } = state.loop;
      const members = state.steps.slice(fromStep, toStep + 1);
      const check = state.steps[checkStep];
      const activeStep = (sel.kind === 'step' || sel.kind === 'gate') ? state.steps[sel.index] : null;
      change();
      if (enabled) {
        const positions = members.map((step) => state.steps.indexOf(step)).filter((index) => index >= 0);
        if (!positions.length) {
          state.loop.enabled = false;
        } else {
          state.loop.fromStep = Math.min(...positions);
          state.loop.toStep = Math.max(...positions);
          const checkIndex = state.steps.indexOf(check);
          const contiguous = positions.length === state.loop.toStep - state.loop.fromStep + 1;
          state.loop.checkStep = contiguous && checkIndex >= 0 ? checkIndex : state.loop.fromStep;
        }
      }
      if (activeStep) {
        const nextIdx = state.steps.indexOf(activeStep);
        sel = nextIdx >= 0 ? { kind: sel.kind, index: nextIdx } : { kind: 'step', index: Math.max(0, Math.min(sel.index, state.steps.length - 1)) };
      }
      draw();
    };

    const maybeResetAutoApprove = (st) => {
      if (!st.approval?.required || !st.approval.autoApprove) return false;
      const trusted = st._confirmedSig || (st._origAutoApprove ? st._origSig : null);
      if (trusted && stepSig(st) !== trusted) {
        st.approval.autoApprove = false;
        st._autoApproveReset = true;
        st._confirmedSig = null;
        return true;
      }
      return false;
    };

    const buildPayload = () => ({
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
      steps: state.steps.map((st) => ({
        id: st.id,
        name: st.name,
        tool: st.tool,
        model: st.model,
        effort: st.effort,
        perm: st.perm,
        sessionMode: st.sessionMode,
        expectArtifact: st.expectArtifact || '',
        autoHandoff: st.autoHandoff !== false,
        approval: st.approval?.required
          ? {
              required: true,
              autoApprove: Boolean(st.approval.autoApprove),
              guardCommit: st.approval.guardCommit !== false,
              label: st.approval.label || '',
              ...(st._confirmedSig === stepSig(st) ? { reconfirmed: true } : {}),
            }
          : null,
        prompt: st.prompt,
      })),
      loop: state.loop.enabled
        ? {
            enabled: true,
            fromStep: state.loop.fromStep,
            toStep: state.loop.toStep,
            checkStep: state.loop.checkStep,
            maxRounds: state.loop.maxRounds,
            useAiFallback: Boolean(state.loop.useAiFallback),
          }
        : null,
    });

    const openAiReviseSheet = async () => {
      if (aiBusy) return;
      const instruction = await promptSheet(
        t('AI에게 흐름 생성·수정 요청'),
        '',
        {
          placeholder: t('예: 업로드 전에 사람 확인 추가하고, 첫 단계는 Codex로 바꿔줘'),
          multiline: true,
          okLabel: t('흐름 반영'),
        },
      );
      if (!instruction || !instruction.trim()) return;
      aiBusy = true;
      const navAt = G.navCount;
      const prevScope = state.scope;
      const prevProject = state.project;
      draw();
      try {
        const hasContent = state.steps.some((s) => s.prompt.trim());
        const res = await api('/api/routines/draft', {
          body: {
            description: instruction.trim(),
            current: hasContent ? buildPayload() : null,
          },
        });
        if (!v.isConnected || G.navCount !== navAt) return;
        state = loadIntoState(res.draft);
        state.scope = prevScope;
        state.project = prevProject;
        sel = { kind: 'step', index: 0 };
        toast(t('AI가 흐름을 업데이트했어요'));
      } catch (e) {
        if (!v.isConnected || G.navCount !== navAt) return;
        toast(e.message, true);
      } finally {
        aiBusy = false;
        if (v.isConnected && G.navCount === navAt) draw();
      }
    };

    const draw = () => {
      clampLoop();
      clampSel();

      const connector = '<div class="rt-conn" aria-hidden="true"><span></span></div>';

      const renderGateNode = (st, idx) => {
        if (!st.approval?.required) return '';
        const isSel = sel.kind === 'gate' && sel.index === idx;
        return `<div class="rt-gate-node${isSel ? ' is-sel' : ''}${st.approval.autoApprove ? ' is-auto' : ''}" data-sel-gate="${idx}" role="button" tabindex="0">
          <div class="rt-gate-ico">${glyph('lock', 'inl')}</div>
          <div class="rt-gate-body">
            <b>${esc(st.approval.autoApprove ? t('자동 승인 지점') : t('사람 확인 후 진행'))}</b>
            <span class="small muted">${esc(st.approval.label || t('「{step}」 실행 전 승인 대기', { step: st.name || t('{n}단계', { n: idx + 1 }) }))}${st.approval.guardCommit !== false ? ` · ${t('커밋 변경 차단')}` : ''}</span>
          </div>
          <span class="rt-node-edit-hint">${t('설정')}</span>
        </div>${connector}`;
      };

      const canMoveStep = (idx, delta) => {
        const target = idx + delta;
        if (target < 0 || target >= state.steps.length) return false;
        if (!state.loop.enabled) return true;
        // Keep reordering inside the same zone (before loop / inside loop / after loop) so moving a step
        // never silently pulls outside steps into the loop or changes the loop's checkStep.
        const zone = (k) => (k < state.loop.fromStep ? -1 : k > state.loop.toStep ? 1 : 0);
        return zone(idx) === zone(target);
      };

      const renderStepNode = (st, idx, { inLoop = false } = {}) => {
        const isSel = sel.kind === 'step' && sel.index === idx;
        const isCheck = state.loop.enabled && idx === state.loop.checkStep;
        const { model } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
        const promptPreview = (st.prompt || '').trim().replace(/\s+/g, ' ');
        return `
          ${renderGateNode(st, idx)}
          <div class="rt-node rt-node-step${isSel ? ' is-sel' : ''}${isCheck ? ' is-check' : ''}" data-sel-step="${idx}" role="button" tabindex="0">
            <div class="rt-node-head">
              <span class="rt-node-num">${idx + 1}</span>
              <div class="rt-node-title">
                <b>${esc(st.name || t('{n}단계', { n: idx + 1 }))}</b>
                ${isCheck ? `<span class="rt-pill run">${t('검사 · 판정')}</span>` : ''}
              </div>
              <div class="rt-node-acts">
                ${canMoveStep(idx, -1) ? `<button type="button" class="rt-mini-btn" data-mv-step="${idx}:-1" title="${t('위로')}">↑</button>` : ''}
                ${canMoveStep(idx, 1) ? `<button type="button" class="rt-mini-btn" data-mv-step="${idx}:1" title="${t('아래로')}">↓</button>` : ''}
                ${state.steps.length > 1 ? `<button type="button" class="rt-mini-btn danger" data-del-step="${idx}" title="${t('삭제')}">×</button>` : ''}
              </div>
            </div>
            <div class="rt-node-meta">
              <span class="tool-badge ${esc(st.tool)}">${esc(toolOf(st.tool).name)}</span>
              ${st.model ? `<span class="rt-meta-chip">${esc(model?.short || st.model)}</span>` : ''}
              <span class="rt-perm-tag ${permTierClass(st.tool, st.perm)}">${esc(permSimpleLabel(st.tool, st.perm))}</span>
              ${st.sessionMode === 'current' ? `<span class="rt-meta-chip accent">${t('현재 채팅')}</span>` : ''}
              ${st.expectArtifact === 'pr_comment' ? `<span class="rt-meta-chip">${t('PR 댓글 확인')}</span>` : ''}
            </div>
            <div class="rt-node-preview${promptPreview ? '' : ' empty'}">${esc(promptPreview || t('클릭해서 이 단계에서 AI에게 시킬 일을 적어 주세요'))}</div>
            ${inLoop && isCheck ? `<div class="rt-branch-bar">
              <span class="rt-br-ok">${t('통과 시 → 반복 종료')}</span>
              <span class="rt-br-retry">${idx < state.loop.toStep ? t('수정 필요 시 → 다음 단계') : t('수정 필요 시 → 다시 실행')}</span>
            </div>` : ''}
          </div>`;
      };

      // Build canvas flow nodes (Start -> Pre-loop -> Loop Box -> Post-loop)
      const flowParts = [];
      const startSel = sel.kind === 'start';
      flowParts.push(`
        <div class="rt-node rt-node-start${startSel ? ' is-sel' : ''}" data-sel-start role="button" tabindex="0">
          <div class="rt-node-head">
            <span class="rt-node-num start">${glyph('play', 'inl')}</span>
            <div class="rt-node-title">
              <b>${t('시작 · 실행할 때 받을 정보')}</b>
              ${state.scope === 'project' ? `<span class="flag">${esc(shortPath(state.project) || t('프로젝트 전용'))}</span>` : ''}
            </div>
            <span class="rt-node-edit-hint">${t('편집')}</span>
          </div>
          <div class="rt-start-chips">
            ${state.inputs.length
              ? state.inputs.map((inp) => `<span class="rt-in-chip">${esc(inp.label || inp.key)}${inp.required ? '<span class="rt-req">*</span>' : ''}</span>`).join('')
              : `<span class="small muted">${t('입력값 없음 · 버튼 하나로 바로 실행 (클릭해서 PR 번호·이슈·경로 등 추가)')}</span>`}
          </div>
        </div>`);

      if (state.loop.enabled) {
        for (let i = 0; i < state.loop.fromStep; i++) {
          flowParts.push(connector, renderStepNode(state.steps[i], i));
        }
        const innerSteps = [];
        for (let i = state.loop.fromStep; i <= state.loop.toStep; i++) {
          if (i > state.loop.fromStep) innerSteps.push(connector);
          innerSteps.push(renderStepNode(state.steps[i], i, { inLoop: true }));
        }
        flowParts.push(connector, `
          <div class="rt-loop-box">
            <div class="rt-loop-box-h">
              <span class="rt-loop-badge">${glyph('refresh', 'inl')}${t('통과할 때까지 반복')}</span>
              <div class="rt-loop-ctrl">
                <span class="small muted">${t('최대')}</span>
                ${[...new Set([2, 3, 5, state.loop.maxRounds || 3])].sort((a, b) => a - b).map((n) => `<button type="button" class="rt-round-btn${state.loop.maxRounds === n ? ' on' : ''}" data-loop-max="${n}">${t('{n}회', { n })}</button>`).join('')}
                <button type="button" class="rt-mini-btn danger" id="rt-loop-off" title="${t('반복 해제')}">${t('해제')}</button>
              </div>
            </div>
            <div class="rt-loop-box-body">${innerSteps.join('')}</div>
            <div class="rt-loop-box-foot">↺ ${t('수정 후 {step} 단계로 돌아가 다시 확인해요', { step: state.steps[state.loop.fromStep]?.name || t('{n}단계', { n: state.loop.fromStep + 1 }) })}</div>
          </div>`);
        for (let i = state.loop.toStep + 1; i < state.steps.length; i++) {
          flowParts.push(connector, renderStepNode(state.steps[i], i));
        }
      } else {
        state.steps.forEach((st, i) => {
          flowParts.push(connector, renderStepNode(st, i));
        });
      }

      // Build Right Inspector Panel based on current selection
      let inspectorHtml = '';
      if (sel.kind === 'start') {
        inspectorHtml = `
          <div class="rt-insp-h">
            <b>${t('시작 · 입력값 & 기본 설정')}</b>
            <p class="small muted">${t('실행 버튼을 누를 때 사용자에게 받을 정보(PR 번호, 이슈 키, 업로드 경로 등)를 정해요')}</p>
          </div>
          <div class="rt-insp-sec">
            <div class="rt-insp-lbl">${t('자주 쓰는 입력 빠르게 추가')}</div>
            <div class="rt-preset-chips">
              ${INPUT_PRESETS().map((p, i) => `<button type="button" class="rt-preset-chip" data-add-preset="${i}">+ ${esc(p.chip)}</button>`).join('')}
            </div>
          </div>
          <div class="rt-insp-sec">
            <div class="rt-insp-lbl">${t('받을 정보 목록')} (${state.inputs.length})</div>
            ${state.inputs.length ? `<div class="rt-inp-simple-list">
              ${state.inputs.map((inp, idx) => `<div class="rt-inp-item" data-inp-idx="${idx}">
                <div class="rt-inp-item-top">
                  <input type="text" data-ik="label" value="${esc(inp.label)}" placeholder="${esc(t('예: Jira 이슈 번호, 업로드 경로'))}">
                  <label class="small rt-check"><input type="checkbox" data-ik="required"${inp.required ? ' checked' : ''}> ${t('필수')}</label>
                  <button type="button" class="rt-mini-btn danger" data-del-inp="${idx}" title="${t('삭제')}">×</button>
                </div>
                <input type="text" class="rt-inp-ph" data-ik="placeholder" value="${esc(inp.placeholder || '')}" placeholder="${esc(t('입력 예시 안내 (선택)'))}">
                ${inp.kind === 'select' ? `<input type="text" class="rt-inp-ph" data-ik="optionsText" value="${esc(inp.optionsText || (inp.options || []).join(', '))}" placeholder="${esc(t('선택지 (쉼표로 구분)'))}">` : ''}
                ${inputAdvOpen ? `<div class="rt-row-inline rt-inp-adv">
                  <label class="rt-field" style="flex:1"><span>${t('변수 키')}</span><input type="text" data-ik="key" value="${esc(inp.key)}"></label>
                  <label class="rt-field" style="flex:1.2"><span>${t('입력 형식')}</span>
                    <select data-ik="kind">${INPUT_KIND_OPTS().map((o) => `<option value="${o.value}"${inp.kind === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
                  </label>
                </div>` : ''}
              </div>`).join('')}
            </div>` : `<p class="small muted" style="margin:0">${t('입력값이 없으면 버튼 한 번으로 바로 실행돼요')}</p>`}
            ${state.inputs.length ? `<button type="button" class="btn sm ghost" id="rt-inp-adv-toggle" style="align-self:flex-start;margin-top:4px">${inputAdvOpen ? t('변수 키 · 형식 숨기기') : t('변수 키 · 형식 직접 수정')}</button>` : ''}
          </div>
          <div class="rt-insp-sec rt-insp-divider">
            <div class="rt-insp-lbl">${t('루틴 기본 정보')}</div>
            <label class="rt-field"><span>${t('한 줄 설명 (선택)')}</span>
              <input type="text" id="rt-desc" value="${esc(state.description)}" placeholder="${esc(t('이 루틴이 무엇을 자동화하는지 간단히 적어주세요'))}">
            </label>
            <label class="rt-field"><span>${t('실행 버튼 문구 (선택)')}</span>
              <input type="text" id="rt-act" value="${esc(state.actionLabel)}" placeholder="${esc(t('예: 리뷰 시작 · 리포트 분석 시작'))}">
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
          </div>`;
      } else if (sel.kind === 'gate') {
        const idx = sel.index;
        const st = state.steps[idx];
        const appr = st.approval || { required: true, autoApprove: false, guardCommit: false, label: '' };
        inspectorHtml = `
          <div class="rt-insp-h">
            <b>${glyph('lock', 'inl')}${t('사람 확인 (승인 지점)')}</b>
            <p class="small muted">${t('「{step}」 단계를 실행하기 전에 잠시 멈춰서 결과를 확인하고 승인할 수 있어요', { step: st.name || t('{n}단계', { n: idx + 1 }) })}</p>
          </div>
          <div class="rt-insp-sec">
            <label class="rt-field"><span>${t('승인 버튼 문구 (선택)')}</span>
              <input type="text" data-sg="label" value="${esc(appr.label || '')}" placeholder="${esc(t('예: 확인 완료 · 업로드 실행 / 머지 승인'))}">
            </label>
            <label class="small rt-check"><input type="checkbox" data-sg="guardCommit"${appr.guardCommit !== false ? ' checked' : ''}> ${t('Git/PR 커밋이 바뀌면 승인 차단 (코드 머지용)')}</label>
            <label class="small rt-check"><input type="checkbox" data-sg="autoApprove"${appr.autoApprove ? ' checked' : ''}> ${t('자동 승인 (사람 확인 없이 바로 실행)')}</label>
            <p class="small muted" style="margin:0">${t('기본은 사람 확인 후 실행해요. 여러 번 써 보고 신뢰가 쌓였을 때만 자동 승인을 켜 주세요.')}</p>
            <p class="small rt-warn-text" data-auto-reset-msg style="margin:0;${st._autoApproveReset ? '' : 'display:none'}">${glyph('alert', 'inl')}${t('동작이나 권한이 바뀌어 안전을 위해 자동 승인을 해제했어요.')}</p>
          </div>
          <div class="rt-insp-sec rt-insp-divider">
            <div class="rt-row-inline">
              <button type="button" class="btn sm ghost" data-go-step="${idx}">${t('이 단계 편집으로 이동')}</button>
              <button type="button" class="btn sm ghost danger" id="rt-remove-gate">${t('승인 지점 제거')}</button>
            </div>
          </div>`;
      } else {
        const idx = sel.index;
        const st = state.steps[idx];
        const { model, effort } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
        const tier = permTierClass(st.tool, st.perm);
        const isPlan = tier === 'perm-plan';
        const isInLoop = state.loop.enabled && idx >= state.loop.fromStep && idx <= state.loop.toStep;
        const isCheck = state.loop.enabled && idx === state.loop.checkStep;
        const tokenChips = [
          ...state.inputs.filter((x) => x.key?.trim()).map((x) => ({ token: `{{${x.key.trim()}}}`, label: x.label || x.key })),
          { token: '{{cwd}}', label: t('작업 폴더') },
          { token: '{{branch}}', label: t('브랜치') },
        ];
        inspectorHtml = `
          <div class="rt-insp-h">
            <div class="rt-insp-h-top">
              <b>${t('{n}단계 설정', { n: idx + 1 })}</b>
              ${isCheck ? `<span class="rt-pill run">${t('검사 · 판정 단계')}</span>` : ''}
            </div>
            <p class="small muted">${t('누가, 어떤 권한으로, 무엇을 할지만 적으면 돼요')}</p>
          </div>

          <div class="rt-insp-sec">
            <label class="rt-field"><span>${t('단계 이름')}</span>
              <input type="text" data-sk="name" value="${esc(st.name)}" placeholder="${esc(t('예: 이슈 조회 · MCP 분석 리포트 · PR 리뷰'))}">
            </label>

            <div class="rt-field">
              <span>${t('담당 AI')}</span>
              <div class="rt-cli-pills">
                ${TOOL_IDS().map((id) => `<button type="button" class="rt-cli-pill${st.tool === id ? ' on' : ''}" data-pick-tool="${esc(id)}">${esc(toolOf(id).name)}</button>`).join('')}
              </div>
              <div class="rt-opt-bar" style="margin-top:4px">
                <button type="button" class="opt" data-spick="model">${t('모델')}: ${esc(model?.short || st.model || t('기본'))}</button>
              </div>
            </div>

            <label class="rt-field"><span>${t('할 일 (지시사항)')} <span class="rt-req">*</span></span>
              <textarea rows="7" data-sk="prompt" placeholder="${esc(t('이 단계에서 AI에게 시킬 일을 자연어로 적어 주세요.'))}">${esc(st.prompt)}</textarea>
            </label>
            <div class="rt-token-chips">
              ${tokenChips.map((c) => `<button type="button" class="rt-tok" data-ins="${esc(c.token)}">${esc(c.label)} <span class="muted">${esc(c.token)}</span></button>`).join('')}
            </div>
            ${(() => {
              const hints = [];
              if ((idx > 0 || state.loop.enabled) && st.autoHandoff !== false) hints.push(`<span>✓ ${t('앞 단계 결과는 자동으로 전달돼요')}</span>`);
              if (isCheck) hints.push(`<span>✓ ${t('통과·재시도 판정 형식은 실행 시 자동으로 붙어요')}</span>`);
              return hints.length ? `<div class="rt-auto-hints">${hints.join('')}</div>` : '';
            })()}

            <div class="rt-field">
              <span>${t('파일 수정 · 명령 실행 권한')}</span>
              <div class="rt-seg">
                <button type="button" class="rt-seg-btn${isPlan ? ' on' : ''}" data-perm-mode="plan">${t('읽기 · 분석만')}</button>
                <button type="button" class="rt-seg-btn${!isPlan ? ' on' : ''}" data-perm-mode="auto">${tier === 'perm-full' ? t('전체 허용') : t('수정 · 명령 실행')}</button>
              </div>
            </div>

            <div class="rt-simple-checks">
              <label class="small rt-check"><input type="checkbox" id="rt-chk-cur"${st.sessionMode === 'current' ? ' checked' : ''}> ${t('실행한 채팅 세션 이어서 작업')}</label>
              <label class="small rt-check"><input type="checkbox" id="rt-chk-gate"${st.approval?.required ? ' checked' : ''}> ${t('이 단계 실행 전 사람 확인 받기')}</label>
            </div>
          </div>

          <details class="rt-adv"${advOpen ? ' open' : ''}>
            <summary>${t('고급 설정')}</summary>
            <div class="rt-adv-body">
              <div class="rt-opt-bar">
                <button type="button" class="opt" data-spick="effort">${t('추론 강도')}: ${esc(st.effort || effort || t('기본'))}</button>
                <button type="button" class="opt ${permTierClass(st.tool, st.perm)}" data-spick="perm">${t('세부 권한')}: ${esc(permChipLabel(st.tool, st.perm))}</button>
                <button type="button" class="opt" data-spick="sessionMode">${t('세션')}: ${esc(sessionModeLabel(st.sessionMode))}</button>
              </div>
              <label class="small rt-check"><input type="checkbox" id="rt-chk-handoff"${st.autoHandoff !== false ? ' checked' : ''}> ${t('앞 단계 결과 자동 전달 (프롬프트에 직접 안 써도 넘김)')}</label>
              <label class="rt-field"><span>${t('결과 링크 자동 확인')}</span>
                <select data-sk-sel="expectArtifact">
                  <option value=""${!st.expectArtifact ? ' selected' : ''}>${t('사용 안 함')}</option>
                  <option value="pr_comment"${st.expectArtifact === 'pr_comment' ? ' selected' : ''}>${t('PR 댓글 링크 확인')}</option>
                  <option value="url"${st.expectArtifact === 'url' ? ' selected' : ''}>${t('URL 포함 확인')}</option>
                </select>
              </label>
              ${isInLoop ? `<div class="rt-row-inline">
                <button type="button" class="btn sm ${isCheck ? 'primary' : 'ghost'}" id="rt-make-check" ${isCheck ? 'disabled' : ''}>${isCheck ? t('현재 통과 판정 단계') : t('이 단계를 통과 판정 단계로 지정')}</button>
              </div>` : ''}
              ${state.loop.enabled ? `<div class="rt-row-inline">
                <label class="rt-field" style="flex:1"><span>${t('반복 시작')}</span>
                  <select id="rt-loop-from">${state.steps.map((s, i) => `<option value="${i}"${i === state.loop.fromStep ? ' selected' : ''}>${i + 1}. ${esc(s.name || t('{n}단계', { n: i + 1 }))}</option>`).join('')}</select>
                </label>
                <label class="rt-field" style="flex:1"><span>${t('반복 끝')}</span>
                  <select id="rt-loop-to">${state.steps.map((s, i) => i >= state.loop.fromStep ? `<option value="${i}"${i === state.loop.toStep ? ' selected' : ''}>${i + 1}. ${esc(s.name || t('{n}단계', { n: i + 1 }))}</option>` : '').join('')}</select>
                </label>
              </div>` : ''}
              ${st.approval?.required ? `<button type="button" class="btn sm ghost" data-sel-gate="${idx}">${glyph('lock', 'inl')}${t('승인 지점 세부 설정 열기')}</button>` : ''}
            </div>
          </details>`;
      }

      v.innerHTML = `
        <div class="rt-ed-bar card">
          <input type="text" id="rt-name" class="rt-ed-name" value="${esc(state.name)}" placeholder="${esc(t('루틴 이름을 입력하세요 (예: Jira 이슈 분석 → 리포트 업로드)'))}">
          <div class="rt-ed-bar-acts">
            <button type="button" class="btn sm ghost" id="rt-ai-revise" ${aiBusy ? 'disabled' : ''}>${glyph(aiBusy ? 'hourglass' : 'spark', 'inl')}${esc(aiBusy ? t('AI가 정리 중…') : t('AI로 초안·수정'))}</button>
            <a class="btn sm ghost" href="#/routines">${t('취소')}</a>
            <button type="button" class="btn sm primary" id="rt-save">${isEdit ? t('변경 저장') : t('루틴 저장')}</button>
          </div>
        </div>

        <div class="rt-summary-strip">
          <span class="rt-sum-lbl">${t('실행 요약')}</span>
          <span class="rt-sum-txt" id="rt-sum-txt">${esc(summarizeRoutineFlow(state.steps, state.loop))}</span>
        </div>

        <div class="rt-studio-grid">
          <div class="rt-canvas">
            <div class="rt-flow-col">${flowParts.join('')}</div>
            <div class="rt-add-bar">
              <button type="button" class="btn sm ghost" id="rt-add-step">${glyph('plus', 'inl')}${t('AI 작업 추가')}</button>
              <button type="button" class="btn sm ghost" id="rt-add-loop">${glyph('refresh', 'inl')}${state.loop.enabled ? t('반복 구간 수정') : t('검사 ⇄ 수정 반복 추가')}</button>
              <button type="button" class="btn sm ghost" id="rt-add-gate">${glyph('lock', 'inl')}${t('사람 확인 추가')}</button>
            </div>
          </div>

          <aside class="card rt-inspector">${inspectorHtml}</aside>
        </div>`;

      // Bind topbar controls
      $('#rt-name', v).oninput = (e) => { state.name = e.target.value; };
      $('#rt-ai-revise', v).onclick = openAiReviseSheet;

      // Bind canvas node selection (mouse + Enter/Space keyboard activation)
      const onActivate = (el, fn) => {
        if (!el) return;
        el.addEventListener('click', (e) => {
          const hitBtn = e.target.closest('button');
          if (hitBtn && hitBtn !== el) return;
          fn();
        });
        el.addEventListener('keydown', (e) => {
          if (e.target !== el || el.tagName === 'BUTTON') return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
        });
      };
      onActivate($('[data-sel-start]', v), () => { sel = { kind: 'start' }; draw(); });
      $$('[data-sel-step]', v).forEach((el) => onActivate(el, () => {
        sel = { kind: 'step', index: Number(el.dataset.selStep) };
        draw();
      }));
      $$('[data-sel-gate]', v).forEach((el) => onActivate(el, () => {
        sel = { kind: 'gate', index: Number(el.dataset.selGate) };
        draw();
      }));

      // Bind step reorder / delete on canvas
      $$('[data-mv-step]', v).forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const [i, d] = b.dataset.mvStep.split(':').map(Number);
          if (!canMoveStep(i, d)) return;
          const j = i + d;
          changeStepOrder(() => { [state.steps[i], state.steps[j]] = [state.steps[j], state.steps[i]]; });
        };
      });
      $$('[data-del-step]', v).forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          changeStepOrder(() => { state.steps.splice(Number(b.dataset.delStep), 1); });
        };
      });

      // Bind loop quick controls on canvas
      $$('[data-loop-max]', v).forEach((b) => {
        b.onclick = () => { state.loop.maxRounds = Number(b.dataset.loopMax); draw(); };
      });
      $('#rt-loop-off', v)?.addEventListener('click', () => {
        state.loop.enabled = false;
        draw();
      });

      // Bind bottom insert palette
      $('#rt-add-step', v).onclick = () => {
        if (state.steps.length >= 10) { toast(t('단계는 최대 10개까지 추가할 수 있어요'), true); return; }
        state.steps.push(makeStep(state.steps.length + 1, firstTool));
        sel = { kind: 'step', index: state.steps.length - 1 };
        draw();
      };
      $('#rt-add-loop', v).onclick = async () => {
        if (state.loop.enabled) {
          advOpen = true;
          sel = { kind: 'step', index: state.loop.checkStep ?? state.loop.fromStep };
          draw();
          return;
        }
        if (state.steps.length >= 2) {
          const mode = await pick(t('반복 루프 추가'), [
            { value: 'wrap', icon: glyph('refresh'), label: t('지금 단계들에 반복 적용'), desc: t('1단계에서 검사·판정하고 2단계에서 수정하는 반복으로 묶어요') },
            { value: 'append', icon: glyph('plus'), label: t('새 「검사 ⇄ 수정」 2단계 추가'), desc: t('검토 AI와 수정 AI 단계를 끝에 새로 붙여요') },
          ]);
          if (!mode) return;
          if (mode === 'wrap') {
            state.loop = { enabled: true, fromStep: 0, toStep: Math.min(1, state.steps.length - 1), checkStep: 0, maxRounds: 3, useAiFallback: true };
            sel = { kind: 'step', index: 0 };
            draw();
            return;
          }
        }
        if (state.steps.length + 2 > 10) { toast(t('단계는 최대 10개까지 추가할 수 있어요'), true); return; }
        const startIdx = state.steps.length;
        state.steps.push(
          makeStep(startIdx + 1, secondTool, { name: t('결과 검토 · 판정'), perm: 'plan', sessionMode: 'reuse', prompt: t('결과를 꼼꼼히 점검하고 결함이나 개선할 점이 있는지 확인해 주세요.') }),
          makeStep(startIdx + 2, firstTool, { name: t('지적 사항 수정'), perm: 'auto', sessionMode: 'current', prompt: t('앞 단계 검토에서 지적된 항목을 반영해 수정하고 확인해 주세요.') }),
        );
        state.loop = { enabled: true, fromStep: startIdx, toStep: startIdx + 1, checkStep: startIdx, maxRounds: 3, useAiFallback: true };
        sel = { kind: 'step', index: startIdx };
        draw();
      };
      $('#rt-add-gate', v).onclick = () => {
        if (sel.kind === 'step' && state.steps[sel.index] && !state.steps[sel.index].approval?.required) {
          state.steps[sel.index].approval = { required: true, autoApprove: false, guardCommit: false, label: '' };
          sel = { kind: 'gate', index: sel.index };
          draw();
          return;
        }
        if (state.steps.length >= 10) { toast(t('단계는 최대 10개까지 추가할 수 있어요'), true); return; }
        state.steps.push(makeStep(state.steps.length + 1, firstTool, {
          name: t('최종 반영 · 업로드'),
          perm: 'auto',
          approval: { required: true, autoApprove: false, guardCommit: false, label: t('확인 완료 · 실행') },
          prompt: t('앞 단계 결과를 지정된 위치에 최종 반영하거나 업로드해 주세요.'),
        }));
        sel = { kind: 'gate', index: state.steps.length - 1 };
        draw();
      };

      // Bind Inspector fields depending on sel.kind
      const updateSummaryLive = () => {
        const sEl = $('#rt-sum-txt', v);
        if (sEl) sEl.textContent = summarizeRoutineFlow(state.steps, state.loop);
      };

      if (sel.kind === 'start') {
        $$('[data-add-preset]', v).forEach((b) => {
          b.onclick = () => {
            const p = INPUT_PRESETS()[Number(b.dataset.addPreset)];
            if (!p) return;
            state.inputs.push({
              key: nextUniqueKey(p.baseKey, state.inputs),
              label: p.label,
              kind: p.kind,
              required: p.required,
              defaultValue: '',
              placeholder: p.placeholder,
              optionsText: '',
            });
            draw();
          };
        });
        $$('[data-del-inp]', v).forEach((b) => {
          b.onclick = () => { state.inputs.splice(Number(b.dataset.delInp), 1); draw(); };
        });
        $$('[data-inp-idx]', v).forEach((row) => {
          const idx = Number(row.dataset.inpIdx);
          $$('[data-ik]', row).forEach((f) => {
            const k = f.dataset.ik;
            const ev = f.type === 'checkbox' || f.tagName === 'SELECT' || k === 'key' ? 'onchange' : 'oninput';
            f[ev] = () => {
              state.inputs[idx][k] = f.type === 'checkbox' ? f.checked : f.value;
              if (k === 'kind' || k === 'key' || k === 'required') draw();
              else if (k === 'label') {
                // Keep start node chips in sync without losing focus
                const chips = $('.rt-start-chips', v);
                if (chips) chips.innerHTML = state.inputs.map((inp) => `<span class="rt-in-chip">${esc(inp.label || inp.key)}${inp.required ? '<span class="rt-req">*</span>' : ''}</span>`).join('');
              }
            };
          });
        });
        $('#rt-inp-adv-toggle', v)?.addEventListener('click', () => { inputAdvOpen = !inputAdvOpen; draw(); });
        $('#rt-desc', v).oninput = (e) => { state.description = e.target.value; };
        $('#rt-act', v).oninput = (e) => { state.actionLabel = e.target.value; };
        $('#rt-scope', v).onchange = (e) => { state.scope = e.target.value; draw(); };
        $('#rt-proj-btn', v)?.addEventListener('click', async () => {
          const p = await folderPicker(state.project || G.state?.defaultCwd || '~', { allowNew: false });
          if (p) { state.project = p; draw(); }
        });
      } else if (sel.kind === 'gate') {
        const idx = sel.index;
        const st = state.steps[idx];
        $$('[data-sg]', v).forEach((f) => {
          const k = f.dataset.sg;
          const ev = f.type === 'checkbox' ? 'onchange' : 'oninput';
          f[ev] = () => {
            st.approval = st.approval || { required: true, autoApprove: false, guardCommit: false, label: '' };
            if (f.type === 'checkbox') {
              st.approval[k] = f.checked;
              if (k === 'autoApprove') {
                st._confirmedSig = f.checked ? stepSig(st) : null;
                if (f.checked) st._autoApproveReset = false;
              } else {
                maybeResetAutoApprove(st);
              }
              draw();
            } else {
              st.approval[k] = f.value;
            }
          };
        });
        $('[data-go-step]', v)?.addEventListener('click', () => { sel = { kind: 'step', index: idx }; draw(); });
        $('#rt-remove-gate', v)?.addEventListener('click', () => {
          st.approval = { required: false, autoApprove: false, guardCommit: false, label: '' };
          st._confirmedSig = null;
          sel = { kind: 'step', index: idx };
          draw();
        });
      } else {
        const idx = sel.index;
        const st = state.steps[idx];
        $$('[data-sk]', v).forEach((f) => {
          f.oninput = () => {
            st[f.dataset.sk] = f.value;
            maybeResetAutoApprove(st);
            if (f.dataset.sk === 'name') {
              const titleEl = $(`[data-sel-step="${idx}"] .rt-node-title b`, v);
              if (titleEl) titleEl.textContent = st.name || t('{n}단계', { n: idx + 1 });
              updateSummaryLive();
            } else if (f.dataset.sk === 'prompt') {
              const prevEl = $(`[data-sel-step="${idx}"] .rt-node-preview`, v);
              if (prevEl) {
                const txt = st.prompt.trim().replace(/\s+/g, ' ');
                prevEl.textContent = txt || t('클릭해서 이 단계에서 AI에게 시킬 일을 적어 주세요');
                prevEl.classList.toggle('empty', !txt);
              }
            }
          };
        });
        $$('[data-pick-tool]', v).forEach((b) => {
          b.onclick = () => {
            const val = b.dataset.pickTool;
            if (val === st.tool) return;
            st.tool = val;
            st.model = '';
            st.effort = '';
            const allowedPerms = permCatalog(val).map((o) => o.id);
            if (!allowedPerms.includes(st.perm)) st.perm = defaultPermOf(val);
            maybeResetAutoApprove(st);
            draw();
          };
        });
        $$('[data-perm-mode]', v).forEach((b) => {
          b.onclick = () => {
            const mode = b.dataset.permMode;
            const allowed = permCatalog(st.tool).map((o) => o.id);
            if (mode === 'plan') {
              st.perm = allowed.includes('plan') ? 'plan' : defaultPermOf(st.tool);
            } else {
              st.perm = allowed.includes('auto') ? 'auto' : (allowed.find((p) => p !== 'plan') || defaultPermOf(st.tool));
            }
            maybeResetAutoApprove(st);
            draw();
          };
        });
        $('#rt-chk-cur', v)?.addEventListener('change', (e) => {
          st.sessionMode = e.target.checked ? 'current' : (idx === 0 && !state.loop.enabled ? 'new' : 'reuse');
          maybeResetAutoApprove(st);
          draw();
        });
        $('#rt-chk-gate', v)?.addEventListener('change', (e) => {
          st.approval = st.approval || { required: false, autoApprove: false, guardCommit: false, label: '' };
          st.approval.required = e.target.checked;
          if (!e.target.checked) { st.approval.autoApprove = false; st._confirmedSig = null; }
          draw();
        });
        const promptEl = $('[data-sk="prompt"]', v);
        $$('[data-ins]', v).forEach((b) => {
          b.onclick = () => {
            const tok = b.dataset.ins;
            const start = promptEl.selectionStart ?? promptEl.value.length;
            const end = promptEl.selectionEnd ?? promptEl.value.length;
            promptEl.value = promptEl.value.slice(0, start) + tok + promptEl.value.slice(end);
            st.prompt = promptEl.value;
            maybeResetAutoApprove(st);
            const prevEl = $(`[data-sel-step="${idx}"] .rt-node-preview`, v);
            if (prevEl) {
              const txt = st.prompt.trim().replace(/\s+/g, ' ');
              prevEl.textContent = txt || t('클릭해서 이 단계에서 AI에게 시킬 일을 적어 주세요');
              prevEl.classList.toggle('empty', !txt);
            }
            promptEl.focus();
            promptEl.setSelectionRange(start + tok.length, start + tok.length);
          };
        });
        $('.rt-adv', v)?.addEventListener('toggle', (e) => { advOpen = e.target.open; });
        $('#rt-chk-handoff', v)?.addEventListener('change', (e) => {
          st.autoHandoff = e.target.checked;
          maybeResetAutoApprove(st);
          draw();
        });
        const artSel = $('[data-sk-sel="expectArtifact"]', v);
        if (artSel) artSel.onchange = () => { st.expectArtifact = artSel.value; draw(); };
        $('#rt-make-check', v)?.addEventListener('click', () => { state.loop.checkStep = idx; draw(); });
        $('#rt-loop-from', v)?.addEventListener('change', (e) => { state.loop.fromStep = Number(e.target.value); clampLoop(); draw(); });
        $('#rt-loop-to', v)?.addEventListener('change', (e) => { state.loop.toStep = Number(e.target.value); clampLoop(); draw(); });

        $$('[data-spick]', v).forEach((b) => {
          b.onclick = async () => {
            const what = b.dataset.spick;
            if (what === 'model') {
              if (await pickModelForStep(st)) { maybeResetAutoApprove(st); draw(); }
            } else if (what === 'effort') {
              const { cat, model, defEffort } = effectiveOpts(st.tool, { model: st.model, effort: st.effort });
              const allowed = model?.efforts;
              const list = cat.efforts.filter((e) => !e || !allowed || allowed.includes(e));
              const val = await pick(t('추론 노력 (effort)'), list.map((e) => (e
                ? { value: e, label: e, desc: EFFORT_DESC[e] }
                : { value: '', label: `${t('기본값 ·')} ${defEffort || t('알 수 없음')}` })), st.effort);
              if (val === undefined) return;
              st.effort = val;
              maybeResetAutoApprove(st);
              draw();
            } else if (what === 'perm') {
              const val = await pickPermSheet(st.tool, st.perm, true);
              if (val === undefined) return;
              st.perm = val || defaultPermOf(st.tool);
              maybeResetAutoApprove(st);
              draw();
            } else if (what === 'sessionMode') {
              const val = await pick(t('세션 실행 방식'), SESSION_MODE_OPTS(), st.sessionMode);
              if (!val) return;
              st.sessionMode = val;
              maybeResetAutoApprove(st);
              draw();
            }
          };
        });
      }

      // Save handler
      $('#rt-save', v).onclick = async () => {
        const saveBtn = $('#rt-save', v);
        if (!state.name.trim()) {
          toast(t('루틴 이름을 입력해 주세요'), true);
          $('#rt-name', v)?.focus();
          return;
        }
        const emptyIdx = state.steps.findIndex((s) => !String(s.prompt || '').trim());
        if (emptyIdx >= 0) {
          toast(t('{n}단계의 할 일(지시사항)을 입력해 주세요', { n: emptyIdx + 1 }), true);
          sel = { kind: 'step', index: emptyIdx };
          draw();
          $('[data-sk="prompt"]', v)?.focus();
          return;
        }
        saveBtn.disabled = true;
        const payload = buildPayload();
        try {
          if (isEdit) {
            const res = await api(`/api/routines/${encodeURIComponent(editId)}`, { method: 'PUT', body: payload });
            if (res.routine?.autoApproveResetSteps?.length) {
              toast(t('루틴을 저장했어요. 동작·권한이 바뀐 단계의 자동 승인은 안전을 위해 해제되었어요'));
            } else {
              toast(t('루틴을 저장했어요'));
            }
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

  // ---------------- PC 2-Column Live Run View (#/routines/run/:id) ----------------
  async function viewRoutineRun(runId) {
    const v = shell({
      title: t('루틴 실행'),
      fab: false,
      right: `<a class="icon-btn" href="#/routines" aria-label="${t('목록')}">${ICON.back}</a>`,
    });
    v.classList.add('rt-wide', 'rt-run-page');

    let timer = null;
    let dead = false;
    let busy = false;
    let lastSig = '';
    let selectedKey = null; // `${round}:${stepIndex}` manually selected by user
    let inputsFoldOpen = false;
    const openPromptFolds = new Set(); // stepRowId whose prompt fold is open
    const bodyCache = new Map(); // step row id -> { key, renderedPrompt, outputText }
    G.cleanup = () => { dead = true; clearTimeout(timer); };
    const sessHref = (key) => `#/s/${esc(key.split(':')[0])}/${encodeURIComponent(key.split(':').slice(1).join(':'))}`;
    const runUrl = (suffix = '') => `/api/routine-runs/${encodeURIComponent(runId)}${suffix}`;

    const loadStepBody = async (stepRow) => {
      if (!stepRow?.id) return null;
      const cacheKey = `${stepRow.promptLength}:${stepRow.outputLength}:${stepRow.status}`;
      const cached = bodyCache.get(stepRow.id);
      if (cached && cached.key === cacheKey) return cached;
      const d = await api(runUrl(`/steps/${encodeURIComponent(stepRow.id)}`));
      const next = { key: cacheKey, renderedPrompt: d.step.renderedPrompt || '', outputText: d.step.outputText || '' };
      bodyCache.set(stepRow.id, next);
      return next;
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
        const canAdvance = run.status === 'running' || (run.status === 'paused' && ['conflict_busy', 'needs_answer'].includes(run.pauseReason));
        if (canAdvance && !dead) timer = setTimeout(() => paint(), 2500);
      };

      const sig = JSON.stringify([run.status, run.pauseReason, run.pauseDetail, run.currentStep, run.currentRound, run.maxRounds, run.approvedSha, run.pauseRequested, run.error, selectedKey,
        (run.steps || []).map((s) => [s.id, s.round, s.status, s.outputLength, s.promptLength, s.error, s.sessionKey, s.artifacts.length, s.verdict, s.verdictSource, s.approval?.sha, s.ended])]);
      if (!force && sig === lastSig) { schedule(); return; }
      lastSig = sig;

      const snapSteps = run.snapshot?.steps || [];
      const loop = run.snapshot?.loop?.enabled ? run.snapshot.loop : null;
      const curRound = run.currentRound || 1;
      const attemptsByKey = new Map();
      for (const st of run.steps || []) {
        const k = `${st.round || 1}:${st.stepIndex}`;
        if (!attemptsByKey.has(k)) attemptsByKey.set(k, []);
        attemptsByKey.get(k).push(st);
      }
      const curAttempts = attemptsByKey.get(`${curRound}:${run.currentStep}`) || [];
      const stepStarted = curAttempts.length > 0;

      // Determine focused step (user selection, else active/latest step)
      const latestOverall = (run.steps || []).at(-1) || null;
      const autoKey = run.status === 'completed' && latestOverall
        ? `${latestOverall.round || 1}:${latestOverall.stepIndex}`
        : `${curRound}:${Math.min(run.currentStep, Math.max(0, snapSteps.length - 1))}`;
      const focusKey = selectedKey || autoKey;
      const [focusRoundStr, focusIdxStr] = focusKey.split(':');
      const focusRound = Number(focusRoundStr) || curRound;
      const focusIdx = Math.max(0, Math.min(Number(focusIdxStr) || 0, Math.max(0, snapSteps.length - 1)));
      const focusDef = snapSteps[focusIdx] || null;
      const focusAttempts = loop && focusIdx >= loop.fromStep && focusIdx <= loop.toStep
        ? (attemptsByKey.get(`${focusRound}:${focusIdx}`) || [])
        : (run.steps || []).filter((s) => s.stepIndex === focusIdx);
      const focusRow = focusAttempts.at(-1) || null;

      // Unresolved loop box helper
      const unresolvedBox = (d) => (d.loopBypassed && d.unresolved ? `<div class="rt-summary-box">
          <div class="small muted">${esc(t('{round}라운드 마지막 판정 · {verdict}', { round: d.unresolved.round, verdict: d.unresolved.verdict === 'NEEDS_USER' ? t('판단 필요') : t('수정 요청') }))}${d.unresolved.sessionKey ? ` · <a href="${sessHref(d.unresolved.sessionKey)}">${t('세션 열기')}</a>` : ''}</div>
          ${d.unresolved.summary ? `<pre class="rt-code-mini">${esc(d.unresolved.summary)}</pre>` : ''}
        </div>` : '');

      // Context-sensitive recovery / approval / loop action banner
      let bannerHtml = '';
      const det = run.pauseDetail || {};
      const withinHandoffBudget = Number.isFinite(det.outputChars) && Number.isFinite(det.budgetChars) && det.outputChars <= det.budgetChars;
      if (run.status === 'paused') {
        if (run.pauseReason === 'awaiting_approval') {
          const c = det.commit || det.reviewedCommit || null;
          const commitRow = c
            ? `<div class="rt-commit-box">
                ${c.prNumber ? `<div><b>PR #${esc(c.prNumber)}</b>${c.prTitle ? ` ${esc(c.prTitle)}` : ''}${c.prUrl ? ` <a href="${esc(c.prUrl)}" target="_blank" rel="noopener">${t('PR 열기')} ↗</a>` : ''}</div>` : ''}
                <div class="small"><span>${det.reviewedCommit ? t('검토한 커밋') : t('승인 대상 커밋')}</span> <code>${esc(c.short || (c.sha || '').slice(0, 7))}</code>${c.subject ? ` <span class="muted">${esc(c.subject)}</span>` : ''}</div>
              </div>`
            : '';
          const approveLabel = det.actionLabel || t('승인하고 실행');
          bannerHtml = `<div class="card rt-banner gate">
            <b>${glyph('lock', 'inl')}${t('실행 전 승인이 필요해요')}</b>
            <p class="small">${t('「{step}」 단계({tool} · {perm})를 실행할까요?', { step: det.stepName || t('{n}단계', { n: run.currentStep + 1 }), tool: toolOf(det.tool).name, perm: permChipLabel(det.tool, det.perm) })}</p>
            ${det.loopBypassed ? `<p class="small">${t('통과 판정 없이 반복을 종료했어요. 미해결 항목을 확인한 뒤 승인해 주세요.')}</p>` : ''}
            ${unresolvedBox(det)}
            ${commitRow}
            ${det.guardCommit !== false && c?.sha ? `<p class="small muted">${t('승인을 누르는 시점에 최신 커밋이 {sha}와 같을 때만 실행해요.', { sha: c.short || c.sha.slice(0, 7) })}</p>` : ''}
            <div class="rt-banner-acts">
              <button type="button" class="btn sm primary" data-act="approve">${glyph('checkCircle', 'inl')}${esc(approveLabel)}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'approval_stale') {
          const expShort = det.expectedShort || (det.expectedSha || '').slice(0, 7);
          const curShort = det.currentShort || (det.currentSha || '').slice(0, 7);
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${t('새 커밋이 올라와 승인이 보류되었어요')}</b>
            <p class="small">${t('검토가 끝난 뒤 새 커밋이 감지되어 「{step}」 실행을 멈췄어요.', { step: det.stepName || t('{n}단계', { n: run.currentStep + 1 }) })}</p>
            <div class="rt-commit-box">
              ${det.prNumber ? `<div><b>PR #${esc(det.prNumber)}</b>${det.prTitle ? ` ${esc(det.prTitle)}` : ''}${det.prUrl ? ` <a href="${esc(det.prUrl)}" target="_blank" rel="noopener">${t('PR 열기')} ↗</a>` : ''}</div>` : ''}
              <div class="small"><span>${t('검토한 커밋')}</span> <code>${esc(expShort)}</code> <span class="rt-arrow">→</span> <span>${t('최신 커밋')}</span> <code>${esc(curShort)}</code>${det.currentSubject ? ` <span class="muted">${esc(det.currentSubject)}</span>` : ''}</div>
            </div>
            ${det.loopBypassed ? `<p class="small">${t('통과 판정 없이 반복을 종료했어요. 미해결 항목을 확인한 뒤 승인해 주세요.')}</p>${unresolvedBox(det)}` : ''}
            ${det.hasReview && det.currentSha ? `<p class="small muted">${t('새 커밋은 아직 리뷰를 거치지 않았어요. 「새 커밋 리뷰하기」로 다시 검토하는 것을 권장해요.')}</p>` : ''}
            <div class="rt-banner-acts">
              ${det.hasReview ? `<button type="button" class="btn sm primary" data-act="review_new_commit">${glyph('refresh', 'inl')}${t('새 커밋 리뷰하기')}</button>` : ''}
              ${det.currentSha ? `<button type="button" class="btn sm ghost" data-act="approve_current">${det.hasReview ? t('검토 없이 최신 커밋({sha}) 승인', { sha: curShort }) : t('최신 커밋({sha})으로 승인', { sha: curShort })}</button>` : ''}
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'commit_unavailable') {
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${t('대상 커밋 확인 필요')}</b>
            <p class="small">${det.cause === 'pr_invalid'
              ? t('PR 입력값({value})에서 PR 번호를 찾지 못했어요. 이 실행을 중단하고 번호(예: 189)나 PR 주소를 넣어 다시 실행해 주세요.', { value: esc(det.prInput || t('비어 있음')) })
              : det.cause === 'pr_lookup'
                ? t('GitHub에서 PR #{n}의 최신 커밋을 가져오지 못해 「{step}」 실행을 멈췄어요. gh 로그인 상태와, 작업 폴더가 이 PR의 저장소인지 확인해 주세요.', { n: esc(det.prNumber || ''), step: esc(det.stepName) })
                : det.cause === 'git_head'
                  ? t('작업 폴더에서 Git 커밋을 찾지 못해 「{step}」 실행을 멈췄어요. Git 저장소이고 커밋이 하나 이상 있는지 확인해 주세요.', { step: esc(det.stepName) })
                  : t('대상 커밋을 확인할 수 없어 「{step}」 실행을 멈췄어요', { step: esc(det.stepName) })}</p>
            ${det.message && det.cause !== 'pr_invalid' ? `<pre class="rt-code-mini">${esc(det.message)}</pre>` : ''}
            <div class="rt-banner-acts">
              ${det.cause === 'pr_invalid' ? '' : `<button type="button" class="btn sm primary" data-act="continue">${t('지금 다시 확인')}</button>`}
              <button type="button" class="btn sm ${det.cause === 'pr_invalid' ? 'primary' : 'ghost'} danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'loop_exhausted') {
          const unexec = Array.isArray(det.unexecutedSteps) ? det.unexecutedSteps : [];
          const heading = unexec.length
            ? t('{step} {round}회 사용 · 마지막 {unexec} 미실행', { step: det.checkStepName || t('검토'), round: det.round || curRound, unexec: unexec.join(', ') })
            : t('{round}/{max}회 반복 한도에 도달했어요', { round: det.round || curRound, max: det.maxRounds || run.maxRounds });
          const fixSk = det.fixSessionKey || run.originSessionKey || det.checkSessionKey || '';
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${esc(heading)}</b>
            <p class="small">${unexec.length
              ? t('마지막 라운드 검토에서도 수정 요청이 나와, 리뷰되지 않은 수정이 바로 다음 단계로 넘어가지 않도록 여기서 멈췄어요.')
              : t('설정한 최대 반복 횟수 안에 통과 판정이 나오지 않았어요.')}</p>
            ${det.summary ? `<div class="rt-summary-box"><div class="small muted">${t('미해결 항목 요약')}</div><pre class="rt-code-mini">${esc(det.summary)}</pre></div>` : ''}
            <div class="rt-banner-acts">
              ${fixSk ? `<a class="btn sm primary" href="${sessHref(fixSk)}">${t('수정 세션 열기')}</a>` : ''}
              <button type="button" class="btn sm ${fixSk ? 'ghost' : 'primary'}" data-act="extra_round">${glyph('refresh', 'inl')}${t('1라운드 더 실행 (+1)')}</button>
              <button type="button" class="btn sm ghost" data-act="finish_loop">${det.hasPostLoop ? t('다음 단계로 ({step})', { step: det.postLoopStepName || t('다음') }) : t('현재 상태로 완료')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'verdict_unclear') {
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('helpCircle', 'inl')}${t('판정 확인 필요')}</b>
            <p class="small">${t('{round}라운드 결과에서 통과(PASS) · 수정 필요(RETRY) 판정을 자동으로 확정하지 못했어요. 단계를 다시 돌리지 않고 아래에서 바로 판정할 수 있어요.', { round: det.round || curRound })}</p>
            ${det.summary ? `<pre class="rt-code-mini">${esc(det.summary)}</pre>` : ''}
            <div class="rt-banner-acts">
              <button type="button" class="btn sm primary" data-act="verdict_pass">${glyph('checkCircle', 'inl')}${t('통과로 처리')}</button>
              <button type="button" class="btn sm ghost" data-act="verdict_retry">${t('수정 필요로 처리')}</button>
              <button type="button" class="btn sm ghost" data-act="retry">${t('이 단계 다시 실행')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'loop_needs_user') {
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('helpCircle', 'inl')}${t('사용자 판단이 필요해요')}</b>
            <p class="small">${t('{round}라운드 판정 단계에서 직접 확인이 필요하다고 표시했어요.', { round: det.round || curRound })}</p>
            ${det.summary ? `<pre class="rt-code-mini">${esc(det.summary)}</pre>` : ''}
            <div class="rt-banner-acts">
              ${det.sessionKey ? `<a class="btn sm ghost" href="${sessHref(det.sessionKey)}">${t('세션 열기')}</a>` : ''}
              <button type="button" class="btn sm primary" data-act="verdict_pass">${t('통과로 처리')}</button>
              <button type="button" class="btn sm ghost" data-act="verdict_retry">${t('수정 필요로 처리')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'missing_artifact') {
          const isPrComment = det.expected === 'pr_comment';
          bannerHtml = `<div class="card rt-banner warn">
            <b>${glyph('alert', 'inl')}${isPrComment ? t('댓글 게시 필요') : t('결과 링크 확인 필요')}</b>
            <p class="small">${isPrComment
              ? t('리뷰 응답은 받았지만 PR 댓글 링크가 확인되지 않았어요. 권한이나 gh 로그인 문제로 댓글 게시에 실패했을 수 있어요.')
              : t('단계 응답은 끝났지만 예상한 결과 링크를 찾지 못했어요.')}</p>
            <div class="rt-banner-acts">
              ${det.sessionKey ? `<a class="btn sm ghost" href="${sessHref(det.sessionKey)}">${t('세션 열기')}</a>` : ''}
              ${isPrComment && det.prUrl ? `<a class="btn sm ghost" href="${esc(det.prUrl)}" target="_blank" rel="noopener">${t('PR 열기')} ↗</a>` : ''}
              <button type="button" class="btn sm primary" data-act="artifact_posted">${t('이미 게시됨 · 다음 진행')}</button>
              <button type="button" class="btn sm ghost" data-act="retry">${t('이 단계 다시 실행')}</button>
              <button type="button" class="btn sm ghost danger" data-act="stop">${t('중단')}</button>
            </div>
          </div>`;
        } else if (run.pauseReason === 'conflict_busy') {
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
        } else if (run.pauseReason === 'output_too_large' && !withinHandoffBudget) {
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
      } else if (run.status === 'running' && run.pauseReason === 'waiting_approval') {
        const sk = det.sessionKey || '';
        const detail = det.summary ? `${det.tool || 'tool'}: ${det.summary}` : (det.tool || '');
        bannerHtml = `<div class="card rt-banner warn">
          <b>${glyph('lock', 'inl')}${t('도구 실행 승인을 기다리고 있어요')}</b>
          ${detail ? `<p class="small"><code>${esc(detail)}</code></p>` : ''}
          <p class="small muted">${t('세션에서 허용하거나 거절하면 이 단계가 계속 진행돼요.')}</p>
          ${sk ? `<div class="rt-banner-acts"><a class="btn sm primary" href="${sessHref(sk)}">${t('세션에서 승인하기')}</a></div>` : ''}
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

      // Render clickable flow node in the Left Progress Map
      const renderMapNode = (def, i, r, attempts, { overrideStatus = null } = {}) => {
        const latest = attempts.at(-1) || null;
        const stStatus = latest ? latest.status : (overrideStatus || (run.status === 'canceled' ? 'canceled' : 'pending'));
        const key = `${r}:${i}`;
        const isSel = focusKey === key;
        const info = toolOf(def.tool);
        const dur = latest?.started && latest?.ended ? fmtDur(latest.ended - latest.started) : '';
        return `<button type="button" class="rt-map-node ${stStatus}${isSel ? ' is-sel' : ''}" data-focus-key="${esc(key)}">
          <span class="rt-step-num">${stStatus === 'completed' ? '✓' : (i + 1)}</span>
          <div class="rt-map-body">
            <div class="rt-map-t">
              <b>${esc(def.name)}</b>
              ${latest?.verdict ? verdictPill(latest.verdict, latest.verdictSource) : statusPill(stStatus)}
            </div>
            <div class="rt-map-m">
              <span class="tool-badge ${esc(def.tool)}">${esc(info.name)}</span>
              ${def.approval?.required ? `<span class="rt-gate-tag${def.approval.autoApprove ? ' auto' : ''}">${glyph('lock', 'inl')}${esc(latest?.approval ? t('승인됨') : t('승인'))}</span>` : ''}
              ${dur ? `<span class="muted">${esc(dur)}</span>` : ''}
              ${attempts.length > 1 ? `<span class="muted">· ${t('{n}회 시도', { n: attempts.length })}</span>` : ''}
            </div>
          </div>
        </button>`;
      };

      let mapHtml = '';
      if (loop) {
        const preSteps = snapSteps.slice(0, loop.fromStep);
        const postSteps = snapSteps.slice(loop.toStep + 1);
        const maxSeenRound = Math.max(curRound, ...(run.steps || []).map((s) => s.round || 1));
        const parts = [];
        if (preSteps.length) {
          parts.push(`<div class="rt-map-list">${preSteps.map((def, i) => renderMapNode(def, i, 1, attemptsByKey.get(`1:${i}`) || [])).join('')}</div>`);
        }
        for (let r = 1; r <= maxSeenRound; r++) {
          const checkAttempts = attemptsByKey.get(`${r}:${loop.checkStep}`) || [];
          const checkVerdict = checkAttempts.at(-1)?.verdict || null;
          const checkSource = checkAttempts.at(-1)?.verdictSource || null;
          const isExhaustedRound = run.status === 'paused' && run.pauseReason === 'loop_exhausted' && r === curRound;
          const roundNodes = [];
          for (let i = loop.fromStep; i <= loop.toStep; i++) {
            const def = snapSteps[i];
            const atts = attemptsByKey.get(`${r}:${i}`) || [];
            let overrideStatus = null;
            if (!atts.length && i > loop.checkStep) {
              if (checkVerdict === 'PASS') overrideStatus = 'skipped';
              else if (isExhaustedRound) overrideStatus = 'unexecuted';
            } else if (!atts.length && i < loop.checkStep && checkAttempts.length) {
              overrideStatus = 'skipped';
            }
            roundNodes.push(renderMapNode(def, i, r, atts, { overrideStatus }));
          }
          parts.push(`<div class="rt-round-group">
            <div class="rt-round-h">
              <b>${glyph('refresh', 'inl')}${t('라운드 {r}', { r })} <span class="muted">/ ${run.maxRounds}</span></b>
              ${checkVerdict ? verdictPill(checkVerdict, checkSource) : (r === curRound && run.status === 'running' ? statusPill('running') : '')}
            </div>
            <div class="rt-map-list">${roundNodes.join('')}</div>
          </div>`);
        }
        if (postSteps.length) {
          parts.push(`<div class="rt-round-group post">
            <div class="rt-round-h"><b>${glyph('lock', 'inl')}${t('루프 이후 단계')}</b></div>
            <div class="rt-map-list">${postSteps.map((def, offset) => {
              const i = loop.toStep + 1 + offset;
              const allAtts = (run.steps || []).filter((s) => s.stepIndex === i);
              return renderMapNode(def, i, curRound, allAtts);
            }).join('')}</div>
          </div>`);
        }
        mapHtml = parts.join('');
      } else {
        mapHtml = `<div class="rt-map-list">${snapSteps.map((def, i) => {
          const allAtts = (run.steps || []).filter((s) => s.stepIndex === i);
          return renderMapNode(def, i, 1, allAtts);
        }).join('')}</div>`;
      }

      // Render Right Focus Panel for the selected step
      let detailHtml = '';
      if (focusDef) {
        const stStatus = focusRow ? focusRow.status : (run.status === 'canceled' ? 'canceled' : 'pending');
        const info = toolOf(focusDef.tool);
        const dur = focusRow?.started && focusRow?.ended ? fmtDur(focusRow.ended - focusRow.started) : '';
        const arts = focusRow?.artifacts || [];
        detailHtml = `<div class="card rt-detail-card">
          <div class="rt-step-head">
            <span class="rt-step-num">${focusIdx + 1}</span>
            <div class="rt-step-meta">
              <div class="rt-step-title">
                <b>${esc(focusDef.name)}</b>
                ${loop && focusIdx >= loop.fromStep && focusIdx <= loop.toStep ? `<span class="flag">${t('라운드 {r}', { r: focusRound })}</span>` : ''}
                ${statusPill(stStatus)}
                ${focusRow?.verdict ? verdictPill(focusRow.verdict, focusRow.verdictSource) : ''}
              </div>
              <div class="m">
                <span class="tool-badge ${esc(focusDef.tool)}">${esc(info.name)}</span>
                ${focusDef.model ? `<span>${esc(focusDef.model)}</span>` : ''}
                <span class="rt-perm-tag ${permTierClass(focusDef.tool, focusDef.perm)}">${esc(permSimpleLabel(focusDef.tool, focusDef.perm))}</span>
                ${dur ? `<span>· ${esc(dur)}</span>` : ''}
              </div>
            </div>
            ${focusRow?.sessionKey ? `<a class="btn sm ghost" href="${sessHref(focusRow.sessionKey)}">${t('세션 열기')}</a>` : ''}
          </div>
          ${focusRow?.error ? `<p class="small rt-step-err">${esc(focusRow.error)}</p>` : ''}
          ${arts.length ? `<div class="rt-artifacts">${arts.map((a) => `<a class="rt-art" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)} ↗</a>`).join('')}</div>` : ''}
          ${stStatus === 'running' ? `<div class="rt-live-box"><span class="live-dot busy"></span><span>${t('AI가 이 단계를 실행하고 있어요…')}</span>${focusRow?.sessionKey ? `<a class="btn sm ghost" href="${sessHref(focusRow.sessionKey)}">${t('실시간 대화 보기')}</a>` : ''}</div>` : ''}
          ${focusRow?.outputLength ? `<div class="rt-detail-out">
            <div class="rt-detail-sec-h">${t('단계 결과')} <span class="muted">(${focusRow.outputLength.toLocaleString()}${t('자')}${focusRow.outputClipped ? ` · ${t('일부 생략')}` : ''})</span></div>
            <div class="rt-out-body msg-ai" data-detail-out><div class="small muted">${t('불러오는 중…')}</div></div>
          </div>` : (stStatus === 'pending' ? `<p class="small muted" style="margin:6px 0 0">${t('아직 실행 전 단계예요. 앞 단계가 끝나면 순서대로 실행돼요.')}</p>` : '')}
          ${focusRow?.promptLength ? `<details class="rt-fold" data-detail-prompt-fold${openPromptFolds.has(focusRow.id) ? ' open' : ''}><summary>${t('이 단계에 전달된 프롬프트 보기')} (${focusRow.promptLength.toLocaleString()}${t('자')})</summary><div data-detail-prompt></div></details>` : ''}
        </div>`;
      }

      const inputsEntries = Object.entries(run.inputs || {}).filter(([, val]) => String(val || '').trim());

      v.innerHTML = `
        <div class="card rt-run-head">
          <div class="rt-run-top">
            <div>
              <div class="rt-run-title"><b>${esc(run.routineName)}</b>${runStatusPill(run)}</div>
              <div class="m small muted">
                <span><code>${esc(run.cwdDisplay)}</code></span>
                ${run.hasLoop ? `<span>· ${t('{cur}/{max}라운드', { cur: curRound, max: run.maxRounds })}</span>` : ''}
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
          ${inputsEntries.length ? `<details class="rt-fold" data-run-inputs-fold${inputsFoldOpen ? ' open' : ''}><summary>${t('실행 입력값')} (${inputsEntries.length})</summary><div class="rt-kv">${inputsEntries.map(([k, val]) => `<div><code>${esc(k)}</code><pre>${esc(val)}</pre></div>`).join('')}</div></details>` : ''}
        </div>

        <div class="rt-run-split">
          <div class="rt-run-map">
            <div class="rt-map-h">${t('실행 흐름')}</div>
            ${mapHtml}
          </div>
          <div class="rt-run-detail">
            ${bannerHtml}
            ${detailHtml}
          </div>
        </div>`;

      // Auto-load focused step's output into the right panel
      if (focusRow?.id && (focusRow.outputLength || focusRow.promptLength)) {
        const outEl = $('[data-detail-out]', v);
        const promptFold = $('[data-detail-prompt-fold]', v);
        const promptBox = $('[data-detail-prompt]', v);
        if (outEl) {
          loadStepBody(focusRow).then((body) => {
            if (!outEl.isConnected || !body) return;
            outEl.innerHTML = md(body.outputText || '');
          }).catch((e) => {
            if (outEl.isConnected) outEl.innerHTML = `<div class="small muted">${esc(e.message)}</div>`;
          });
        }
        if (promptFold && promptBox) {
          const fillPrompt = async () => {
            if (promptBox.dataset.loaded) return;
            promptBox.innerHTML = `<div class="small muted">${t('불러오는 중…')}</div>`;
            try {
              const body = await loadStepBody(focusRow);
              if (!promptBox.isConnected || !body) return;
              promptBox.innerHTML = `<pre class="rt-code-full">${esc(body.renderedPrompt)}</pre>`;
              promptBox.dataset.loaded = '1';
            } catch (e) {
              if (promptBox.isConnected) promptBox.innerHTML = `<div class="small muted">${esc(e.message)}</div>`;
            }
          };
          promptFold.addEventListener('toggle', () => {
            if (promptFold.open) { openPromptFolds.add(focusRow.id); fillPrompt(); }
            else openPromptFolds.delete(focusRow.id);
          });
          if (promptFold.open) fillPrompt();
        }
      }
      $('[data-run-inputs-fold]', v)?.addEventListener('toggle', (e) => { inputsFoldOpen = e.target.open; });

      // Click left map step -> focus it in right panel
      $$('[data-focus-key]', v).forEach((b) => {
        b.onclick = () => {
          selectedKey = b.dataset.focusKey;
          paint({ force: true });
        };
      });

      // Bind actions (serialized, disabled while in-flight)
      const actBtns = () => $$('[data-act]', v).filter((b) => b.dataset.act !== 'rerun');
      if (busy) actBtns().forEach((b) => { b.disabled = true; });
      const callAct = async (endpoint, body = {}, onDone = null) => {
        if (busy) return;
        busy = true;
        actBtns().forEach((b) => { b.disabled = true; });
        try {
          const res = await api(endpoint, { method: 'POST', body });
          selectedKey = null; // return focus to the newly advancing step
          if (onDone) onDone(res);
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
      const shown = { stepIndex: det.stepIndex ?? run.currentStep, round: det.round ?? curRound };
      on('approve', () => callAct(runUrl('/continue'), { mode: 'approve', expectedSha: det.commit?.sha || det.reviewedCommit?.sha || '', ...shown }, (res) => {
        if (res?.run?.pauseReason === 'approval_stale') toast(t('새 커밋이 감지되어 승인이 보류되었어요'), true);
      }));
      on('approve_current', () => callAct(runUrl('/continue'), { mode: 'approve', expectedSha: det.currentSha || '', ...shown }, (res) => {
        if (res?.run?.pauseReason === 'approval_stale') toast(t('새 커밋이 또 올라와 승인이 보류되었어요'), true);
      }));
      on('review_new_commit', () => callAct(runUrl('/continue'), { mode: 'review_new_commit' }));
      on('verdict_pass', () => callAct(runUrl('/continue'), { mode: 'verdict', verdict: 'PASS' }));
      on('verdict_retry', () => callAct(runUrl('/continue'), { mode: 'verdict', verdict: 'RETRY' }));
      on('artifact_posted', () => callAct(runUrl('/continue'), { mode: 'artifact_posted' }));
      on('extra_round', () => callAct(runUrl('/continue'), { mode: 'extra_round' }));
      on('finish_loop', () => callAct(runUrl('/continue'), { mode: 'finish_loop' }));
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

  return { viewRoutines, viewRoutineEdit, viewRoutineRun, openRoutineRunSheet, pickAndRunRoutine, openRoutineGuide };
}
