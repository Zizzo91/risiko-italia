/* ============================================================================
 * Risiko Italia — integrazione Supabase (schema dedicato `risiko_it`)
 * Auth email/password, lobby online, salvataggio stato, mosse atomiche via RPC,
 * aggiornamenti realtime tra i giocatori.
 * ========================================================================== */
(function (root) {
  'use strict';

  let client = null;
  const cfg = () => root.SUPABASE_CONFIG;

  function init() {
    if (client) return client;
    const c = cfg();
    if (!c || !root.supabase || !root.supabase.createClient) return null;
    client = root.supabase.createClient(c.url, c.anonKey, {
      db: { schema: c.schema },
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
    return client;
  }
  function sdk() { return client || init(); }

  function makeCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const buf = new Uint8Array(6);
    (root.crypto || {}).getRandomValues
      ? root.crypto.getRandomValues(buf)
      : buf.forEach((_, i) => buf[i] = Math.floor(Math.random() * 256));
    return Array.from(buf, b => alphabet[b % alphabet.length]).join('');
  }

  async function getSession() {
    const s = sdk();
    if (!s) return null;
    const { data } = await s.auth.getSession();
    return data && data.session ? data.session : null;
  }
  function onAuthChange(cb) {
    const s = sdk();
    if (!s) return { unsubscribe() {} };
    return s.auth.onAuthStateChange((_event, session) => cb(session || null));
  }
  async function signIn(email, password) {
    const s = sdk();
    if (!s) throw new Error('Supabase non disponibile');
    const { data, error } = await s.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data.session;
  }
  async function signUp(email, password, name) {
    const s = sdk();
    if (!s) throw new Error('Supabase non disponibile');
    const { data, error } = await s.auth.signUp({
      email, password,
      options: { data: { display_name: name || '' } }
    });
    if (error) throw error;
    return data;
  }
  async function signOut() {
    const s = sdk();
    if (s) await s.auth.signOut();
  }

  async function createGame(params) {
    const s = sdk();
    if (!s) throw new Error('Supabase non disponibile');
    const { data, error } = await s.rpc('create_game', {
      p_code: makeCode(),
      p_scope_level: params.scope.level,
      p_scope_key: String(params.scope.key),
      p_label: params.scope.label,
      p_player_count: params.playerCount,
      p_missions: !!params.missions,
      p_name: params.name,
      p_color: params.color,
      p_ai_count: params.aiCount
    });
    if (error) throw error;
    return { id: data, players: await getPlayers(data) };
  }

  async function joinGame(code, name, color) {
    const s = sdk();
    if (!s) throw new Error('Supabase non disponibile');
    const { data, error } = await s.rpc('join_game', {
      p_code: code.trim(), p_name: name, p_color: color
    });
    if (error) throw error;
    return { id: data, players: await getPlayers(data) };
  }

  async function startGame(gameId, state) {
    const s = sdk();
    const { error } = await s.rpc('start_game', { p_game_id: gameId, p_state: state });
    if (error) throw error;
  }

  async function applyMove(gameId, version, nextState) {
    const s = sdk();
    const { data, error } = await s.rpc('apply_move', {
      p_game_id: gameId, p_version: version, p_next_state: nextState
    });
    if (error) throw error;
    return data;
  }

  async function getGame(gameId) {
    const s = sdk();
    const { data, error } = await s.from('games').select('*').eq('id', gameId).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function getPlayers(gameId) {
    const s = sdk();
    const { data, error } = await s.from('game_players').select('*').eq('game_id', gameId).order('seat');
    if (error) throw error;
    return data || [];
  }
  async function listMyGames() {
    const s = sdk();
    const { data, error } = await s.from('games').select('*').order('updated_at', { ascending: false }).limit(40);
    if (error) throw error;
    return data || [];
  }
  async function leaveGame(gameId) {
    const s = sdk();
    const { error } = await s.rpc('leave_game', { p_game_id: gameId });
    if (error) throw error;
  }

  function subscribeGame(gameId, onUpdate) {
    const s = sdk();
    if (!s) return null;
    return s.channel('risiko-' + gameId)
      .on('postgres_changes', {
        event: 'UPDATE', schema: cfg().schema, table: 'games',
        filter: 'id=eq.' + gameId
      }, payload => onUpdate(payload.new))
      .subscribe();
  }
  function subscribePlayers(gameId, onUpdate) {
    const s = sdk();
    if (!s) return null;
    return s.channel('risiko-players-' + gameId)
      .on('postgres_changes', {
        event: '*', schema: cfg().schema, table: 'game_players',
        filter: 'game_id=eq.' + gameId
      }, () => onUpdate())
      .subscribe();
  }
  function removeChannel(ch) {
    const s = sdk();
    if (s && ch) s.removeChannel(ch);
  }

  root.RisikoCloud = {
    init, sdk, getSession, onAuthChange, signIn, signUp, signOut,
    createGame, joinGame, startGame, applyMove, getGame, getPlayers,
    listMyGames, leaveGame, subscribeGame, subscribePlayers, removeChannel, makeCode
  };
})(window);
