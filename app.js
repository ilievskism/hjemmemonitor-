/* Familie – familie-app for gamle iPader og telefoner.
 * Hjemme-iPaden er «hub»: den lagrer alt og videresender meldinger. Andre enheter kobler seg til den med PeerJS.
 * Skrevet for Safari 12 (iOS 12): ingen ?. eller ??, ingen ES-moduler.
 */
(function () {
  'use strict';

  // =========================================================== Hjelpere
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const pad = n => (n < 10 ? '0' : '') + n;
  const hhmm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const enc = encodeURIComponent;
  const show = (el, on) => { if (el) el.classList[on ? 'remove' : 'add']('hide'); };
  function rid(n) {
    const a = 'abcdefghijkmnpqrstuvwxyz23456789', r = new Uint8Array(n);
    crypto.getRandomValues(r);
    let s = ''; for (let i = 0; i < n; i++) s += a[r[i] % 32];
    return s;
  }
  let toastT;
  function toast(msg, ms) { const t = $('toast'); t.textContent = msg; show(t, true); clearTimeout(toastT); toastT = setTimeout(() => show(t, false), ms || 2800); }
  const BASE = location.href.split('#')[0];
  const IS_IOS12 = /OS 1[0-2]_/.test(navigator.userAgent) && /iPad|iPhone|iPod/.test(navigator.userAgent);

  // =========================================================== Lagring
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('fa.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('fa.' + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem('fa.' + k); } catch (e) {} }
  };
  // Liten nøkkel/verdi-lagring i IndexedDB (plass til bilder). Faller tilbake til localStorage.
  const DB = (function () {
    let dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(res => {
        try {
          const r = indexedDB.open('familie', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('kv');
          r.onsuccess = () => res(r.result);
          r.onerror = () => res(null);
        } catch (e) { res(null); }
      });
      return dbp;
    }
    function tx(mode, fn) {
      return open().then(db => new Promise(res => {
        if (!db) return res(fn(null));
        try { const t = db.transaction('kv', mode); const out = fn(t.objectStore('kv')); t.oncomplete = () => res(out && out.result !== undefined ? out.result : null); t.onerror = () => res(null); }
        catch (e) { res(null); }
      }));
    }
    return {
      get: k => tx('readonly', s => s ? s.get(k) : { result: LS.get('kv.' + k, null) }),
      set: (k, v) => tx('readwrite', s => { if (s) s.put(v, k); else LS.set('kv.' + k, v); }),
      del: k => tx('readwrite', s => { if (s) s.delete(k); else LS.del('kv.' + k); })
    };
  })();

  // =========================================================== Konfig og felles tilstand
  // CFG: denne enheten. S: familiens data (kommer fra hub).
  let CFG = LS.get('cfg', null);     // { fam, dev, member, hub, lang, sender }
  let S = null;
  const lang = () => (CFG && CFG.lang) || LS.get('lang', 'no');
  const L = (no, mk) => (lang() === 'mk' && mk ? mk : no);

  const ROLES = { adult: ['Voksen', 'Возрасен'], kid: ['Barn', 'Дете'], grand: ['Besteforelder', 'Баба/дедо'], home: ['Hjemme (iPad)', 'Дома (iPad)'] };
  const EMOJI = ['👨', '👩', '🧔', '👱‍♀️', '👧', '👦', '🧒', '👶', '👵', '👴', '🏠', '🐶', '🦁', '🐼', '🦊', '🐱', '🦄', '🐸', '🐯', '🐻', '⚽️', '🌸'];
  const COLORS = ['#ffd9c9', '#cfe3ff', '#d6f3df', '#ffeab3', '#ead7ff', '#ffd1e3', '#c9f1f1', '#e7e7e7'];
  const memberById = id => (S && S.members.find(m => m.id === id)) || null;
  const me = () => (CFG ? memberById(CFG.member) : null);
  const isAdult = m => !!m && (m.role === 'adult' || m.role === 'grand');
  const amAdult = () => isAdult(me());
  const isHomeDevice = () => { const m = me(); return !!m && m.role === 'home'; };
  const kids = () => (S ? S.members.filter(m => m.role === 'kid') : []);
  const avHtml = (m, dot) => '<span class="av" style="background:' + esc((m && m.color) || '#eee') + '">' + esc((m && m.av) || '🙂') +
    (dot ? '<i class="dot"></i>' : '') + '</span>';
  const nm = m => (m ? m.name : L('Ukjent', 'Непознат'));

  function newMember(name, role, av, lng, i) {
    return { id: rid(6), name: name, role: role, av: av, color: COLORS[(i || 0) % COLORS.length], lang: lng || 'no', topic: 'fa-' + rid(14) };
  }
  function newState(famName, members) {
    return { v: 1, fam: { name: famName }, members: members, lists: { shop: [], todo: [] }, events: [], stars: {}, starLog: [], msgs: [],
      hubcfg: { vakt: false, motionOn: true, motionSens: 5, soundOn: true, soundSens: 5, night: true, stopId: '', stopName: '', lat: 59.9139, lon: 10.7522, place: 'Oslo', lastAlert: 0 } };
  }

  // =========================================================== Endringer (ops) – brukes likt på hub og klienter
  function upsert(arr, obj) { const i = arr.findIndex(x => x.id === obj.id); if (i < 0) arr.push(obj); else arr[i] = Object.assign({}, arr[i], obj); }
  function applyOp(op) {
    if (!S) return;
    switch (op.k) {
      case 'fam': S.fam.name = op.name; break;
      case 'member.put': upsert(S.members, op.m); break;
      case 'member.del': S.members = S.members.filter(m => m.id !== op.id); break;
      case 'item.put': { const Lst = S.lists[op.list] || (S.lists[op.list] = []); const i = Lst.findIndex(x => x.id === op.it.id);
        if (i < 0) Lst.unshift(op.it); else Lst[i] = Object.assign({}, Lst[i], op.it); break; }
      case 'item.del': S.lists[op.list] = (S.lists[op.list] || []).filter(x => x.id !== op.id); break;
      case 'item.clear': S.lists[op.list] = (S.lists[op.list] || []).filter(x => !x.done); break;
      case 'event.put': upsert(S.events, op.e); S.events.sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99'))); break;
      case 'event.del': S.events = S.events.filter(e => e.id !== op.id); break;
      case 'star': {
        if (S.starLog.some(x => x.id === op.id)) break;
        const st = S.stars[op.kid] || (S.stars[op.kid] = { n: 0, goal: 20, prize: '' });
        st.n = Math.max(0, st.n + op.d);
        S.starLog.unshift({ id: op.id, kid: op.kid, d: op.d, why: op.why || '', by: op.by, at: op.at });
        S.starLog = S.starLog.slice(0, 200); break;
      }
      case 'starcfg': { const st = S.stars[op.kid] || (S.stars[op.kid] = { n: 0, goal: 20, prize: '' });
        st.goal = Math.max(1, +op.goal || 20); st.prize = op.prize || ''; if (op.reset) st.n = 0; break; }
      case 'msg': if (!S.msgs.some(x => x.id === op.m.id)) { S.msgs.push(op.m); if (S.msgs.length > 500) S.msgs = S.msgs.slice(-500); } break;
      case 'hubcfg': Object.assign(S.hubcfg, op.c); break;
    }
  }
  let saveT;
  function saveState() { clearTimeout(saveT); saveT = setTimeout(() => DB.set('state', JSON.stringify(S)), 400); }

  // Alle endringer går hit
  function doOp(op) {
    op.at = op.at || Date.now(); op.by = op.by || (CFG && CFG.member);
    if (CFG.hub) { hubOp(op); return; }
    const img = op.img;
    if (img) { IMG[op.m.id] = img; DB.set('img:' + op.m.id, img); }
    op.uid = rid(10);
    const local = Object.assign({}, op); delete local.img;
    applyOp(local); saveState(); render();
    // Endringen ligger i kø til hjemme-iPaden har bekreftet den, så ingenting går tapt hvis forbindelsen faller
    NET.queue.push(op); LS.set('queue', NET.queue.slice(-60));
    sendObj(NET.hub, { t: 'op', op: op });
  }
  function ackOp(op) {
    if (!op || !op.uid || !NET.queue.length) return;
    const n = NET.queue.length; NET.queue = NET.queue.filter(x => x.uid !== op.uid);
    if (NET.queue.length !== n) LS.set('queue', NET.queue);
  }

  // =========================================================== Nett (PeerJS)
  const NET = { peer: null, hub: null, conns: {}, online: [], queue: LS.get('queue', []), retryT: null };
  const peerIdOf = dev => 'fa' + CFG.fam + (dev === 'hub' ? 'hub' : 'd' + dev);
  const IMG = {};   // bildebuffer i minnet
  const SESSION = rid(6);   // ny for hver gang appen åpnes – så en «våknet» telefon blir ringt på nytt

  // Store meldinger deles opp i biter, så de kommer gjennom i gamle Safari
  // iOS 12 (gammel WebRTC) mister meldinger over ca. 16 KB – hold bitene godt under (tegn kan bli 2–3 byte og escapes)
  const CH = 3000, partial = {};
  function sendObj(conn, obj) {
    if (!conn || !conn.open) return false;
    const s = JSON.stringify(obj);
    try {
      if (s.length <= CH) conn.send('1' + s);
      else { const id = rid(6), n = Math.ceil(s.length / CH); for (let i = 0; i < n; i++) conn.send('c' + id + '|' + i + '|' + n + '|' + s.substr(i * CH, CH)); }
      return true;
    } catch (e) { return false; }
  }
  function recvRaw(raw, cb) {
    if (typeof raw !== 'string') return;
    if (raw[0] === '1') { let o; try { o = JSON.parse(raw.slice(1)); } catch (e) { return; } cb(o); return; }
    if (raw[0] === 'c') {
      const p = raw.slice(1).split('|'), id = p[0], i = +p[1], n = +p[2], body = p.slice(3).join('|');
      const P = partial[id] || (partial[id] = { got: 0, parts: [] });
      if (P.parts[i] === undefined) { P.parts[i] = body; P.got++; }
      if (P.got === n) { delete partial[id]; let o; try { o = JSON.parse(P.parts.join('')); } catch (e) { return; } cb(o); }
    }
  }

  function loadScript(urls, test) {
    return new Promise(resolve => {
      let i = 0;
      (function next() {
        if (test()) return resolve(true);
        if (i >= urls.length) return resolve(false);
        const s = document.createElement('script'); s.src = urls[i++];
        s.onload = () => (test() ? resolve(true) : next());
        s.onerror = () => { s.parentNode.removeChild(s); next(); };
        document.head.appendChild(s);
      })();
    });
  }
  const loadPeer = () => loadScript([
    'https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.3.2/peerjs.min.js',
    'https://cdn.jsdelivr.net/npm/peerjs@1.3.2/dist/peerjs.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.2.0/peerjs.min.js'
  ], () => typeof window.Peer === 'function');
  const loadQR = () => loadScript([
    'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
    'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js'
  ], () => typeof window.QRCode === 'function');

  function startPeer() {
    if (typeof window.Peer !== 'function') { setNet(false, L('Ingen nett', 'Нема мрежа')); return; }
    const myId = peerIdOf(CFG.hub ? 'hub' : CFG.dev);
    const p = new Peer(myId, { debug: 0 });
    NET.peer = p;
    const restart = ms => {
      if (NET.peer !== p) return;
      NET.peer = null; NET.hub = null;
      try { p.destroy(); } catch (e) {}
      setNet(false); clearTimeout(NET.retryT); NET.retryT = setTimeout(startPeer, ms);
    };
    p.on('open', () => { if (CFG.hub) { setNet(true); pushPresence(); } else connectHub(); });
    p.on('connection', conn => { if (CFG.hub) hubAccept(conn); });
    p.on('call', onIncomingCall);
    p.on('disconnected', () => {
      setNet(false);
      setTimeout(() => { if (NET.peer !== p || p.destroyed) return; try { p.reconnect(); } catch (e) { restart(3000); } }, 800);
      setTimeout(() => { if (NET.peer === p && p.disconnected) restart(2000); }, 15000);
    });
    p.on('error', e => {
      if (e.type === 'peer-unavailable') { NET.miss = (NET.miss || 0) + 1; if (NET.miss >= 2 && !S) show($('joinFix'), true); }
      if (e.type === 'peer-unavailable') { setNet(false, L('Hjemme-iPaden er ikke på', 'Домашниот iPad не е вклучен')); clearTimeout(NET.retryT); NET.retryT = setTimeout(connectHub, 10000); }
      else if (e.type === 'unavailable-id') restart(12000);
      else if (/network|server-error|socket-error|socket-closed/.test(e.type)) restart(10000);
    });
  }

  // ---------- Hub-siden
  function hubAccept(conn) {
    conn.on('data', raw => recvRaw(raw, m => hubMsg(conn, m)));
    const gone = () => { if (conn._dev && NET.conns[conn._dev] === conn) { delete NET.conns[conn._dev]; pushPresence(); } };
    conn.on('close', gone); conn.on('error', gone);
  }
  function hubMsg(conn, m) {
    if (m.t === 'hello') {
      conn._dev = String(m.dev || ''); conn._member = String(m.member || ''); conn._sess = String(m.sess || rid(4)); conn._name = String(m.name || '').slice(0, 30);
      const old = NET.conns[conn._dev]; if (old && old !== conn) { try { old.close(); } catch (e) {} }
      NET.conns[conn._dev] = conn;
      sendObj(conn, { t: 'state', s: S });
      pushPresence(); return;
    }
    if (!conn._dev) return;
    if (m.t === 'op' && m.op) hubOp(m.op);
    else if (m.t === 'ping') sendObj(conn, { t: 'pong' });
    else if (m.t === 'testpush') {
      const tm = memberById(m.member);
      if (tm) ntfy(tm.topic, tm.lang === 'mk' ? 'Тест од домашниот iPad' : 'Test fra hjemme-iPaden', tm.lang === 'mk' ? 'Известувањата работат 🎉' : 'Varslene virker 🎉 Nå kan barna ringe deg.', { tags: 'tada', hash: openLink(tm.id) })
        .then(how => { toast('ntfy: ' + how, 8000); sendObj(conn, { t: 'testres', how: how }); });
    }
    else if (m.t === 'iam') { conn._member = String(m.member || ''); if (m.name !== undefined) conn._name = String(m.name || '').slice(0, 30); if (m.sleep !== undefined) conn._sleep = !!m.sleep; pushPresence(); }
    else if (m.t === 'relay') deliver(m.to, Object.assign({}, m.msg, { fromDev: conn._dev }));
    else if (m.t === 'img') DB.get('img:' + m.id).then(d => { if (d) sendObj(conn, { t: 'imgdata', id: m.id, d: d }); });
    else if (m.t === 'watch') startWatchFor(conn._dev, conn._member, m.cam);
  }
  function hubOp(op) {
    if (op.k === 'msg' && op.img) { IMG[op.m.id] = op.img; DB.set('img:' + op.m.id, op.img); op = Object.assign({}, op); delete op.img; }
    applyOp(op); saveState(); broadcast({ t: 'op', op: op }); render();
  }
  function broadcast(obj) { Object.keys(NET.conns).forEach(d => sendObj(NET.conns[d], obj)); }
  function deliver(dev, msg) { if (dev === 'hub') { handleRelay(msg); return; } const c = NET.conns[dev]; if (c) sendObj(c, { t: 'relay', msg: msg }); }
  function pushPresence() {
    NET.online = [{ dev: 'hub', member: CFG.member, sess: SESSION, name: LS.get('devName', ''), sleep: SLEEP.on }].concat(Object.keys(NET.conns).map(d => ({ dev: d, member: NET.conns[d]._member, sess: NET.conns[d]._sess, name: NET.conns[d]._name || '', sleep: !!NET.conns[d]._sleep })));
    broadcast({ t: 'presence', online: NET.online });
    onPresence();
  }

  // ---------- Klient-siden
  function connectHub() {
    if (!NET.peer || NET.peer.destroyed) return;
    const c = NET.peer.connect(peerIdOf('hub'), { reliable: true, serialization: 'json' });
    setNet(false, L('Leter etter hjemme-iPaden …', 'Се бара домашниот iPad …'));
    const hang = setTimeout(() => {
      if (NET.hub === c || c.open) return;
      try { c.close(); } catch (e) {}
      setNet(false, L('Fant iPaden, men fikk ikke forbindelse. Prøver igjen …', 'Нема врска со iPad. Се обидува пак …'));
      clearTimeout(NET.retryT); NET.retryT = setTimeout(connectHub, 3000);
    }, 15000);
    c.on('open', () => {
      clearTimeout(hang); NET.miss = 0; show($('joinFix'), false);
      NET.hub = c; setNet(true);
      sendObj(c, { t: 'hello', dev: CFG.dev, member: CFG.member || '', sess: SESSION, name: LS.get('devName', '') });
      if (SLEEP.on) sendObj(c, { t: 'iam', member: CFG.member, sleep: true });
      NET.queue.forEach(op => sendObj(c, { t: 'op', op: op }));
      NET.lastPong = Date.now();
    });
    c.on('data', raw => recvRaw(raw, clientMsg));
    const lost = () => { if (NET.hub === c) { NET.hub = null; NET.online = []; setNet(false); onPresence(); clearTimeout(NET.retryT); NET.retryT = setTimeout(connectHub, 5000); } };
    c.on('close', lost); c.on('error', lost);
  }
  function clientMsg(m) {
    if (m.t === 'state') {
      S = m.s; saveState();
      show($('setup'), false);
      const mm = me(); if (mm && !LS.get('langChosen', false) && CFG.lang !== mm.lang) { CFG.lang = mm.lang || 'no'; LS.set('cfg', CFG); }
      if (!CFG.member || !memberById(CFG.member)) openWho(); else afterMember();
      render();
    } else if (m.t === 'op') { ackOp(m.op); applyOp(m.op); saveState(); render(); }
    else if (m.t === 'pong') NET.lastPong = Date.now();
    else if (m.t === 'testres') { $('nDiag').textContent = L('iPaden sier: ', 'iPad: ') + String(m.how); show($('nDiag'), true); }
    else if (m.t === 'presence') { NET.online = m.online || []; onPresence(); }
    else if (m.t === 'relay') handleRelay(m.msg);
    else if (m.t === 'imgdata') { IMG[m.id] = m.d; DB.set('img:' + m.id, m.d); fillImgs(); }
  }
  // Hjerteslag: oppdager raskt om hjemme-iPaden har forsvunnet (Safari merker det ellers sent)
  setInterval(() => {
    if (!CFG || CFG.hub || !NET.hub) return;
    sendObj(NET.hub, { t: 'ping' });
    if (Date.now() - (NET.lastPong || 0) > 40000) { const c = NET.hub; NET.hub = null; try { c.close(); } catch (e) {} NET.online = []; setNet(false); onPresence(); clearTimeout(NET.retryT); NET.retryT = setTimeout(connectHub, 2000); }
  }, 15000);
  function wake() {
    if (!CFG || !NET.peer) return;
    if (NET.peer.disconnected && !NET.peer.destroyed) { try { NET.peer.reconnect(); } catch (e) {} }
    else if (!CFG.hub && !NET.hub) { clearTimeout(NET.retryT); connectHub(); }
    else if (!CFG.hub && NET.hub) sendObj(NET.hub, { t: 'ping' });
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.addEventListener('pageshow', wake);
  window.addEventListener('focus', wake);
  function relay(dev, msg) {
    if (CFG.hub) deliver(dev, Object.assign({}, msg, { fromDev: 'hub' }));
    else sendObj(NET.hub, { t: 'relay', to: dev, msg: msg });
  }
  function setNet(on, txt) {
    NET.netState = [on, txt];
    const js = $('joinStatus');
    if (js) { js.textContent = txt || (on ? L('Tilkoblet – henter familien …', 'Поврзано – се вчитува …') : L('Kobler til …', 'Се поврзува …')); $('joinCode').textContent = CFG ? L('Familiekode: ', 'Код: ') + CFG.fam : ''; }
    const d = $('netDot'); d.className = on ? 'on' : '';
    d.querySelector('span').textContent = txt || (on ? (CFG && CFG.hub ? L('Hjemme-iPad', 'Домашен iPad') : L('Tilkoblet', 'Поврзано')) : L('Ikke tilkoblet', 'Не е поврзано'));
    const b = $('banner');
    if (!on && CFG && !CFG.hub && S) { b.textContent = L('Får ikke kontakt med hjemme-iPaden. Endringer lagres og sendes når den er tilbake.', 'Нема врска со домашниот iPad. Промените ќе се испратат кога ќе се врати.'); show(b, true); }
    else show(b, false);
  }
  const onlineMembers = () => NET.online.map(o => o.member);
  function onPresence() {
    if (CALL && CALL.role === 'caller' && CALL.state === 'ringing') devicesFor(CALL.member).forEach(placeCall);
    renderHome();
  }

  // =========================================================== Varsler (ntfy)
  async function ntfy(topic, title, msg, opt) {
    opt = opt || {};
    const q = 'title=' + enc(title) + '&tags=' + (opt.tags || 'house') + '&priority=' + (opt.p || 3) + '&click=' + enc(BASE + (opt.hash || ''));
    let e1 = '';
    try {
      const r = await fetch('https://ntfy.sh/' + topic + '?' + q, { method: 'POST', body: msg });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return 'ok';
    } catch (e) {
      e1 = String(e && e.message || e);
      const g = '/publish?message=' + enc(msg) + '&' + q;
      try { await fetch('https://ntfy.sh/' + topic + g, { mode: 'no-cors' }); return 'get (' + e1 + ')'; }
      catch (e2) {
        // iOS 12 klarer ikke https mot ntfy.sh – send som vanlig http-bilde
        return await new Promise(res => {
          const img = new Image(), t = setTimeout(() => res('http, ingen svar (' + e1 + ')'), 8000);
          img.onload = img.onerror = () => { clearTimeout(t); res('http sendt (' + e1 + ' / ' + String(e2 && e2.message || e2) + ')'); };
          img.src = 'http://ntfy.sh/' + topic + g;
        });
      }
    }
  }
  const openLink = (id, view) => '#join-' + CFG.fam + '-' + id + (view ? '-' + view : '');
  function pushTo(ids, title, msg, opt) {
    ids.forEach(id => { const m = memberById(id); if (m && m.topic) ntfy(m.topic, title, msg, Object.assign({}, opt || {}, { hash: openLink(id, opt && opt.view) })); });
  }

  // =========================================================== Kamera/mikrofon på iPadene
  let DEVSTREAM = null, AC = null;
  function unlockAudio() {
    if (!AC) { const A = window.AudioContext || window.webkitAudioContext; if (A) { try { AC = new A(); } catch (e) {} } }
    if (AC && AC.state === 'suspended' && AC.resume) AC.resume();
  }
  document.addEventListener('touchend', unlockAudio, true);
  document.addEventListener('click', unlockAudio, true);

  // «Speil» på iPadene: et lite vindu der barna ser seg selv
  function updSelf() {
    const w = $('selfWrap'); if (!w) return;
    const on = !!DEVSTREAM && isHomeDevice() && !CALL && !SLEEP.on && LS.get('selfView', true) && VIEW === 'home' && $('settings').classList.contains('hide');
    show($('sleepBtn'), !!DEVSTREAM && isHomeDevice());
    if (on && $('selfView').srcObject !== DEVSTREAM) { $('selfView').srcObject = DEVSTREAM; $('selfView').play().catch(() => {}); }
    show(w, on);
  }
  $('selfWrap').onclick = () => $('selfWrap').classList.toggle('big');
  $('devNameIn').onchange = e => {
    LS.set('devName', e.target.value.trim().slice(0, 30));
    if (CFG.hub) pushPresence(); else sendObj(NET.hub, { t: 'iam', member: CFG.member, name: LS.get('devName', '') });
    toast(L('Navnet er lagret', 'Името е зачувано'));
  };
  $('selfChk').onchange = e => { LS.set('selfView', e.target.checked); updSelf(); };
  async function startDeviceMedia() {
    try {
      DEVSTREAM = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15, max: 20 } },
        audio: { echoCancellation: true }
      });
      const v = $('camLocal'); v.srcObject = DEVSTREAM; v.play().catch(() => {});
      updSelf();
      if (CFG.hub) startMonitor();
    } catch (e) { toast(L('Fikk ikke bruke kamera/mikrofon: ', 'Нема пристап до камера: ') + (e.name || e), 6000); }
  }
  async function getLocalStream(video) {
    if (DEVSTREAM) { DEVSTREAM.getTracks().forEach(t => { t.enabled = true; }); return DEVSTREAM; }
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: video ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false
    });
  }

  // Safari får ofte lyden før bildet og oppdaterer ikke alltid videovinduet – koble på nytt når video kommer
  function bindStream(v, s, onVideo) {
    const rebind = () => { v.srcObject = null; v.srcObject = s; const p = v.play(); if (p && p.catch) p.catch(() => show($('callTap'), true)); };
    v.srcObject = s; const p0 = v.play(); if (p0 && p0.catch) p0.catch(() => show($('callTap'), true));
    if (s.addEventListener) s.addEventListener('addtrack', rebind);
    const check = () => { if (onVideo) onVideo(v.videoWidth > 0); };
    v.onloadedmetadata = check; v.onresize = check;
    [800, 2000, 4000, 8000].forEach(ms => setTimeout(() => { if (v.srcObject === s && s.getVideoTracks().length && !v.videoWidth) rebind(); check(); }, ms));
  }

  // =========================================================== Samtaler
  let CALL = null;   // { cid, role:'caller'|'callee'|'watch', member, video, state, calls:{dev:mc}, mc, peerDev, local, timer }
  function devicesFor(memberId) {
    const m = memberById(memberId);
    const homeIds = S.members.filter(x => x.role === 'home').map(x => x.id);
    const targets = m && (m.role === 'kid' || m.role === 'home') ? homeIds : [memberId];
    return NET.online.filter(o => targets.indexOf(o.member) >= 0 && o.dev !== (CFG.hub ? 'hub' : CFG.dev));
  }
  function pushTargets(memberId) {
    const m = memberById(memberId);
    if (m && (m.role === 'kid' || m.role === 'home')) return [];
    return [memberId];
  }
  async function startCall(memberId, video) {
    if (CALL || !NET.peer) { if (!NET.peer) toast(L('Ikke koblet til ennå', 'Сè уште не е поврзано')); return; }
    CALL = { cid: rid(8), role: 'caller', member: memberId, video: video, state: 'ringing', calls: {} };
    callUI();
    try { CALL.local = await getLocalStream(video); }
    catch (e) { endCall(L('Fikk ikke bruke mikrofon/kamera', 'Нема пристап до микрофон/камера')); return; }
    if (!CALL) return;
    showLocal();
    const devs = devicesFor(memberId);
    devs.forEach(placeCall);
    const who = nm(me());
    pushTo(pushTargets(memberId), L(who + ' ringer deg', who + ' те повикува'), L('Trykk for å svare', 'Притисни за да одговориш'), { tags: 'telephone_receiver', p: 5 });
    setCallStatus(devs.length ? L('Ringer …', 'Ѕвони …') : L('Varsel sendt – venter på at de åpner appen …', 'Известување испратено – се чека …'));
    ringtone(true, true);
    CALL.timer = setTimeout(() => { if (CALL && CALL.state !== 'live') endCall(L('Ingen svarte', 'Никој не одговори')); }, 120000);
  }
  function placeCall(o) {
    const A = CALL, dev = o.dev, key = dev + ':' + (o.sess || '');
    if (!A || A.calls[key] || !A.local || !NET.peer || A.state === 'live') return;
    // En eldre (sovende) økt på samme enhet legges på før vi ringer den nye
    Object.keys(A.calls).forEach(k => { if (k.split(':')[0] === dev) { try { A.calls[k].close(); } catch (e) {} delete A.calls[k]; } });
    const mc = NET.peer.call(peerIdOf(dev), A.local, { metadata: { cid: A.cid, from: CFG.member, fromDev: CFG.hub ? 'hub' : CFG.dev, video: A.video } });
    if (!mc) return;
    A.calls[key] = mc;
    setCallStatus(L('Ringer …', 'Ѕвони …'));
    mc.on('stream', s => {
      if (CALL !== A) return;
      if (A.state === 'live' && A.peerDev !== dev) return;
      A.state = 'live'; A.peerDev = dev; A.mc = mc; ringtone(false);
      Object.keys(A.calls).forEach(k => { if (k !== key) { try { A.calls[k].close(); } catch (e) {} relay(k.split(':')[0], { t: 'cancel', cid: A.cid }); } });
      showRemote(s); callUI();
    });
    mc.on('close', () => { if (CALL === A && A.peerDev === dev) endCall(L('Samtalen er avsluttet', 'Разговорот заврши'), true); });
  }
  function onIncomingCall(mc) {
    const md = mc.metadata || {};
    if (md.show) {
      // En voksen som ser hjemme, velger å vise seg / snakke: vises med en gang, ingen ringing
      if (CALL || !isAdult(memberById(md.from))) { try { mc.close(); } catch (e) {} return; }
      CALL = { cid: md.cid, role: 'shown', member: md.from, peerDev: md.fromDev, video: !!md.video, state: 'live', mc: mc };
      mc.answer();
      mc.on('stream', s => { if (CALL && CALL.mc === mc) showRemote(s); });
      mc.on('close', () => { if (CALL && CALL.mc === mc) endCall('', true); });
      nightCheck(); callUI(); return;
    }
    if (md.watch) {
      if (CALL) { try { mc.close(); } catch (e) {} return; }
      CALL = { role: 'watch', member: md.from, state: 'live', mc: mc, peerDev: md.fromDev, camName: String(md.name || ''), sleepView: WANT_SLEEPVIEW };
      WANT_SLEEPVIEW = false;
      const A0 = CALL;
      mc.answer(); mc.on('stream', s => { showRemote(s); if (A0.sleepView && CALL === A0) { const v = $('rvid'); v.muted = false; v.play().catch(() => show($('callTap'), true)); startSleepView(s); } }); mc.on('close', () => { if (CALL && CALL.mc === mc) endCall('', true); });
      callUI(); return;
    }
    if (CALL) { relay(md.fromDev, { t: 'busy', cid: md.cid }); return; }
    CALL = { cid: md.cid, role: 'callee', member: md.from, peerDev: md.fromDev, video: !!md.video, state: 'incoming', mc: mc };
    mc.on('stream', s => { if (CALL && CALL.mc === mc) showRemote(s); });
    mc.on('close', () => { if (CALL && CALL.mc === mc) endCall(L('Samtalen er avsluttet', 'Разговорот заврши'), true); });
    callUI(); ringtone(true);
    CALL.timer = setTimeout(() => { if (CALL && CALL.state === 'incoming') endCall(L('Tapt anrop', 'Пропуштен повик')); }, 70000);
  }
  async function answerCall() {
    const A = CALL; if (!A || A.state !== 'incoming') return;
    ringtone(false); A.state = 'live'; callUI();
    try { A.local = await getLocalStream(A.video || isHomeDevice()); } catch (e) { A.local = null; }
    if (CALL !== A) return;
    if (A.local) A.mc.answer(A.local); else A.mc.answer();
    showLocal();
  }
  async function toggleShow(kind) {
    const A = CALL; if (!A || A.role !== 'watch') return;
    const was = A.show;
    stopShow(true);
    if (was === kind) { callUI(); return; }
    let st;
    try {
      st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true },
        video: kind === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false });
    } catch (e) { toast(L('Fikk ikke bruke mikrofon/kamera', 'Нема пристап до микрофон/камера')); return; }
    if (CALL !== A || !NET.peer) { st.getTracks().forEach(t => t.stop()); return; }
    A.showCid = rid(8); A.show = kind; A.showStream = st;
    A.showMc = NET.peer.call(peerIdOf(A.peerDev || 'hub'), st, { metadata: { show: 1, cid: A.showCid, video: kind === 'video', from: CFG.member, fromDev: CFG.hub ? 'hub' : CFG.dev } });
    if (kind === 'video') { const v = $('lvid'); v.srcObject = st; v.play().catch(() => {}); show(v, true); }
    callUI();
  }
  function stopShow(tell) {
    const A = CALL; if (!A || !A.show) return;
    if (tell) relay(A.peerDev || 'hub', { t: 'hangup', cid: A.showCid });
    if (A.showMc) { try { A.showMc.close(); } catch (e) {} }
    if (A.showStream) A.showStream.getTracks().forEach(t => t.stop());
    A.show = null; A.showMc = null; A.showStream = null; A.showCid = null;
    $('lvid').srcObject = null; show($('lvid'), false);
  }
  function handleRelay(msg) {
    if (msg && msg.t === 'watchreq' && msg.to) { sendWatch(String(msg.to)); return; }
    if (msg && CALL && CALL.role === 'watch' && CALL.showCid && msg.cid === CALL.showCid) { stopShow(false); callUI(); toast(L('De la på', 'Тие спуштија')); return; }
    if (msg && msg.t === 'nowatch') { toast(L('Kameraet hjemme er ikke startet', 'Камерата дома не е вклучена')); return; }
    if (!msg || !CALL || msg.cid !== CALL.cid) return;
    if (CALL.role === 'caller' && (msg.t === 'decline' || msg.t === 'busy')) {
      Object.keys(CALL.calls).forEach(k => { if (k.split(':')[0] === msg.fromDev) { try { CALL.calls[k].close(); } catch (e) {} delete CALL.calls[k]; } });
      if (!Object.keys(CALL.calls).length && CALL.state !== 'live') endCall(msg.t === 'busy' ? L('Opptatt', 'Зафатено') : L('De kunne ikke svare nå', 'Не можат да одговорат сега'), true);
    } else if (msg.t === 'cancel' || msg.t === 'hangup') endCall(msg.t === 'cancel' ? '' : L('Samtalen er avsluttet', 'Разговорот заврши'), true);
  }
  function endCall(reason, remote) {
    const A = CALL; if (!A) return;
    if (A.role === 'watch') { stopShow(!remote); stopSleepView(); }
    CALL = null; ringtone(false); clearTimeout(A.timer);
    if (!remote) {
      if (A.role === 'caller') Object.keys(A.calls || {}).forEach(k => { const d = k.split(':')[0]; relay(d, { t: d === A.peerDev ? 'hangup' : 'cancel', cid: A.cid }); });
      else if (A.role === 'callee') relay(A.peerDev, { t: A.state === 'incoming' ? 'decline' : 'hangup', cid: A.cid });
      else if (A.role === 'shown') relay(A.peerDev, { t: 'hangup', cid: A.cid });
    }
    if (A.calls) Object.keys(A.calls).forEach(d => { try { A.calls[d].close(); } catch (e) {} });
    if (A.mc) { try { A.mc.close(); } catch (e) {} }
    if (A.local && A.local !== DEVSTREAM) A.local.getTracks().forEach(t => t.stop());
    if (DEVSTREAM) DEVSTREAM.getTracks().forEach(t => { t.enabled = true; });
    $('rvid').srcObject = null; $('lvid').srcObject = null;
    show($('call'), false); show($('callTap'), false); updSelf();
    if (SLEEP.on) { show($('sleep'), true); sleepTick(); }
    if (CFG.hub) MON.quietUntil = Date.now() + 20000;
    if (reason) toast(reason);
  }
  function showRemote(s) { const v = $('rvid'); v.muted = false; bindStream(v, s, has => { v.style.visibility = has ? 'visible' : 'hidden'; }); v.style.visibility = 'hidden'; }
  function showLocal() { const A = CALL; if (!A || !A.local || !A.local.getVideoTracks().length) return; const v = $('lvid'); v.srcObject = A.local; v.play().catch(() => {}); show(v, true); }
  function setCallStatus(t) { $('callStatus').textContent = t; }
  function callUI() {
    const A = CALL; if (!A) return;
    const c = $('call'); show(c, true); updSelf();
    if (SLEEP.on) show($('sleep'), A.role === 'shown' && !A.video);  // i søvnmodus: hold skjermen mørk når pappa bare snakker
    const m = memberById(A.member) || (A.role === 'watch' ? S.members.find(x => x.role === 'home') : null);
    $('callAv').outerHTML = avHtml(m).replace('class="av"', 'class="av" id="callAv"');
    $('callName').textContent = nm(m) + (A.role === 'watch' && A.camName ? ' · ' + A.camName : '');
    c.className = A.state === 'live' && !(A.role === 'shown' && !A.video) ? 'live' : '';
    $('rvid').className = A.role === 'watch' ? 'contain' : '';
    let b = '';
    if (A.state === 'incoming') {
      setCallStatus(A.video ? L('Videosamtale …', 'Видео повик …') : L('Ringer deg …', 'Те повикува …'));
      b = '<button class="cb end" data-c="end">✕</button><button class="cb ans" data-c="ans">✓</button>';
    } else {
      if (A.role === 'watch') {
        setCallStatus((A.sleepView ? '😴 ' + L('Søvnmonitor', 'Монитор за спиење') + ' · ' : '') + (A.show === 'video' ? L('Direkte hjemme · de SER og HØRER deg', 'Во живо · те гледаат и слушаат') :
          A.show === 'audio' ? L('Direkte hjemme · de HØRER deg', 'Во живо · те слушаат') : L('Direkte hjemme · de ser deg ikke', 'Во живо · не те гледаат')));
        b += '<button class="cb' + (A.show === 'audio' ? ' ans' : '') + '" data-c="talkme">🎤<small>' + L('Snakk', 'Зборувај') + '</small></button>' +
          '<button class="cb' + (A.show === 'video' ? ' ans' : '') + '" data-c="showme">📷<small>' + L('Vis meg', 'Покажи ме') + '</small></button>' +
          '<button class="cb end" data-c="end">✕</button>' +
          (homeCams().length > 1 ? '<button class="cb" data-c="nextcam">🔄<small>' + L('Bytt', 'Смени') + '</small></button>' : '');
      } else if (A.role === 'shown') {
        const n = nm(m);
        setCallStatus(A.video ? L(n + ' ser dere og vises her', n + ' ве гледа') : L(n + ' snakker til dere', n + ' ви зборува'));
        b += '<button class="cb end" data-c="end">✕</button>';
      } else {
        if (A.state === 'live') setCallStatus(L('Tilkoblet', 'Поврзано'));
        b += '<button class="cb" data-c="mic">🎤</button>';
        if (A.local && A.local.getVideoTracks().length) b += '<button class="cb" data-c="cam">📷</button>';
        b += '<button class="cb end" data-c="end">✕</button>';
      }
    }
    $('callBtns').innerHTML = b;
  }
  $('callBtns').addEventListener('click', e => {
    const t = e.target.closest('[data-c]'); if (!t || !CALL) return;
    const c = t.getAttribute('data-c');
    if (c === 'ans') answerCall();
    else if (c === 'end') endCall('');
    else if (c === 'mic' && CALL.local) { const tr = CALL.local.getAudioTracks()[0]; if (tr) { tr.enabled = !tr.enabled; t.className = 'cb' + (tr.enabled ? '' : ' off'); } }
    else if (c === 'cam' && CALL.local) { const tr = CALL.local.getVideoTracks()[0]; if (tr) { tr.enabled = !tr.enabled; t.className = 'cb' + (tr.enabled ? '' : ' off'); } }
    else if (c === 'talkme') toggleShow('audio');
    else if (c === 'nextcam') {
      const cams = homeCams(); if (cams.length < 2) return;
      const i = cams.findIndex(x => x.dev === CALL.peerDev), next = cams[(i + 1) % cams.length];
      endCall(''); setTimeout(() => requestWatch(next.dev), 400);
    }
    else if (c === 'showme') toggleShow('video');
    else if (c === 'callhome') { const home = S.members.find(x => x.role === 'home'); endCall(''); if (home) setTimeout(() => startCall(home.id, true), 400); }
  });
  $('callTap').onclick = () => { $('rvid').play().catch(() => {}); show($('callTap'), false); };

  // Ringelyd laget med WebAudio
  let ringT = null;
  function ringtone(on, outgoing) {
    clearInterval(ringT); ringT = null;
    if (!on) return;
    const beep = () => {
      if (navigator.vibrate) navigator.vibrate([300, 200, 300]);
      if (!AC) return;
      const t0 = AC.currentTime;
      (outgoing ? [0] : [0, 0.35]).forEach(off => {
        const o = AC.createOscillator(), g = AC.createGain();
        o.frequency.value = outgoing ? 425 : 880; o.connect(g); g.connect(AC.destination);
        g.gain.setValueAtTime(0.0001, t0 + off); g.gain.linearRampToValueAtTime(outgoing ? 0.08 : 0.25, t0 + off + 0.02);
        g.gain.linearRampToValueAtTime(0.0001, t0 + off + (outgoing ? 0.9 : 0.3));
        o.start(t0 + off); o.stop(t0 + off + 1);
      });
    };
    beep(); ringT = setInterval(beep, outgoing ? 3000 : 1600);
  }

  // Voksne kan se hjemme uten å ringe (hub ringer tilbake med kamerabildet)
  function startWatchFor(dev, memberId, cam) {
    if (!isAdult(memberById(memberId))) { deliver(dev, { t: 'nowatch' }); return; }
    if (cam && cam !== 'hub') { if (NET.conns[cam]) deliver(cam, { t: 'watchreq', to: dev }); else deliver(dev, { t: 'nowatch' }); return; }
    sendWatch(dev);
  }
  // Denne iPaden sender kamerabildet sitt til en voksen som vil se hjemme
  function sendWatch(toDev) {
    if (!DEVSTREAM || !NET.peer || !isHomeDevice()) { relay(toDev, { t: 'nowatch' }); return; }
    NET.peer.call(peerIdOf(toDev), DEVSTREAM, { metadata: { watch: 1, from: CFG.member, fromDev: CFG.hub ? 'hub' : CFG.dev, name: LS.get('devName', '') } });
  }
  // Kameraer hjemme som er på nå (alle iPader med rollen «Hjemme»)
  function homeCams() {
    if (!S) return [];
    const ids = S.members.filter(m => m.role === 'home').map(m => m.id), mine = CFG.hub ? 'hub' : CFG.dev;
    return NET.online.filter(o => ids.indexOf(o.member) >= 0 && o.dev !== mine).sort((a, b) => (a.dev === 'hub' ? -1 : b.dev === 'hub' ? 1 : 0));
  }
  // =========================================================== Søvnmonitor
  // iPaden: mørk skjerm, kamera og mikrofon på, valgfri hvit støy og nattlys.
  const SLEEP = { on: false, noise: null, light: false, ctlT: null };
  function setSleep(on) {
    SLEEP.on = on;
    show($('sleep'), on); updSelf(); nightCheck();
    if (!on) noise(false);
    $('sleep').classList.toggle('light', SLEEP.light); sleepTick();
    if (CFG.hub) pushPresence(); else sendObj(NET.hub, { t: 'iam', member: CFG.member, sleep: on });
    sleepCtl(false);
  }
  function sleepTick() { if (!SLEEP.on) return;  // klokke i søvnmodus
    const d = new Date(); $('sleepClock').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function sleepCtl(on) { clearTimeout(SLEEP.ctlT); show($('sleepCtl'), on); if (on) SLEEP.ctlT = setTimeout(() => show($('sleepCtl'), false), 12000);
    $('slNoise').textContent = (SLEEP.noise ? '🔊 ' : '🔈 ') + L('Hvit støy', 'Бел шум') + (SLEEP.noise ? ' ' + L('PÅ', 'ВКЛ') : '');
    $('slLight').textContent = '🌙 ' + L('Nattlys', 'Ноќно светло') + (SLEEP.light ? ' ' + L('PÅ', 'ВКЛ') : ''); }
  // Brun støy (dyp, rolig «sus») laget med WebAudio – ingen lydfiler
  function noise(on) {
    if (!on) { if (SLEEP.noise) { try { SLEEP.noise.src.stop(); } catch (e) {} SLEEP.noise = null; } return; }
    unlockAudio(); if (!AC || SLEEP.noise) return;
    const len = AC.sampleRate * 4, buf = AC.createBuffer(1, len, AC.sampleRate), d = buf.getChannelData(0);
    let last = 0; for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.2; }
    const src = AC.createBufferSource(), g = AC.createGain(); src.buffer = buf; src.loop = true; g.gain.value = 0.35;
    src.connect(g); g.connect(AC.destination); src.start(0);
    SLEEP.noise = { src: src };
  }
  $('sleepBtn').onclick = () => { if (!DEVSTREAM) { toast(L('Trykk Start først, så kameraet er på', 'Прво притисни Старт')); return; } setSleep(true); };
  $('sleep').addEventListener('click', e => { if (e.target.closest('button')) return; sleepCtl($('sleepCtl').classList.contains('hide')); });
  $('slNoise').onclick = () => { noise(!SLEEP.noise); sleepCtl(true); };
  $('slLight').onclick = () => { SLEEP.light = !SLEEP.light; $('sleep').classList.toggle('light', SLEEP.light); sleepCtl(true); };
  (function () { // Hold inne i 2 sekunder for å avslutte, så barna ikke slår det av ved et uhell
    let t = null; const b = $('slEnd');
    const down = e => { e.preventDefault(); b.classList.add('holding'); t = setTimeout(() => { b.classList.remove('holding'); setSleep(false); }, 2000); };
    const up = () => { clearTimeout(t); b.classList.remove('holding'); };
    b.addEventListener('touchstart', down); b.addEventListener('mousedown', down);
    b.addEventListener('touchend', up); b.addEventListener('mouseup', up); b.addEventListener('mouseleave', up);
  })();
  setInterval(sleepTick, 10000);

  // Telefonen: søvnmonitor = «se hjemme» med lys-forsterkning, lydmåler, alarm og skjerm som holder seg på
  let WANT_SLEEPVIEW = false;
  const SV = { an: null, buf: null, timer: null, hot: 0, lastAlarm: 0, sens: LS.get('svSens', 2), nv: LS.get('svNv', true), lock: null };
  const SV_THR = [45, 28, 16];   // lav / middels / høy følsomhet (lydnivå 0–100)
  function startSleepView(stream) {
    stopSleepView();
    unlockAudio();
    if (AC) {
      try {
        const src = AC.createMediaStreamSource(stream); SV.an = AC.createAnalyser(); SV.an.fftSize = 1024; SV.buf = new Uint8Array(1024);
        const g = AC.createGain(); g.gain.value = 0; src.connect(SV.an); SV.an.connect(g); g.connect(AC.destination);
      } catch (e) { SV.an = null; }
    }
    try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { SV.lock = l; }, () => {}); } catch (e) {}
    SV.timer = setInterval(() => {
      if (!SV.an) return;
      SV.an.getByteTimeDomainData(SV.buf); let sum = 0;
      for (let i = 0; i < 1024; i++) { const x = (SV.buf[i] - 128) / 128; sum += x * x; }
      const lvl = Math.min(100, Math.sqrt(sum / 1024) * 400), thr = SV_THR[SV.sens];
      $('svBar').style.width = Math.min(100, lvl / thr * 60) + '%'; $('svBar').className = lvl >= thr ? 'hot' : '';
      SV.hot = lvl >= thr ? SV.hot + 1 : 0;
      if (SV.hot >= 6 && Date.now() - SV.lastAlarm > 30000) { SV.lastAlarm = Date.now(); SV.hot = 0; sleepAlarm(); }
    }, 300);
    svUI();
  }
  function stopSleepView() {
    clearInterval(SV.timer); SV.timer = null; SV.an = null; SV.hot = 0;
    if (SV.lock) { try { SV.lock.release(); } catch (e) {} SV.lock = null; }
    show($('svBox'), false); $('rvid').style.filter = '';
  }
  function sleepAlarm() {
    const f = $('svAlarm'); show(f, true); setTimeout(() => show(f, false), 8000);
    if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]);
    if (AC) { const t0 = AC.currentTime; [0, 0.5, 1].forEach(o => { const os = AC.createOscillator(), g = AC.createGain(); os.frequency.value = 660; os.connect(g); g.connect(AC.destination);
      g.gain.setValueAtTime(0.0001, t0 + o); g.gain.linearRampToValueAtTime(0.3, t0 + o + 0.03); g.gain.linearRampToValueAtTime(0.0001, t0 + o + 0.35); os.start(t0 + o); os.stop(t0 + o + 0.4); }); }
  }
  function svUI() {
    show($('svBox'), true);
    $('rvid').style.filter = SV.nv ? 'brightness(2.4) contrast(1.15) saturate(.7)' : '';
    $('svNv').textContent = '🌙 ' + L('Nattsyn', 'Ноќен вид') + (SV.nv ? ' ' + L('PÅ', 'ВКЛ') : '');
    $('svSens').textContent = '🔔 ' + L(['Lav', 'Middels', 'Høy'][SV.sens], ['Ниска', 'Средна', 'Висока'][SV.sens]);
  }
  $('svNv').onclick = () => { SV.nv = !SV.nv; LS.set('svNv', SV.nv); svUI(); };
  $('svSens').onclick = () => { SV.sens = (SV.sens + 1) % 3; LS.set('svSens', SV.sens); svUI(); };
  $('svAlarm').onclick = () => show($('svAlarm'), false);
  function sleepingCams() { return homeCams().filter(c => c.sleep); }
  $('sleepViewBtn').onclick = () => { const sc = sleepingCams(); if (sc.length) { unlockAudio(); requestWatch(sc[0].dev, true); } };

  function requestWatch(cam, sleepView) {
    WANT_SLEEPVIEW = !!sleepView;
    if (!sendObj(NET.hub, { t: 'watch', cam: cam })) { toast(L('Ikke kontakt med hjemme', 'Нема врска со дома')); return; }
    toast(L('Kobler til kameraet …', 'Се поврзува камерата …'));
  }

  // =========================================================== Vakt: bevegelse og lyd på hub
  const MON = { an: null, buf: null, prev: null, hot: { motion: 0, sound: 0 }, last: { motion: 0, sound: 0 }, quietUntil: 0, started: 0, timer: null };
  const M_THR = [25, 18, 13, 9, 6.5, 4.5, 3, 2, 1.3, 0.8], S_THR = [80, 70, 60, 50, 42, 35, 28, 22, 16, 11];
  function startMonitor() {
    if (MON.timer || !DEVSTREAM) return;
    if (AC) {
      try {
        const src = AC.createMediaStreamSource(DEVSTREAM);
        MON.an = AC.createAnalyser(); MON.an.fftSize = 1024; MON.buf = new Uint8Array(1024);
        const g = AC.createGain(); g.gain.value = 0; src.connect(MON.an); MON.an.connect(g); g.connect(AC.destination);
      } catch (e) { MON.an = null; }
    }
    const cv = document.createElement('canvas'); cv.width = 80; cv.height = 60; const cx = cv.getContext('2d');
    MON.started = Date.now();
    MON.timer = setInterval(() => {
      const hc = S.hubcfg, v = $('camLocal');
      let motion = 0, sound = 0;
      if (v.readyState >= 2 && v.videoWidth) {
        cx.drawImage(v, 0, 0, 80, 60);
        const d = cx.getImageData(0, 0, 80, 60).data, cur = new Uint8Array(4800); let ch = 0;
        for (let i = 0, j = 0; i < 4800; i++, j += 4) { const y = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8; cur[i] = y; if (MON.prev && Math.abs(y - MON.prev[i]) > 22) ch++; }
        motion = MON.prev ? ch / 48 : 0; MON.prev = cur;
      }
      if (MON.an && DEVSTREAM.getAudioTracks()[0] && DEVSTREAM.getAudioTracks()[0].enabled) {
        MON.an.getByteTimeDomainData(MON.buf); let sum = 0;
        for (let i = 0; i < 1024; i++) { const x = (MON.buf[i] - 128) / 128; sum += x * x; }
        sound = Math.min(100, Math.sqrt(sum / 1024) * 400);
      }
      const now = Date.now(), ok = hc.vakt && !CALL && now > MON.quietUntil && now - MON.started > 8000;
      [['motion', motion >= M_THR[hc.motionSens - 1], 2, hc.motionOn], ['sound', sound >= S_THR[hc.soundSens - 1], 3, hc.soundOn]].forEach(a => {
        const k = a[0]; MON.hot[k] = a[1] ? MON.hot[k] + 1 : 0;
        if (ok && a[3] && MON.hot[k] >= a[2] && now - MON.last[k] > 120000) {
          MON.last[k] = now; MON.hot[k] = 0;
          const what = k === 'motion' ? ['Bevegelse hjemme', 'Движење дома'] : ['Lyd hjemme', 'Звук дома'];
          S.members.filter(m => m.role === 'adult').forEach(m => {
            const mk = m.lang === 'mk';
            ntfy(m.topic, mk ? what[1] : what[0], (mk ? 'Во ' : 'Kl. ') + hhmm(now), { tags: k === 'motion' ? 'eyes' : 'loud_sound', p: 4, hash: openLink(m.id) });
          });
          doOp({ k: 'hubcfg', c: { lastAlert: now, lastKind: k } });
        }
      });
    }, 500);
  }

  // =========================================================== Grensesnitt: språk og faner
  function applyLang() {
    document.documentElement.lang = lang() === 'mk' ? 'mk' : 'no';
    document.querySelectorAll('[data-no]').forEach(el => { el.textContent = L(el.getAttribute('data-no'), el.getAttribute('data-mk')); });
    document.querySelectorAll('[data-ph-no]').forEach(el => { el.placeholder = L(el.getAttribute('data-ph-no'), el.getAttribute('data-ph-mk')); });
    document.querySelectorAll('.langSw button').forEach(b => b.classList.toggle('on', b.getAttribute('data-lang') === lang()));
    if (NET.netState && !NET.netState[1]) setNet(NET.netState[0]);
  }
  let VIEW = 'home', VIEW_AFTER = '';
  function setView(v) {
    VIEW = v;
    document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.getAttribute('data-v') === v));
    show($('composer'), v === 'chat');
    $('v-chat').classList.toggle('chatOn', v === 'chat');
    if (v === 'chat') { LS.set('seen', S && S.msgs.length ? S.msgs[S.msgs.length - 1].at : 0); }
    render(); window.scrollTo(0, v === 'chat' ? document.body.scrollHeight : 0);
  }
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => setView(b.getAttribute('data-v')));

  function render() {
    if (!S || !CFG) return;
    $('famName').textContent = S.fam.name || L('Familie', 'Семејство');
    renderHome();
    if (VIEW === 'chat') renderChat();
    if (VIEW === 'lists') renderLists();
    if (VIEW === 'cal') renderCal();
    if (VIEW === 'stars') renderStars();
    const seen = LS.get('seen', 0), unread = S.msgs.filter(m => m.at > seen && m.from !== CFG.member).length;
    const bd = $('chatBadge'); bd.textContent = unread; show(bd, unread > 0 && VIEW !== 'chat');
    if (!$('settings').classList.contains('hide')) renderSettingsLists();
  }

  // =========================================================== Hjem
  const DAYS = [['søndag', 'недела'], ['mandag', 'понеделник'], ['tirsdag', 'вторник'], ['onsdag', 'среда'], ['torsdag', 'четврток'], ['fredag', 'петок'], ['lørdag', 'сабота']];
  const MONTHS = [['januar', 'јануари'], ['februar', 'февруари'], ['mars', 'март'], ['april', 'април'], ['mai', 'мај'], ['juni', 'јуни'], ['juli', 'јули'], ['august', 'август'], ['september', 'септември'], ['oktober', 'октомври'], ['november', 'ноември'], ['desember', 'декември']];
  const dayName = d => L(DAYS[d.getDay()][0], DAYS[d.getDay()][1]);
  const dateLong = d => { const s = dayName(d) + ' ' + d.getDate() + '. ' + L(MONTHS[d.getMonth()][0], MONTHS[d.getMonth()][1]); return s.charAt(0).toUpperCase() + s.slice(1); };
  function greet() {
    const h = new Date().getHours();
    return h < 10 ? L('God morgen', 'Добро утро') : h < 18 ? L('Hei', 'Здраво') : L('God kveld', 'Добра вечер');
  }
  function clockTick() {
    const d = new Date();
    $('bigClock').innerHTML = pad(d.getHours()) + ':' + pad(d.getMinutes()) + '<small>' + pad(d.getSeconds()) + '</small>';
    $('dateTxt').textContent = dateLong(d);
  }
  function renderHome() {
    if (!S || !CFG) return;
    const m = me(), home = isHomeDevice();
    document.body.classList.toggle('kidsHome', home);
    $('callH').textContent = home ? L('Hvem vil du ringe? 👋', 'Кого сакаш да повикаш? 👋') : L('Ring noen', 'Повикај некого');
    updSelf();
    show($('bigClock'), home);
    $('helloTxt').textContent = home ? '' : greet() + (m ? ', ' + m.name : '');
    // Ringeknapper: alle med egen enhet + «Hjemme»
    const on = onlineMembers();
    const homeOnline = S.members.some(x => x.role === 'home' && on.indexOf(x.id) >= 0);
    const list = S.members.filter(x => x.id !== CFG.member && x.role !== 'kid' && !(home && x.role === 'home'));
    $('callGrid').innerHTML = list.map(x => {
      const online = x.role === 'home' ? homeOnline : on.indexOf(x.id) >= 0;
      if (home) return '<button class="callBtn" style="--c:' + esc(x.color || '#ffe3d8') + '" data-call="' + esc(x.id) + '">' + avHtml(x) + '<b>' + esc(x.name) + '</b><span class="ring">📞 ' + L('Ring', 'Ѕвони') + '</span></button>';
      return '<button class="callBtn" data-call="' + esc(x.id) + '">' + avHtml(x, online && !x.ft) + '<b>' + esc(x.name) + '</b><span>' +
        (x.ft ? '📞 FaceTime' : online ? L('Er på nå', 'Е тука сега') : L('Får varsel', 'Ќе добие известување')) + '</span></button>';
    }).join('') || '<div class="empty">' + L('Legg til flere i familien under ⚙︎', 'Додај членови под ⚙︎') + '</div>';
    // Varsel-oppsett på forsiden til det er bekreftet at varsler kommer frem
    const needN = !!m && (m.role === 'adult' || m.role === 'grand') && !m.ft && !LS.get('notifOk', false);
    show($('notifCard'), needN);
    if (needN) $('nTopic').textContent = m.topic;
    // Se hjemme / vakt (voksne)
    const hc = S.hubcfg || {};
    show($('watchCard'), amAdult());
    if (amAdult()) {
      $('vaktTxt').textContent = hc.vakt ? L('Vakt er PÅ', 'Чувањето е ВКЛУЧЕНО') : L('Vakt er av', 'Чувањето е исклучено');
      $('vaktBtn').textContent = hc.vakt ? L('Slå av vakt', 'Исклучи') : L('Slå på vakt', 'Вклучи');
      $('lastAlert').textContent = hc.lastAlert ? L('Siste varsel: ', 'Последно: ') + (hc.lastKind === 'sound' ? L('lyd', 'звук') : L('bevegelse', 'движење')) + ' ' + dateLong(new Date(hc.lastAlert)).split(' ').slice(1).join(' ') + ' ' + hhmm(hc.lastAlert) : '';
      $('watchBtn').disabled = !homeOnline;
      const sc = sleepingCams();
      show($('sleepViewBtn'), sc.length > 0);
      if (sc.length) $('sleepViewBtn').textContent = '😴 ' + L('Søvnmonitor', 'Монитор за спиење') + ' · ' + sc.map(c => c.name || L('Hjemme', 'Дома')).join(', ');
    }
    // I dag og i morgen
    const t0 = ymd(new Date()), t1 = ymd(new Date(Date.now() + 864e5));
    const evs = S.events.filter(e => e.date === t0 || e.date === t1);
    $('homeEvents').innerHTML = evs.map(e => evRow(e, true)).join('') || '<div class="mute small">' + L('Ingenting i kalenderen.', 'Ништо во календарот.') + '</div>';
    // Stjerner
    const ks = kids();
    show($('homeStarsCard'), ks.length > 0);
    $('homeStars').innerHTML = ks.map(k => { const st = S.stars[k.id] || { n: 0, goal: 20 };
      return '<div class="row" style="margin-bottom:10px">' + avHtml(k) + '<div class="grow"><b>' + esc(k.name) + '</b> · ⭐ ' + st.n + ' / ' + st.goal +
        '<div class="jar" style="margin:4px 0 0;height:12px"><b style="width:' + Math.min(100, st.n / st.goal * 100) + '%"></b></div></div></div>'; }).join('');
    show($('depCard'), home && !!hc.stopId);
    show($('wxCard'), home);
  }
  function evRow(e, withDay) {
    const who = memberById(e.who);
    const day = withDay ? (e.date === ymd(new Date()) ? L('I dag', 'Денес') : L('I morgen', 'Утре')) + ' ' : '';
    return '<div class="ev"><time>' + esc(e.time || '–') + '</time><div class="grow">' + (day ? '<span class="small mute">' + day + '</span>' : '') + esc(e.title) +
      (who ? ' <span class="small mute">· ' + esc(who.av + ' ' + who.name) + '</span>' : '') + '</div>' +
      (withDay ? '' : '<button class="x" data-evdel="' + esc(e.id) + '" style="width:36px;height:36px;color:#999;font-size:20px">×</button>') + '</div>';
  }
  $('callGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-call]'); if (!b) return;
    const id = b.getAttribute('data-call'), m = memberById(id);
    // Har personen FaceTime lagret, ringer vi med FaceTime – det ringer som en ekte samtale, også når telefonen er låst
    if (m && m.ft) { location.href = 'facetime://' + String(m.ft).replace(/[\s()-]/g, ''); return; }
    unlockAudio(); startCall(id, true);
  });
  $('nCopy').onclick = () => copyText($('nTopic').textContent);
  $('nTestHub').onclick = () => {
    const m = me(); if (!m) return;
    if (CFG.hub) { ntfy(m.topic, 'Test', 'OK', { tags: 'tada' }); }
    else if (!sendObj(NET.hub, { t: 'testpush', member: m.id })) {
      // Hjemme-iPaden er ikke tilkoblet – send testen herfra i stedet
      ntfy(m.topic, L('Test fra Familie', 'Тест од Семејство'), L('Varslene virker 🎉', 'Известувањата работат 🎉'), { tags: 'tada', hash: openLink(m.id) });
    }
    toast(L('Test sendt – vent noen sekunder', 'Тестот е испратен – почекај неколку секунди'), 4000);
    show($('nAsk'), true);
  };
  $('nTestMe').onclick = async () => {
    const m = me(); if (!m) return;
    const how = await ntfy(m.topic, L('Test fra telefonen', 'Тест од телефонот'), L('Emnet ditt i ntfy er riktig 👍', 'Темата е точна 👍'), { tags: 'white_check_mark', hash: openLink(m.id) });
    $('nDiag').textContent = L('Telefonen sendte: ', 'Телефон: ') + how; show($('nDiag'), true); show($('nAsk'), true);
  };
  $('nOwnSave').onclick = () => {
    const m = me(), t = $('nOwn').value.trim().replace(/^https?:\/\//, '').replace(/^ntfy\.sh\//, '');
    if (!m) return;
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(t)) { toast(L('Emnet kan bare ha bokstaver, tall, - og _', 'Само букви, бројки, - и _')); return; }
    doOp({ k: 'member.put', m: { id: m.id, topic: t } });
    $('nOwn').value = ''; toast(L('Lagret! Trykk test A og B nå.', 'Зачувано! Притисни тест А и Б.'), 4000);
  };
  $('nYes').onclick = () => { LS.set('notifOk', true); renderHome(); toast(L('Supert! Nå får du varsel når noen ringer.', 'Одлично! Сега ќе добиваш известувања.'), 4000); };
  $('nNo').onclick = () => show($('nHelp'), true);
  $('showNotif').onclick = () => { LS.set('notifOk', false); show($('settings'), false); setView('home'); };
  $('watchBtn').onclick = () => {
    if (CFG.hub) { toast(L('Dette er hjemme-iPaden', 'Ова е домашниот iPad')); return; }
    const cams = homeCams();
    requestWatch(cams.length ? cams[0].dev : 'hub');
  };
  $('vaktBtn').onclick = () => doOp({ k: 'hubcfg', c: { vakt: !S.hubcfg.vakt } });

  // Vær (Open-Meteo) og avganger (Entur) – bare på iPadene
  const WX = [[0, '☀️'], [1, '🌤️'], [2, '⛅️'], [3, '☁️'], [48, '🌫️'], [57, '🌦️'], [67, '🌧️'], [77, '🌨️'], [82, '🌦️'], [86, '🌨️'], [99, '⛈️']];
  const wxI = c => { for (let i = 0; i < WX.length; i++) if (c <= WX[i][0]) return WX[i][1]; return '☁️'; };
  async function weather() {
    if (!S) return;
    const hc = S.hubcfg;
    try {
      const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + hc.lat + '&longitude=' + hc.lon +
        '&current=temperature_2m,weather_code,wind_speed_10m&hourly=temperature_2m,weather_code,precipitation_probability&wind_speed_unit=ms&timezone=Europe%2FOslo&forecast_days=2');
      const j = await r.json(), c = j.current;
      $('wxNow').innerHTML = '<b>' + wxI(c.weather_code) + ' ' + Math.round(c.temperature_2m) + '°</b>' + esc(hc.place) + ' · ' + Math.round(c.wind_speed_10m) + ' m/s';
      const d = new Date(), key = ymd(d) + 'T' + pad(d.getHours()) + ':00';
      let i = j.hourly.time.indexOf(key); i = i < 0 ? 0 : i + 1;
      let h = '';
      for (let k = i; k < i + 6 && k < j.hourly.time.length; k++) h += '<div><span class="mute">' + j.hourly.time[k].slice(11, 13) + '</span><i>' + wxI(j.hourly.weather_code[k]) + '</i><b>' + Math.round(j.hourly.temperature_2m[k]) + '°</b><span class="mute">' + (j.hourly.precipitation_probability[k] || 0) + '%</span></div>';
      $('wxHours').innerHTML = h;
    } catch (e) {}
  }
  const MODE_COL = { bus: '#e60000', metro: '#ec700c', tram: '#0b91ef', rail: '#2b8a3e', water: '#682c88', coach: '#75a300' };
  const ENTUR_H = { 'Content-Type': 'application/json', 'ET-Client-Name': 'privat-familieapp' };
  async function departures() {
    if (!S || !isHomeDevice() || !/^NSR:StopPlace:\d+$/.test(S.hubcfg.stopId)) return;
    try {
      const q = '{stopPlace(id:"' + S.hubcfg.stopId + '"){name estimatedCalls(numberOfDepartures:6,timeRange:10800){expectedDepartureTime destinationDisplay{frontText} serviceJourney{line{publicCode transportMode}}}}}';
      const r = await fetch('https://api.entur.io/journey-planner/v3/graphql', { method: 'POST', headers: ENTUR_H, body: JSON.stringify({ query: q }) });
      const j = await r.json(), sp = j.data && j.data.stopPlace; if (!sp) return;
      $('depH').textContent = L('Avganger · ', 'Поаѓања · ') + sp.name;
      const now = Date.now();
      $('depList').innerHTML = sp.estimatedCalls.map(c => {
        const t = new Date(c.expectedDepartureTime).getTime(), min = Math.round((t - now) / 60000), ln = c.serviceJourney.line;
        return '<div class="dep"><span class="ln" style="background:' + (MODE_COL[ln.transportMode] || '#666') + '">' + esc(ln.publicCode || '–') + '</span><span class="to">' +
          esc(c.destinationDisplay.frontText) + '</span><b>' + (min <= 0 ? L('nå', 'сега') : min < 15 ? min + ' min' : hhmm(t)) + '</b></div>';
      }).join('');
    } catch (e) {}
  }
  let wakeUntil = 0;
  function nightCheck() {
    const h = new Date().getHours();
    show($('dim'), !!(S && isHomeDevice() && S.hubcfg.night && (h >= 22 || h < 6) && Date.now() > wakeUntil && !CALL && !SLEEP.on));
  }
  $('dim').onclick = () => { wakeUntil = Date.now() + 90000; nightCheck(); };

  // =========================================================== Chat
  let chatShown = 80;
  const STICKERS = ['❤️', '👍', '😂', '😘', '🎉', '😮', '😢', '🐶', '⚽️', '🌞', '🍕', '🙏'];
  $('stickers').innerHTML = STICKERS.map(s => '<button data-st="' + s + '">' + s + '</button>').join('');
  function senderId() {
    if (isHomeDevice() && CFG.sender && memberById(CFG.sender)) return CFG.sender;
    return CFG.member;
  }
  function renderFrom() {
    const fb = $('fromBtn');
    show(fb, isHomeDevice() && kids().length > 0);
    const s = memberById(senderId());
    fb.innerHTML = avHtml(s) + L('Fra: ', 'Од: ') + esc(nm(s)) + ' ▾';
  }
  $('fromBtn').onclick = () => {
    const opts = [me()].concat(kids()).filter(Boolean);
    const i = opts.findIndex(x => x.id === senderId());
    CFG.sender = opts[(i + 1) % opts.length].id; LS.set('cfg', CFG); renderFrom();
  };
  function renderChat() {
    renderFrom();
    const list = $('chatList');
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    const msgs = S.msgs.slice(-chatShown);
    show($('chatMore'), S.msgs.length > chatShown);
    let lastDay = '', h = '';
    if (!msgs.length) h = '<div class="empty"><span class="e">💬</span>' + L('Ingen meldinger ennå. Si hei!', 'Сè уште нема пораки. Кажи здраво!') + '</div>';
    msgs.forEach(m => {
      const d = new Date(m.at), day = ymd(d);
      if (day !== lastDay) { lastDay = day; h += '<div class="dayLbl">' + (day === ymd(new Date()) ? L('I dag', 'Денес') : dateLong(d)) + '</div>'; }
      const from = memberById(m.from), mine = m.from === senderId() || m.from === CFG.member;
      let body;
      if (m.kind === 'sticker') body = '<div class="bub sticker">' + esc(m.text) + '</div>';
      else body = '<div class="bub">' + (mine ? '' : '<div class="who">' + esc(nm(from)) + '</div>') +
        (m.kind === 'img' ? '<img data-img="' + esc(m.id) + '" alt="">' : '<div class="t">' + esc(m.text) + '</div>') +
        '<div class="tm">' + hhmm(m.at) + '</div></div>';
      h += '<div class="msg' + (mine ? ' me' : '') + '">' + avHtml(from) + body + '</div>';
    });
    list.innerHTML = h;
    fillImgs();
    if (atBottom || !renderChat.done) window.scrollTo(0, document.body.scrollHeight);
    renderChat.done = true;
    LS.set('seen', S.msgs.length ? S.msgs[S.msgs.length - 1].at : 0);
  }
  const imgAsked = {};
  function fillImgs() {
    document.querySelectorAll('img[data-img]').forEach(el => {
      const id = el.getAttribute('data-img');
      if (el.getAttribute('src')) return;
      if (IMG[id]) { el.src = IMG[id]; return; }
      DB.get('img:' + id).then(d => {
        if (d) { IMG[id] = d; el.src = d; }
        else if (!CFG.hub && !imgAsked[id] && NET.hub) { imgAsked[id] = 1; sendObj(NET.hub, { t: 'img', id: id }); }
      });
    });
  }
  $('chatList').addEventListener('click', e => {
    const im = e.target.closest('img[data-img]');
    if (im && im.src) { const w = window.open(); if (w) w.document.write('<img src="' + im.src + '" style="max-width:100%">'); }
  });
  $('chatMoreBtn').onclick = () => { chatShown += 80; renderChat(); };
  function sendMsg(m, img) {
    m.id = rid(10); m.from = senderId(); m.at = Date.now();
    const op = { k: 'msg', m: m }; if (img) op.img = img;
    doOp(op);
    // Varsel til dem som ikke har appen åpen nå
    const on = onlineMembers(), from = memberById(m.from);
    const away = S.members.filter(x => x.id !== CFG.member && x.id !== m.from && x.role !== 'kid' && x.role !== 'home' && on.indexOf(x.id) < 0).map(x => x.id);
    const txt = m.kind === 'img' ? '📷' : m.kind === 'draw' ? '🎨' : m.text;
    pushTo(away, nm(from) + ' · ' + L('Familiechat', 'Семеен чет'), txt, { tags: 'speech_balloon', p: 3, view: 'chat' });
    window.scrollTo(0, document.body.scrollHeight);
  }
  $('sendBtn').onclick = () => {
    const t = $('msgIn').value.trim(); if (!t) return;
    $('msgIn').value = ''; sendMsg({ kind: 'text', text: t.slice(0, 2000) });
  };
  $('msgIn').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('sendBtn').onclick(); } });
  $('stickers').addEventListener('click', e => { const b = e.target.closest('[data-st]'); if (b) sendMsg({ kind: 'sticker', text: b.getAttribute('data-st') }); });
  $('photoBtn').onclick = () => $('photoIn').click();
  $('photoIn').onchange = e => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const url = URL.createObjectURL(f), im = new Image();
    im.onload = () => {
      const max = 1600, k = Math.min(1, max / Math.max(im.width, im.height));
      const c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      sendMsg({ kind: 'img' }, c.toDataURL('image/jpeg', 0.85));
      $('photoIn').value = '';
    };
    im.src = url;
  };

  // Tegning for barna
  const DCOL = ['#1d2330', '#e5484d', '#ff8a00', '#ffcc00', '#1f9d63', '#2f7de1', '#8e4ec6', '#ff6fb1', '#8b5a2b', '#ffffff'];
  let dctx = null, dcol = DCOL[0], dsize = 8;
  $('drawBtn').onclick = () => {
    show($('draw'), true);
    $('drawBar').innerHTML = DCOL.map(c => '<button class="col' + (c === dcol ? ' on' : '') + '" data-col="' + c + '" style="background:' + c + '"></button>').join('') +
      '<button class="btn" data-dsz="1">' + (dsize > 10 ? '●' : '•') + '</button><button class="btn" data-dclr="1">🗑</button><span class="grow"></span>' +
      '<button class="btn" data-dx="1">' + L('Avbryt', 'Откажи') + '</button><button class="btn pri" data-dsend="1">' + L('Send', 'Испрати') + '</button>';
    const cv = $('drawCv'), r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = r.width * dpr; cv.height = r.height * dpr;
    dctx = cv.getContext('2d'); dctx.scale(dpr, dpr); dctx.fillStyle = '#fff'; dctx.fillRect(0, 0, r.width, r.height);
    dctx.lineCap = 'round'; dctx.lineJoin = 'round';
  };
  $('drawBar').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.getAttribute('data-col')) { dcol = b.getAttribute('data-col'); document.querySelectorAll('#drawBar .col').forEach(x => x.classList.toggle('on', x === b)); }
    else if (b.getAttribute('data-dsz')) { dsize = dsize > 10 ? 8 : 22; b.textContent = dsize > 10 ? '●' : '•'; }
    else if (b.getAttribute('data-dclr')) { const r = $('drawCv').getBoundingClientRect(); dctx.fillStyle = '#fff'; dctx.fillRect(0, 0, r.width, r.height); }
    else if (b.getAttribute('data-dx')) show($('draw'), false);
    else if (b.getAttribute('data-dsend')) { sendMsg({ kind: 'img' }, $('drawCv').toDataURL('image/jpeg', 0.85)); show($('draw'), false); setView('chat'); }
  });
  (function () {
    const cv = $('drawCv'); let last = null;
    const pt = e => { const r = cv.getBoundingClientRect(), t = e.touches ? e.touches[0] : e; return { x: t.clientX - r.left, y: t.clientY - r.top }; };
    const start = e => { e.preventDefault(); last = pt(e); dctx.beginPath(); dctx.fillStyle = dcol; dctx.arc(last.x, last.y, dsize / 2, 0, 7); dctx.fill(); };
    const move = e => { if (!last) return; e.preventDefault(); const p = pt(e); dctx.strokeStyle = dcol; dctx.lineWidth = dsize; dctx.beginPath(); dctx.moveTo(last.x, last.y); dctx.lineTo(p.x, p.y); dctx.stroke(); last = p; };
    const end = () => { last = null; };
    cv.addEventListener('touchstart', start); cv.addEventListener('touchmove', move); cv.addEventListener('touchend', end);
    cv.addEventListener('mousedown', start); cv.addEventListener('mousemove', move); window.addEventListener('mouseup', end);
  })();

  // =========================================================== Lister
  let LIST = 'shop';
  document.querySelectorAll('.seg button').forEach(b => b.onclick = () => {
    LIST = b.getAttribute('data-list');
    document.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x === b)); renderLists();
  });
  function renderLists() {
    show($('todoOpts'), LIST === 'todo' && kids().length > 0);
    const ks = kids();
    const kidSel = $('itemKid'), keep = kidSel.value;
    kidSel.innerHTML = '<option value="">' + L('Hvem skal gjøre det?', 'Кој треба да го направи?') + '</option>' + ks.map(k => '<option value="' + esc(k.id) + '">' + esc(k.av + ' ' + k.name) + '</option>').join('');
    kidSel.value = keep;
    const items = (S.lists[LIST] || []).slice().sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0));
    $('itemList').innerHTML = items.map(it => {
      const kid = memberById(it.kid), by = memberById(it.by);
      return '<div class="item' + (it.done ? ' done' : '') + '"><button class="chk" data-tog="' + esc(it.id) + '">' + (it.done ? '✓' : '') + '</button><div class="txt"><div>' + esc(it.text) +
        (it.stars ? '<span class="pill">+' + it.stars + ' ⭐</span>' : '') + '</div><div class="meta">' +
        (kid ? esc(kid.av + ' ' + kid.name) + ' · ' : '') + esc(nm(by)) + '</div></div><button class="x" data-del="' + esc(it.id) + '">×</button></div>';
    }).join('') || '<div class="empty"><span class="e">' + (LIST === 'shop' ? '🛒' : '🧹') + '</span>' + L('Tom liste', 'Празна листа') + '</div>';
  }
  function addItem() {
    const t = $('itemIn').value.trim(); if (!t) return;
    const it = { id: rid(8), text: t.slice(0, 200), done: false, by: CFG.member, at: Date.now() };
    if (LIST === 'todo') { it.kid = $('itemKid').value || ''; it.stars = +$('itemStars').value || 0; }
    doOp({ k: 'item.put', list: LIST, it: it });
    $('itemIn').value = ''; $('itemIn').focus();
  }
  $('itemAdd').onclick = addItem;
  $('itemIn').addEventListener('keydown', e => { if (e.key === 'Enter') addItem(); });
  $('itemList').addEventListener('click', e => {
    const tg = e.target.closest('[data-tog]'), dl = e.target.closest('[data-del]');
    if (tg) {
      const it = (S.lists[LIST] || []).find(x => x.id === tg.getAttribute('data-tog')); if (!it) return;
      const done = !it.done;
      doOp({ k: 'item.put', list: LIST, it: { id: it.id, done: done, doneBy: senderId() } });
      // Gjøremål med stjerner: gi stjerner når det blir gjort (og ta dem tilbake hvis det angres)
      if (it.kid && it.stars) doOp({ k: 'star', id: rid(8), kid: it.kid, d: done ? it.stars : -it.stars, why: it.text });
      if (done && it.kid && it.stars) toast('+' + it.stars + ' ⭐ ' + nm(memberById(it.kid)));
    }
    if (dl) doOp({ k: 'item.del', list: LIST, id: dl.getAttribute('data-del') });
  });
  $('clearDone').onclick = () => doOp({ k: 'item.clear', list: LIST });

  // =========================================================== Kalender
  const EVCHIPS = [['Henter i barnehagen', 'Земање од градинка'], ['Leverer i barnehagen', 'Носење во градинка'], ['Trening', 'Тренинг'], ['Ringe baba og dedo', 'Повик со баба и дедо'], ['Bursdag', 'Роденден'], ['Lege/tannlege', 'Лекар/стоматолог']];
  function renderCalForm() {
    $('evChips').innerHTML = EVCHIPS.map(c => '<button data-chip="' + esc(L(c[0], c[1])) + '">' + esc(L(c[0], c[1])) + '</button>').join('');
    if (!$('evDate').value) $('evDate').value = ymd(new Date());
    const keep = $('evWho').value;
    $('evWho').innerHTML = '<option value="">' + L('Hvem? (valgfritt)', 'Кој? (по избор)') + '</option>' + S.members.filter(m => m.role !== 'home').map(m => '<option value="' + esc(m.id) + '">' + esc(m.av + ' ' + m.name) + '</option>').join('');
    $('evWho').value = keep;
  }
  function renderCal() {
    renderCalForm();
    const today = ymd(new Date());
    const evs = S.events.filter(e => e.date >= today);
    let lastDay = '', h = '';
    evs.forEach(e => {
      if (e.date !== lastDay) { lastDay = e.date; const d = new Date(e.date + 'T12:00:00'); h += '<div class="dayHead' + (e.date === today ? ' today' : '') + '">' + (e.date === today ? L('I dag', 'Денес') + ' · ' : '') + dateLong(d) + '</div>'; }
      h += evRow(e, false);
    });
    $('evList').innerHTML = h || '<div class="empty"><span class="e">📅</span>' + L('Ingen avtaler fremover', 'Нема настани') + '</div>';
  }
  $('evChips').addEventListener('click', e => { const b = e.target.closest('[data-chip]'); if (b) $('evTitle').value = b.getAttribute('data-chip'); });
  $('evAdd').onclick = () => {
    const t = $('evTitle').value.trim(), d = $('evDate').value;
    if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(d)) { toast(L('Skriv hva det gjelder og velg dato', 'Напиши што е и избери датум')); return; }
    doOp({ k: 'event.put', e: { id: rid(8), title: t.slice(0, 120), date: d, time: $('evTime').value || '', who: $('evWho').value || '', by: CFG.member } });
    $('evTitle').value = ''; $('evTime').value = ''; toast(L('Lagt i kalenderen', 'Додадено во календарот'));
  };
  $('evList').addEventListener('click', e => { const b = e.target.closest('[data-evdel]'); if (b) doOp({ k: 'event.del', id: b.getAttribute('data-evdel') }); });

  // =========================================================== Stjerner
  let goalKid = null;
  function renderStars() {
    const ks = kids(), adult = amAdult();
    $('starGrid').innerHTML = ks.map(k => {
      const st = S.stars[k.id] || { n: 0, goal: 20, prize: '' }, pct = Math.min(100, st.n / st.goal * 100), left = Math.max(0, st.goal - st.n);
      return '<div class="card kid"><div class="top">' + avHtml(k) + '<div class="grow"><b style="font-size:20px">' + esc(k.name) + '</b><div class="n">' + st.n + ' <small>⭐ ' + L('av', 'од') + ' ' + st.goal + '</small></div></div></div>' +
        '<div class="jar"><b style="width:' + pct + '%"></b></div>' +
        '<div>' + (st.prize ? '🎁 <span class="prize">' + esc(st.prize) + '</span> – ' : '') + (left ? L('mangler ', 'уште ') + left + ' ⭐' : '<b>' + L('Premien er nådd! 🎉', 'Наградата е освоена! 🎉') + '</b>') + '</div>' +
        (adult ? '<div class="acts"><button class="btn ok" data-star="' + esc(k.id) + '" data-d="1">+1 ⭐</button><button class="btn" data-star="' + esc(k.id) + '" data-d="-1">−1</button><button class="btn" data-goal="' + esc(k.id) + '">🎁</button></div>' : '') + '</div>';
    }).join('') || '<div class="card empty"><span class="e">⭐</span>' + L('Legg til barna under ⚙︎ → Familien (rolle: Barn).', 'Додај ги децата под ⚙︎ → Семејството (улога: Дете).') + '</div>';
    $('starLog').innerHTML = S.starLog.slice(0, 15).map(x => { const k = memberById(x.kid);
      return '<div class="slog"><span>' + esc(k ? k.av + ' ' + k.name : '') + ' <b>' + (x.d > 0 ? '+' : '') + x.d + ' ⭐</b> ' + esc(x.why) + '</span><span class="mute">' + hhmm(x.at) + '</span></div>'; }).join('') ||
      '<div class="mute small">' + L('Ingen ennå.', 'Сè уште нема.') + '</div>';
  }
  $('starGrid').addEventListener('click', e => {
    const s = e.target.closest('[data-star]'), g = e.target.closest('[data-goal]');
    if (s) { const d = +s.getAttribute('data-d'); doOp({ k: 'star', id: rid(8), kid: s.getAttribute('data-star'), d: d, why: d > 0 ? L('Bra jobba!', 'Браво!') : '' }); }
    if (g) {
      goalKid = g.getAttribute('data-goal'); const st = S.stars[goalKid] || { goal: 20, prize: '' };
      $('goalTitle').textContent = '🎁 ' + nm(memberById(goalKid)); $('goalN').value = st.goal; $('goalPrize').value = st.prize || '';
      show($('goalSheet'), true);
    }
  });
  $('goalSave').onclick = () => { doOp({ k: 'starcfg', kid: goalKid, goal: +$('goalN').value || 20, prize: $('goalPrize').value.trim() }); show($('goalSheet'), false); };
  $('goalReset').onclick = () => { doOp({ k: 'starcfg', kid: goalKid, goal: +$('goalN').value || 20, prize: $('goalPrize').value.trim(), reset: true }); show($('goalSheet'), false); };
  $('goalClose').onclick = () => show($('goalSheet'), false);

  // =========================================================== Innstillinger
  $('gearBtn').onclick = () => { renderSettings(); show($('settings'), true); updSelf(); };
  $('setClose').onclick = () => { show($('settings'), false); updSelf(); };
  $('reloadBtn').onclick = () => location.reload();
  $('langSel').onchange = e => {
    CFG.lang = e.target.value; LS.set('cfg', CFG); LS.set('lang', CFG.lang); applyLang(); render(); renderSettings();
    const m = me(); if (m && amAdult() && m.lang !== CFG.lang) doOp({ k: 'member.put', m: { id: m.id, lang: CFG.lang } });
  };
  $('switchMe').onclick = () => { show($('settings'), false); openWho(); };
  $('copyTopic').onclick = () => copyText($('myTopic').textContent);
  $('testPush').onclick = async () => { const m = me(); if (!m) return; const how = await ntfy(m.topic, L('Test fra Familie', 'Тест од Семејство'), L('Varslene virker 🎉', 'Известувањата работат 🎉'), { tags: 'tada' }); toast(L('Sendt', 'Испратено') + (how !== 'ok' ? ' (' + how + ')' : '')); };
  $('famIn').onchange = e => doOp({ k: 'fam', name: e.target.value.trim() || 'Familie' });
  $('leaveBtn').onclick = () => {
    if (!window.confirm(L('Fjerne familien fra denne enheten? (Familien slettes ikke for de andre.)', 'Да се отстрани семејството од уредот?'))) return;
    LS.del('cfg'); LS.del('queue'); DB.del('state').then(() => location.replace(BASE));
  };
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(() => toast(L('Kopiert', 'Копирано')), () => toast(t, 6000));
    else toast(t, 6000);
  }
  function renderSettings() {
    const m = me();
    $('meRow').innerHTML = m ? avHtml(m) + '<div class="grow"><b>' + esc(m.name) + '</b><span class="small mute">' + esc(L(ROLES[m.role][0], ROLES[m.role][1])) + (CFG.hub ? ' · ' + L('lagrer alt', 'чува сè') : '') + '</span></div>' : '';
    $('langSel').value = lang();
    show($('selfRow'), isHomeDevice()); $('selfChk').checked = LS.get('selfView', true);
    show($('devNameRow'), isHomeDevice()); $('devNameIn').value = LS.get('devName', '');
    $('myTopic').textContent = m ? m.topic : '';
    $('famIn').value = S.fam.name || '';
    show($('famAdmin'), amAdult() || CFG.hub);
    show($('hubSet'), CFG.hub);
    if (CFG.hub) {
      const hc = S.hubcfg;
      ['motionOn', 'soundOn', 'night'].forEach(k => { $('h_' + k).checked = !!hc[k]; });
      ['motionSens', 'soundSens'].forEach(k => { $('h_' + k).value = hc[k]; $('h_' + k + 'V').textContent = hc[k]; });
      $('stopNow').textContent = hc.stopName ? L('Valgt: ', 'Избрано: ') + hc.stopName : '';
    }
    $('aboutTxt').textContent = 'Familie v1 · ' + (CFG.hub ? L('Denne iPaden er hjemme-iPaden og lagrer alt.', 'Овој iPad чува сè.') : L('Lagret hos hjemme-iPaden.', 'Се чува на домашниот iPad.')) + ' · ' + L('Familiekode', 'Код') + ' ' + CFG.fam + ' · ' + L('Enhet', 'Уред') + ' ' + (CFG.hub ? 'hub' : CFG.dev);
    renderSettingsLists();
  }
  function renderSettingsLists() {
    const on = onlineMembers();
    $('memList').innerHTML = S.members.map(x => '<div class="mem">' + avHtml(x, on.indexOf(x.id) >= 0) + '<div class="grow" style="margin-left:10px"><b>' + esc(x.name) + '</b><span class="small mute">' +
      esc(L(ROLES[x.role][0], ROLES[x.role][1])) + ' · ' + (x.lang === 'mk' ? 'MK' : 'NO') + '</span></div><button class="btn" data-mem="' + esc(x.id) + '">' + L('Endre / koble til', 'Измени / поврзи') + '</button></div>').join('');
  }
  ['motionOn', 'soundOn', 'night'].forEach(k => $('h_' + k).addEventListener('change', e => { const c = {}; c[k] = e.target.checked; doOp({ k: 'hubcfg', c: c }); nightCheck(); }));
  ['motionSens', 'soundSens'].forEach(k => $('h_' + k).addEventListener('change', e => { const c = {}; c[k] = +e.target.value; $('h_' + k + 'V').textContent = c[k]; doOp({ k: 'hubcfg', c: c }); }));
  let stopT;
  $('stopQ').addEventListener('input', e => {
    clearTimeout(stopT); const q = e.target.value.trim();
    if (q.length < 3) { $('stopRes').innerHTML = ''; return; }
    stopT = setTimeout(async () => {
      try {
        const r = await fetch('https://api.entur.io/geocoder/v1/autocomplete?lang=no&size=6&layers=venue&text=' + enc(q), { headers: { 'ET-Client-Name': 'privat-familieapp' } });
        const j = await r.json(); $('stopRes').innerHTML = '';
        j.features.forEach(f => {
          const p = f.properties; if (!/^NSR:StopPlace:\d+$/.test(p.id)) return;
          const b = document.createElement('button'); b.className = 'btn wide'; b.style.marginTop = '6px'; b.style.textAlign = 'left';
          b.textContent = p.name + (p.locality ? ', ' + p.locality : '');
          b.onclick = () => {
            doOp({ k: 'hubcfg', c: { stopId: p.id, stopName: b.textContent, place: p.locality || p.name, lat: Math.round(f.geometry.coordinates[1] * 1e4) / 1e4, lon: Math.round(f.geometry.coordinates[0] * 1e4) / 1e4 } });
            $('stopRes').innerHTML = ''; $('stopQ').value = ''; renderSettings(); weather(); departures();
          };
          $('stopRes').appendChild(b);
        });
      } catch (err) {}
    }, 400);
  });

  // ---------- Person: endre og invitere
  let editId = null, editEmo = '';
  $('memList').addEventListener('click', e => { const b = e.target.closest('[data-mem]'); if (b) openMem(b.getAttribute('data-mem')); });
  $('addMem').onclick = () => {
    const m = newMember(L('Ny person', 'Нова личност'), 'adult', '🙂', 'no', S.members.length);
    doOp({ k: 'member.put', m: m }); openMem(m.id);
  };
  function openMem(id) {
    const m = memberById(id); if (!m) return;
    editId = id; editEmo = m.av;
    $('memTitle').textContent = m.av + ' ' + m.name;
    $('memName').value = m.name; $('memLang').value = m.lang || 'no'; $('memFt').value = m.ft || '';
    show($('memFtBox'), m.role !== 'kid');
    $('memRole').innerHTML = Object.keys(ROLES).map(r => '<option value="' + r + '">' + L(ROLES[r][0], ROLES[r][1]) + '</option>').join('');
    $('memRole').value = m.role;
    $('memEmo').innerHTML = EMOJI.map(x => '<button data-emo="' + x + '" class="' + (x === m.av ? 'on' : '') + '">' + x + '</button>').join('');
    show($('memDel'), m.id !== CFG.member);
    const link = BASE + '#join-' + CFG.fam + '-' + m.id;
    $('invLink').textContent = link; $('qr').innerHTML = '';
    show($('inviteBox'), m.role !== 'kid');
    show($('memTestBox'), m.role === 'adult' || m.role === 'grand');
    $('memTopic').textContent = m.topic;
    loadQR().then(ok => { if (ok && editId === id) new QRCode($('qr'), { text: link, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M }); });
    show($('memSheet'), true);
  }
  $('memEmo').addEventListener('click', e => { const b = e.target.closest('[data-emo]'); if (!b) return; editEmo = b.getAttribute('data-emo'); document.querySelectorAll('#memEmo button').forEach(x => x.classList.toggle('on', x === b)); });
  $('memSave').onclick = () => {
    const ft = $('memFt').value.trim().slice(0, 80);
    if (ft && !/^(\+?[0-9 ()-]{5,20}|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(ft)) { toast(L('Skriv et telefonnummer eller en e-post', 'Внеси број или е-пошта')); return; }
    doOp({ k: 'member.put', m: { id: editId, name: $('memName').value.trim() || '?', av: editEmo, role: $('memRole').value, lang: $('memLang').value, ft: ft } });
    show($('memSheet'), false); renderSettings();
  };
  $('memDel').onclick = () => {
    if (!window.confirm(L('Slette denne personen fra familien?', 'Да се избрише оваа личност?'))) return;
    doOp({ k: 'member.del', id: editId }); show($('memSheet'), false); renderSettings();
  };
  $('memClose').onclick = () => show($('memSheet'), false);
  $('memTest').onclick = async () => {
    const m = memberById(editId); if (!m) return;
    const how = await ntfy(m.topic, L('Test fra ', 'Тест од ') + nm(me()), L('Hvis du ser dette, virker varslene 🎉', 'Ако го гледаш ова, известувањата работат 🎉'), { tags: 'tada', hash: openLink(m.id) });
    toast(L('Testvarsel sendt til ', 'Испратено до ') + m.name + (how !== 'ok' ? ' (' + how + ')' : ''), 4000);
  };
  $('copyInv').onclick = () => copyText($('invLink').textContent);

  // ---------- Hvem er du?
  function openWho() {
    if (!S) return;
    $('whoPick').innerHTML = S.members.filter(m => m.role !== 'kid').map(m => '<button class="callBtn" data-who="' + esc(m.id) + '">' + avHtml(m) + '<b>' + esc(m.name) + '</b><span>' + esc(L(ROLES[m.role][0], ROLES[m.role][1])) + '</span></button>').join('');
    show($('whoSheet'), true);
  }
  $('whoPick').addEventListener('click', e => {
    const b = e.target.closest('[data-who]'); if (!b) return;
    CFG.member = b.getAttribute('data-who');
    const m = me(); if (m && !LS.get('langChosen', false)) CFG.lang = m.lang || 'no';
    LS.set('cfg', CFG); show($('whoSheet'), false);
    if (NET.hub) sendObj(NET.hub, { t: 'iam', member: CFG.member });
    applyLang(); afterMember(); render();
  });

  // =========================================================== Oppstart og oppsett
  document.querySelectorAll('.langSw button').forEach(b => b.onclick = () => {
    LS.set('lang', b.getAttribute('data-lang')); LS.set('langChosen', true);
    if (CFG) { CFG.lang = b.getAttribute('data-lang'); LS.set('cfg', CFG); }
    applyLang(); renderSetupMembers();
  });
  let SETUP = [];
  function defaultMembers() {
    return [newMember(L('Pappa', 'Тато'), 'adult', '👨', lang(), 0), newMember(L('Mamma', 'Мама'), 'adult', '👩', lang(), 1),
      newMember(L('Hjemme', 'Дома'), 'home', '🏠', lang(), 2), newMember('Baba', 'grand', '👵', 'mk', 3), newMember('Dedo', 'grand', '👴', 'mk', 4)];
  }
  function renderSetupMembers() {
    $('sMems').innerHTML = SETUP.map((m, i) => '<div class="setupMem"><button class="eb" data-se="' + i + '">' + esc(m.av) + '</button><input type="text" data-sn="' + i + '" value="' + esc(m.name) + '">' +
      '<select data-sr="' + i + '">' + Object.keys(ROLES).map(r => '<option value="' + r + '"' + (r === m.role ? ' selected' : '') + '>' + L(ROLES[r][0], ROLES[r][1]) + '</option>').join('') + '</select>' +
      (m.role === 'home' ? '' : '<button class="btn ghost" data-sx="' + i + '">×</button>') + '</div>').join('');
  }
  $('sMems').addEventListener('input', e => { const i = e.target.getAttribute('data-sn'); if (i !== null) SETUP[+i].name = e.target.value; });
  $('sMems').addEventListener('change', e => { const i = e.target.getAttribute('data-sr'); if (i !== null) { SETUP[+i].role = e.target.value; } });
  $('sMems').addEventListener('click', e => {
    const x = e.target.closest('[data-sx]'), em = e.target.closest('[data-se]');
    if (x) { SETUP.splice(+x.getAttribute('data-sx'), 1); renderSetupMembers(); }
    if (em) { const m = SETUP[+em.getAttribute('data-se')]; m.av = EMOJI[(EMOJI.indexOf(m.av) + 1) % EMOJI.length]; em.textContent = m.av; }
  });
  $('sAddKid').onclick = () => { SETUP.push(newMember('', 'kid', SETUP.length % 2 ? '👦' : '👧', lang(), SETUP.length)); renderSetupMembers(); const ins = $('sMems').querySelectorAll('input'); ins[ins.length - 1].focus(); };
  $('sAddAdult').onclick = () => { SETUP.push(newMember('', 'adult', '🙂', lang(), SETUP.length)); renderSetupMembers(); };
  $('setupNew').onclick = () => { SETUP = defaultMembers(); renderSetupMembers(); show($('setup1'), false); show($('setup2'), true); };
  $('sBack').onclick = () => { show($('setup2'), false); show($('setup1'), true); };
  $('setupJoin').onclick = () => { $('joinHelp').style.fontWeight = '700'; toast(L('Åpne lenken du har fått, eller skann QR-koden', 'Отвори го линкот или скенирај QR-кодот'), 5000); };
  $('sCreate').onclick = () => {
    const mems = SETUP.filter(m => (m.name || '').trim()).map(m => { m.name = m.name.trim(); return m; });
    const home = mems.find(m => m.role === 'home');
    if (!home) { toast(L('Familien må ha «Hjemme»', 'Мора да има „Дома“')); return; }
    S = newState($('sFam').value.trim() || L('Familien', 'Семејство'), mems);
    CFG = { fam: rid(10), dev: 'hub', member: home.id, hub: true, lang: lang() };
    LS.set('cfg', CFG); DB.set('state', JSON.stringify(S));
    show($('setup'), false);
    boot();
    setTimeout(() => { toast(L('Familien er laget! Koble til telefonene under ⚙︎ → Familien.', 'Семејството е направено! Поврзи ги телефоните под ⚙︎.'), 6000); }, 800);
  };

  function afterMember() {
    applyLang();
    const m = me();
    if (m && m.role === 'home' && !DEVSTREAM) {
      $('tapName').textContent = (S.fam.name || '') ;
      $('ios12warn').textContent = window.navigator.standalone && IS_IOS12 ?
        L('Obs: på iOS 12 virker ikke kameraet når appen er lagt på Hjem-skjermen. Åpne den i Safari i stedet.', 'На iOS 12 камерата не работи од почетниот екран. Отвори во Safari.') : '';
      show($('tapStart'), true);
    }
    render();
  }
  $('joinRetry').onclick = () => location.reload();
  $('tapBtn').onclick = () => { unlockAudio(); show($('tapStart'), false); startDeviceMedia(); };

  async function boot() {
    applyLang();
    if (!S) { const raw = await DB.get('state'); if (raw) { try { S = JSON.parse(raw); } catch (e) { S = null; } } }
    setNet(false);
    if (S) { render(); afterMember(); }
    else if (!CFG.hub) { show($('setup'), true); show($('setup1'), false); show($('setup2'), false); show($('setupJoining'), true); }
    if (CFG.hub) { NET.online = [{ dev: 'hub', member: CFG.member, sess: SESSION }]; }
    clockTick(); setInterval(clockTick, 1000);
    weather(); setInterval(weather, 15 * 60000);
    departures(); setInterval(departures, 30000);
    nightCheck(); setInterval(nightCheck, 30000);
    if (await loadPeer()) startPeer(); else setNet(false, L('Ingen nett', 'Нема мрежа'));
    const h = location.hash;
    if (h === '#chat' || VIEW_AFTER === 'chat') setView('chat');
  }

  // Lenke: #join-FAMILIE-PERSON
  const h = location.hash;
  const jm = /^#join-([a-z0-9]{6,20})-([a-z0-9]{4,12})(?:-(chat))?$/.exec(h);
  if (jm && jm[3]) VIEW_AFTER = jm[3];
  if (jm) {
    if (CFG && CFG.fam && CFG.fam !== jm[1] && !window.confirm(L('Denne enheten er med i en annen familie. Bytte?', 'Овој уред е во друго семејство. Да се смени?'))) {
      history.replaceState(null, '', BASE);
    } else {
      if (!CFG || CFG.fam !== jm[1]) { DB.del('state'); S = null; }
      CFG = { fam: jm[1], dev: (CFG && CFG.fam === jm[1] && CFG.dev) || rid(8), member: jm[2], hub: false, lang: (CFG && CFG.lang) || LS.get('lang', 'no') };
      LS.set('cfg', CFG); history.replaceState(null, '', BASE);
    }
  }
  applyLang();
  if (CFG && CFG.fam) boot();
  else { show($('setup'), true); }
})();
