// Test del motore di gioco: partita completa simulated con soli AI (niente rete).
const fs = require('fs');
const path = require('path');
const E = require('../js/engine.js');

function load(p) { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', p), 'utf8')); }
const scope = load('data/scopes/regioni.json');
scope.names = Object.fromEntries(scope.territories.map(t => [t.id, t.name]));

// aggiungi adiacenze mare
const adj = Object.fromEntries(scope.territories.map(t => [t.id, new Set(scope.adj[t.id] || [])]));
for (const [a, b] of scope.sea) { adj[a].add(b); adj[b].add(a); }
scope.adj = Object.fromEntries(Object.entries(adj).map(([k, v]) => [k, [...v]]));

function run(seed, missions) {
  let s = E.createGame({
    scope, seed, missions, mode: 'ai',
    players: [
      { name: 'Rosso', color: 'rosso', isAI: true },
      { name: 'Blu', color: 'blu', isAI: true },
      { name: 'Verde', color: 'verde', isAI: true }
    ]
  });
  let moves = 0;
  while (s.phase !== 'finished' && moves < 20000) {
    const m = E.aiMove(s, scope);
    if (!m) throw new Error('AI senza mossa in fase ' + s.phase);
    try { s = E.applyMove(s, m, scope); }
    catch (err) {
      console.error('Mossa fallita', m, 'fase', s.phase, 'current', s.current, 'reinforceLeft', s.reinforceLeft,
        'territori del giocatore', s.scope.territoryIds.filter(id => s.owner[id] === s.current).length);
      throw err;
    }
    moves++;
  }
  if (s.phase !== 'finished') throw new Error('Partita non terminata dopo ' + moves + ' mosse');
  return { moves, turn: s.turn, winner: s.players[s.winner].name, cards: s.cardTrades };
}

for (const seed of [1, 42, 777, 2026]) {
  console.log('seed', seed, 'dominazione', run(seed, false));
}
console.log('missioni', run(123, true));
console.log('OK');
