/* ============================================================================
 * Risiko Italia — motore di gioco (regole classiche di Risiko)
 * Modulo puro e determinista: stato serializzabile, mosse atomiche, RNG con seed.
 * Caricabile sia nel browser (window.RisikoEngine) sia in Node per i test.
 * ========================================================================== */
(function (root) {
  'use strict';

  const PLAYER_COLORS = [
    { id: 'rosso',  name: 'Rosso',    hex: '#e5484d', soft: '#ff8a8e' },
    { id: 'blu',    name: 'Blu',      hex: '#3b82f6', soft: '#7db3ff' },
    { id: 'verde',  name: 'Verde',    hex: '#22c55e', soft: '#79e6a1' },
    { id: 'oro',    name: 'Oro',      hex: '#f59e0b', soft: '#ffd074' },
    { id: 'viola',  name: 'Viola',    hex: '#a855f7', soft: '#d3a4ff' },
    { id: 'avorio', name: 'Avorio',   hex: '#e5e7eb', soft: '#ffffff' }
  ];

  const START_ARMIES = { 2: 40, 3: 35, 4: 30, 5: 25, 6: 20 };
  const CARD_VALUES = [4, 6, 8, 10, 12, 15];
  const SYMBOLS = ['fante', 'cavaliere', 'artiglieria'];

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function fail(msg) { const e = new Error(msg); e.gameRule = true; throw e; }

  // ── RNG deterministico (mulberry32) ──────────────────────────────────
  function nextRandom(state) {
    let t = (state.rng = (state.rng + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function randInt(state, n) { return Math.floor(nextRandom(state) * n); }
  function shuffle(state, arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = randInt(state, i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function rollDie(state) { return 1 + randInt(state, 6); }

  // ── Costruzione mazzo carte ───────────────────────────────────────────
  function buildDeck(state) {
    const deck = [];
    let uid = 0;
    for (const sym of SYMBOLS) for (let i = 0; i < 14; i++) deck.push({ id: 'c' + (++uid), sym });
    deck.push({ id: 'c' + (++uid), sym: 'jolly' });
    deck.push({ id: 'c' + (++uid), sym: 'jolly' });
    return shuffle(state, deck);
  }

  function drawCard(state) {
    if (!state.deck.length) {
      if (!state.discard.length) return null;
      state.deck = shuffle(state, state.discard);
      state.discard = [];
    }
    return state.deck.pop();
  }

  // ── Missioni (adattate al numero di territori della mappa) ────────────
  function makeMissions(state, scope) { /* definita sotto */ }

  function countOwner(state, p) {
    let n = 0;
    for (const o of Object.values(state.owner)) if (o === p) n++;
    return n;
  }
  function totalArmies(state, p) {
    let n = 0;
    for (const [id, v] of Object.entries(state.armies)) if (state.owner[id] === p) n += v;
    return n;
  }
  function groupBonus(state, p, scope) {
    let bonus = 0;
    const ownedGroups = [];
    for (const g of scope.groups) {
      if (g.members.every(id => state.owner[id] === p)) {
        bonus += g.bonus;
        ownedGroups.push(g.name);
      }
    }
    return { bonus, ownedGroups };
  }
  function cardTradeValue(state) {
    return state.cardTrades < CARD_VALUES.length
      ? CARD_VALUES[state.cardTrades]
      : 15 + 5 * (state.cardTrades - CARD_VALUES.length + 1);
  }
  function validTrade(cards) {
    if (!cards || cards.length !== 3) return false;
    const syms = cards.map(c => c.sym);
    if (syms.includes('jolly')) return true;
    return new Set(syms).size === 1 || new Set(syms).size === 3;
  }
  function findTrade(hand) {
    for (let i = 0; i < hand.length - 2; i++)
      for (let j = i + 1; j < hand.length - 1; j++)
        for (let k = j + 1; k < hand.length; k++)
          if (validTrade([hand[i], hand[j], hand[k]])) return [hand[i], hand[j], hand[k]];
    return null;
  }

  // ── Creazione partita ─────────────────────────────────────────────────
  function createGame(opts) {
    const { scope, players, seed = Date.now() >>> 0, mode = 'local', missions = false } = opts;
    if (!Array.isArray(players) || players.length < 2 || players.length > 6)
      fail('Servono tra 2 e 6 giocatori');
    const state = {
      version: 1,
      seed,
      rng: seed >>> 0,
      mode,
      scope: {
        level: scope.level,
        key: scope.key,
        label: scope.label,
        territoryIds: scope.territories.map(t => t.id)
      },
      players: players.map((p, i) => ({
        id: p.id || String(i),
        name: p.name || ('Giocatore ' + (i + 1)),
        color: (PLAYER_COLORS.find(c => c.id === p.color) || PLAYER_COLORS[i]).id,
        isAI: !!p.isAI,
        userId: p.userId || null,
        eliminated: false,
        cards: []
      })),
      owner: {},
      armies: {},
      deck: [],
      discard: [],
      cardTrades: 0,
      phase: 'setup',
      turn: 1,
      current: 0,
      setupQueue: [],
      reinforceLeft: 0,
      mustTrade: false,
      conqueredThisTurn: false,
      fortifiedThisTurn: false,
      pendingConquest: null,
      lastBattle: null,
      missions: null,
      winner: null,
      log: []
    };
    for (const t of scope.territories) {
      state.owner[t.id] = null;
      state.armies[t.id] = 0;
    }
    state.deck = buildDeck(state);
    const start = START_ARMIES[players.length];
    const q = [];
    for (let i = 0; i < start; i++) for (let p = 0; p < players.length; p++) q.push(p);
    state.setupQueue = q;
    if (missions) state.missions = makeMissions(state, scope);
    log(state, `Nuova partita: ${scope.label} · ${players.length} giocatori · ${start} armate iniziali a testa`, 'system');
    return state;
  }

  function log(state, text, type = 'info') {
    state.log.push({ t: state.turn, p: state.current, text, type });
    if (state.log.length > 250) state.log.splice(0, state.log.length - 250);
  }

  function beginTurn(state, p, scope) {
    state.current = p;
    state.conqueredThisTurn = false;
    state.fortifiedThisTurn = false;
    state.pendingConquest = null;
    state.lastBattle = null;
    const base = Math.max(3, Math.floor(countOwner(state, p) / 3));
    const gb = groupBonus(state, p, scope);
    state.reinforceLeft = base + gb.bonus;
    state.phase = 'reinforce';
    state.mustTrade = state.players[p].cards.length >= 5 && !!findTrade(state.players[p].cards);
    if (gb.bonus) log(state, `${state.players[p].name}: +${base} armate + ${gb.bonus} bonus (${gb.ownedGroups.join(', ')})`, 'reinforce');
    else log(state, `${state.players[p].name}: +${base} armate`, 'reinforce');
    if (state.mustTrade) log(state, `${state.players[p].name} ha 5+ carte: deve scambiare un set prima di schierare`, 'warn');
  }

  function checkVictory(state, scope, player) {
    // Dominazione
    const alive = state.players.filter(p => !p.eliminated);
    if (alive.length === 1) {
      state.winner = state.players.indexOf(alive[0]);
      state.phase = 'finished';
      log(state, `🏆 ${alive[0].name} domina ${scope.label}!`, 'victory');
      return true;
    }
    // Missione (solo per il giocatore che ha appena agito)
    if (state.missions && player !== null && player !== undefined && missionComplete(state, scope, player)) {
      state.winner = player;
      state.phase = 'finished';
      log(state, `🏆 ${state.players[player].name} ha compiuto la sua missione segreta!`, 'victory');
      return true;
    }
    return false;
  }

  // Missioni serializzabili nello stato (senza closure), soglie tarate
  // sul numero di territori e sul numero di giocatori
  function makeMissions(state, scope) {
    const total = scope.territories.length;
    const players = state.players.length;
    const share = Math.ceil(total / players);
    const targetIdx = randInt(state, total);
    const mt = state.missionTargets = {
      target: scope.territories[targetIdx].id,
      conquerN: Math.max(Math.ceil(total * 0.4), share + Math.ceil(total * 0.2)),
      percentN: Math.ceil(total * 0.5),
      holdN: Math.max(Math.ceil(total * 0.25), share + 3)
    };
    const groupPairs = [];
    for (let i = 0; i < scope.groups.length; i++)
      for (let j = i + 1; j < scope.groups.length; j++)
        groupPairs.push([scope.groups[i], scope.groups[j]]);
    const singleGroups = scope.groups.filter(
      g => g.members.length >= Math.min(4, total) && g.members.length <= Math.max(8, Math.round(total * 0.3))
    );

    const defs = [
      { key: 'conquer_n', text: `Conquista almeno ${mt.conquerN} territori` },
      { key: 'percent', text: `Controlla almeno il 50% di tutti i territori (${mt.percentN})` },
      { key: 'hold_place', text: `Conquista e mantieni ${scope.territories[targetIdx].name} con almeno ${mt.holdN} territori` }
    ];
    if (groupPairs.length) {
      const [g1, g2] = groupPairs[randInt(state, groupPairs.length)];
      defs.push({ key: 'groups', text: `Controlla tutti i territori di ${g1.name} e ${g2.name}`, groups: [g1.members, g2.members] });
    }
    if (singleGroups.length) {
      const g = singleGroups[randInt(state, singleGroups.length)];
      defs.push({ key: 'one_group', text: `Conquista l'intero${/^[AEIOU]/i.test(g.name) ? "'" : ' '} ${g.name}`, groups: [g.members] });
    }
    const shuffled = shuffle(state, defs);
    const missions = {};
    state.players.forEach((_, p) => {
      const d = shuffled[p % shuffled.length];
      missions[p] = { key: d.key, text: d.text };
      if (d.groups) {
        state.missionGroupsByPlayer = state.missionGroupsByPlayer || {};
        state.missionGroupsByPlayer[p] = d.groups;
      }
    });
    return missions;
  }

  function missionComplete(state, scope, p) {
    const m = state.missions && state.missions[p];
    const mt = state.missionTargets || {};
    if (!m) return false;
    switch (m.key) {
      case 'conquer_n': return countOwner(state, p) >= mt.conquerN;
      case 'percent': return countOwner(state, p) >= mt.percentN;
      case 'hold_place': return state.owner[mt.target] === p && countOwner(state, p) >= mt.holdN;
      case 'groups':
      case 'one_group': {
        const groups = (state.missionGroupsByPlayer || {})[p] || [];
        return groups.length > 0 && groups.every(g => g.every(id => state.owner[id] === p));
      }
      default: return false;
    }
  }

  // ── Applicazione mossa ────────────────────────────────────────────────
  function applyMove(prevState, move, scope) {
    const s = clone(prevState);
    if (s.phase === 'finished') fail('La partita è terminata');
    const p = s.current;
    const me = s.players[p];
    s.lastBattle = null;

    const requireId = (id) => {
      if (!(id in s.owner)) fail('Territorio inesistente: ' + id);
    };
    const adjacent = (a, b) =>
      (scope.adj[a] || []).includes(b);

    switch (move.type) {
      case 'SETUP_PLACE': {
        if (s.phase !== 'setup') fail('Non è la fase di piazzamento');
        const id = move.tid;
        requireId(id);
        const setupP = s.setupQueue[0];
        if (s.current !== setupP) fail('Non è il tuo turno di piazzamento');
        const unclaimed = s.scope.territoryIds.some(t => s.owner[t] === null);
        if (unclaimed) {
          if (s.owner[id] !== null) fail('Territorio già occupato: scegli uno libero');
          s.owner[id] = setupP;
        } else if (s.owner[id] !== setupP) {
          fail('Tutti i territori sono stati assegnati: aggiungi l\'armata a un tuo territorio');
        }
        s.armies[id] += 1;
        s.setupQueue.shift();
        s.current = s.setupQueue[0] !== undefined ? s.setupQueue[0] : 0;
        log(s, `${s.players[setupP].name} piazza 1 armata`, 'setup');
        if (!s.setupQueue.length) {
          s.phase = 'reinforce';
          beginTurn(s, 0, scope);
        }
        break;
      }

      case 'TRADE_CARDS': {
        if (s.phase !== 'reinforce') fail('Carte si scambiano solo nel turno di rinforzo');
        const ids = move.ids || [];
        const cards = ids.map(id => me.cards.find(c => c.id === id));
        if (cards.some(c => !c) || new Set(ids).size !== 3) fail('Seleziona 3 carte dal tuo mazzo');
        if (!validTrade(cards)) fail('Le 3 carte non formano un set valido');
        me.cards = me.cards.filter(c => !ids.includes(c.id));
        s.discard.push(...cards);
        const gain = cardTradeValue(s);
        s.cardTrades++;
        s.reinforceLeft += gain;
        s.mustTrade = false;
        log(s, `${me.name} scambia 3 carte → +${gain} armate`, 'cards');
        break;
      }

      case 'REINFORCE': {
        if (s.phase !== 'reinforce') fail('Non è la fase di rinforzo');
        if (s.mustTrade) fail('Devi prima scambiare un set di carte');
        const placements = move.placements || [];
        if (!placements.length) fail('Nessun rinforzo');
        let total = 0;
        for (const pl of placements) {
          requireId(pl.tid);
          if (s.owner[pl.tid] !== p) fail('Puoi rinforzare solo tuoi territori');
          if (!Number.isInteger(pl.n) || pl.n < 1) fail('Quantità non valida');
          total += pl.n;
        }
        if (total > s.reinforceLeft) fail(`Hai solo ${s.reinforceLeft} armate da schierare`);
        for (const pl of placements) s.armies[pl.tid] += pl.n;
        s.reinforceLeft -= total;
        log(s, `${me.name} schiera ${total} armate`, 'reinforce');
        if (s.reinforceLeft === 0) s.phase = 'attack';
        break;
      }

      case 'ATTACK': {
        if (s.phase !== 'attack') fail('Non è la fase di attacco');
        if (s.pendingConquest) fail('Devi prima spostare le armate nel territorio conquistato');
        const { from, to } = move;
        requireId(from); requireId(to);
        if (s.owner[from] !== p) fail('Devi attaccare da un tuo territorio');
        if (s.owner[to] === p) fail('Non puoi attaccare un tuo territorio');
        if (!adjacent(from, to)) fail('I territori non sono adiacenti né collegati via mare');
        const defender = s.owner[to];
        const maxDice = Math.min(3, s.armies[from] - 1);
        if (maxDice < 1) fail('Servono almeno 2 armate per attaccare');
        const dice = move.dice || maxDice;
        if (!Number.isInteger(dice) || dice < 1 || dice > maxDice) fail('Dadi di attacco non validi');

        const tName = scope.names[to] || to;
        const fName = scope.names[from] || from;
        if (s.armies[to] === 0) {
          // Territorio neutrale senza armate: occupazione pacifica
          s.owner[to] = p;
          s.armies[from] -= 1;
          s.armies[to] = 1;
          s.conqueredThisTurn = true;
          s.pendingConquest = { from, to, mustMove: 0 };
          s.lastBattle = { from, to, attDice: [], defDice: [], attLoss: 0, defLoss: 0, conquered: true, peaceful: true };
          log(s, `${me.name} occupa ${tName} (senza difesa)`, 'attack');
          checkElimination(s, defender);
          checkVictory(s, scope, p);
          break;
        }

        const defDice = Math.min(2, s.armies[to]);
        const attRoll = [];
        for (let i = 0; i < dice; i++) attRoll.push(rollDie(s));
        const defRoll = [];
        for (let i = 0; i < defDice; i++) defRoll.push(rollDie(s));
        attRoll.sort((a, b) => b - a);
        defRoll.sort((a, b) => b - a);
        const pairs = Math.min(attRoll.length, defRoll.length);
        let attLoss = 0, defLoss = 0;
        for (let i = 0; i < pairs; i++) {
          if (attRoll[i] > defRoll[i]) defLoss++;
          else attLoss++;
        }
        s.armies[from] -= attLoss;
        s.armies[to] -= defLoss;
        const conquered = s.armies[to] <= 0;
        if (conquered) {
          s.owner[to] = p;
          s.armies[to] = dice; // trasferimento obbligatorio dei dadi usati
          s.armies[from] -= dice;
          s.conqueredThisTurn = true;
          s.pendingConquest = { from, to, mustMove: 0 };
          log(s, `${me.name} conquista ${tName}! (${attRoll.join('-')} vs ${defRoll.join('-')})`, 'conquest');
          checkElimination(s, defender);
          checkVictory(s, scope, p);
        } else {
          log(s, `${me.name} attacca ${tName}: ${attRoll.join('-')} vs ${defRoll.join('-')} (−${attLoss}/−${defLoss})`, 'attack');
        }
        s.lastBattle = { from, to, attDice: attRoll, defDice: defRoll, attLoss, defLoss, conquered, pairs };
        break;
      }

      case 'CONQUER_MOVE': {
        if (!s.pendingConquest) fail('Nessun trasferimento obbligatorio pendente');
        const { from, to, n } = move;
        if (from !== s.pendingConquest.from || to !== s.pendingConquest.to) fail('Territori non corretti');
        const max = s.armies[from] - 1;
        if (!Number.isInteger(n) || n < 0 || n > max) fail('Quantità non valida');
        s.armies[from] -= n;
        s.armies[to] += n;
        s.pendingConquest = null;
        log(s, `${me.name} avanza con ${n} armate verso ${scope.names[to] || to}`, 'attack');
        break;
      }

      case 'FORTIFY': {
        if (s.phase !== 'attack' && s.phase !== 'fortify') fail('Fase non valida per fortificare');
        if (s.pendingConquest) fail('Completa prima la conquista');
        if (s.fortifiedThisTurn) fail('Hai già fortificato in questo turno');
        const { from, to, n } = move;
        requireId(from); requireId(to);
        if (s.owner[from] !== p || s.owner[to] !== p) fail('Entrambi i territori devono essere tuoi');
        if (!adjacent(from, to)) fail('I territori non sono adiacenti');
        if (!Number.isInteger(n) || n < 1 || n > s.armies[from] - 1) fail('Quantità non valida');
        s.armies[from] -= n;
        s.armies[to] += n;
        s.fortifiedThisTurn = true;
        log(s, `${me.name} fortifica ${scope.names[to] || to} con ${n} armate`, 'fortify');
        break;
      }

      case 'END_TURN': {
        if (s.phase === 'setup') fail('Completa il piazzamento iniziale');
        if (s.pendingConquest) fail('Completa prima la conquista');
        if (s.reinforceLeft > 0) fail(`Schiera ancora ${s.reinforceLeft} armate prima di terminare`);
        if (s.mustTrade) fail('Devi scambiare un set di carte');
        if (s.conqueredThisTurn) {
          const card = drawCard(s);
          if (card) {
            me.cards.push(card);
            log(s, `${me.name} conquista una carta (${card.sym})`, 'cards');
          }
        }
        checkVictory(s, scope, p);
        if (s.phase === 'finished') break;
        let next = p;
        for (let k = 1; k <= s.players.length; k++) {
          next = (p + k) % s.players.length;
          if (!s.players[next].eliminated) break;
        }
        if (next <= p) s.turn++;
        beginTurn(s, next, scope);
        break;
      }

      default: fail('Mossa sconosciuta: ' + move.type);
    }
    s.version = prevState.version + 1;
    return s;
  }

  function checkElimination(s, victim) {
    if (victim === null || victim === undefined) return;
    if (victim === s.current || s.players[victim].eliminated) return;
    if (countOwner(s, victim) > 0) return;
    s.players[victim].eliminated = true;
    const cards = s.players[victim].cards;
    if (cards.length) {
      s.players[s.current].cards.push(...cards);
      s.players[victim].cards = [];
      log(s, `${s.players[victim].name} è eliminato: ${cards.length} carte passano a ${s.players[s.current].name}`, 'elimination');
    } else {
      log(s, `${s.players[victim].name} è eliminato!`, 'elimination');
    }
  }

  // ── Stato derivato per l'UI ───────────────────────────────────────────
  function derive(state, scope) {
    const territoryCount = {};
    const armyCount = {};
    for (const p of state.players) { territoryCount[p.id] = 0; armyCount[p.id] = 0; }
    for (const [id, owner] of Object.entries(state.owner)) {
      if (owner !== null) {
        const key = state.players[owner].id;
        territoryCount[key]++;
        armyCount[key] += state.armies[id];
      }
    }
    const bonuses = {};
    for (let p = 0; p < state.players.length; p++) bonuses[state.players[p].id] = groupBonus(state, p, scope);
    return { territoryCount, armyCount, bonuses, cardTradeValue: cardTradeValue(state) };
  }

  // ── Intelligenza artificiale ──────────────────────────────────────────
  function aiMove(state, scope) {
    const p = state.current;
    const me = state.players[p];
    if (state.phase === 'setup') {
      const free = state.scope.territoryIds.filter(id => state.owner[id] === null);
      const pool = free.length ? free : state.scope.territoryIds.filter(id => state.owner[id] === p);
      if (!pool.length) return null;
      const scored = pool.map(id => {
        const frontier = (scope.adj[id] || []).filter(n => state.owner[n] !== p).length;
        return { id, score: frontier * 2 + (scope.adj[id] || []).length + nextRandom(state) * 3 };
      });
      scored.sort((a, b) => b.score - a.score);
      return { type: 'SETUP_PLACE', tid: scored[0].id };
    }

    if (state.phase === 'reinforce') {
      if (state.mustTrade) {
        const t = findTrade(me.cards);
        if (t) return { type: 'TRADE_CARDS', ids: t.map(c => c.id) };
      }
      if (state.reinforceLeft > 0) {
        const mine = state.scope.territoryIds.filter(id => state.owner[id] === p);
        const border = mine.filter(id => (scope.adj[id] || []).some(n => state.owner[n] !== p));
        const targets = border.length ? border : mine;
        // distribuisci sul fronte più minacciato / più utile
        const score = id => {
          const nbs = scope.adj[id] || [];
          const enemyArmies = nbs.filter(n => state.owner[n] !== p).reduce((a, n) => a + state.armies[n], 0);
          const myArmies = state.armies[id];
          return enemyArmies * 1.4 + nbs.length * 2 - myArmies * 0.5 + nextRandom(state) * 4;
        };
        targets.sort((a, b) => score(b) - score(a));
        const n = Math.min(state.reinforceLeft, Math.max(1, Math.ceil(state.reinforceLeft / 2)));
        return { type: 'REINFORCE', placements: [{ tid: targets[0], n }] };
      }
      return { type: 'END_TURN' };
    }

    if (state.pendingConquest) {
      const { from, to } = state.pendingConquest;
      const n = Math.min(Math.max(0, state.armies[from] - 1), Math.max(2, Math.floor(state.armies[from] * 0.6)));
      return { type: 'CONQUER_MOVE', from, to, n };
    }

    if (state.phase === 'attack') {
      // valuta tutte le coppie attaccabili
      const candidates = [];
      for (const from of state.scope.territoryIds) {
        if (state.owner[from] !== p || state.armies[from] < 2) continue;
        for (const to of (scope.adj[from] || [])) {
          if (state.owner[to] === p) continue;
          const d = state.armies[to];
          const dice = Math.min(3, state.armies[from] - 1);
          if (d === 0) {
            candidates.push({ from, to, dice: 1, score: 120 + nextRandom(state) * 5 });
            continue;
          }
          // probabilità approssimativa di vincere lo scontro (attacco vs difesa)
          const pWin = dice === 3 ? (d >= 2 ? 0.66 : 0.85)
            : dice === 2 ? (d >= 2 ? 0.46 : 0.74)
            : (d >= 2 ? 0.25 : 0.60);
          const ratio = (state.armies[from] - 1) / Math.max(1, d);
          const score = pWin * 60 + Math.min(ratio, 5) * 12 - Math.min(d, 20) * 1.2 + nextRandom(state) * 12;
          if (pWin > 0.4 && ratio >= 1.6) candidates.push({ from, to, dice, score });
        }
      }
      if (candidates.length) {
        candidates.sort((a, b) => b.score - a.score);
        const best = candidates[0];
        if (best.score > 42) return { type: 'ATTACK', from: best.from, to: best.to, dice: best.dice };
      }
      if (!state.fortifiedThisTurn) {
        const mine = state.scope.territoryIds.filter(id => state.owner[id] === p);
        const safe = mine.filter(id => (scope.adj[id] || []).every(n => state.owner[n] === p) && state.armies[id] > 1);
        const front = mine.filter(id => (scope.adj[id] || []).some(n => state.owner[n] !== p));
        if (safe.length && front.length) {
          const from = safe.sort((a, b) => state.armies[b] - state.armies[a])[0];
          const to = front.sort((a, b) =>
            ((scope.adj[b] || []).filter(n => state.owner[n] !== p).length) -
            ((scope.adj[a] || []).filter(n => state.owner[n] !== p).length))[0];
          if (from !== to && (scope.adj[from] || []).includes(to)) {
            return { type: 'FORTIFY', from, to, n: state.armies[from] - 1 };
          }
        }
      }
      return { type: 'END_TURN' };
    }
    return null;
  }

  const API = {
    PLAYER_COLORS, START_ARMIES, CARD_VALUES, SYMBOLS,
    createGame, applyMove, aiMove, derive,
    countOwner, totalArmies, groupBonus, cardTradeValue, validTrade, findTrade,
    missionComplete, clone, nextRandom
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.RisikoEngine = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
