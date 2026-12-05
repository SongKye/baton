// User-customizable Routines UI (Stage 1 + Stage 2: conditional loops, approval gates, round timeline).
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
    // Leaving a loop without a PASS is not a plain success: keep that visible in lists and history.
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
    { value: 'text', label: t('한 줄 텍스트'), desc: t('짧은 키워드, 브랜치 이름, 참고 사항 등') },
    { value: 'textarea', label: t('여러 줄 텍스트 (로그·에러)'), desc: t('스택 트레이스, 콘솔 로그, 긴 설명을 붙여넣을 때') },
    { value: 'pr', label: t('PR 번호 (자동 감지)'), desc: t('현재 브랜치의 GitHub PR 번호를 자동으로 채워줘요') },
    { value: 'path', label: t('파일 · 폴더 경로'), desc: t('분석하거나 수정할 대상 경로') },
    { value: 'select', label: t('선택지 목록'), desc: t('미리 정한 옵션 중 하나를 고르게 해요') },
  ];

  const SESSION_MODE_OPTS = () => [
    { value: 'new', label: t('새 세션에서 시작'), desc: t('독립된 새 세션에서 깔끔하게 실행해요') },
    { value: 'current', label: t('실행한 채팅 세션 이어가기'), desc: t('채팅 화면에서 실행했을 때 그 세션의 맥락을 이어받아요 (같은 CLI일 때)') },
    { value: 'reuse', label: t('루틴 내 같은 CLI 세션 유지'), desc: t('반복할 때는 이 단계가 이전 라운드에 쓴 세션을, 처음에는 앞 단계에서 같은 CLI가 쓴 세션을 이어서 실행해요') },
  ];

  const sessionModeLabel = (mode) => (mode === 'current' ? t('현재 세션 이어가기') : mode === 'reuse' ? t('루틴 내 세션 유지') : t('새 세션'));

  const stepFlowHtml = (steps = [], loop = null) => {
    const items = steps.map((st, i) => {
      const info = toolOf(st.tool);
      const gateTag = st.approval?.required
        ? `<span class="rt-gate-tag${st.approval.autoApprove ? ' auto' : ''}">${glyph('lock', 'inl')}${esc(st.approval.autoApprove ? t('자동 승인') : t('승인'))}</span>`
        : '';
      return `<span class="rt-flow-item"><span class="tool-badge ${esc(st.tool)}">${esc(info.name)}</span>${st.model ? `<span class="muted">${esc(st.model)}</span>` : ''}<span class="rt-perm-tag ${permTierClass(st.tool, st.perm)}">${esc(permChipLabel(st.tool, st.perm))}</span>${gateTag}</span>${i < steps.length - 1 ? '<span class="rt-arrow">→</span>' : ''}`;
    }).join('');
    const loopTag = loop?.enabled
      ? `<span class="rt-loop-tag">${glyph('refresh', 'inl')}${esc(loop.fromStep === loop.toStep
        ? t('{from}단계 · 최대 {n}회', { from: loop.fromStep + 1, n: loop.maxRounds || 3 })
        : t('{from}~{to}단계 · 최대 {n}회', { from: loop.fromStep + 1, to: loop.toStep + 1, n: loop.maxRounds || 3 }))}</span>`
      : '';
    return `${items}${loopTag}`;
  };

  // ---------------- Preflight Run Sheet (Codex #1) ----------------
  async function openRoutineRunSheet(routine, { cwd = null, originSessionKey = null, onStarted = null } = {}) {
    let curCwd = cwd || G.state?.defaultCwd || '~';
    let curSessionKey = originSessionKey || '';
    let contextData = null;
    const needsCurrentSession = (routine.steps || []).some((s) => s.sessionMode === 'current');
    const stepOverrides = (routine.steps || []).map((st) => ({
      tool: st.tool, model: st.model || '', effort: st.effort || '', perm: st.perm, sessionMode: st.sessionMode || 'new', approval: st.approval || null,
    }));
    const values = {};
    for (const inp of routine.inputs || []) values[inp.key] = inp.defaultValue || '';
    let prManuallyEdited = false;
    const prInputs = (routine.inputs || []).filter((x) => x.kind === 'pr');
    const hasPrInput = prInputs.length > 0;

    const actionText = routine.actionLabel || t('루틴 실행');
    const hasWriteStep = (routine.steps || []).some((s) => s.perm !== 'plan');
    const hasApprovalGate = (routine.steps || []).some((s) => s.approval?.required);
    const hasAutoApprove = (routine.steps || []).some((s) => s.approval?.required && s.approval?.autoApprove);
    const loopInfo = routine.loop?.enabled ? routine.loop : null;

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
          <div class="rt-preview-h">
            <span>${t('실행 단계')} (${(routine.steps || []).length})</span>
            <span class="rt-preview-flags">
              ${loopInfo ? `<span class="flag">${t('최대 {n}회 반복', { n: loopInfo.maxRounds })}</span>` : ''}
              ${hasAutoApprove ? `<span class="flag warn">${t('자동 승인 켜짐')}</span>` : (hasApprovalGate ? `<span class="flag">${t('승인 게이트 포함')}</span>` : '')}
              ${hasWriteStep ? `<span class="flag warn">${t('쓰기/명령 실행 포함')}</span>` : `<span class="flag">${t('읽기 전용')}</span>`}
            </span>
          </div>
          <div class="rt-flow" data-flow>${stepFlowHtml(stepOverrides, loopInfo)}</div>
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
            ? `<div class="rt-pf-row"><span class="rt-pf-k">${t('감지된 PR')}</span><span class="rt-pf-v"><a href="${esc(c.pr.url)}" target="_blank" rel="noopener">#${esc(c.pr.number)} ${esc(c.pr.title)}</a>${c.pr.headShort ? ` <code>${esc(c.pr.headShort)}</code>` : ''}<div class="small muted" data-pr-note></div></span></div>`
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

  // ---------------- Beginner guide (opened from the hub and the editor) ----------------
  function openRoutineGuide() {
    const code = (x) => `<code>${esc(x)}</code>`;
    const b = (x) => `<b>${esc(x)}</b>`;
    const li = (items) => items.map((x) => `<li>${x}</li>`).join('');
    const stops = [
      [t('실행 전 승인이 필요해요'), t('승인 게이트를 켠 단계예요. 무엇을 실행하는지 읽어 보고 맞으면 승인 버튼을 눌러요.')],
      [t('새 커밋이 올라와 승인이 보류되었어요'), t('검토가 끝난 뒤 코드가 또 바뀌었어요. 보통은 「새 커밋 리뷰하기」를 눌러 다시 검토해요.')],
      [t('판정 확인 필요'), t('AI가 통과인지 아닌지 분명히 말하지 않았어요. 결과를 읽고 「통과로 처리」나 「수정 필요로 처리」를 직접 골라요.')],
      [t('반복 한도 도달'), t('정한 횟수만큼 반복해도 통과하지 못했어요. 「1라운드 더 실행」, 다음 단계로 넘어가기, 중단 중에서 골라요.')],
      [t('댓글 게시 필요'), t('AI가 PR 댓글 링크를 남기지 않았어요. PR을 열어 댓글이 있으면 「이미 게시됨 · 다음 진행」을, 없으면 「이 단계 다시 실행」을 눌러요.')],
      [t('작업 충돌 확인 필요'), t('같은 폴더에서 다른 AI가 일하는 중이에요. 그 작업이 끝나면 자동으로 이어서 실행해요.')],
      [t('작업 폴더 외부 변경 감지'), t('루틴 밖에서 파일이 바뀌었어요. 바뀐 파일 목록을 확인하고 괜찮으면 「작업 확인 후 계속」을 눌러요.')],
      [t('이전 단계 결과가 길어요'), t('다음 단계에 넘길 글이 너무 길어요. 「앞·뒤 핵심만 전달」이나 「AI 요약해서 전달」을 골라요.')],
      [t('AI가 답변을 기다리고 있어요'), t('「세션에서 답변하기」를 눌러 질문에 답하면 루틴이 알아서 이어가요.')],
    ];
    return sheet({
      title: t('루틴 사용법'),
      closable: true,
      className: 'rt-guide-sheet',
      body: `<div class="rt-guide">
        <p class="rt-guide-lead">${t('루틴은 AI에게 시키는 일을 순서대로 적어 둔 레시피예요. 한 번 만들어 두면 버튼 하나로 같은 일을 몇 번이든 똑같이 시킬 수 있어요.')}</p>
        <p class="small muted">${t('예: 「PR 리뷰하고 댓글 달기」, 「테스트를 돌려서 실패하면 고치기를 통과할 때까지 반복」, 「에러 로그 분석하기」')}</p>

        <h4>${t('1. 먼저 기본 스타터로 써 보기')}</h4>
        <ol>${li([
          t('루틴 화면 아래쪽 {where}에서 마음에 드는 것의 실행 버튼을 눌러요.', { where: b(t('기본 스타터')) }),
          t('실행 창에서 작업 폴더를 꼭 확인해요. AI가 이 폴더 안에서 일해요. 다르면 「변경」을 눌러 바꿔요.'),
          t('PR 번호 같은 입력값을 채우고 아래 실행 버튼을 눌러요.'),
          t('마음에 들면 {btn}를 눌러 내 것으로 만든 뒤 고쳐 쓰면 돼요.', { btn: b(t('내 루틴으로 복제')) }),
        ])}</ol>
        <p class="small muted">${t('채팅 화면의 ⋯ 메뉴 → 「루틴 실행」으로 열면 그 채팅의 폴더와 세션에서 바로 실행돼요.')}</p>

        <h4>${t('2. 내 루틴 만들기')}</h4>
        <ol>${li([
          t('루틴 화면에서 {btn}를 누르고 이름을 적어요.', { btn: b(t('새 루틴 만들기')) }),
          t('{what}: 실행할 때마다 바뀌는 값이에요(PR 번호, 에러 로그 등). 변수 키는 영어로 적어요. 키가 {key}이면 프롬프트에서는 {tok}로 써요.', { what: b(t('입력 변수')), key: code('pr'), tok: code('{{pr}}') }),
          t('{what}: 단계마다 어떤 AI(CLI), 모델, 권한으로 무엇을 할지 프롬프트에 적어요. 프롬프트 아래 칩을 누르면 변수가 들어가요.', { what: b(t('실행 단계')) }),
          t('앞 단계의 답을 다음 단계에 넘기려면 프롬프트에 {tok}를 넣어요.', { tok: code('{{prev.output}}') }),
          t('다 적었으면 {btn}을 눌러요.', { btn: b(t('루틴 저장')) }),
        ])}</ol>

        <h4>${t('3. 권한 고르는 법')}</h4>
        <ul>${li([
          t('{name}: 파일을 바꾸지 않고 읽고 분석만 해요. 검토·분석 단계에 써요. 처음에는 이걸로 시작하세요.', { name: b(t('읽기 전용')) }),
          t('{name}: 파일을 고치고 명령을 실행할 수 있어요. 고치기·테스트 단계에 써요.', { name: b(t('자동')) }),
          t('{name}: 확인 없이 무엇이든 해요. 꼭 필요할 때만 쓰세요.', { name: b(t('전체 허용')) }),
        ])}</ul>

        <h4>${t('4. 세션 방식')}</h4>
        <ul>${li([
          t('{name}: 매번 깨끗한 새 대화에서 시작해요. 잘 모르겠으면 이걸 고르세요.', { name: b(t('새 세션')) }),
          t('{name}: 루틴을 실행한 채팅의 대화를 이어서 해요. 같은 CLI일 때만 이어져요.', { name: b(t('현재 세션 이어가기')) }),
          t('{name}: 반복할 때 이 단계가 지난번에 쓴 대화를 이어 가요. 검토 단계가 지난 검토를 기억하게 할 때 좋아요.', { name: b(t('루틴 내 세션 유지')) }),
        ])}</ul>

        <h4>${t('5. 통과할 때까지 반복하기 (조건부 반복 루프)')}</h4>
        <p>${t('「검사 → 고치기」를 통과할 때까지 되풀이하고 싶을 때 켜요.')}</p>
        <ol>${li([
          t('편집 화면 아래 {opt}을 켜요.', { opt: b(t('조건부 반복 루프 사용')) }),
          t('반복 시작·끝 단계를 고르고, {what}에는 검사하는 단계를 골라요.', { what: b(t('통과 판정 단계')) }),
          t('{btn} 버튼을 눌러요. AI가 답의 마지막 줄에 {pass}, {retry}, {user} 중 하나를 적도록 프롬프트에 안내가 들어가요.', { btn: b(t('판정 지침 추가')), pass: code('VERDICT: PASS'), retry: code('VERDICT: RETRY'), user: code('VERDICT: NEEDS_USER') }),
          t('PASS면 반복을 끝내고 다음으로 가요. RETRY면 고치기 단계를 실행하고 다시 검사해요. NEEDS_USER면 멈추고 사람에게 물어봐요.'),
        ])}</ol>
        <p class="small muted">${t('판정 단계는 검사만 하게 해 주세요. 판정 단계가 직접 코드를 고쳐 커밋하면, 뒤에 있는 승인이 매번 「새 커밋」으로 보류돼요.')}</p>

        <h4>${t('6. 위험한 단계 앞에서 멈추기 (승인 게이트)')}</h4>
        <p>${t('머지, 배포, 삭제처럼 되돌리기 어려운 단계는 {opt}을 켜 두세요. 그 단계 앞에서 멈추고, 사람이 승인 버튼을 눌러야 실행돼요.', { opt: b(t('실행 전 승인 게이트 사용 (머지·배포 등)')) })}</p>
        <ul>${li([
          t('Git 폴더에서는 승인한 커밋이 실행 직전에 바뀌면 실행하지 않고 다시 물어봐요. 바로 앞 단계가 검토 단계(읽기 전용이거나 반복의 판정 단계)라면, 검토한 커밋과도 비교해요.'),
          t('{opt}은 이 루틴을 여러 번 써 보고 믿을 수 있을 때만 켜세요. 단계 내용이나 권한을 바꾸면 안전을 위해 자동으로 꺼져요.', { opt: b(t('자동 승인 (사람 확인 없이 바로 실행)')) }),
        ])}</ul>

        <h4>${t('7. 실행 화면 보는 법')}</h4>
        <ul>${li([
          t('단계 타임라인에서 지금 어느 단계인지 보여요. 반복 루프는 라운드별로 묶여 보여요.'),
          t('{a}로 AI와 나눈 대화를 보고, {b}로 결과를 읽어요.', { a: b(t('세션 열기')), b: b(t('단계 결과 전체 보기')) }),
          t('{a}는 지금 단계가 끝난 뒤 멈추고, {b}는 바로 멈춰요.', { a: b(t('일시정지')), b: b(t('중단')) }),
        ])}</ul>

        <h4>${t('8. 노란 안내가 뜨고 멈췄을 때')}</h4>
        <p class="small muted">${t('루틴은 위험하거나 애매하면 멋대로 진행하지 않고 멈춰서 물어봐요. 고장 난 게 아니에요.')}</p>
        <dl class="rt-guide-dl">${stops.map(([k, d]) => `<dt>${esc(k)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>

        <h4>${t('꼭 기억할 3가지')}</h4>
        <ol>${li([
          t('실행 전에 작업 폴더가 맞는지 확인해요.'),
          t('되돌리기 어려운 일 앞에는 승인 게이트를 켜요.'),
          t('처음에는 읽기 전용으로 만들어 결과를 확인한 뒤, 필요한 단계만 권한을 올려요.'),
        ])}</ol>
      </div>`,
    });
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
          ${r.builtin ? `<span class="flag">${t('기본 스타터')}</span>` : (r.scope === 'project' ? `<span class="flag">${esc(r.projectName || t('프로젝트'))}</span>` : `<span class="flag">${t('전역')}</span>`)}
        </div>
        ${r.description ? `<p class="small muted rt-card-desc">${esc(r.description)}</p>` : ''}
      </div>
      <div class="rt-flow">${stepFlowHtml(r.steps, r.loop)}</div>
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
      <button type="button" class="card tool-card rt-guide-card" data-rt-guide>
        <div class="ti">${glyph('helpCircle')}</div>
        <div class="tb"><b>${t('루틴 사용법')}</b><span>${t('처음이라면 여기부터: 만드는 법, 실행하는 법, 멈췄을 때 할 일')}</span></div>
        <span class="muted">›</span>
      </button>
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

    $('[data-rt-guide]', v).onclick = () => openRoutineGuide();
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
      right: `<button type="button" class="icon-btn" data-rt-guide aria-label="${t('루틴 사용법')}" title="${t('루틴 사용법')}">${glyph('helpCircle')}</button><a class="icon-btn" href="#/routines" aria-label="${t('목록')}">${ICON.back}</a>`,
    });
    document.querySelector('[data-rt-guide]')?.addEventListener('click', () => openRoutineGuide());

    const firstTool = INSTALLED()[0] || 'claude';
    const stepSig = (s) => JSON.stringify([
      s.tool, s.model || '', s.effort || '', s.perm, s.sessionMode || 'new', s.prompt || '', s.approval?.guardCommit !== false,
    ]);
    const makeStep = (n, tool) => ({
      id: `step-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`,
      name: t('{n}단계', { n }),
      tool,
      model: '',
      effort: '',
      perm: defaultPermOf(tool),
      sessionMode: 'new',
      expectArtifact: '',
      approval: { required: false, autoApprove: false, guardCommit: true, label: '' },
      prompt: '',
    });
    const normStepForEdit = (s, i) => {
      const appr = s.approval?.required
        ? { required: true, autoApprove: Boolean(s.approval.autoApprove), guardCommit: s.approval.guardCommit !== false, label: s.approval.label || '' }
        : { required: false, autoApprove: false, guardCommit: true, label: '' };
      return {
        ...s,
        id: s.id || `step-${i + 1}`,
        expectArtifact: s.expectArtifact || '',
        approval: appr,
        _origAutoApprove: Boolean(appr.required && appr.autoApprove),
        _origSig: stepSig(s),
        _autoApproveReset: false,
        _confirmedSig: null,
      };
    };

    let state = {
      name: '',
      description: '',
      actionLabel: '',
      scope: 'global',
      project: '',
      inputs: [],
      steps: [makeStep(1, firstTool)],
      loop: { enabled: false, fromStep: 0, toStep: 0, checkStep: 0, maxRounds: 3, useAiFallback: true },
    };

    if (isEdit) {
      try {
        const d = await api(`/api/routines/${encodeURIComponent(editId)}`);
        const r = d.routine;
        const loadedSteps = (r.steps || []).map(normStepForEdit);
        const l = r.loop?.enabled ? r.loop : null;
        state = {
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
      } catch (e) {
        v.innerHTML = `<div class="empty"><b>${t('루틴을 불러오지 못했어요')}</b>${esc(e.message)}</div>`;
        return;
      }
    }

    const clampLoop = () => {
      const maxIdx = Math.max(0, state.steps.length - 1);
      state.loop.fromStep = Math.max(0, Math.min(state.loop.fromStep, maxIdx));
      state.loop.toStep = Math.max(state.loop.fromStep, Math.min(state.loop.toStep, maxIdx));
      if (state.loop.checkStep < state.loop.fromStep || state.loop.checkStep > state.loop.toStep) state.loop.checkStep = null;
    };

    const changeStepOrder = (change) => {
      const { enabled, fromStep, toStep, checkStep } = state.loop;
      const members = state.steps.slice(fromStep, toStep + 1);
      const check = state.steps[checkStep];
      change();
      if (enabled) {
        const positions = members.map((step) => state.steps.indexOf(step)).filter((index) => index >= 0);
        state.loop.fromStep = positions.length ? Math.min(...positions) : 0;
        state.loop.toStep = positions.length ? Math.max(...positions) : 0;
        const checkIndex = state.steps.indexOf(check);
        const contiguous = positions.length === state.loop.toStep - state.loop.fromStep + 1;
        state.loop.checkStep = contiguous && checkIndex >= 0 ? checkIndex : null;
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

    const draw = () => {
      clampLoop();
      const chipsFor = (idx) => {
        const st = state.steps[idx];
        return [
          ...state.inputs.filter((x) => x.key?.trim()).map((x) => ({ token: `{{${x.key.trim()}}}`, label: x.label || x.key })),
          ...(idx > 0 || state.loop.enabled ? [{ token: '{{prev.output}}', label: t('이전 단계 결과') }] : []),
          ...Array.from({ length: Math.max(0, idx - 1) }, (_, j) => ({ token: `{{steps.${j + 1}.output}}`, label: t('{n}단계 결과', { n: j + 1 }) })),
          ...(state.loop.enabled ? [{ token: '{{round}}', label: t('현재 라운드') }, { token: '{{maxRounds}}', label: t('최대 라운드') }] : []),
          ...(st?.approval?.required ? [{ token: '{{approved.sha}}', label: t('승인한 커밋 SHA') }] : []),
          { token: '{{cwd}}', label: t('작업 폴더') },
          { token: '{{project}}', label: t('프로젝트 이름') },
          { token: '{{branch}}', label: t('현재 브랜치') },
        ];
      };
      const stepOptionLabel = (s, i) => `${t('{n}단계', { n: i + 1 })}${s.name ? ` · ${s.name}` : ''}`;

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
              const appr = st.approval || { required: false, autoApprove: false, guardCommit: true, label: '' };
              return `<div class="rt-subcard rt-step-ed" data-st-idx="${idx}">
                <div class="rt-subcard-top">
                  <b>${t('{n}단계', { n: idx + 1 })}${state.loop.enabled && idx === state.loop.checkStep ? ` <span class="flag">${t('판정 단계')}</span>` : ''}${appr.required ? ` <span class="rt-gate-tag${appr.autoApprove ? ' auto' : ''}">${glyph('lock', 'inl')}${esc(appr.autoApprove ? t('자동 승인') : t('승인 게이트'))}</span>` : ''}</b>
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
                <div class="rt-step-gate">
                  <div class="rt-gate-row">
                    <label class="small rt-check"><input type="checkbox" data-sg="required"${appr.required ? ' checked' : ''}> ${t('실행 전 승인 게이트 사용 (머지·배포 등)')}</label>
                    <label class="small rt-art-sel">
                      <span class="muted">${t('결과 링크 확인')}</span>
                      <select data-sk-sel="expectArtifact">
                        <option value=""${!st.expectArtifact ? ' selected' : ''}>${t('사용 안 함')}</option>
                        <option value="pr_comment"${st.expectArtifact === 'pr_comment' ? ' selected' : ''}>${t('PR 댓글 링크')}</option>
                        <option value="url"${st.expectArtifact === 'url' ? ' selected' : ''}>${t('URL 포함 확인')}</option>
                      </select>
                    </label>
                  </div>
                  ${appr.required ? `<div class="rt-gate-opts">
                    <label class="rt-field"><span>${t('승인 버튼 문구 (선택)')}</span>
                      <input type="text" data-sg="label" value="${esc(appr.label || '')}" placeholder="${t('예: 머지 승인하고 실행')}">
                    </label>
                    <label class="small rt-check"><input type="checkbox" data-sg="guardCommit"${appr.guardCommit !== false ? ' checked' : ''}> ${t('검토한 커밋과 최신 커밋이 다르면 승인 차단')}</label>
                    <label class="small rt-check"><input type="checkbox" data-sg="autoApprove"${appr.autoApprove ? ' checked' : ''}> ${t('자동 승인 (사람 확인 없이 바로 실행)')}</label>
                    <p class="small muted" style="margin:0">${t('기본은 사람 확인 후 실행해요. 이 루틴을 여러 번 써보고 신뢰가 쌓였을 때만 자동 승인을 켜 주세요.')}</p>
                    <p class="small rt-warn-text" data-auto-reset-msg style="margin:0;${st._autoApproveReset ? '' : 'display:none'}">${glyph('alert', 'inl')}${t('동작이나 권한이 바뀌어 안전을 위해 자동 승인을 해제했어요. 바뀐 내용을 확인한 뒤 필요하면 다시 켜 주세요.')}</p>
                  </div>` : ''}
                </div>
              </div>`;
            }).join('')}
          </div>
        </div>

        <div class="card rt-ed-sec">
          <div class="rt-sec-h">
            <div><h3>${t('조건부 반복 루프')}</h3><p class="small muted">${t('리뷰 ⇄ 수정, 테스트 ⇄ 수정처럼 통과 판정이 나올 때까지 지정한 단계 구간을 최대 N회 반복해요')}</p></div>
          </div>
          <label class="small rt-check"><input type="checkbox" id="rt-loop-en"${state.loop.enabled ? ' checked' : ''}> ${t('조건부 반복 루프 사용')}</label>
          ${state.loop.enabled ? `<div class="rt-loop-opts">
            <div class="rt-row-inline">
              <label class="rt-field" style="flex:1"><span>${t('반복 시작 단계')}</span>
                <select id="rt-loop-from">${state.steps.map((s, i) => `<option value="${i}"${i === state.loop.fromStep ? ' selected' : ''}>${esc(stepOptionLabel(s, i))}</option>`).join('')}</select>
              </label>
              <label class="rt-field" style="flex:1"><span>${t('반복 끝 단계')}</span>
                <select id="rt-loop-to">${state.steps.map((s, i) => i >= state.loop.fromStep ? `<option value="${i}"${i === state.loop.toStep ? ' selected' : ''}>${esc(stepOptionLabel(s, i))}</option>` : '').join('')}</select>
              </label>
            </div>
            <div class="rt-row-inline">
              <label class="rt-field" style="flex:1.3"><span>${t('통과 판정 단계')}</span>
                <select id="rt-loop-check"><option value="" disabled${state.loop.checkStep === null ? ' selected' : ''}>${t('판정 단계를 선택해 주세요')}</option>${state.steps.map((s, i) => (i >= state.loop.fromStep && i <= state.loop.toStep) ? `<option value="${i}"${i === state.loop.checkStep ? ' selected' : ''}>${esc(stepOptionLabel(s, i))}</option>` : '').join('')}</select>
              </label>
              <label class="rt-field" style="flex:0.7"><span>${t('최대 반복 횟수')}</span>
                <select id="rt-loop-max">${[2, 3, 4, 5, 6, 8, 10].map((n) => `<option value="${n}"${n === state.loop.maxRounds ? ' selected' : ''}>${t('{n}회', { n })}</option>`).join('')}</select>
              </label>
            </div>
            <label class="small rt-check"><input type="checkbox" id="rt-loop-fb"${state.loop.useAiFallback ? ' checked' : ''}> ${t('판정 마커가 없으면 AI로 한 번 더 분류 (실패 시 직접 판정 요청)')}</label>
            <div class="rt-loop-hint">
              <div class="small muted">${t('판정 단계 프롬프트 끝에 아래 마커를 출력하도록 적으면 가장 정확해요:')}</div>
              <code>VERDICT: PASS</code> · <code>VERDICT: RETRY — 요약</code> · <code>VERDICT: NEEDS_USER — 사유</code>
              ${state.loop.checkStep !== null ? `<button type="button" class="btn sm ghost" id="rt-loop-guide">${glyph('plus', 'inl')}${t('{n}단계 프롬프트에 판정 지침 추가', { n: state.loop.checkStep + 1 })}</button>` : ''}
            </div>
          </div>` : ''}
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
        state.steps.push(makeStep(state.steps.length + 1, tId));
        draw();
      };
      $$('[data-del-step]', v).forEach((b) => (b.onclick = () => changeStepOrder(() => {
        state.steps.splice(+b.dataset.delStep, 1);
      })));
      $$('[data-mv-step]', v).forEach((b) => (b.onclick = () => {
        const [i, d] = b.dataset.mvStep.split(':').map(Number);
        const j = i + d;
        if (j < 0 || j >= state.steps.length) return;
        changeStepOrder(() => {
          [state.steps[i], state.steps[j]] = [state.steps[j], state.steps[i]];
        });
      }));

      $$('[data-st-idx]', v).forEach((card) => {
        const idx = +card.dataset.stIdx;
        const st = state.steps[idx];
        $$('[data-sk]', card).forEach((f) => {
          f.oninput = () => {
            st[f.dataset.sk] = f.value;
            if (f.dataset.sk === 'prompt' && maybeResetAutoApprove(st)) {
              const cb = $('[data-sg="autoApprove"]', card);
              if (cb) cb.checked = false;
              const msg = $('[data-auto-reset-msg]', card);
              if (msg) msg.style.display = '';
            }
          };
        });
        const artSel = $('[data-sk-sel="expectArtifact"]', card);
        if (artSel) artSel.onchange = () => { st.expectArtifact = artSel.value; };
        $$('[data-sg]', card).forEach((f) => {
          const k = f.dataset.sg;
          const ev = f.type === 'checkbox' ? 'onchange' : 'oninput';
          f[ev] = () => {
            st.approval = st.approval || { required: false, autoApprove: false, guardCommit: true, label: '' };
            if (f.type === 'checkbox') {
              st.approval[k] = f.checked;
              if (k === 'autoApprove') {
                st._confirmedSig = f.checked ? stepSig(st) : null;
                if (f.checked) st._autoApproveReset = false;
              } else if (k === 'required' && !f.checked) {
                st.approval.autoApprove = false;
                st._confirmedSig = null;
              } else {
                maybeResetAutoApprove(st);
              }
              draw();
            } else {
              st.approval[k] = f.value;
            }
          };
        });
        const promptEl = $('[data-sk="prompt"]', card);
        $$('[data-ins]', card).forEach((b) => (b.onclick = () => {
          const tok = b.dataset.ins;
          const start = promptEl.selectionStart ?? promptEl.value.length;
          const end = promptEl.selectionEnd ?? promptEl.value.length;
          promptEl.value = promptEl.value.slice(0, start) + tok + promptEl.value.slice(end);
          st.prompt = promptEl.value;
          if (maybeResetAutoApprove(st)) {
            const cb = $('[data-sg="autoApprove"]', card);
            if (cb) cb.checked = false;
            const msg = $('[data-auto-reset-msg]', card);
            if (msg) msg.style.display = '';
          }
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
            maybeResetAutoApprove(st);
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
            maybeResetAutoApprove(st);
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
        }));
      });

      // Bind loop settings
      $('#rt-loop-en', v).onchange = (e) => {
        state.loop.enabled = e.target.checked;
        if (state.loop.enabled && state.steps.length >= 2 && state.loop.toStep === 0) {
          state.loop.toStep = Math.min(1, state.steps.length - 1);
        }
        draw();
      };
      $('#rt-loop-from', v)?.addEventListener('change', (e) => { state.loop.fromStep = Number(e.target.value); clampLoop(); draw(); });
      $('#rt-loop-to', v)?.addEventListener('change', (e) => { state.loop.toStep = Number(e.target.value); clampLoop(); draw(); });
      $('#rt-loop-check', v)?.addEventListener('change', (e) => { state.loop.checkStep = Number(e.target.value); clampLoop(); draw(); });
      $('#rt-loop-max', v)?.addEventListener('change', (e) => { state.loop.maxRounds = Number(e.target.value); });
      $('#rt-loop-fb', v)?.addEventListener('change', (e) => { state.loop.useAiFallback = e.target.checked; });
      $('#rt-loop-guide', v)?.addEventListener('click', () => {
        const target = state.steps[state.loop.checkStep];
        if (!target) return;
        const snippet = [
          t('반드시 마지막 줄에 아래 판정 중 하나를 단독으로 적어 주세요:'),
          '- VERDICT: PASS',
          `- VERDICT: RETRY — <${t('수정이 필요한 항목 요약')}>`,
          `- VERDICT: NEEDS_USER — <${t('사용자 판단이 필요한 사유')}>`,
        ].join('\n');
        if (!target.prompt.includes('VERDICT:')) {
          target.prompt = target.prompt.trim() ? `${target.prompt.trimEnd()}\n\n${snippet}` : snippet;
          maybeResetAutoApprove(target);
          toast(t('{n}단계 프롬프트에 판정 지침을 추가했어요', { n: state.loop.checkStep + 1 }));
          draw();
        } else {
          toast(t('이미 VERDICT 판정 지침이 들어가 있어요'));
        }
      });

      $('#rt-save', v).onclick = async () => {
        const saveBtn = $('#rt-save', v);
        if (state.loop.enabled && state.loop.checkStep === null) {
          toast(t('판정 단계를 선택해 주세요'), true);
          $('#rt-loop-check', v)?.focus();
          return;
        }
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
          steps: state.steps.map((st) => ({
            id: st.id,
            name: st.name,
            tool: st.tool,
            model: st.model,
            effort: st.effort,
            perm: st.perm,
            sessionMode: st.sessionMode,
            expectArtifact: st.expectArtifact || '',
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
        };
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
        const canAdvance = run.status === 'running' || (run.status === 'paused' && ['conflict_busy', 'needs_answer'].includes(run.pauseReason));
        if (canAdvance && !dead) timer = setTimeout(() => paint(), 2500);
      };

      // Skip the repaint when nothing changed, so text selection and scroll inside open folds survive polling.
      const sig = JSON.stringify([run.status, run.pauseReason, run.pauseDetail, run.currentStep, run.currentRound, run.maxRounds, run.approvedSha, run.pauseRequested, run.error,
        (run.steps || []).map((s) => [s.id, s.round, s.status, s.outputLength, s.promptLength, s.error, s.sessionKey, s.artifacts.length, s.verdict, s.verdictSource, s.approval?.sha, s.ended])]);
      if (!force && sig === lastSig) { schedule(); return; }
      lastSig = sig;

      const snapSteps = run.snapshot?.steps || [];
      const loop = run.snapshot?.loop?.enabled ? run.snapshot.loop : null;
      $$('details[data-fold]', v).forEach((el) => {
        if (el.open) openFolds.add(el.dataset.fold);
        else openFolds.delete(el.dataset.fold);
      });
      const latestOverall = (run.steps || []).at(-1) || null;
      if (!initializedDefaults && latestOverall && (
        run.status === 'completed'
        || ['verdict_unclear', 'loop_needs_user', 'loop_exhausted', 'missing_artifact'].includes(run.pauseReason)
      )) {
        openFolds.add(`s-${latestOverall.id}-out`);
        initializedDefaults = true;
      }

      const curRound = run.currentRound || 1;
      const attemptsByKey = new Map(); // `${round}:${stepIndex}` -> attempts[]
      for (const st of run.steps || []) {
        const k = `${st.round || 1}:${st.stepIndex}`;
        if (!attemptsByKey.has(k)) attemptsByKey.set(k, []);
        attemptsByKey.get(k).push(st);
      }
      const curAttempts = attemptsByKey.get(`${curRound}:${run.currentStep}`) || [];
      const stepStarted = curAttempts.length > 0;

      // What was still open when the user left the loop without a PASS (shown on every approval screen after it)
      const unresolvedBox = (d) => (d.loopBypassed && d.unresolved ? `<div class="rt-summary-box">
          <div class="small muted">${esc(t('{round}라운드 마지막 판정 · {verdict}', { round: d.unresolved.round, verdict: d.unresolved.verdict === 'NEEDS_USER' ? t('판단 필요') : t('수정 요청') }))}${d.unresolved.sessionKey ? ` · <a href="${sessHref(d.unresolved.sessionKey)}">${t('세션 열기')}</a>` : ''}</div>
          ${d.unresolved.summary ? `<pre class="rt-code-mini">${esc(d.unresolved.summary)}</pre>` : ''}
        </div>` : '');

      // Context-sensitive recovery / approval / loop action banner
      let bannerHtml = '';
      const det = run.pauseDetail || {};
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

      // Render one step card for a given (stepIndex, attempts[])
      const renderStepCard = (def, i, attempts, { overrideStatus = null } = {}) => {
        const latest = attempts.at(-1) || null;
        const stStatus = latest ? latest.status : (overrideStatus || (run.status === 'canceled' ? 'canceled' : 'pending'));
        const info = toolOf(def.tool);
        const dur = latest?.started && latest?.ended ? fmtDur(latest.ended - latest.started) : '';
        const arts = latest?.artifacts || [];
        const apprTag = latest?.approval
          ? `<span class="rt-gate-tag${latest.approval.mode === 'auto' ? ' auto' : ''}">${glyph('lock', 'inl')}${esc(latest.approval.mode === 'auto' ? t('자동 승인') : t('승인됨'))}${latest.approval.short ? ` · ${esc(latest.approval.short)}` : ''}</span>`
          : (def.approval?.required ? `<span class="rt-gate-tag${def.approval.autoApprove ? ' auto' : ''}">${glyph('lock', 'inl')}${esc(def.approval.autoApprove ? t('자동 승인') : t('승인 게이트'))}</span>` : '');
        const fold = (kind, label) => {
          const id = `s-${latest.id}-${kind === 'prompt' ? 'prompt' : 'out'}`;
          return `<details class="rt-fold" data-fold="${id}" data-kind="${kind}" data-step-id="${esc(latest.id)}" data-key="${latest.promptLength}:${latest.outputLength}:${esc(latest.status)}"${openFolds.has(id) ? ' open' : ''}>
            <summary>${label}</summary><div data-body></div></details>`;
        };

        return `<div class="card rt-step-card ${stStatus}">
          <div class="rt-step-head">
            <span class="rt-step-num">${i + 1}</span>
            <div class="rt-step-meta">
              <div class="rt-step-title">
                <b>${esc(def.name)}</b>
                ${statusPill(stStatus)}
                ${latest?.verdict ? verdictPill(latest.verdict, latest.verdictSource) : ''}
                ${apprTag}
              </div>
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
      };

      // Build timeline HTML: round-grouped when loop is enabled, flat otherwise
      let timelineHtml = '';
      if (loop) {
        const preSteps = snapSteps.slice(0, loop.fromStep);
        const postSteps = snapSteps.slice(loop.toStep + 1);
        const maxSeenRound = Math.max(curRound, ...(run.steps || []).map((s) => s.round || 1));
        const parts = [];

        if (preSteps.length) {
          parts.push(`<div class="rt-timeline">${preSteps.map((def, i) => renderStepCard(def, i, attemptsByKey.get(`1:${i}`) || [])).join('')}</div>`);
        }

        for (let r = 1; r <= maxSeenRound; r++) {
          const checkAttempts = attemptsByKey.get(`${r}:${loop.checkStep}`) || [];
          const checkVerdict = checkAttempts.at(-1)?.verdict || null;
          const checkSource = checkAttempts.at(-1)?.verdictSource || null;
          const isExhaustedRound = run.status === 'paused' && run.pauseReason === 'loop_exhausted' && r === curRound;
          const roundCards = [];
          for (let i = loop.fromStep; i <= loop.toStep; i++) {
            const def = snapSteps[i];
            const atts = attemptsByKey.get(`${r}:${i}`) || [];
            let overrideStatus = null;
            if (!atts.length && i > loop.checkStep) {
              if (checkVerdict === 'PASS') overrideStatus = 'skipped';
              else if (isExhaustedRound) overrideStatus = 'unexecuted';
            } else if (!atts.length && i < loop.checkStep && checkAttempts.length) {
              overrideStatus = 'skipped'; // "Review new commit" re-enters a round at its check step
            }
            roundCards.push(renderStepCard(def, i, atts, { overrideStatus }));
          }
          parts.push(`<div class="rt-round-group">
            <div class="rt-round-h">
              <b>${glyph('refresh', 'inl')}${t('라운드 {r}', { r })} <span class="muted">/ ${run.maxRounds}</span></b>
              ${checkVerdict ? verdictPill(checkVerdict, checkSource) : (r === curRound && run.status === 'running' ? statusPill('running') : '')}
            </div>
            <div class="rt-timeline">${roundCards.join('')}</div>
          </div>`);
        }

        if (postSteps.length) {
          const postCards = postSteps.map((def, offset) => {
            const i = loop.toStep + 1 + offset;
            // Post-loop step runs under whichever round exited the loop; gather all attempts across rounds
            const allAtts = (run.steps || []).filter((s) => s.stepIndex === i);
            return renderStepCard(def, i, allAtts);
          }).join('');
          parts.push(`<div class="rt-round-group post">
            <div class="rt-round-h"><b>${glyph('lock', 'inl')}${t('루프 이후 단계')}</b></div>
            <div class="rt-timeline">${postCards}</div>
          </div>`);
        }

        timelineHtml = parts.join('');
      } else {
        timelineHtml = `<div class="rt-timeline">${snapSteps.map((def, i) => {
          const allAtts = (run.steps || []).filter((s) => s.stepIndex === i);
          return renderStepCard(def, i, allAtts);
        }).join('')}</div>`;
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
          ${inputsEntries.length ? `<details class="rt-fold" data-fold="run-inputs"${openFolds.has('run-inputs') ? ' open' : ''}><summary>${t('실행 입력값')} (${inputsEntries.length})</summary><div class="rt-kv">${inputsEntries.map(([k, val]) => `<div><code>${esc(k)}</code><pre>${esc(val)}</pre></div>`).join('')}</div></details>` : ''}
        </div>
        ${bannerHtml}
        <div class="section">
          <div class="section-h"><h2>${t('단계 타임라인')}</h2><span class="count">${snapSteps.length}</span></div>
          ${timelineHtml}
        </div>`;

      $$('details[data-step-id]', v).forEach((el) => {
        el.addEventListener('toggle', () => { if (el.open) fillFold(el); });
        if (el.open) fillFold(el);
      });

      // Bind actions: one request at a time, buttons disabled until it returns (a double tap must not launch twice)
      const actBtns = () => $$('[data-act]', v).filter((b) => b.dataset.act !== 'rerun');
      if (busy) actBtns().forEach((b) => { b.disabled = true; });
      const callAct = async (endpoint, body = {}, onDone = null) => {
        if (busy) return;
        busy = true;
        actBtns().forEach((b) => { b.disabled = true; });
        try {
          const res = await api(endpoint, { method: 'POST', body });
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
      // Approvals carry the step and round this screen showed, so a screen left open can't approve a later gate.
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
