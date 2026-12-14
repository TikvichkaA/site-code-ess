/**
 * Kiosk / Mode Salle — Autopilot engine
 * Handles: slides, breaks, quizzes (auto-reveal), videos, end-of-day screens.
 * Launch: par jour complet ou par module individuel.
 * Pause: ESC ou triple-clic sur le coin droit de la barre.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /*  State                                                               */
  /* ------------------------------------------------------------------ */
  let script      = null;
  let currentSeq  = [];   /* active sequence (day or module subset) */
  let currentLabel = '';  /* label shown in day badge */
  let currentIdx  = 0;
  let remaining   = 0;
  let tickInterval = null;
  let clockInterval = null;
  let paused      = false;
  let quizData    = null;
  let quizRevealTimeout = null;

  const slides = document.querySelectorAll('.slide');

  /* ------------------------------------------------------------------ */
  /*  TTS — Narration vocale (Web Speech API)                            */
  /* ------------------------------------------------------------------ */
  const tts = (() => {
    const synth = window.speechSynthesis;
    if (!synth) return { speak(){}, stop(){}, pause(){}, resume(){}, setBtn(){}, extractText(){ return ''; } };

    let enabled = localStorage.getItem('kiosk-tts') !== 'off';
    let fr = null, btn = null;

    function loadVoice() {
      const v = synth.getVoices();
      fr = v.find(x => x.lang === 'fr-FR' && x.localService)
        || v.find(x => x.lang.startsWith('fr') && x.localService)
        || v.find(x => x.lang.startsWith('fr'))
        || null;
    }
    loadVoice();
    if ('onvoiceschanged' in synth) synth.onvoiceschanged = loadVoice;

    function speak(text, rate) {
      if (!enabled || !text) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/\s+/g, ' ').trim());
      u.lang  = 'fr-FR';
      u.rate  = rate || 0.88;
      u.pitch = 1;
      if (fr) u.voice = fr;
      synth.speak(u);
    }

    /* Chain: speak array of strings sequentially */
    function chain(texts, rate) {
      if (!enabled || !texts.length) return;
      synth.cancel();
      texts.forEach(text => {
        if (!text) return;
        const u = new SpeechSynthesisUtterance(String(text).replace(/\s+/g, ' ').trim());
        u.lang  = 'fr-FR';
        u.rate  = rate || 0.88;
        u.pitch = 1;
        if (fr) u.voice = fr;
        synth.speak(u);
      });
    }

    function extractText(el) {
      if (!el) return '';
      const c = el.cloneNode(true);
      c.querySelectorAll('.pres-controls,.slide-counter,.pres-progress,.pres-progress-fill,img,svg,canvas,.img-placeholder,[aria-hidden="true"]').forEach(n => n.remove());
      return (c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim();
    }

    function stop()   { synth.cancel(); }
    function pause()  { if (synth.speaking) synth.pause(); }
    function resume() { if (synth.paused)   synth.resume(); }

    function toggle() {
      enabled = !enabled;
      localStorage.setItem('kiosk-tts', enabled ? 'on' : 'off');
      if (!enabled) stop();
      refreshBtn();
    }

    function refreshBtn() {
      if (!btn) return;
      btn.textContent = enabled ? '🔊' : '🔇';
      btn.title = enabled ? 'Désactiver la narration vocale' : 'Activer la narration vocale';
    }

    function setBtn(el) { btn = el; refreshBtn(); btn.addEventListener('click', toggle); }

    return { speak, chain, stop, pause, resume, setBtn, extractText };
  })();

  /* ------------------------------------------------------------------ */
  /*  DOM refs                                                            */
  /* ------------------------------------------------------------------ */
  let bar, timerFill, timerText, unitBadge, itemLabel,
      clock, dayBadge, progressText, pauseBtn, skipBtn, prevBtn, pauseOverlay;

  /* ------------------------------------------------------------------ */
  /*  Init                                                                */
  /* ------------------------------------------------------------------ */
  async function init() {
    try {
      script   = window.KIOSK_SCRIPT  || await fetch('../data/kiosk-script.json').then(r => r.json());
      quizData = window.KIOSK_QUIZZES || await fetch('../data/quizzes.json').then(r => r.json()).catch(() => null);
    } catch (e) {
      console.warn('Kiosk: impossible de charger les données', e);
      return;
    }
    injectUI();
    bindControls();
  }

  /* ------------------------------------------------------------------ */
  /*  UI injection                                                        */
  /* ------------------------------------------------------------------ */
  function injectUI() {
    bar = document.createElement('div');
    bar.id = 'kiosk-bar';
    bar.innerHTML = `
      <div class="kiosk-bar-left">
        <span class="kiosk-unit-badge" id="kiosk-unit-badge"></span>
        <span class="kiosk-item-label" id="kiosk-item-label"></span>
      </div>
      <div class="kiosk-bar-center">
        <div class="kiosk-timer-bar"><div class="kiosk-timer-fill" id="kiosk-timer-fill"></div></div>
        <div class="kiosk-timer-text" id="kiosk-timer-text"></div>
      </div>
      <div class="kiosk-bar-right">
        <span class="kiosk-day-badge" id="kiosk-day-badge"></span>
        <span class="kiosk-clock" id="kiosk-clock"></span>
        <span class="kiosk-progress-text" id="kiosk-progress-text"></span>
        <button class="kiosk-prev-btn" id="kiosk-prev-btn" title="Revenir en arrière">⏮</button>
        <button class="kiosk-skip-btn" id="kiosk-skip-btn" title="Passer au suivant">⏭</button>
        <button class="kiosk-tts-btn"  id="kiosk-tts-btn"  title="Narration vocale">🔊</button>
        <button class="kiosk-pause-btn" id="kiosk-pause-btn" title="Pause (Échap)">⏸</button>
      </div>
    `;
    document.body.appendChild(bar);

    timerFill    = document.getElementById('kiosk-timer-fill');
    timerText    = document.getElementById('kiosk-timer-text');
    unitBadge    = document.getElementById('kiosk-unit-badge');
    itemLabel    = document.getElementById('kiosk-item-label');
    clock        = document.getElementById('kiosk-clock');
    dayBadge     = document.getElementById('kiosk-day-badge');
    progressText = document.getElementById('kiosk-progress-text');
    pauseBtn     = document.getElementById('kiosk-pause-btn');
    skipBtn      = document.getElementById('kiosk-skip-btn');
    prevBtn      = document.getElementById('kiosk-prev-btn');
    tts.setBtn(document.getElementById('kiosk-tts-btn'));

    pauseOverlay = document.createElement('div');
    pauseOverlay.className = 'kiosk-overlay kiosk-pause-overlay';
    pauseOverlay.innerHTML = `
      <div class="kiosk-pause-icon">⏸</div>
      <div class="kiosk-pause-label">Pause</div>
      <div class="kiosk-pause-hint">Appuyez sur Échap ou cliquez pour reprendre</div>
      <button class="kiosk-pause-resume-btn" id="kiosk-resume-btn">▶ Reprendre</button>
    `;
    document.body.appendChild(pauseOverlay);
    document.getElementById('kiosk-resume-btn').addEventListener('click', togglePause);

    clockInterval = setInterval(updateClock, 1000);
    updateClock();
  }

  function updateClock() {
    if (clock) clock.textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  /* ------------------------------------------------------------------ */
  /*  Controls                                                            */
  /* ------------------------------------------------------------------ */
  function bindControls() {
    pauseBtn.addEventListener('click', togglePause);
    skipBtn.addEventListener('click', () => {
      const overlay = document.querySelector('.kiosk-overlay:not(.kiosk-pause-overlay)');
      if (overlay) skipCurrentOverlay(overlay);
      else { clearInterval(tickInterval); advanceItem(); }
    });

    prevBtn.addEventListener('click', () => {
      if (currentIdx <= 0) return;
      clearInterval(tickInterval);
      clearTimeout(quizRevealTimeout);
      clearOverlays();
      currentIdx--;
      playCurrentItem();
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const overlay = document.querySelector('.kiosk-overlay:not(.kiosk-pause-overlay)');
        if (overlay) skipCurrentOverlay(overlay);
        else togglePause();
      }
    });

    let cornerClicks = 0, cornerTimer;
    bar.addEventListener('click', e => {
      if (e.clientX > bar.getBoundingClientRect().right - 60) {
        cornerClicks++;
        clearTimeout(cornerTimer);
        cornerTimer = setTimeout(() => { cornerClicks = 0; }, 600);
        if (cornerClicks >= 3) { cornerClicks = 0; togglePause(); }
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /*  Startup modal — deux onglets : Par jour / Par module               */
  /* ------------------------------------------------------------------ */
  function showStartModal() {
    document.getElementById('kiosk-start-modal')?.remove();
    const modal = document.createElement('div');
    modal.className = 'kiosk-start-modal';
    modal.id = 'kiosk-start-modal';

    const dayBtns = script.days.map((d, i) => `
      <button class="kiosk-day-btn" data-type="day" data-idx="${i}">
        <div class="kiosk-day-btn-num">${i + 1}</div>
        <div class="kiosk-day-btn-info">
          <div class="kiosk-day-btn-label">${d.label}</div>
          <div class="kiosk-day-btn-sub">${d.subtitle}</div>
        </div>
      </button>`).join('');

    const modules = script.modules || [];
    const modBtns = modules.map(m => `
      <button class="kiosk-day-btn" data-type="module" data-unit="${m.unit}">
        <div class="kiosk-day-btn-num">U${m.unit}</div>
        <div class="kiosk-day-btn-info">
          <div class="kiosk-day-btn-label">${m.label}</div>
          <div class="kiosk-day-btn-sub">${m.subtitle} · ${m.duration}</div>
        </div>
      </button>`).join('');

    modal.innerHTML = `
      <div class="kiosk-start-panel">
        <div class="kiosk-start-title">▶ Mode Salle</div>
        <div class="kiosk-start-sub">Le diaporama défilera automatiquement selon le minutage officiel.</div>
        <div class="kiosk-tabs">
          <button class="kiosk-tab active" data-tab="days">Par jour</button>
          <button class="kiosk-tab" data-tab="modules">Par module</button>
        </div>
        <div class="kiosk-tab-panel" id="kiosk-panel-days">
          <div class="kiosk-start-label">Sélectionner le jour</div>
          <div class="kiosk-day-buttons">${dayBtns}</div>
        </div>
        <div class="kiosk-tab-panel" id="kiosk-panel-modules" style="display:none">
          <div class="kiosk-start-label">Sélectionner le module</div>
          <div class="kiosk-day-buttons kiosk-module-buttons">${modBtns}</div>
        </div>
        <div class="kiosk-start-actions">
          <button class="kiosk-start-cancel" id="kiosk-cancel">Annuler</button>
          <button class="kiosk-start-go" id="kiosk-go" disabled>▶ Lancer</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    /* Tab switching */
    modal.querySelectorAll('.kiosk-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        modal.querySelectorAll('.kiosk-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const which = tab.dataset.tab;
        document.getElementById('kiosk-panel-days').style.display    = which === 'days'    ? '' : 'none';
        document.getElementById('kiosk-panel-modules').style.display = which === 'modules' ? '' : 'none';
        /* Reset selection when switching tabs */
        modal.querySelectorAll('.kiosk-day-btn').forEach(b => b.classList.remove('selected'));
        document.getElementById('kiosk-go').disabled = true;
        selectedType = null; selectedVal = -1;
      });
    });

    /* Selection */
    let selectedType = null, selectedVal = -1;
    modal.querySelectorAll('.kiosk-day-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        modal.querySelectorAll('.kiosk-day-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        selectedType = btn.dataset.type;
        selectedVal  = selectedType === 'day' ? parseInt(btn.dataset.idx) : parseInt(btn.dataset.unit);
        document.getElementById('kiosk-go').disabled = false;
      });
    });

    document.getElementById('kiosk-cancel').addEventListener('click', () => modal.remove());
    document.getElementById('kiosk-go').addEventListener('click', () => {
      if (!selectedType) return;
      modal.remove();
      if (selectedType === 'day') startDay(selectedVal);
      else startModule(selectedVal);
    });
  }

  /* ------------------------------------------------------------------ */
  /*  Sequence launchers                                                  */
  /* ------------------------------------------------------------------ */
  function startDay(dayIndex) {
    const day = script.days[dayIndex];
    startSequence(day.sequence, day.label);
  }

  function startModule(unitN) {
    const mod = (script.modules || []).find(m => m.unit === unitN) || { label: 'Unité ' + unitN };
    const items = getModuleSequence(unitN);
    if (!items.length) { alert('Aucun contenu trouvé pour ce module.'); return; }
    startSequence(items, 'U' + unitN + ' — ' + mod.label);
  }

  function getModuleSequence(unitN) {
    const items = [];
    const page = (script.unit_pages || []).find(p => p.unit === unitN);
    if (page) {
      items.push(page);
    } else {
      for (const day of script.days) {
        for (const item of day.sequence) {
          if (item.unit === unitN) items.push(item);
        }
      }
    }
    const quizzes = [];
    for (const day of script.days) {
      for (const item of day.sequence) {
        if (item.type === 'quiz' && Array.isArray(item.units) && item.units.includes(unitN)) {
          quizzes.push(item);
        }
      }
    }
    if (quizzes.length) {
      items.push({ id: 'break-mod-' + unitN, type: 'break', duration: 900, label: 'Pause', icon: '☕' });
      items.push(...quizzes);
    }
    return items;
  }

  function startSequence(items, label) {
    currentSeq   = items;
    currentLabel = label;
    currentIdx   = 0;
    document.body.classList.add('kiosk-active');
    document.documentElement.requestFullscreen?.().catch(() => {});
    playCurrentItem();
  }

  /* ------------------------------------------------------------------ */
  /*  Playback                                                            */
  /* ------------------------------------------------------------------ */
  function playCurrentItem() {
    clearOverlays();
    clearInterval(tickInterval);
    clearTimeout(quizRevealTimeout);

    const item = currentSeq[currentIdx];
    if (!item) { showEndScreen(); return; }

    updateBar(item);

    switch (item.type) {
      case 'slide':       playSlide(item);       break;
      case 'break':       playBreak(item);        break;
      case 'quiz':        playQuiz(item);         break;
      case 'video':       playVideo(item);        break;
      case 'module_page': playModulePage(item);   break;
      case 'end_of_day':  showEndScreen(item);    break;
      default:            advanceItem();
    }
  }

  function advanceItem() {
    tts.stop();
    currentIdx++;
    playCurrentItem();
  }

  /* ---- Slides ---- */
  function playSlide(item) {
    slides.forEach((s, i) => s.classList.toggle('active', i === item.slide_index));
    history.replaceState(null, '', '#' + (item.slide_index + 1));
    tts.speak(tts.extractText(slides[item.slide_index]));
    startCountdown(item.duration);
  }

  /* ---- Breaks ---- */
  function playBreak(item) {
    const mins = Math.round(item.duration / 60);
    tts.speak(item.duration >= 3000
      ? 'Pause déjeuner. Reprise dans ' + mins + ' minutes.'
      : 'Pause de ' + mins + ' minutes. Reprise automatique.');
    const overlay = document.createElement('div');
    overlay.className = 'kiosk-overlay kiosk-break-overlay';
    overlay.id = 'kiosk-break-overlay';
    overlay.innerHTML = `
      <div class="kiosk-break-icon">${item.icon || '☕'}</div>
      <div class="kiosk-break-label">${item.label}</div>
      <div class="kiosk-break-countdown" id="kiosk-break-cd">${formatTime(item.duration)}</div>
      <div class="kiosk-break-resume">Reprise automatique</div>
      <button class="kiosk-break-skip">Passer ›</button>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('.kiosk-break-skip').addEventListener('click', () => {
      clearInterval(tickInterval); overlay.remove(); advanceItem();
    });
    startCountdown(item.duration, true, () => { overlay.remove(); advanceItem(); }, 'kiosk-break-cd');
  }

  /* ---- Quizzes ---- */
  function playQuiz(item) {
    const moduleIds = Array.isArray(item.module_ids) ? item.module_ids : (item.module_id ? [item.module_id] : []);
    const pool      = moduleIds.flatMap(id => quizData?.[id] ?? []);
    const questions = pool.sort(() => Math.random() - 0.5).slice(0, 5);
    const delay     = item.reveal_delay ?? script.config?.quiz_reveal_delay ?? 30;

    tts.speak(item.label + '. Prenez le temps de réfléchir aux ' + questions.length + ' questions à l\'écran avant la révélation des réponses.');
    const overlay = document.createElement('div');
    overlay.className = 'kiosk-overlay kiosk-quiz-overlay';
    overlay.id = 'kiosk-quiz-overlay';

    const qHtml = questions.length
      ? questions.map((q, i) => buildQuizQuestion(q, i)).join('')
      : `<div style="color:#718096;font-size:1rem;margin-top:2rem">Aucune question disponible pour ce module.</div>`;

    overlay.innerHTML = `
      <div class="kiosk-quiz-header">
        <div class="kiosk-quiz-title">📝 ${item.label}</div>
        <div class="kiosk-quiz-reveal-bar">
          <span>Révélation dans</span>
          <span class="kiosk-reveal-countdown" id="kiosk-reveal-cd">${delay}</span>
          <span>s</span>
        </div>
      </div>
      <div class="kiosk-quiz-questions">${qHtml}</div>
      <button class="kiosk-quiz-next-btn" id="kiosk-quiz-next" style="display:none">Continuer ›</button>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#kiosk-quiz-next').addEventListener('click', () => {
      clearTimeout(quizRevealTimeout); overlay.remove(); advanceItem();
    });

    let cd = delay;
    const cdEl = overlay.querySelector('#kiosk-reveal-cd');
    const revealTick = setInterval(() => {
      if (paused) return;
      cd--;
      if (cdEl) cdEl.textContent = cd;
      if (cd <= 0) {
        clearInterval(revealTick);
        revealQuizAnswers(overlay, questions);
        overlay.querySelector('#kiosk-quiz-next').style.display = 'inline-block';
        quizRevealTimeout = setTimeout(() => { overlay.remove(); advanceItem(); }, 60000);
      }
    }, 1000);
  }

  function buildQuizQuestion(q, i) {
    const opts = q.options.map((opt, j) => `<div class="kiosk-quiz-opt" data-index="${j}">${opt}</div>`).join('');
    return `
      <div class="kiosk-quiz-q" data-q="${i}" data-correct="${q.correct ?? 0}">
        <div class="kiosk-quiz-q-text">${i + 1}. ${q.question}</div>
        <div class="kiosk-quiz-options">${opts}</div>
        ${(q.explanation || q.feedback) ? `<div class="kiosk-quiz-explanation" id="kiosk-exp-${i}">${q.explanation || q.feedback}</div>` : ''}
      </div>`;
  }

  function revealQuizAnswers(overlay, questions) {
    const lines = ['Révélation des réponses.'];
    overlay.querySelectorAll('.kiosk-quiz-q').forEach((qEl, i) => {
      const correct = parseInt(qEl.dataset.correct ?? 0);
      qEl.querySelectorAll('.kiosk-quiz-opt').forEach((opt, j) => {
        if (j === correct) opt.classList.add('correct');
      });
      document.getElementById('kiosk-exp-' + i)?.classList.add('visible');
      const q = questions[i];
      if (q) lines.push('Question ' + (i + 1) + ' : ' + (q.options?.[q.correct ?? 0] || '') + '. ' + (q.explanation || q.feedback || ''));
    });
    tts.chain(lines);
  }

  /* ---- Videos ---- */
  function playVideo(item) {
    tts.speak('Vidéo : ' + (item.title || item.label) + '. Durée approximative : ' + Math.round(item.duration / 60) + ' minutes.');
    const overlay = document.createElement('div');
    overlay.className = 'kiosk-overlay kiosk-video-overlay';
    overlay.id = 'kiosk-video-overlay';
    const embedUrl = toEmbedUrl(item.url) + '?autoplay=1&rel=0&modestbranding=1&enablejsapi=1';
    overlay.innerHTML = `
      <div class="kiosk-video-header">${item.title || item.label}</div>
      <div style="position:relative;flex:1;width:100%;display:flex;align-items:center;justify-content:center">
        <iframe class="kiosk-video-frame" src="${embedUrl}" allow="autoplay; fullscreen" allowfullscreen></iframe>
        <div id="kiosk-video-fallback" style="display:none;position:absolute;inset:0;flex-direction:column;align-items:center;justify-content:center;gap:1.5rem;background:rgba(10,10,20,0.95)">
          <div style="font-size:3.5rem;opacity:0.4">▶</div>
          <div style="font-size:1.2rem;color:#e2e8f0;font-weight:600;text-align:center;max-width:620px">${item.title || item.label}</div>
          <div style="color:#718096;font-size:0.9rem">Vidéo non disponible en mode local (file://)</div>
          <a href="${item.url}" target="_blank" rel="noopener" style="background:#e53e3e;color:#fff;padding:0.75rem 1.75rem;border-radius:8px;text-decoration:none;font-weight:600;font-size:1rem;margin-top:0.5rem">▶ Regarder sur YouTube</a>
        </div>
      </div>
      <button class="kiosk-video-skip">Passer la vidéo ›</button>
    `;
    document.body.appendChild(overlay);

    let ytReady = false;
    function onYtMsg(e) {
      if (!String(e.origin).includes('youtube')) return;
      try { const d = JSON.parse(e.data); if (d.event === 'ready' || d.event === 'infoDelivery') ytReady = true; } catch {}
    }
    window.addEventListener('message', onYtMsg);
    const fallbackTimer = setTimeout(() => {
      if (!ytReady) {
        const fb = document.getElementById('kiosk-video-fallback');
        if (fb) fb.style.display = 'flex';
      }
    }, 4000);

    function cleanup() { clearTimeout(fallbackTimer); window.removeEventListener('message', onYtMsg); }

    overlay.querySelector('.kiosk-video-skip').addEventListener('click', () => {
      clearInterval(tickInterval); cleanup(); overlay.remove(); advanceItem();
    });
    startCountdown(item.duration, false, () => { cleanup(); overlay.remove(); advanceItem(); });
  }

  /* ---- Module pages ---- */
  function playModulePage(item) {
    /* Reset timer bar immediately — iframe load is async */
    if (timerFill) { timerFill.style.transition = 'none'; timerFill.style.width = '100%'; requestAnimationFrame(() => requestAnimationFrame(() => { timerFill.style.transition = ''; })); }
    if (timerText) timerText.textContent = 'Chargement…';
    const overlay = document.createElement('div');
    overlay.className = 'kiosk-overlay kiosk-module-overlay';
    overlay.id = 'kiosk-module-overlay';
    overlay.innerHTML = `
      <iframe class="kiosk-module-frame" id="kiosk-module-frame" src="${item.url}"></iframe>
      <div class="kiosk-module-nav" id="kiosk-module-nav">
        <button class="kiosk-module-btn" id="kiosk-mod-prev" disabled>‹ Préc.</button>
        <span class="kiosk-module-sec-info" id="kiosk-mod-info">Chargement…</span>
        <button class="kiosk-module-btn" id="kiosk-mod-next">Suiv. ›</button>
      </div>
    `;
    document.body.appendChild(overlay);

    const iframe = document.getElementById('kiosk-module-frame');
    let sections = [];
    let secIdx   = 0;
    const dur    = item.section_duration || 300;

    function goSection(idx) {
      clearInterval(tickInterval);
      secIdx = Math.max(0, Math.min(idx, sections.length - 1));
      sections[secIdx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const info = document.getElementById('kiosk-mod-info');
      const prev = document.getElementById('kiosk-mod-prev');
      const next = document.getElementById('kiosk-mod-next');
      if (info) info.textContent = 'Section ' + (secIdx + 1) + ' / ' + sections.length + ' — ' + (item.label || '');
      tts.speak('Section ' + (secIdx + 1) + ' sur ' + sections.length + ' : ' + (sections[secIdx]?.textContent || '').trim());
      if (prev) prev.disabled = secIdx === 0;
      if (next) next.textContent = secIdx === sections.length - 1 ? '✓ Terminer' : 'Suiv. ›';
      startCountdown(dur, false, function () {
        if (secIdx < sections.length - 1) goSection(secIdx + 1);
        else { document.getElementById('kiosk-module-overlay')?.remove(); advanceItem(); }
      });
    }

    document.getElementById('kiosk-mod-prev').addEventListener('click', () => {
      if (secIdx > 0) goSection(secIdx - 1);
    });
    document.getElementById('kiosk-mod-next').addEventListener('click', () => {
      clearInterval(tickInterval);
      if (secIdx < sections.length - 1) goSection(secIdx + 1);
      else { overlay.remove(); advanceItem(); }
    });

    iframe.addEventListener('load', () => {
      try {
        const doc = iframe.contentDocument;
        if (!doc) throw new Error('no contentDocument');
        const style = doc.createElement('style');
        style.textContent = [
          '.site-header,.sidebar-toggle,.sidebar,#quiz,.module-nav,.site-footer,#trackingModalOverlay{display:none!important}',
          'html,body{overflow-y:auto!important;overflow-x:hidden!important;height:auto!important}',
          '.formation-layout{display:block!important}',
          '.formation-content{max-width:960px!important;margin:0 auto!important;padding:2rem 2rem 120px!important}'
        ].join('\n');
        doc.head.appendChild(style);
        sections = Array.from(doc.querySelectorAll('.formation-content h2, .formation-content h3'));
        if (sections.length) goSection(0);
        else { overlay.remove(); advanceItem(); }
      } catch (e) {
        console.warn('Kiosk: module page iframe error', e);
        overlay.remove();
        advanceItem();
      }
    });
  }

  function toEmbedUrl(url) {
    if (!url) return '';
    return url.replace('watch?v=', 'embed/').replace('youtu.be/', 'www.youtube.com/embed/').replace(/^(https?:\/\/)vimeo\.com\//, '$1player.vimeo.com/video/');
  }

  /* ---- End screen ---- */
  function showEndScreen(item) {
    clearInterval(tickInterval);
    const label   = item?.label   || 'Module terminé';
    const nextDay = item?.next_day || '';
    tts.speak(label + (nextDay ? '. ' + nextDay : ''));
    const overlay = document.createElement('div');
    overlay.className = 'kiosk-overlay kiosk-endday-overlay';
    overlay.innerHTML = `
      <div class="kiosk-endday-icon">🎓</div>
      <div class="kiosk-endday-label">${label}</div>
      ${nextDay ? `<div class="kiosk-endday-next">${nextDay}</div>` : ''}
    `;
    document.body.appendChild(overlay);
    if (timerText) timerText.textContent = '';
    if (timerFill) timerFill.style.width = '100%';
    updateBar({ label, unit: null });
  }

  /* ------------------------------------------------------------------ */
  /*  Countdown                                                           */
  /* ------------------------------------------------------------------ */
  function startCountdown(seconds, _breakMode, onDone, cdElId) {
    remaining = seconds;
    const total = seconds;
    clearInterval(tickInterval);
    /* Reset bar instantly — bypass the CSS transition */
    if (timerFill) {
      timerFill.style.transition = 'none';
      timerFill.style.width = '100%';
      timerFill.classList.remove('kiosk-timer-urgent');
      requestAnimationFrame(() => requestAnimationFrame(() => { timerFill.style.transition = ''; }));
    }
    updateTimerUI(remaining, total);
    tickInterval = setInterval(() => {
      if (paused) return;
      remaining--;
      updateTimerUI(remaining, total, cdElId);
      if (remaining <= 0) {
        clearInterval(tickInterval);
        if (onDone) onDone(); else advanceItem();
      }
    }, 1000);
  }

  function updateTimerUI(rem, total, cdElId) {
    if (timerFill) {
      timerFill.style.width = Math.max(0, rem / total * 100) + '%';
      timerFill.classList.toggle('kiosk-timer-urgent', rem <= 30 && total > 30);
    }
    if (timerText) timerText.textContent = formatTime(rem) + ' restant';
    if (cdElId) { const el = document.getElementById(cdElId); if (el) el.textContent = formatTime(rem); }
  }

  function formatTime(sec) {
    if (sec <= 0) return '0:00';
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  /* ------------------------------------------------------------------ */
  /*  Bar update                                                          */
  /* ------------------------------------------------------------------ */
  function updateBar(item) {
    if (!bar) return;
    const pos = currentSeq.findIndex(i => i.id === item.id);
    const displayPos = pos >= 0 ? pos + 1 : currentSeq.length;
    if (unitBadge)    unitBadge.textContent    = item.unit ? 'Unité ' + item.unit : currentLabel;
    if (itemLabel)    itemLabel.textContent    = item.label || '';
    if (dayBadge)     dayBadge.textContent     = currentLabel;
    if (progressText) progressText.textContent = displayPos + ' / ' + currentSeq.length;
    if (prevBtn)      prevBtn.disabled         = currentIdx <= 0;
  }

  /* ------------------------------------------------------------------ */
  /*  Pause                                                               */
  /* ------------------------------------------------------------------ */
  function togglePause() {
    paused = !paused;
    document.body.classList.toggle('kiosk-paused', paused);
    if (pauseBtn) pauseBtn.textContent = paused ? '▶' : '⏸';
    paused ? tts.pause() : tts.resume();
  }

  /* ------------------------------------------------------------------ */
  /*  Helpers                                                             */
  /* ------------------------------------------------------------------ */
  function clearOverlays() {
    tts.stop();
    ['kiosk-break-overlay', 'kiosk-quiz-overlay', 'kiosk-video-overlay', 'kiosk-endday-overlay', 'kiosk-module-overlay']
      .forEach(id => document.getElementById(id)?.remove());
  }

  function skipCurrentOverlay(overlay) {
    clearInterval(tickInterval);
    clearTimeout(quizRevealTimeout);
    overlay.remove();
    advanceItem();
  }

  /* ------------------------------------------------------------------ */
  /*  Public API                                                          */
  /* ------------------------------------------------------------------ */
  window.kioskPlayer = { open: showStartModal, skip: advanceItem };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
