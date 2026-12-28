/* ============================================================================
 * Risiko Italia — applicazione (UI, flusso di gioco, online, tutorial)
 * ========================================================================== */
(function () {
  'use strict';

  const E = window.RisikoEngine;
  const S = window.RisikoScope;
  const C = window.RisikoCloud;
  const $ = id => document.getElementById(id);

  const AI_NAMES = ['PC · Aurelio', 'PC · Bruto', 'PC · Livia', 'PC · Marco', 'PC · Nera'];
  const SAVE_KEY = 'risiko_italia_save_v1';

  const A = {
    view: 'home',
    catalog: null, provNeighbors: null,
    setup: {
      level: 'regioni', reg: '01', prov: '001', prov2: '', pair: '1',
      mode: 'ai', count: 3, missions: false,
      names: ['Tu', AI_NAMES[0], AI_NAMES[1], AI_NAMES[2], AI_NAMES[3], AI_NAMES[4]],
      colors: ['rosso', 'blu', 'verde', 'oro', 'viola', 'avorio']
    },
    previewScope: null, previewKey: '',
    scope: null, state: null, gameId: null, roomId: null,
    session: null, mySeat: null,
    channel: null, playersChannel: null, roomPoll: null, gamePoll: null,
    map: null,
    sel: null, dice: 3, tradeSel: [], actionMode: 'normal',
    reinforceQty: 0, fortifyQty: 0, conquerQty: 0,
    busy: false, aiTimer: null, battleStamp: null,
    authMode: 'login'
  };

  // ── Utility ───────────────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function colorHex(id) {
    return (E.PLAYER_COLORS.find(c => c.id === id) || { hex: '#94a3b8' }).hex;
  }
  function toast(msg, err = false) {
    const root = $('toast-root');
    root.innerHTML = `<div class="toast ${err ? 'err' : ''}">${esc(msg)}</div>`;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => root.innerHTML = '', 3400);
  }
  function modal(html) {
    $('modal-root').innerHTML = `<div class="modal-back"><div class="modal card modal-wrap">${html}</div></div>`;
    $('modal-root').querySelector('.modal-back').addEventListener('click', e => {
      if (e.target.classList.contains('modal-back')) closeModal();
    });
  }
  function closeModal() { $('modal-root').innerHTML = ''; }
  function show(v) {
    A.view = v;
    for (const name of ['home', 'setup', 'lobby', 'tutorial', 'game']) {
      $('view-' + name).classList.toggle('hidden', name !== v);
    }
    if (v === 'game' && A.map) requestAnimationFrame(() => { A.map.setState(A.state); });
  }
  function settings(sel, items, placeholder) {
    return (placeholder ? `<option value="">${esc(placeholder)}</option>` : '') +
      items.map(i => `<option value="${esc(i.value)}">${esc(i.label)}</option>`).join('');
  }

  // ── Home & cloud status ───────────────────────────────────────────────
  function refreshHome() {
    const dot = $('cloud-dot'), st = $('cloud-status');
    if (!C.sdk()) {
      dot.className = 'status-dot off'; st.textContent = 'Supabase non raggiungibile · solo locale';
    } else {
      dot.className = 'status-dot';
      st.textContent = A.session ? `Online come ${A.session.user.email}` : 'Online disponibile';
    }
    const slot = $('account-slot');
    if (A.session) {
      const name = (A.session.user.user_metadata && A.session.user.user_metadata.display_name) || A.session.user.email;
      slot.innerHTML = `<button class="btn btn-sm" id="home-account">👤 ${esc(name)}</button>` +
        `<button class="btn btn-sm" id="home-signout">Esci</button>`;
      $('home-account').onclick = () => show('lobby');
      $('home-signout').onclick = async () => { await C.signOut(); toast('Disconnesso'); };
    } else {
      slot.innerHTML = `<button class="btn btn-sm" id="home-login">👤 Accedi / Registrati</button>`;
      $('home-login').onclick = () => show('lobby');
    }
    // Riprendi partita locale salvata
    const old = $('resume-slot'); if (old) old.remove();
    const save = readSave();
    if (save && save.state && save.state.phase !== 'finished') {
      const b = document.createElement('button');
      b.id = 'resume-slot'; b.className = 'btn btn-sm btn-primary';
      b.textContent = '▶ Riprendi ultima partita';
      b.onclick = () => resumeLocal();
      $('view-home').querySelector('.home-foot').prepend(b);
    }
  }
  function readSave() {
    try { return JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (_) { return null; }
  }
  function saveLocal() {
    if (A.gameId) return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        scopeMeta: { level: A.scope.level, key: A.scope.key, label: A.scope.label, territoryIds: A.state.scope.territoryIds },
        state: A.state
      }));
    } catch (_) {}
  }
  async function resumeLocal() {
    const save = readSave();
    if (!save) return;
    const sc = await loadScopeByMeta(save.scopeMeta);
    A.scope = sc; A.state = save.state; A.gameId = null; A.mySeat = null;
    A.sel = null; A.actionMode = 'normal'; A.tradeSel = [];
    await enterGame();
  }

  // ── Scope loader ──────────────────────────────────────────────────────
  function restrictScope(sc, ids) {
    if (!ids) return sc;
    const set = new Set(ids);
    return {
      ...sc,
      territories: sc.territories.filter(t => set.has(t.id)),
      adj: Object.fromEntries(Object.entries(sc.adj).filter(([k]) => set.has(k)).map(([k, v]) => [k, v.filter(x => set.has(x))])),
      sea: (sc.sea || []).filter(([a, b]) => set.has(a) && set.has(b)),
      groups: sc.groups.filter(g => g.members.some(id => set.has(id)))
        .map(g => ({ ...g, members: g.members.filter(id => set.has(id)) }))
    };
  }
  async function loadScopeByMeta(meta) {
    let raw;
    if (meta.level === 'regioni') {
      raw = await S.getRegionScope('01');
      if (!meta.territoryIds) raw = restrictScope(raw, raw.territories.filter(t => t.id !== '02').map(t => t.id));
    }
    else if (meta.level === 'province') {
      const prov = A.catalog.provinces.find(p => p.id === String(meta.key));
      raw = await S.getProvinceScope(prov ? prov.reg : '01');
    } else if (String(meta.key).includes('_')) {
      const [a, b] = String(meta.key).split('_');
      raw = await S.getComunePairScope(a, b);
    } else raw = await S.getComuneScope(String(meta.key));
    return S.normalize(restrictScope(raw, meta.territoryIds));
  }
  async function loadSetupScope() {
    const s = A.setup;
    let raw;
    let key = '', label = '';
    if (s.level === 'regioni') {
      raw = await S.getRegionScope('01');
      // Valle d'Aosta ha un solo territorio: esclusa dalla selezione
      key = s.reg; label = S.scopeLabel('regioni', key, A.catalog);
      raw = restrictScope(raw, raw.territories.filter(t => t.id !== '02').map(t => t.id));
    } else if (s.level === 'province') {
      raw = await S.getProvinceScope(s.reg);
      key = s.prov; label = S.scopeLabel('province', key, A.catalog);
      raw = restrictScope(raw, raw.territories.map(t => t.id));
    } else if (s.pair === '2' && s.prov2) {
      raw = await S.getComunePairScope(s.prov, s.prov2);
      key = raw.key; label = raw.label;
    } else {
      raw = await S.getComuneScope(s.prov);
      key = s.prov; label = S.scopeLabel('comuni', key, A.catalog);
    }
    const norm = S.normalize(raw);
    norm.key = key; norm.label = label;
    return norm;
  }

  // ── Setup UI ──────────────────────────────────────────────────────────
  function initSetup() {
    $('sel-reg').innerHTML = settings('', A.catalog.regions.filter(r => r.id !== '02').map(r => ({ value: r.id, label: r.name })));
    $('sel-reg').value = A.setup.reg;
    $('sel-reg').onchange = () => { A.setup.reg = $('sel-reg').value; updateProvinces(); renderPreview(); };
    $('sel-prov').onchange = () => { A.setup.prov = $('sel-prov').value; updateProv2(); renderPreview(); };
    $('sel-prov2').onchange = () => { A.setup.prov2 = $('sel-prov2').value; renderPreview(); };
    $('sel-pair').onchange = () => { A.setup.pair = $('sel-pair').value; updateSetupVisibility(); renderPreview(); };
    $('sel-count').onchange = () => { A.setup.count = +$('sel-count').value; renderPlayerRows(); };
    updateProvinces(); updateProv2(); updateSetupVisibility(); renderPlayerRows(); renderPreview();

    document.querySelectorAll('#level-opts .opt').forEach(btn => btn.onclick = () => {
      A.setup.level = btn.dataset.level;
      document.querySelectorAll('#level-opts .opt').forEach(b => b.classList.toggle('sel', b === btn));
      updateSetupVisibility(); renderPreview();
    });
    document.querySelectorAll('#mode-opts .opt').forEach(btn => btn.onclick = () => {
      A.setup.mode = btn.dataset.mode;
      document.querySelectorAll('#mode-opts .opt').forEach(b => b.classList.toggle('sel', b === btn));
      $('setup-mode-pill').textContent = { ai: 'Solo vs PC', hotseat: 'Passa e gioca', online: 'Online' }[btn.dataset.mode];
      renderPlayerRows();
    });
    $('toggle-missions').onclick = () => {
      A.setup.missions = !A.setup.missions;
      $('toggle-missions').classList.toggle('on', A.setup.missions);
      $('toggle-missions').setAttribute('aria-checked', String(A.setup.missions));
    };
    $('btn-start').onclick = startFromSetup;
  }

  function updateProvinces() {
    const provs = A.catalog.provinces.filter(p => p.reg === A.setup.reg && p.comuni >= 2);
    $('sel-prov').innerHTML = settings('', provs.map(p => ({ value: p.id, label: `${p.name} (${p.acr}) · ${p.comuni} comuni` })));
    if (!provs.some(p => p.id === A.setup.prov)) A.setup.prov = provs[0].id;
    $('sel-prov').value = A.setup.prov;
    updateProv2();
  }
  function updateProv2() {
    const neighbors = A.provNeighbors[A.setup.prov] || [];
    const opts = neighbors.map(id => A.catalog.provinces.find(p => p.id === id)).filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(p => ({ value: p.id, label: `${p.name} (${p.acr}) · ${A.catalog.regions.find(r => r.id === p.reg).name}` }));
    $('sel-prov2').innerHTML = settings('', opts);
    if (!opts.some(o => o.value === A.setup.prov2)) A.setup.prov2 = opts[0] ? opts[0].value : '';
    $('sel-prov2').value = A.setup.prov2;
  }
  function updateSetupVisibility() {
    const l = A.setup.level;
    $('reg-wrap').classList.toggle('hidden', l === 'regioni');
    $('prov-wrap').classList.toggle('hidden', l !== 'province' && l !== 'comuni');
    $('pair-wrap').classList.toggle('hidden', l !== 'comuni');
    $('prov2-wrap').classList.toggle('hidden', !(l === 'comuni' && A.setup.pair === '2'));
    $('start-armies-label').textContent = E.START_ARMIES[A.setup.count] + ' armate iniziali';
    $('btn-start').textContent = A.setup.mode === 'online' ? '🌐 Continua nella sala online' : '⚔️ Inizia la partita';
  }
  function renderPlayerRows() {
    const n = A.setup.count;
    const rows = [];
    for (let i = 0; i < n; i++) {
      const isAI = A.setup.mode === 'ai' && i > 0;
      const color = A.setup.colors[i];
      rows.push(`<div class="player-row">
        <span class="dot" style="background:${colorHex(color)}"></span>
        <input type="text" maxlength="28" value="${esc(A.setup.names[i] || (isAI ? AI_NAMES[i - 1] : 'Giocatore ' + (i + 1)))}" data-pname="${i}">
        ${isAI ? '<span class="pill" style="font-size:10px">PC</span>' : ''}
        <div class="color-pick">${E.PLAYER_COLORS.slice(0, 6).map(c =>
          `<button class="color-chip ${c.id === color ? 'sel' : ''}" style="background:${c.hex}" data-pcolor="${i}:${c.id}" title="${c.name}"></button>`).join('')}</div>
      </div>`);
    }
    $('player-rows').innerHTML = rows.join('');
    $('player-rows').querySelectorAll('[data-pname]').forEach(inp => inp.oninput = () => {
      A.setup.names[+inp.dataset.pname] = inp.value;
    });
    $('player-rows').querySelectorAll('[data-pcolor]').forEach(btn => btn.onclick = () => {
      const [i, color] = btn.dataset.pcolor.split(':');
      const idx = +i, other = A.setup.colors.indexOf(color);
      if (other >= 0 && other !== idx) A.setup.colors[other] = A.setup.colors[idx];
      A.setup.colors[idx] = color;
      renderPlayerRows();
    });
  }

  let previewTimer = null;
  function renderPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      try {
        const sc = await loadSetupScope();
        A.previewScope = sc;
        A.previewKey = [A.setup.level, A.setup.reg, A.setup.prov, A.setup.pair, A.setup.prov2].join('|');
        $('prev-label').textContent = sc.label;
        $('prev-sub').textContent = sc.level === 'comuni' ? 'Comuni ISTAT 2026' : sc.level === 'province' ? 'Province ISTAT 2026' : 'Regioni ISTAT 2026';
        $('prev-terr').textContent = sc.territories.length;
        $('prev-groups').textContent = sc.groups.length;
        $('prev-adj').textContent = Object.values(sc.adj).reduce((a, v) => a + v.length, 0) / 2 + (sc.sea || []).length;
        $('prev-sea').textContent = (sc.sea || []).length;
        $('prev-groups-list').innerHTML = sc.groups.map((g, i) =>
          `<span class="pill" style="margin:3px 4px 0 0;font-size:10px;padding:3px 8px">${esc(g.name)} +${g.bonus}</span>`).join('');
        const svg = $('prev-svg');
        svg.setAttribute('viewBox', sc.viewBox.join(' '));
        const groupIdx = {};
        sc.groups.forEach((g, i) => g.members.forEach(m => groupIdx[m] = i));
        const palette = ['#2b4463', '#3c4a68', '#4f4264', '#335250', '#5a4b3c', '#3d3c5c'];
        svg.innerHTML = `<g>${(sc.sea || []).map(([a, b]) => {
          const ta = sc.territories.find(t => t.id === a), tb = sc.territories.find(t => t.id === b);
          return ta && tb ? `<line x1="${ta.label[0]}" y1="${ta.label[1]}" x2="${tb.label[0]}" y2="${tb.label[1]}" stroke="#e2b765" stroke-width="${sc.viewBox[2] * .002}" stroke-dasharray="${sc.viewBox[2] * .008} ${sc.viewBox[2] * .006}" opacity=".7"/>` : '';
        }).join('')}</g><g>${sc.territories.slice().sort((a, b) => b.area - a.area).map(t =>
          `<path d="${t.d}" fill="${palette[(groupIdx[t.id] || 0) % palette.length]}" stroke="rgba(226,183,101,.42)" stroke-width="${(sc.viewBox[2] / 1000).toFixed(2)}"/>`
        ).join('')}</g>`;
      } catch (err) { toast('Anteprima: ' + err.message, true); }
    }, 140);
  }

  async function startFromSetup() {
    if (A.setup.mode === 'online') {
      show('lobby');
      $('on-level').value = A.setup.level;
      updateOnlineScopeOpts();
      return;
    }
    try {
      const sc = A.previewScope && A.previewKey === [A.setup.level, A.setup.reg, A.setup.prov, A.setup.pair, A.setup.prov2].join('|')
        ? A.previewScope : await loadSetupScope();
      const players = [];
      for (let i = 0; i < A.setup.count; i++) {
        players.push({
          name: A.setup.names[i] || (A.setup.mode === 'ai' && i > 0 ? AI_NAMES[i - 1] : 'Giocatore ' + (i + 1)),
          color: A.setup.colors[i],
          isAI: A.setup.mode === 'ai' && i > 0
        });
      }
      A.scope = sc;
      A.state = E.createGame({ scope: sc, players, missions: A.setup.missions, mode: A.setup.mode });
      A.gameId = null; A.mySeat = null; A.sel = null; A.tradeSel = []; A.actionMode = 'normal';
      saveLocal();
      await enterGame();
    } catch (err) { toast(err.message, true); }
  }

  // ── Tutorial ──────────────────────────────────────────────────────────
  const TUTORIAL = {
    base: `<h3>Benvenuto nel Grande Atlante</h3>
      <p><b>Risiko Italia</b> segue le regole classiche di Risiko, ambientate nella geografia reale d'Italia (confini ISTAT aggiornati al 1° gennaio 2026). L'obiettivo è conquistare tutti i territori, oppure completare la tua missione segreta se l'hai attivata.</p>
      <h4>Come si vince</h4>
      <ul>
        <li><b>Dominazione totale:</b> resti l'unico giocatore con almeno un territorio. Quando un avversario perde l'ultimo territorio è eliminato e ti passa tutte le sue carte.</li>
        <li><b>Missione segreta (opzionale):</b> ognuno riceve un obiettivo riservato (es. «conquista una certa regione» o «controlla il 50% dei territori»). Puoi vincerlo in qualsiasi momento durante il tuo turno, anche senza eliminare tutti.</li>
      </ul>
      <h4>I territori e i gruppi</h4>
      <p>Ogni partita si svolge su un <b>teatro</b>: tutte le regioni (20 territori), le province di una regione (4–12), oppure i comuni di una provincia o di due province vicine (fino a ~600 comuni). I territori sono collegati da <b>confini terrestri</b> e da <b>ponti marittimi</b> (linee tratteggiate d'oro con ⛵): anche le isole sono raggiungibili!</p>
      <p>Il teatro è diviso in <b>gruppi</b> (in Risiko si chiamano continenti): possedere <i>tutti</i> i territori di un gruppo garantisce <b>armate bonus</b> a ogni turno, come nel Risiko classico. Il bonus si somma ai rinforzi normali.</p>
      <div class="tut-card"><b>Esempio:</b> controllare tutte le 4 regioni del Nord-Ovest vale +4 armate a turno; un gruppo di comuni può valere fino a +10/+12. I gruppi sono sempre connessi e bilanciati.</div>`,
    turn: `<h3>Il turno, passo per passo</h3>
      <p>All'inizio della partita ogni giocatore riceve un numero di <b>armate iniziali</b> (2 giocatori: 40 · 3: 35 · 4: 30 · 5: 25 · 6: 20) e le piazza a turno uno alla volta su territori liberi, poi sui propri, fino a esaurimento. Al primo turno si inizia dal giocatore 1 e si prosegue in senso orario.</p>
      <h4>1. Rinforzo</h4>
      <ul>
        <li>Ricevi <b>floor(territori posseduti / 3)</b> armate, con un <b>minimo di 3</b>, più i <b>bonus dei gruppi</b> completi.</li>
        <li>Se hai <b>5 o più carte</b> e puoi formare un set, <b>devi</b> scambiarlo prima di schierare: le armate del set si aggiungono ai rinforzi.</li>
        <li>Schiera tutte le armate disponibili sui tuoi territori (anche più sullo stesso). Non puoi passare alla fase successiva finché non le hai piazzate tutte.</li>
      </ul>
      <h4>2. Attacco</h4>
      <ul>
        <li>Puoi attaccare un territorio <b>adiacente</b> (o collegato via mare) non tuo, da un tuo territorio con <b>almeno 2 armate</b>.</li>
        <li>Puoi attaccare più volte e da più fronti, finché vuoi. Ogni conquista ti dà <b>1 carta</b> a fine turno (al massimo una per turno).</li>
        <li>Dopo ogni conquista devi <b>spostare un numero di armate</b> dal territorio da cui hai attaccato a quello conquistato (almeno quanti dadi hai lanciato, lasciandone almeno 1 dietro).</li>
      </ul>
      <h4>3. Fortificazione</h4>
      <ul>
        <li><b>Una sola volta per turno</b> puoi spostare armate da un tuo territorio a un altro <b>adiacente</b>, lasciando almeno 1 armata nel territorio di partenza.</li>
        <li>È facoltativa e non può avvenire dopo aver conquistato territori in quello stesso turno? Nel Risiko classico la fortificazione è ammessa una volta per turno, dopo gli attacchi: in questa versione è disponibile in qualsiasi momento della fase di attacco, sempre una sola volta.</li>
      </ul>
      <h4>4. Carta e fine turno</h4>
      <p>Se hai conquistato almeno un territorio, peschi <b>una carta</b>. Poi il turno passa al giocatore successivo non eliminato.</p>`,
    dice: `<h3>Dadi e battaglie</h3>
      <p>L'attaccante lancia <b>fino a 3 dadi</b> (uno in meno delle armate presenti nel territorio di partenza); il difensore <b>fino a 2 dadi</b> (uno per armata, massimo 2). Si ordinano i risultati dal più alto al più basso e si confrontano a coppie: <b>il pari o inferiore perde un'armata</b> (vantaggio alla difesa in caso di pareggio).</p>
      <div class="dice-calc">
        <div class="tut-card"><b>3 dadi vs 2</b><div class="bar-row"><span class="lbl">Attacco vince</span><div class="bar-track"><div class="bar-fill" style="width:37%;background:#4ade80"></div></div><b>37,2%</b></div><div class="bar-row"><span class="lbl">Difesa vince</span><div class="bar-track"><div class="bar-fill" style="width:63%;background:#f87171"></div></div><b>62,8%</b></div></div>
        <div class="tut-card"><b>3 dadi vs 1</b><div class="bar-row"><span class="lbl">Attacco vince</span><div class="bar-track"><div class="bar-fill" style="width:66%;background:#4ade80"></div></div><b>66,0%</b></div><div class="bar-row"><span class="lbl">Difesa vince</span><div class="bar-track"><div class="bar-fill" style="width:34%;background:#f87171"></div></div><b>34,0%</b></div></div>
        <div class="tut-card"><b>2 dadi vs 2</b><div class="bar-row"><span class="lbl">Attacco vince</span><div class="bar-track"><div class="bar-fill" style="width:23%;background:#4ade80"></div></div><b>22,8%</b></div><div class="bar-row"><span class="lbl">Difesa vince</span><div class="bar-track"><div class="bar-fill" style="width:77%;background:#f87171"></div></div><b>77,2%</b></div></div>
        <div class="tut-card"><b>2 dadi vs 1</b><div class="bar-row"><span class="lbl">Attacco vince</span><div class="bar-track"><div class="bar-fill" style="width:52%;background:#4ade80"></div></div><b>51,9%</b></div><div class="bar-row"><span class="lbl">Difesa vince</span><div class="bar-track"><div class="bar-fill" style="width:48%;background:#f87171"></div></div><b>48,1%</b></div></div>
      </div>
      <p class="tiny muted" style="margin-top:10px">Le percentuali indicano la probabilità che <i>entrambe</i> le coppie vadano all'attaccante (conquista garantita se il difensore ha 2 armate). In pratica: attacca con 3 dadi contro 1 difensore, mai con 1 dado contro 2.</p>`,
    cards: `<h3>Le carte</h3>
      <p>Il mazzo contiene <b>44 carte</b>: 14 Fanti ⚔️, 14 Cavalieri 🐎, 14 Artiglierie 🔫 e 2 Jolly 🃏. Ogni conquista di un territorio (max 1 per turno) fa pescare una carta.</p>
      <h4>Scambio di un set</h4>
      <p>Tre carte formano un set valido se sono <b>tutte uguali</b> (3 Fanti, 3 Cavalieri, 3 Artiglierie) oppure <b>tutte diverse</b> (1 di ciascun simbolo). I <b>Jolly</b> sostituiscono qualsiasi simbolo.</p>
      <p>Il valore in armate cresce a ogni scambio: <b>4, 6, 8, 10, 12, 15</b>, poi <b>+5</b> a ogni scambio successivo (20, 25, 30…). Il valore del prossimo scambio è sempre mostrato nel pannello carte.</p>
      <div class="tut-card"><b>Obbligo di scambio:</b> con 5 o più carte in mano e un set valido, devi scambiare prima di schierare le armate del turno. Quando elimini un giocatore, erediti tutte le sue carte.</div>`,
    italia: `<h3>Le modalità di Risiko Italia</h3>
      <h4>Regioni · 20 territori</h4>
      <p>La classica «Italia grande»: 20 regioni, 31 confini terrestri e 2 ponti marittimi (Calabria–Sicilia e Lazio–Sardegna). I 5 gruppi bonus sono le ripartizioni ISTAT: Nord-Ovest (+4), Nord-Est (+4), Centro (+4), Sud (+6), Isole (+2).</p>
      <h4>Province · una regione</h4>
      <p>Scegli una regione e gioca con le sue province (da 4 a 12). I gruppi bonus sono zone connesse generate automaticamente, con confini interni reali.</p>
      <h4>Comuni · una o due province vicine</h4>
      <p>Il livello più dettagliato: i comuni di una provincia, oppure di <b>al massimo due province vicine</b> (anche appartenenti a regioni diverse, grazie alla tabella dei confini provinciali). Le zone bonus mantengono confini esatti e dimensioni bilanciate.</p>
      <div class="tut-card"><b>Nota:</b> la Valle d'Aosta coincide con un'unica provincia e un unico comune, quindi non offre un teatro giocabile ed è esclusa dalle selezioni.</div>
      <h4>Solo vs PC, passa e gioca, online</h4>
      <ul>
        <li><b>Solo vs PC:</b> 1–5 avversari automatici con strategia difensiva/offensiva; il turno del PC si svolge automaticamente.</li>
        <li><b>Passa e gioca:</b> più persone sullo stesso dispositivo; le carte di ciascun giocatore restano nascoste fino al proprio turno.</li>
        <li><b>Online:</b> crea una stanza con un codice di 6 caratteri, invita gli amici (account email/password) e gioca turni sincronizzati in tempo reale. Puoi aggiungere PC anche in una stanza online. Le partite e le mosse sono salvate sul server: puoi chiudere il browser e riprendere più tardi.</li>
      </ul>`,
    tips: `<h3>Consigli del comandante</h3>
      <ul>
        <li><b>Piazzamento iniziale:</b> punta a territori con molti confini e a uno per gruppo bonus: i gruppi completi valgono armate ogni turno.</li>
        <li><b>Non disperdere le armate:</b> concentrane 5–10 su un confine e attacca con 3 dadi contro difensori isolati (1–2 armate).</li>
        <li><b>Difesa dei colli di bottiglia:</b> una provincia stretta o una regione a forma di «manico» è facile da tenere con poche armate ma decisiva per chiudere un gruppo.</li>
        <li><b>Le isole:</b> Sardegna e Sicilia si raggiungono via mare (⛵). Chi le controlla può attaccare dal mare in entrambi i sensi: non trascurarle!</li>
        <li><b>Carte:</b> tieni d'occhio il valore crescente dello scambio: più tardi scambi, più armate ottieni — ma con 5 carte sei obbligato.</li>
        <li><b>Fortificazione:</b> usa l'unico spostamento del turno per portare armate dalle retrovie al fronte, specialmente prima di chiudere un gruppo bonus.</li>
      </ul>`
  };
  function initTutorial() {
    document.querySelectorAll('#tut-tabs .tut-tab').forEach(btn => btn.onclick = () => {
      document.querySelectorAll('#tut-tabs .tut-tab').forEach(b => b.classList.toggle('sel', b === btn));
      $('tut-content').innerHTML = TUTORIAL[btn.dataset.tab];
    });
    $('tut-content').innerHTML = TUTORIAL.base;
    $('tut-play').onclick = () => show('setup');
  }

  // ── Online lobby ──────────────────────────────────────────────────────
  function updateOnlineScopeOpts() {
    const lvl = $('on-level').value;
    let opts = [];
    if (lvl === 'regioni') opts = A.catalog.regions.filter(r => r.id !== '02').map(r => ({ value: r.id, label: r.name }));
    else if (lvl === 'province') opts = A.catalog.provinces.filter(p => p.reg !== '02').map(p => ({ value: p.id, label: `${p.name} (${p.acr}) · ${A.catalog.regions.find(r => r.id === p.reg).name}` }));
    else opts = A.catalog.provinces.filter(p => p.reg !== '02').map(p => ({ value: p.id, label: `${p.name} (${p.acr}) · 1 provincia` }));
    if (lvl === 'comuni') {
      // aggiungi coppie di province vicine come opzioni
      for (const [key] of Object.entries(A.crossAdj || {})) {
        const [a, b] = key.split('_');
        const pa = A.catalog.provinces.find(p => p.id === a), pb = A.catalog.provinces.find(p => p.id === b);
        if (pa && pb && +a < +b) opts.push({ value: key, label: `${pa.name} + ${pb.name} · 2 province` });
      }
    }
    $('on-scope').innerHTML = settings('', opts);
    const syncKey = lvl === 'regioni' ? A.setup.reg : lvl === 'province' ? A.setup.prov :
      (A.setup.pair === '2' && A.setup.prov2 ? [A.setup.prov, A.setup.prov2].sort().join('_') : A.setup.prov);
    if (opts.some(o => o.value === syncKey)) $('on-scope').value = syncKey;
  }
  function renderAuth() {
    const logged = !!A.session;
    $('auth-box').classList.toggle('hidden', logged);
    $('lobby-content').classList.toggle('hidden', !logged);
    $('btn-signout').style.display = logged ? '' : 'none';
    $('lobby-user').textContent = logged ? (A.session.user.email || '') : '';
    $('btn-auth').textContent = A.authMode === 'login' ? 'Accedi' : 'Crea account e accedi';
    $('auth-name-wrap').classList.toggle('hidden', A.authMode !== 'register');
    $('btn-switch-auth').textContent = A.authMode === 'login' ? 'Registrati' : 'Hai già un account? Accedi';
    if (logged) { loadMyGames(); }
  }
  function initLobby() {
    $('btn-switch-auth').onclick = () => { A.authMode = A.authMode === 'login' ? 'register' : 'login'; renderAuth(); };
    $('btn-auth').onclick = doAuth;
    $('btn-signout').onclick = async () => { await C.signOut(); toast('Disconnesso'); };
    $('on-level').onchange = updateOnlineScopeOpts;
    updateOnlineScopeOpts();
    $('on-missions').onclick = () => {
      const b = $('on-missions'); const on = !b.classList.contains('on');
      b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
    };
    $('btn-create-online').onclick = createOnlineRoom;
    $('btn-join').onclick = joinOnlineRoom;
    $('join-code').onkeydown = e => { if (e.key === 'Enter') joinOnlineRoom(); };
    $('btn-copy').onclick = () => {
      navigator.clipboard.writeText($('room-code').textContent).then(() => toast('Codice copiato!'), () => toast('Copia manualmente il codice', true));
    };
    $('btn-room-start').onclick = startOnlineGame;
    $('btn-room-leave').onclick = leaveOnlineRoom;
    renderAuth();
  }
  async function doAuth() {
    const email = $('auth-email').value.trim(), pass = $('auth-pass').value;
    if (!email || pass.length < 6) return toast('Inserisci email e password (min. 6 caratteri)', true);
    try {
      if (A.authMode === 'register') {
        const name = $('auth-name').value.trim() || email.split('@')[0];
        const res = await C.signUp(email, pass, name);
        if (!res.session) return toast('Controlla la tua email per confermare l\'account, poi accedi', false);
      } else await C.signIn(email, pass);
      toast('Bentornato, comandante!');
      renderAuth(); refreshHome();
    } catch (err) { toast(err.message || 'Errore di autenticazione', true); }
  }
  async function loadMyGames() {
    try {
      const games = await C.listMyGames();
      const empty = `<div class="tiny muted" style="padding:10px 0">Nessuna partita online ancora. Crea una stanza o entra con un codice!</div>`;
      $('online-games').innerHTML = games.length ? games.map(g =>
        `<div class="game-item"><div class="info"><b>${esc(g.label)}</b><small>${esc(g.code)} · ${g.player_count} posti · ${new Date(g.updated_at).toLocaleString('it-IT')}</small></div>
        <span class="badge ${esc(g.status)}">${esc(g.status)}</span>
        <button class="btn btn-sm" data-open-game="${esc(g.id)}">${g.status === 'active' ? 'Riprendi' : 'Apri'}</button></div>`).join('') : empty;
      $('online-games').querySelectorAll('[data-open-game]').forEach(b => b.onclick = () => openOnlineGame(b.dataset.openGame));
    } catch (err) { toast('Partite: ' + err.message, true); }
  }
  async function createOnlineRoom() {
    const lvl = $('on-level').value, key = $('on-scope').value;
    if (!key) return toast('Scegli un teatro', true);
    const count = +$('on-count').value, ai = +$('on-ai').value;
    if (ai >= count) return toast('I PC non possono occupare tutti i posti: serve almeno un umano', true);
    const label = S.scopeLabel(lvl, key, A.catalog);
    const name = (A.session.user.user_metadata && A.session.user.user_metadata.display_name) || A.session.user.email.split('@')[0];
    try {
      const res = await C.createGame({ scope: { level: lvl, key, label }, playerCount: count, missions: $('on-missions').classList.contains('on'), name, color: 'rosso', aiCount: ai });
      await showRoom(res.id);
      toast('Stanza creata! Condividi il codice con gli amici');
    } catch (err) { toast(err.message, true); }
  }
  async function joinOnlineRoom() {
    const code = $('join-code').value.trim();
    if (!code) return toast('Inserisci il codice stanza', true);
    const name = (A.session.user.user_metadata && A.session.user.user_metadata.display_name) || A.session.user.email.split('@')[0];
    try {
      const res = await C.joinGame(code, name, 'blu');
      $('join-code').value = '';
      await showRoom(res.id);
      toast('Sei entrato nella stanza!');
    } catch (err) { toast(err.message, true); }
  }
  function stopRoomPoll() { if (A.roomPoll) { clearInterval(A.roomPoll); A.roomPoll = null; } }
  function stopGamePoll() { if (A.gamePoll) { clearInterval(A.gamePoll); A.gamePoll = null; } }
  async function showRoom(gameId) {
    stopRoomPoll(); stopGamePoll();
    A.roomId = gameId;
    const g = await C.getGame(gameId);
    if (!g) return toast('Stanza non trovata', true);
    if (g.status === 'active' || g.status === 'finished') return openOnlineGame(gameId);
    $('room-panel').style.display = '';
    $('room-code').textContent = g.code;
    $('room-scope-label').textContent = g.label;
    await refreshRoom();
    C.removeChannel(A.playersChannel);
    A.playersChannel = C.subscribePlayers(gameId, () => refreshRoom());
    C.removeChannel(A.channel);
    A.channel = C.subscribeGame(gameId, async row => {
      if (row.status === 'active' && row.state) {
        await openOnlineGame(gameId);
      }
    });
    // Rete di sicurezza: se il canale realtime non è ancora attivo quando un amico entra
    A.roomPoll = setInterval(async () => {
      if (!A.roomId) return stopRoomPoll();
      try {
        const cur = await C.getGame(A.roomId);
        if (!cur || cur.status !== 'waiting') {
          stopRoomPoll();
          if (cur && cur.state) await openOnlineGame(A.roomId);
          return;
        }
        await refreshRoom();
      } catch (_) {}
    }, 2200);
  }
  async function refreshRoom() {
    if (!A.roomId) return;
    const [g, players] = await Promise.all([C.getGame(A.roomId), C.getPlayers(A.roomId)]);
    if (!g) return;
    const myId = A.session.user.id;
    $('room-info').textContent = `${g.label} · ${g.missions ? 'Missioni segrete' : 'Dominazione'} · ${g.player_count} posti`;
    $('room-seats').innerHTML = players.map(p =>
      `<div class="seat"><span class="dot" style="background:${colorHex(p.color)}"></span>
        <b style="flex:1">${esc(p.name)} ${p.user_id === myId ? '<span class="tiny muted">(tu)</span>' : ''}</b>
        ${p.is_ai ? '<span class="pill" style="font-size:10px">PC</span>' : '<span class="badge waiting">Pronto</span>'}</div>`).join('') +
      Array.from({ length: Math.max(0, g.player_count - players.length) }, () =>
        `<div class="seat empty"><span class="dot" style="background:#475569"></span><span class="muted">Posto libero · condividi il codice ${esc(g.code)}</span></div>`).join('');
    const host = g.host_id === myId;
    $('btn-room-start').style.display = host ? '' : 'none';
    $('btn-room-start').disabled = players.length < g.player_count;
    $('btn-room-start').title = players.length < g.player_count ? 'Attendi che tutti i posti siano occupati' : '';
  }
  async function startOnlineGame() {
    if (!A.roomId) return;
    try {
      const [g, players] = await Promise.all([C.getGame(A.roomId), C.getPlayers(A.roomId)]);
      const meta = {
        level: g.scope_level, key: g.scope_key, label: g.label,
        territoryIds: null
      };
      const sc = await loadScopeByMeta(meta);
      const pl = players.map(p => ({
        name: p.name, color: p.color, isAI: p.is_ai, userId: p.user_id
      }));
      const state = E.createGame({ scope: sc, players: pl, missions: g.missions, mode: 'online' });
      await C.startGame(g.id, state);
      await openOnlineGame(g.id);
    } catch (err) { toast(err.message, true); }
  }
  async function leaveOnlineRoom() {
    stopRoomPoll();
    try { await C.leaveGame(A.roomId); } catch (_) {}
    C.removeChannel(A.playersChannel); C.removeChannel(A.channel);
    A.playersChannel = null; A.channel = null; A.roomId = null;
    $('room-panel').style.display = 'none';
    loadMyGames();
    toast('Hai lasciato la stanza');
  }
  async function openOnlineGame(gameId) {
    if (A.gameId === gameId && A.state && A.view === 'game') return;
    stopRoomPoll(); stopGamePoll();
    const g = await C.getGame(gameId);
    if (!g || !g.state) return toast('Partita non ancora avviata', true);
    const meta = {
      level: g.scope_level, key: g.scope_key, label: g.label,
      territoryIds: g.state.scope.territoryIds
    };
    const sc = await loadScopeByMeta(meta);
    A.scope = sc; A.state = g.state; A.gameId = g.id; A.roomId = null;
    const players = await C.getPlayers(g.id);
    A.mySeat = players.findIndex(p => p.user_id === A.session.user.id);
    A.sel = null; A.tradeSel = []; A.actionMode = 'normal';
    C.removeChannel(A.playersChannel); A.playersChannel = null;
    C.removeChannel(A.channel);
    A.channel = C.subscribeGame(g.id, row => {
      if (row.state && A.state && row.state.version > A.state.version) {
        A.state = row.state;
        render();
        scheduleAI();
      }
    });
    // Rete di sicurezza in caso di disconnected realtime o iscrizione ancora in corso
    A.gamePoll = setInterval(async () => {
      if (!A.gameId || !A.state) return stopGamePoll();
      try {
        const cur = await C.getGame(A.gameId);
        if (cur && cur.state && cur.state.version > A.state.version) {
          A.state = cur.state;
          render();
          scheduleAI();
        }
      } catch (_) {}
    }, 3200);
    await enterGame();
  }

  // ── Enter game / map / render ─────────────────────────────────────────
  async function enterGame() {
    if (!A.map) A.map = window.RisikoMap.createMap($('mapSvg'), onTerritoryClick);
    A.map.setScope(A.scope);
    $('top-scope').textContent = A.scope.label;
    render();
    show('game');
    scheduleAI();
  }
  function activePlayer() { return A.state.players[A.state.current]; }
  function canAct() {
    if (!A.state || A.state.phase === 'finished') return false;
    if (A.state.players[A.state.current].isAI) {
      // Nelle partite online qualsiasi umano può eseguire il turno del PC
      return !A.gameId || A.mySeat >= 0;
    }
    if (A.gameId) return A.mySeat === A.state.current;
    return true;
  }
  function adjacencyOf(id) {
    return new Set(A.scope.adj[id] || []);
  }
  function highlightFor() {
    if (!A.state || !A.scope) return {};
    const p = A.state.current;
    const sel = A.sel;
    const targets = [], friends = [], dim = [];
    if (A.state.phase === 'setup' && canAct()) {
      const free = A.state.scope.territoryIds.some(id => A.state.owner[id] === null);
      for (const id of A.state.scope.territoryIds) {
        if (free ? A.state.owner[id] !== null : A.state.owner[id] !== p) dim.push(id);
        else targets.push(id);
      }
      return { sel, targets, dim };
    }
    if (canAct()) {
      const adj = sel ? adjacencyOf(sel) : new Set();
      if (A.actionMode === 'fortify' && sel && A.state.owner[sel] === p) {
        for (const id of adj) if (A.state.owner[id] === p && !A.state.fortifiedThisTurn) friends.push(id);
        for (const id of A.state.scope.territoryIds)
          if (A.state.owner[id] === p && !adj.has(id) && id !== sel) dim.push(id);
      } else if (A.state.phase === 'reinforce') {
        for (const id of A.state.scope.territoryIds) if (A.state.owner[id] !== p) dim.push(id);
      } else if (A.state.phase === 'attack') {
        if (sel && A.state.owner[sel] === p && !A.state.pendingConquest) {
          for (const id of adj) {
            if (A.state.owner[id] === p) friends.push(id);
            else targets.push(id);
          }
        } else if (sel) {
          for (const id of A.state.scope.territoryIds) {
            if (A.state.owner[id] === p && A.state.armies[id] >= 2 && adj.has(id)) friends.push(id);
          }
        }
      }
    }
    return { sel, targets, friends, dim };
  }
  function render() {
    if (!A.state) return;
    const st = A.state, cur = activePlayer();
    const col = colorHex(cur.color);
    $('top-turn').innerHTML = `<span class="dot" style="background:${col}"></span> <b>${esc(cur.name)}</b> · Turno ${st.turn} · <span style="color:var(--gold-hi)">${phaseName()}</span>`;
    $('map-banner').innerHTML = `<span class="phase-dot" style="background:${col};box-shadow:0 0 10px ${col}"></span><span id="banner-text">${bannerText()}</span>`;
    renderPlayers(); renderGroups(); renderMission();
    renderActions(); renderCards(); renderLog();
    if (A.map) A.map.setState(st, highlightFor());
    renderBattle();
    if (st.phase === 'finished') showVictory();
  }
  function phaseName() {
    const ph = A.state.phase;
    return ph === 'setup' ? 'Piazzamento' : ph === 'reinforce' ? 'Rinforzo' :
      ph === 'attack' ? 'Attacco / Fortifica' : ph === 'finished' ? 'Terminata' : ph;
  }
  function bannerText() {
    const st = A.state, cur = activePlayer();
    if (st.phase === 'finished') return `<b>${esc(st.players[st.winner].name)}</b> ha vinto la partita!`;
    if (!canAct()) return `<b>${esc(cur.name)}</b> sta agendo…`;
    if (st.phase === 'setup') {
      const p = st.players[st.setupQueue[0]];
      return `Piazzamento iniziale: tocca un territorio per <b>${esc(p.name)}</b> (${st.setupQueue.length} armate rimaste)`;
    }
    if (st.phase === 'reinforce' && st.mustTrade) return `<b>Scambio obbligatorio:</b> seleziona 3 carte per un set`;
    if (st.phase === 'reinforce') return `Schiera <b>${st.reinforceLeft} armate</b> sui tuoi territori`;
    if (st.pendingConquest) return `<b>Conquista:</b> sposta le armate nel territorio preso`;
    return `Attacca i territori adiacenti o fortifica una volta`;
  }
  function renderPlayers() {
    const st = A.state, d = E.derive(st, A.scope);
    $('players-panel').innerHTML = st.players.map((p, i) => {
      const hex = colorHex(p.color);
      const bonus = d.bonuses[p.id].bonus;
      return `<div class="player-card ${i === st.current ? 'active' : ''} ${p.eliminated ? 'dead' : ''}">
        <div class="avatar" style="background:${hex}">${esc(p.name.slice(0, 1).toUpperCase())}</div>
        <div class="meta"><b>${esc(p.name)}${p.isAI ? ' 🤖' : ''}${A.gameId && i === A.mySeat ? ' ★' : ''}</b>
          <small>${p.eliminated ? 'Eliminato' : bonus ? `+${bonus} bonus gruppi` : 'Nessun bonus'}</small></div>
        <div class="cnt"><b>${d.territoryCount[p.id]}</b><small>${d.armyCount[p.id]} armate</small></div>
      </div>`;
    }).join('');
  }
  function renderGroups() {
    const st = A.state;
    $('groups-panel').innerHTML = A.scope.groups.map(g => {
      const owners = new Set(g.members.map(id => st.owner[id]));
      const full = owners.size === 1 && owners.has(st.current);
      const own = owners.size === 1 ? st.players[[...owners][0]] : null;
      return `<div class="group-row">
        <span class="pill" style="font-size:10px;padding:2px 6px">+${g.bonus}</span>
        <span class="gname">${esc(g.name)} <span class="tiny muted">${g.members.length}</span></span>
        ${own ? `<span class="gowner" style="background:${colorHex(own.color)};color:#080d16">${esc(own.name.slice(0, 10))}</span>` : '<span class="tiny muted">conteso</span>'}
      </div>`;
    }).join('');
  }
  function renderMission() {
    if (!A.state.missions) { $('mission-panel').innerHTML = ''; return; }
    const seat = A.gameId ? A.mySeat : A.state.current;
    const m = A.state.missions[seat];
    $('mission-panel').innerHTML = m ? `<div class="mission-box"><b>🎯 La tua missione segreta</b>${esc(m.text)}</div>` : '';
  }
  function renderBattle() {
    const b = A.state.lastBattle;
    const pop = $('battle-pop');
    if (!b || !b.attDice || !b.attDice.length) { pop.classList.add('hidden'); return; }
    const stamp = A.state.version + ':' + b.from + ':' + b.to;
    if (A.battleStamp === stamp) return;
    A.battleStamp = stamp;
    pop.classList.remove('hidden');
    const pairs = Math.min(b.attDice.length, b.defDice.length);
    const attLost = new Set(), defLost = new Set();
    for (let i = 0; i < pairs; i++) {
      if (b.attDice[i] > b.defDice[i]) defLost.add(i);
      else attLost.add(i);
    }
    const diceHtml = (arr, losses, isAtt) => `<div class="dice-row">${arr.map((v, i) =>
      `<div class="die ${losses.has(i) ? 'lose' : 'win'}" style="animation-delay:${i * 80}ms">${v}</div>`).join('')}</div>` +
      `<div class="tiny muted" style="margin-top:5px">${isAtt ? 'Attacco' : 'Difesa'} · −${isAtt ? b.attLoss : b.defLoss}</div>`;
    pop.innerHTML = `<h3>${b.conquered ? '⚔️ Conquista!' : '🎲 Scontro'}</h3>
      <div class="tiny muted">${esc(A.scope.names[b.from])} → ${esc(A.scope.names[b.to])}</div>
      <div class="vs"><div>${diceHtml(b.attDice, attLost, true)}</div>
        <div style="color:var(--gold);font-size:20px">VS</div>
        <div>${diceHtml(b.defDice, defLost, false)}</div></div>
      <div class="battle-res">${b.conquered ? 'Il territorio è stato <b>conquistato</b>! Sposta le armate.' : 'Nessuna conquista: puoi riprovare.'}</div>`;
    setTimeout(() => { if (A.battleStamp === stamp) pop.classList.add('hidden'); }, 3600);
  }

  // ── Azioni ────────────────────────────────────────────────────────────
  function renderActions() {
    const box = $('action-panel');
    const st = A.state, p = st.current;
    if (st.phase === 'finished') { box.innerHTML = `<div class="action-box"><h4>🏆 Partita conclusa</h4><div class="tiny muted">Usa «Esci» per tornare alla home e iniziare una nuova campagna.</div></div>`; return; }
    if (!canAct()) {
      box.innerHTML = `<div class="action-box"><h4>⏳ Turno in corso</h4><div class="tiny muted">${esc(activePlayer().name)} sta completando le proprie mosse${A.gameId ? ' (sincronizzazione in tempo reale)' : ''}…</div></div>`;
      return;
    }
    let html = '';
    const sel = A.sel, name = sel ? A.scope.names[sel] : null;
    const selInfo = sel ? `<div class="terr-info"><b>${esc(name)}</b>
      <div class="row"><span class="dot" style="background:${st.owner[sel] === null ? '#475569' : colorHex(st.players[st.owner[sel]].color)}"></span>
      ${st.owner[sel] === null ? 'Libero' : esc(st.players[st.owner[sel]].name)} · <b>${st.armies[sel]} armate</b></div></div>` : '';

    if (st.phase === 'setup') {
      const setupP = st.players[st.setupQueue[0]];
      html = `<div class="action-box"><h4>🎯 Piazzamento iniziale</h4>
        <div class="tiny muted" style="margin-bottom:8px">Tocca sulla mappa un territorio ${A.state.scope.territoryIds.some(id => st.owner[id] === null) ? '<b>libero</b>' : 'di <b>' + esc(setupP.name) + '</b>'} per posizionare 1 armata.</div>
        ${selInfo}
        <button class="btn btn-sm" style="width:100%;margin-top:8px" id="btn-auto-setup">⚡ Piazza automaticamente</button></div>`;
    } else if (st.phase === 'reinforce') {
      if (st.mustTrade) {
        html = `<div class="action-box"><h4>🃏 Scambio obbligatorio</h4>
          <div class="tiny muted">Hai ${st.players[p].cards.length} carte. Seleziona 3 carte nel pannello qui sotto per formare un set e ottenere <b>+${E.cardTradeValue(st)} armate</b>.</div></div>`;
      } else {
        const q = Math.min(st.reinforceLeft, A.reinforceQty || st.reinforceLeft);
        html = `<div class="action-box"><h4>🛡️ Rinforzo · ${st.reinforceLeft} armate</h4>
          <div class="tiny muted">Scegli quante schierare, poi tocca un tuo territorio sulla mappa.</div>
          <div class="stepper"><input type="range" id="reinforce-qty" min="1" max="${st.reinforceLeft}" value="${q}"><span class="val" id="reinforce-val">${q}</span></div>
          ${selInfo}
          ${sel && st.owner[sel] === p ? `<button class="btn btn-primary btn-sm" style="width:100%;margin-top:8px" id="btn-reinforce-here">Schiera ${q} qui</button>` : ''}
          <button class="btn btn-sm" style="width:100%;margin-top:8px" id="btn-auto-reinforce">⚡ Distribuisci sul fronte</button>
        </div>`;
      }
    } else if (st.pendingConquest) {
      const pc = st.pendingConquest;
      const max = st.armies[pc.from] - 1;
      const q = Math.min(max, Math.max(0, A.conquerQty || Math.min(max, Math.floor(st.armies[pc.from] * 0.6))));
      html = `<div class="action-box"><h4>🚩 Avanza dopo la conquista</h4>
        <div class="tiny muted">${esc(A.scope.names[pc.from])} → <b>${esc(A.scope.names[pc.to])}</b> · resta almeno 1 armata dietro.</div>
        <div class="stepper"><input type="range" id="conquer-qty" min="0" max="${max}" value="${q}"><span class="val" id="conquer-val">${q}</span></div>
        <button class="btn btn-primary btn-sm" style="width:100%" id="btn-conquer">Avanza con ${q} armate</button>
      </div>`;
    } else if (st.phase === 'attack') {
      if (A.actionMode === 'fortify') {
        const max = sel && st.owner[sel] === p ? st.armies[sel] - 1 : 0;
        const q = Math.min(Math.max(1, max), A.fortifyQty || Math.max(1, max));
        html = `<div class="action-box"><h4>🛡️ Fortificazione</h4>
          <div class="tiny muted">${sel ? 'Tocca un tuo territorio <b>adiacente</b> per trasferire armate.' : 'Seleziona prima un tuo territorio di partenza.'}</div>
          ${selInfo}
          ${max > 0 ? `<div class="stepper"><input type="range" id="fortify-qty" min="1" max="${max}" value="${q}"><span class="val" id="fortify-val">${q}</span></div>` : ''}
          <button class="btn btn-sm" style="width:100%" id="btn-cancel-mode">Annulla</button>
        </div>`;
      } else {
        const adj = sel ? adjacencyOf(sel) : new Set();
        const targets = [...adj].filter(id => st.owner[id] !== p).sort((a, b) => st.armies[a] - st.armies[b]);
        const myAttackers = st.scope.territoryIds.filter(id => st.owner[id] === p && st.armies[id] >= 2 && adj.has(id));
        let attackUI = '';
        if (sel && st.owner[sel] === p && st.armies[sel] >= 2) {
          const maxDice = Math.min(3, st.armies[sel] - 1);
          A.dice = Math.min(A.dice, maxDice) || maxDice;
          attackUI = `<div class="tiny" style="margin:8px 0 4px;color:var(--gold-hi)">Dadi d'attacco</div>
            <div class="dice-pick">${[1, 2, 3].map(d => `<button class="${d <= maxDice && d === A.dice ? 'sel' : ''}" data-dice="${d}" ${d > maxDice ? 'disabled' : ''}>${d} 🎲</button>`).join('')}</div>
            ${targets.length ? `<div class="tiny" style="margin-top:8px;color:var(--gold-hi)">Obiettivi adiacenti (tocca sulla mappa o qui)</div>
              <div class="target-list">${targets.map(id => `<button class="target-btn" data-attack="${id}"><span class="dot" style="background:${st.owner[id] === null ? '#475569' : colorHex(st.players[st.owner[id]].color)}"></span>${esc(A.scope.names[id])}<span class="army">${st.armies[id]}</span></button>`).join('')}</div>`
              : '<div class="tiny muted" style="margin-top:8px">Nessun nemico adiacente.</div>'}
            ${!st.fortifiedThisTurn ? `<button class="btn btn-sm" style="width:100%;margin-top:10px" id="btn-fortify-mode">🛡️ Fortifica da qui</button>` : ''}`;
        } else if (sel && st.owner[sel] !== p) {
          attackUI = `<div class="tiny muted" style="margin-top:8px">${myAttackers.length ? 'Attacca da:' : 'Nessun tuo territorio adiacente con 2+ armate.'}</div>
            <div class="target-list">${myAttackers.map(id => `<button class="target-btn friend" data-source="${id}"><span class="dot" style="background:${colorHex(activePlayer().color)}"></span>${esc(A.scope.names[id])}<span class="army">${st.armies[id]}</span></button>`).join('')}</div>`;
        } else if (sel) {
          attackUI = `<div class="tiny muted" style="margin-top:8px">Servono almeno 2 armate per attaccare.</div>`;
        } else {
          attackUI = `<div class="tiny muted" style="margin-top:8px">Tocca un tuo territorio per attaccare o fortificare.</div>`;
        }
        html = `<div class="action-box"><h4>⚔️ Attacco</h4>${selInfo}${attackUI}
          <button class="btn btn-primary btn-sm" style="width:100%;margin-top:12px" id="btn-end-turn">✓ Termina turno</button>
        </div>`;
      }
    }
    box.innerHTML = html;
    bindActionEvents();
  }
  function bindActionEvents() {
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    const st = A.state, p = st.current;
    on('btn-auto-setup', () => {
      const unclaimed = st.scope.territoryIds.some(id => st.owner[id] === null);
      const pool = st.scope.territoryIds.filter(id => unclaimed ? st.owner[id] === null : st.owner[id] === st.setupQueue[0]);
      if (!pool.length) return;
      const pick = pool.sort(() => Math.random() - 0.5).slice(0, 8)
        .sort((a, b) => adjacencyOf(b).size - adjacencyOf(a).size)[0];
      commit({ type: 'SETUP_PLACE', tid: pick });
    });
    on('reinforce-qty', () => {
      A.reinforceQty = +$('reinforce-qty').value;
      $('reinforce-val').textContent = A.reinforceQty;
      const b = $('btn-reinforce-here'); if (b) b.textContent = `Schiera ${A.reinforceQty} qui`;
    });
    on('btn-reinforce-here', () => {
      if (A.sel) commit({ type: 'REINFORCE', placements: [{ tid: A.sel, n: A.reinforceQty || st.reinforceLeft }] });
    });
    on('btn-auto-reinforce', () => {
      const mine = st.scope.territoryIds.filter(id => st.owner[id] === p);
      const border = mine.filter(id => [...adjacencyOf(id)].some(n => st.owner[n] !== p));
      const targets = border.length ? border : mine;
      const scored = targets.map(id => {
        const enemy = adjacencyOf(id).size ? [...adjacencyOf(id)].filter(n => st.owner[n] !== p).reduce((a, n) => a + st.armies[n], 0) : 0;
        return { id, s: enemy * 1.5 - st.armies[id] * 0.4 + Math.random() * 3 };
      }).sort((a, b) => b.s - a.s);
      const placements = [];
      let left = st.reinforceLeft;
      let i = 0;
      while (left > 0) {
        const t = scored[i % scored.length].id;
        i++;
        const n = Math.min(left, Math.max(1, Math.ceil(st.reinforceLeft / scored.length)));
        const ex = placements.find(x => x.tid === t);
        if (ex) ex.n += n; else placements.push({ tid: t, n });
        left -= n;
      }
      commit({ type: 'REINFORCE', placements });
    });
    on('conquer-qty', () => {
      A.conquerQty = +$('conquer-qty').value;
      $('conquer-val').textContent = A.conquerQty;
      const b = $('btn-conquer'); if (b) b.textContent = `Avanza con ${A.conquerQty} armate`;
    });
    on('btn-conquer', () => {
      const pc = st.pendingConquest;
      commit({ type: 'CONQUER_MOVE', from: pc.from, to: pc.to, n: +$('conquer-qty').value });
    });
    on('fortify-qty', () => {
      A.fortifyQty = +$('fortify-qty').value;
      $('fortify-val').textContent = A.fortifyQty;
    });
    on('btn-fortify-mode', () => { A.actionMode = 'fortify'; A.fortifyQty = 0; render(); });
    on('btn-cancel-mode', () => { A.actionMode = 'normal'; render(); });
    on('btn-end-turn', () => { A.actionMode = 'normal'; commit({ type: 'END_TURN' }); });
    document.querySelectorAll('[data-dice]').forEach(b => b.onclick = () => { A.dice = +b.dataset.dice; renderActions(); });
    document.querySelectorAll('[data-attack]').forEach(b => b.onclick = () => {
      const to = b.dataset.attack;
      commit({ type: 'ATTACK', from: A.sel, to, dice: A.dice || 3 });
    });
    document.querySelectorAll('[data-source]').forEach(b => b.onclick = () => {
      A.sel = b.dataset.source; A.dice = Math.min(3, st.armies[A.sel] - 1); render();
    });
  }
  function onTerritoryClick(id) {
    if (!A.state || !canAct()) return;
    const st = A.state, p = st.current;
    if (id === null) { A.sel = null; render(); return; }
    if (st.phase === 'setup') {
      commit({ type: 'SETUP_PLACE', tid: id });
      return;
    }
    if (st.pendingConquest) {
      const pc = st.pendingConquest;
      if (id === pc.to) {
        const max = st.armies[pc.from] - 1;
        commit({ type: 'CONQUER_MOVE', from: pc.from, to: pc.to, n: Math.min(max, Math.max(0, A.conquerQty || Math.floor(max * 0.6))) });
      }
      return;
    }
    if (st.phase === 'reinforce') {
      if (st.owner[id] === p && !st.mustTrade) {
        commit({ type: 'REINFORCE', placements: [{ tid: id, n: A.reinforceQty || st.reinforceLeft }] });
      } else if (st.mustTrade) toast('Devi prima scambiare un set di 3 carte', true);
      else toast('Puoi rinforzare solo i tuoi territori', true);
      return;
    }
    if (st.phase === 'attack') {
      if (A.actionMode === 'fortify') {
        if (A.sel && A.sel !== id && st.owner[A.sel] === p && st.owner[id] === p && adjacencyOf(A.sel).has(id)) {
          const max = st.armies[A.sel] - 1;
          commit({ type: 'FORTIFY', from: A.sel, to: id, n: Math.min(max, Math.max(1, A.fortifyQty || max)) });
          A.actionMode = 'normal';
        } else {
          A.sel = id; A.fortifyQty = 0; render();
        }
        return;
      }
      // Se un territorio è già selezionato e quello toccato è un obiettivo valido → attacco diretto
      if (A.sel && st.owner[A.sel] === p && st.armies[A.sel] >= 2 && st.owner[id] !== p && adjacencyOf(A.sel).has(id)) {
        commit({ type: 'ATTACK', from: A.sel, to: id, dice: A.dice || Math.min(3, st.armies[A.sel] - 1) });
        return;
      }
      A.sel = id;
      A.dice = st.owner[id] === p ? Math.min(3, Math.max(1, st.armies[id] - 1)) : 3;
      render();
    }
  }

  function renderCards() {
    const st = A.state;
    const seat = A.gameId ? A.mySeat : st.current;
    const player = st.players[seat];
    const box = $('cards-panel');
    if (!player || player.isAI) {
      box.innerHTML = `<div class="tiny muted">${activePlayer().isAI ? 'Le carte del PC sono nascoste' : 'Nessuna carta da mostrare'}</div>`;
      return;
    }
    const syms = { fante: '⚔️', cavaliere: '🐎', artiglieria: '🔫', jolly: '🃏' };
    const labels = { fante: 'Fante', cavaliere: 'Cavaliere', artiglieria: 'Artiglieria', jolly: 'Jolly' };
    const canTrade = canAct() && st.phase === 'reinforce';
    const cards = player.cards || [];
    const sel = A.tradeSel.filter(id => cards.some(c => c.id === id));
    const chosen = sel.map(id => cards.find(c => c.id === id));
    const valid = chosen.length === 3 && E.validTrade(chosen);
    box.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between">
        <span class="tiny muted">${cards.length} carte · prossimo set <b style="color:var(--gold-hi)">+${E.cardTradeValue(st)}</b></span>
        ${st.mustTrade ? '<span class="pill" style="font-size:9px;color:#fcd34d">Obbligatorio</span>' : ''}
      </div>
      <div class="cards-row">${cards.length ? cards.map(c =>
        `<button class="card-mini ${sel.includes(c.id) ? 'sel' : ''}" data-card="${esc(c.id)}" ${canTrade ? '' : 'disabled'} title="${labels[c.sym]}">
          <span>${syms[c.sym]}</span><small>${labels[c.sym]}</small></button>`).join('') : '<div class="tiny muted">Conquista un territorio per pescare una carta.</div>'}</div>
      ${canTrade && sel.length ? `<button class="btn btn-primary btn-sm" style="width:100%;margin-top:9px" id="btn-trade" ${valid ? '' : 'disabled'}>Scambia 3 carte → +${E.cardTradeValue(st)}</button>` : ''}`;
    box.querySelectorAll('[data-card]').forEach(b => b.onclick = () => {
      const id = b.dataset.card;
      A.tradeSel = A.tradeSel.includes(id) ? A.tradeSel.filter(x => x !== id) : [...A.tradeSel, id].slice(-3);
      renderCards();
    });
    const bt = $('btn-trade');
    if (bt) bt.onclick = () => {
      commit({ type: 'TRADE_CARDS', ids: A.tradeSel.slice(0, 3) });
      A.tradeSel = [];
    };
  }
  function renderLog() {
    const list = (A.state.log || []).slice(-45).reverse();
    $('log-panel').innerHTML = list.map(l =>
      `<div class="log-line ${esc(l.type)}"><span class="tiny muted">T${l.t}</span> ${esc(l.text)}</div>`).join('');
  }

  // ── Commit / AI ───────────────────────────────────────────────────────
  async function commit(move) {
    if (A.busy || !A.state || A.state.phase === 'finished') return;
    let next;
    try { next = E.applyMove(A.state, move, A.scope); }
    catch (err) { toast(err.message, true); return; }
    if (A.sel && (move.type === 'ATTACK' || move.type === 'CONQUER_MOVE') && next.owner[A.sel] !== A.state.current) A.sel = null;
    if (move.type === 'END_TURN' || move.type === 'TRADE_CARDS' || move.type === 'REINFORCE') {
      if (move.type !== 'REINFORCE') A.actionMode = 'normal';
      A.reinforceQty = 0;
    }
    if (A.gameId) {
      A.busy = true;
      try {
        await C.applyMove(A.gameId, A.state.version, next);
        A.state = next;
        render();
      } catch (err) {
        toast('Sincronizzazione: ' + err.message, true);
        const g = await C.getGame(A.gameId);
        if (g && g.state) { A.state = g.state; render(); }
      } finally { A.busy = false; }
    } else {
      A.state = next;
      saveLocal();
      render();
    }
    scheduleAI();
  }
  function scheduleAI() {
    clearTimeout(A.aiTimer);
    if (!A.state || A.state.phase === 'finished' || !activePlayer().isAI || !canAct() || A.busy) return;
    A.aiTimer = setTimeout(() => {
      if (!A.state || !activePlayer().isAI || A.busy) return;
      const move = E.aiMove(A.state, A.scope);
      if (move) commit(move);
    }, 620);
  }

  function showVictory() {
    if (A.victoryShown === A.state.version) return;
    A.victoryShown = A.state.version;
    const w = A.state.players[A.state.winner];
    const hex = colorHex(w.color);
    modal(`<span class="kicker">Fine della campagna</span>
      <h3>🏆 ${esc(w.name)} vince!</h3>
      <p class="muted">${A.state.missions ? 'Missione segreta compiuta o dominazione totale' : 'Ha conquistato tutti i territori di ' + esc(A.scope.label)}.</p>
      <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end">
        <button class="btn" id="vic-home">Torna alla home</button>
        <button class="btn btn-primary" id="vic-again">⚔️ Nuova partita</button>
      </div>`);
    const colors = ['#e2b765', '#f7dfa8', '#4ade80', '#3b82f6', '#e5484d', '#a855f7'];
    const conf = document.createElement('div'); conf.className = 'confetti';
    for (let i = 0; i < 70; i++) {
      const p = document.createElement('i');
      p.style.left = Math.random() * 100 + '%';
      p.style.background = colors[i % colors.length];
      p.style.animationDelay = Math.random() * 1.2 + 's';
      conf.append(p);
    }
    document.body.append(conf);
    setTimeout(() => conf.remove(), 4500);
    $('vic-home').onclick = () => { closeModal(); exitGame(); };
    $('vic-again').onclick = () => { closeModal(); exitGame(); show('setup'); };
  }

  function exitGame() {
    clearTimeout(A.aiTimer);
    stopRoomPoll(); stopGamePoll();
    if (A.channel) { C.removeChannel(A.channel); A.channel = null; }
    if (A.playersChannel) { C.removeChannel(A.playersChannel); A.playersChannel = null; }
    A.gameId = null; A.roomId = null; A.state = null; A.sel = null;
    A.victoryShown = null; A.battleStamp = null;
    closeModal();
    show('home'); refreshHome();
  }

  // ── Boot ──────────────────────────────────────────────────────────────
  async function boot() {
    try {
      [A.catalog, A.provNeighbors, A.crossAdj] = await Promise.all([
        S.getCatalog(), S.getProvNeighbors(), S.getCrossAdj()
      ]);
    } catch (err) { toast('Impossibile caricare i dati territoriali: ' + err.message, true); return; }
    C.init();
    C.onAuthChange(session => { A.session = session; renderAuth(); refreshHome(); });
    A.session = await C.getSession();

    $('btn-new').onclick = () => { show('setup'); renderPreview(); };
    $('btn-online').onclick = () => show('lobby');
    $('btn-tutorial').onclick = () => show('tutorial');
    document.querySelectorAll('[data-back]').forEach(b => b.onclick = () => show(b.dataset.back));
    $('tut-play').onclick = () => show('setup');
    $('btn-help').onclick = () => {
      modal(`<button class="close" onclick="document.getElementById('modal-root').innerHTML=''">✕</button>
        <span class="kicker">Regole rapide</span><h3>Come si gioca</h3>
        <ol class="tiny" style="color:#cfd8e6;line-height:1.8;padding-left:20px">
          <li><b>Piazzamento:</b> distribuisci le armate iniziali sui territori liberi, poi sui tuoi.</li>
          <li><b>Rinforzo:</b> ricevi ⌊territori/3⌋ (min 3) + bonus gruppi. Con 5+ carte scambia un set.</li>
          <li><b>Attacco:</b> fino a 3 dadi contro 2; i dadi più alti vincono, pareggio alla difesa. Dopo la conquista sposta le armate.</li>
          <li><b>Fortificazione:</b> una volta per turno, sposta armate tra due tuoi territori adiacenti.</li>
          <li><b>Vittoria:</b> elimina tutti gli avversari o Completa la missione segreta.</li>
        </ol>
        <button class="btn btn-primary" id="help-full" style="width:100%;margin-top:10px">📜 Apri il tutorial completo</button>`);
      $('help-full').onclick = () => { closeModal(); show('tutorial'); };
    };
    $('btn-exit').onclick = () => {
      modal(`<h3>Uscire dalla partita?</h3>
        <p class="muted tiny">${A.gameId ? 'La partita online resta salvata: potrai riprenderla dalla sala online con lo stesso account.' : 'La partita locale viene salvata automaticamente e potrai riprenderla dalla home.'}</p>
        <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:18px">
          <button class="btn" id="exit-cancel">Annulla</button><button class="btn btn-danger" id="exit-ok">Esci</button></div>`);
      $('exit-cancel').onclick = closeModal;
      $('exit-ok').onclick = exitGame;
    };
    $('zoom-in').onclick = () => A.map && A.map.zoomBy(1.3);
    $('zoom-out').onclick = () => A.map && A.map.zoomBy(1 / 1.3);
    $('zoom-fit').onclick = () => A.map && A.map.fit();
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { closeModal(); if (A.view === 'game' && A.actionMode === 'fortify') { A.actionMode = 'normal'; render(); } }
    });

    initSetup(); initTutorial(); initLobby(); refreshHome();
  }
  boot();
})();
