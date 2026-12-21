/* Bowl Picks 2027. No build step, no dependencies.
   Data: data/schedule.json (static), teams.json (static), picks.json (static),
         results.json (refreshed by tools/update_results.py).
   Everything on screen is derived from those files plus the viewer's clock. */
(() => {
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HOUR = 3600e3;
const TABS = ['now', 'standings', 'games', 'bracket', 'divide'];

let M = null;          // static model (schedule, teams, picks, results)
let C = null;          // derived state for "now"
let gFilter = 'up';    // Games tab filter
let sheetFor = null;   // family id whose sheet is open

/* ============================ loading ============================ */
const getJSON = (u, fresh) => fetch(fresh ? `${u}?m=${Math.floor(Date.now() / 60000)}` : u, fresh ? { cache: 'no-store' } : {})
  .then(r => { if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); });

async function init() {
  try {
    const [sch, tm, pk, rs] = await Promise.all([
      getJSON('data/schedule.json'), getJSON('data/teams.json'), getJSON('data/picks.json'),
      getJSON('data/results.json', true).catch(() => ({ games: {} })),
    ]);
    M = { games: sch.games, teams: tm.teams, order: tm.order, family: pk.family, entries: pk.entries, pool: pk.pool, results: rs };
    buildStatic();
    bindEvents();
    render({ enter: true });
    scheduleTick();
    schedulePull();
  } catch (e) {
    $('#view').innerHTML = `<div class="err"><b>Couldn't load the scoreboard.</b><br><small>${esc(e.message)}</small><br><button type="button" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => location.reload();
  }
}

function buildStatic() {
  M.byId = {}; M.idx = {};
  M.games.forEach((g, i) => { g.i = i; M.byId[g.id] = g; });
  M.order.forEach((k, i) => { M.idx[k] = i; });
  M.famById = {};
  M.family.forEach(f => { M.famById[f.id] = f; });
  // whole-pool pick counts per game: M.split[gi] = { counts: {teamIdx: n}, total }
  M.split = M.games.map((g, gi) => {
    const counts = {}; let total = 0;
    for (const e of M.entries) { const p = e.p[gi]; if (p >= 0) { counts[p] = (counts[p] || 0) + 1; total++; } }
    return { counts, total };
  });
}

/* ============================ derived state ============================ */
function compute(now) {
  const R = M.results.games || {};
  const c = { now, res: {}, state: {}, win: {}, teams: {}, P: {}, ko: {}, tv: {}, elim: new Set(), live: [], played: 0 };
  for (const g of M.games) {
    const r = R[g.id] || {};
    c.res[g.id] = r;
    const ko = new Date(r.kickoff || g.kickoff);
    c.ko[g.id] = ko;
    c.tv[g.id] = r.tv || g.tv;
    let st = r.state || 'pre';
    const age = now - ko;
    if (st === 'pre' && age >= 0) st = age > 5.5 * HOUR ? 'await' : 'underway';
    else if (st === 'live' && age > 7 * HOUR) st = 'await';
    c.state[g.id] = st;
    c.win[g.id] = st === 'final' ? (r.winner || null) : null;
    if (st === 'final') c.played++;
    if (st === 'live' || st === 'underway') c.live.push(g);

    let t;
    if (g.round === 'qf') t = [g.teams[0], c.win[g.feeds[0]] || null];
    else if (g.round === 'sf' || g.round === 'nc') t = [c.win[g.feeds[0]] || null, c.win[g.feeds[1]] || null];
    else t = g.teams;
    c.teams[g.id] = t;

    const pw = id => (c.win[id] ? new Set([c.win[id]]) : c.P[id]);
    let P;
    if (g.round === 'qf') P = new Set([g.teams[0], ...pw(g.feeds[0])]);
    else if (g.round === 'sf' || g.round === 'nc') P = new Set([...pw(g.feeds[0]), ...pw(g.feeds[1])]);
    else P = new Set(g.teams.filter(Boolean));
    c.P[g.id] = P;
    if (st === 'final' && g.round !== 'bowl') t.forEach(k => { if (k && k !== c.win[g.id]) c.elim.add(k); });
  }
  c.tbActual = M.results.tiebreakActual ?? null;

  const scoreOf = p => {
    let pts = 0, w = 0, l = 0, more = 0, alive = 0;
    M.games.forEach((g, gi) => {
      const k = p[gi] >= 0 ? M.order[p[gi]] : null;
      if (c.state[g.id] === 'final') { if (k && k === c.win[g.id]) { pts += g.w; w++; } else l++; }
      else if (k && c.P[g.id].has(k)) { more += g.w; alive++; }
    });
    return { pts, w, l, max: pts + more, alive };
  };
  const tbd = e => (c.tbActual == null ? 0 : (e.tb == null ? 1e9 : Math.abs(e.tb - c.tbActual)));
  const better = (a, b) => a.pts > b.pts || (a.pts === b.pts && tbd(a) < tbd(b));
  c.entries = M.entries.map(e => ({ tb: e.tb, f: e.f, ...scoreOf(e.p) }));
  c.entries.forEach(a => { a.rank = 1 + c.entries.reduce((n, b) => n + (better(b, a) ? 1 : 0), 0); });
  const sorted = [...c.entries].sort((a, b) => a.rank - b.rank);
  c.leader = sorted[0].pts;
  c.cash = sorted[Math.min(9, sorted.length - 1)].pts;
  c.fam = M.family.map(f => {
    const e = c.entries.find(x => x.f === f.id);
    const place = M.pool.places[e.rank - 1];
    return { ...e, f, place, tied: c.entries.filter(x => x.rank === e.rank).length > 1 };
  }).sort((a, b) => b.pts - a.pts || b.max - a.max || a.f.name.localeCompare(b.f.name));
  let r = 0, prev = null;
  c.fam.forEach((x, i) => { if (x.pts !== prev) r = i + 1; x.frank = r; prev = x.pts; });
  c.famRank = Object.fromEntries(c.fam.map(x => [x.f.id, x]));
  return c;
}

/* ============================ helpers ============================ */
const nm = k => (k ? M.teams[k].name : 'TBD');
const ab = k => (k ? M.teams[k].abbr : 'TBD');
const lum = hex => { const n = parseInt(hex.slice(1), 16); const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(n >> 16) + .7152 * f((n >> 8) & 255) + .0722 * f(n & 255); };
const tbStyle = k => { const t = M.teams[k]; return `--bg:${t.color};--fg:${lum(t.color) > .5 ? '#10140f' : '#fff'}`; };
const badge = (k, mini) => `<span class="tb${mini ? ' mini' : ''}" style="${tbStyle(k)}" title="${esc(nm(k))}">${esc(ab(k))}</span>`;
const dist = (a, b) => { const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16); return Math.hypot((x >> 16) - (y >> 16), ((x >> 8) & 255) - ((y >> 8) & 255), (x & 255) - (y & 255)); };
const segColor = (k, used) => {
  const t = M.teams[k];
  const base = (lum(t.color) < .03 || lum(t.color) > .85) ? t.alt : t.color;   // pure black / white teams read badly on a bar
  if (!used.some(u => dist(u, base) < 60)) return base;
  return used.some(u => dist(u, t.alt) < 60) ? '#8aa095' : t.alt;
};
const pct = (n, tot) => (tot ? Math.round(n / tot * 100) : 0);
const money = n => '$' + n.toLocaleString('en-US');
const ord = n => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

const fmtTime = d => new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(d);
const fmtDay = d => new Intl.DateTimeFormat([], { weekday: 'short', month: 'short', day: 'numeric' }).format(d);
const fmtLong = d => new Intl.DateTimeFormat([], { weekday: 'long', month: 'long', day: 'numeric' }).format(d);
const tzName = d => (new Intl.DateTimeFormat([], { timeZoneName: 'short' }).formatToParts(d).find(p => p.type === 'timeZoneName') || {}).value || '';
const dayKey = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
function dayLabel(d, now) {
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : fmtDay(d);
}
function until(ms) {
  if (ms < 60e3) return 'under a minute';
  const m = Math.round(ms / 60e3);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), mm = m % 60;
  if (h < 24) return `${h}h${mm ? ` ${mm}m` : ''}`;
  const d = Math.floor(h / 24), hh = h % 24;
  return `${d} day${d > 1 ? 's' : ''}${hh ? ` ${hh}h` : ''}`;
}

function av(f, st = '', o = {}) {
  const tag = o.inert ? 'span' : 'button';
  const attrs = o.inert ? '' : ` type="button" data-p="${f.id}" aria-label="${esc(f.name)}'s picks"`;
  return `<${tag}${attrs} class="av ${st}" style="--c:${f.color};${o.style || ''}"><img src="${f.photo}" alt="" width="60" height="60" loading="lazy"><span class="mk" aria-hidden="true"></span></${tag}>`;
}

/* ============================ game card ============================ */
function tbdLabel(g, s) {
  const fid = g.round === 'qf' ? g.feeds[0] : g.feeds[s];
  const fg = M.byId[fid];
  if (!fg) return 'To be decided';
  if (fg.round === 'r1') return `${nm(fg.teams[0])} or ${nm(fg.teams[1])}`;
  return `Winner of ${fg.name}`;
}

function picksByTeam(g) {
  const out = {};
  for (const f of M.family) { const k = f.picks[g.id]; if (k) (out[k] = out[k] || []).push(f); }
  return out;
}

function pickState(g, k) {
  if (C.state[g.id] === 'final') return C.win[g.id] === k ? 'ok' : 'bad';
  return C.P[g.id].has(k) ? '' : 'dead';
}

function splitBar(g) {
  const sp = M.split[g.i];
  if (!sp.total) return '';
  const known = C.teams[g.id].filter(Boolean);
  const cnt = k => sp.counts[M.idx[k]] || 0;
  let keys;
  if (known.length === 2) keys = known;
  else keys = [...C.P[g.id]].filter(cnt).sort((a, b) => cnt(b) - cnt(a));
  if (!keys.length) return '';
  const used = [];
  const segs = keys.map(k => { const col = segColor(k, used); used.push(col); return { k, n: cnt(k), col }; });
  const other = sp.total - segs.reduce((s, x) => s + x.n, 0);
  const bar = `<div class="bar" role="img" aria-label="Pool split: ${segs.map(s => `${nm(s.k)} ${pct(s.n, sp.total)}%`).join(', ')}">${segs.map(s => `<i style="width:${s.n / sp.total * 100}%;background:${s.col}"></i>`).join('')}${other > 0 ? `<i class="other" style="width:${other / sp.total * 100}%"></i>` : ''}</div>`;
  if (segs.length === 2) {
    return `<div class="split"><div class="lab"><span><b>${pct(segs[0].n, sp.total)}%</b> ${esc(ab(segs[0].k))}</span><span class="c">Whole pool</span><span>${esc(ab(segs[1].k))} <b>${pct(segs[1].n, sp.total)}%</b></span></div>${bar}</div>`;
  }
  const top = segs.slice(0, 4);
  return `<div class="split"><div class="lab"><span class="c">Whole pool picks</span><span>${sp.total} entries</span></div>${bar}<div class="legend">${top.map(s => `<span><i class="swatch" style="--c:${s.col}"></i>${esc(nm(s.k))} <b>${pct(s.n, sp.total)}%</b></span>`).join('')}${segs.length > 4 || other > 0 ? `<span>Others <b>${pct(sp.total - top.reduce((s, x) => s + x.n, 0), sp.total)}%</b></span>` : ''}</div></div>`;
}

function card(g, o = {}) {
  const id = g.id, st = C.state[id], t = C.teams[id], r = C.res[id];
  const by = picksByTeam(g);
  const showSeed = g.round !== 'bowl';
  const score = (st === 'final' || st === 'live') && r.score ? r.score : null;
  const win = C.win[id];
  const sides = [0, 1].map(s => {
    const k = t[s];
    if (!k) return `<div class="side tbd"><span class="tb">TBD</span><div class="tn"><b>${esc(tbdLabel(g, s))}</b></div><div class="sc"></div></div>`;
    const people = (by[k] || []).map(f => av(f, pickState(g, k))).join('');
    const cls = st === 'final' ? (win === k ? 'win' : 'lose') : '';
    const seed = showSeed && M.teams[k].seed ? `<span class="sd">${M.teams[k].seed}</span>` : '';
    return `<div class="side ${cls}">${badge(k)}<div class="tn"><b>${seed}${esc(nm(k))}</b>${people ? `<div class="avs">${people}</div>` : ''}</div><div class="sc">${score ? score[s] : ''}</div></div>`;
  }).join('');

  // picks for teams that are not (yet) on a side: waiting for a slot, or already knocked out
  const shown = new Set(t.filter(Boolean));
  const rest = Object.keys(by).filter(k => !shown.has(k));
  const others = rest.length ? `<div class="others"><span>Picked</span>${rest.map(k => `<span class="oth ${C.P[id].has(k) ? '' : 'dead'}">${by[k].map(f => av(f, C.P[id].has(k) ? '' : 'dead')).join('')}<em>${esc(nm(k))}</em></span>`).join('')}</div>` : '';

  let tag = '', when;
  const ko = C.ko[id];
  if (st === 'live') { tag = '<span class="tag live">Live</span>'; when = `<span>${esc(r.detail || 'In progress')}</span>`; }
  else if (st === 'underway') { tag = '<span class="tag live">Underway</span>'; when = `<span>Started ${fmtTime(ko)}</span>`; }
  else if (st === 'await') { tag = '<span class="tag">Final score soon</span>'; when = `<span>${dayLabel(ko, C.now)} ${fmtTime(ko)}</span>`; }
  else if (st === 'final') { tag = `<span class="tag fin">${esc((r.detail || 'Final').replace(/^Final\/?/, 'Final ').trim())}</span>`; when = `<span>${dayLabel(ko, C.now)} ${fmtTime(ko)}</span>`; }
  else if (st === 'off') { tag = '<span class="tag">Delayed</span>'; when = `<span>${esc(r.detail || 'Check back soon')}</span>`; }
  else when = `<span>${dayLabel(ko, C.now)} ${fmtTime(ko)}${ko - C.now < 24 * HOUR ? `, in ${until(ko - C.now)}` : ''}</span>`;

  const nextHint = o.hint ? `<div class="next">${esc(o.hint)}</div>` : '';
  const venue = o.noVenue ? '' : `<div class="g-foot">${esc([g.venue, g.city].filter(Boolean).join(', '))}</div>`;
  return `<article class="card ${st === 'live' || st === 'underway' ? 'is-live' : ''}" data-g="${id}">
    <div class="g-top"><h3 class="g-name">${esc(g.name)}${g.w > 1 ? `<span class="wt">${g.w} pts</span>` : ''}</h3>${tag}</div>
    <div class="g-when">${when}<span class="tv">${esc(C.tv[id])}</span></div>
    ${nextHint}<div class="sides">${sides}</div>${others}${splitBar(g)}${venue}</article>`;
}

/* ============================ hero ============================ */
function renderHero() {
  const now = C.now;
  const upcoming = M.games.filter(g => C.state[g.id] === 'pre').sort((a, b) => C.ko[a.id] - C.ko[b.id]);
  let html;
  if (C.live.length) {
    const names = C.live.map(g => g.name);
    html = `<span class="big">${C.live.length === 1 ? 'Live now' : `${C.live.length} games live now`}</span><span class="small">${esc(names.join(', '))}</span>`;
  } else if (upcoming.length) {
    const g = upcoming[0], ko = C.ko[g.id];
    html = `<span class="big">Next up: ${esc(g.name)}</span><span class="small">${esc(dayLabel(ko, now))} ${fmtTime(ko)} ${tzName(ko)} on ${esc(C.tv[g.id])}, in ${until(ko - now)}</span>`;
  } else if (C.played === M.games.length) {
    html = `<span class="big">That's a wrap</span><span class="small">${esc(C.fam[0].f.name)} finished on top of the family with ${C.fam[0].pts} points.</span>`;
  } else {
    html = `<span class="big">Waiting on final scores</span>`;
  }
  $('#status').innerHTML = html;
  $('#sub').textContent = `${M.family.length} family entries in a ${M.pool.entries} entry pool. ${C.played} of ${M.games.length} games final.`;
  const lead = C.fam[0].pts;
  $('#ribbon').innerHTML = C.fam.map(x => `<button type="button" class="rib ${x.pts === lead && lead > 0 ? 'first' : ''}" data-p="${x.f.id}">${av(x.f, '', { inert: true })}<span class="nm">${esc(x.f.name)}</span><span class="pt">${x.pts}<small>pts</small></span></button>`).join('');
}

/* ============================ tabs ============================ */
function viewNow() {
  const now = C.now;
  const sorted = [...M.games].sort((a, b) => C.ko[a.id] - C.ko[b.id]);
  const live = sorted.filter(g => C.live.includes(g) || C.state[g.id] === 'await');
  const today = sorted.filter(g => dayKey(C.ko[g.id]) === dayKey(now) && !live.includes(g));
  const pre = sorted.filter(g => C.state[g.id] === 'pre' && !today.includes(g));
  const recent = sorted.filter(g => C.state[g.id] === 'final' && !today.includes(g)).slice(-3).reverse();
  let h = '';
  if (live.length) h += `<section class="sec"><h2>Live now</h2><div class="body grid two">${live.map(g => card(g)).join('')}</div></section>`;
  h += `<section class="sec"><h2>Today</h2><div class="body">${today.length ? `<div class="grid two">${today.map(g => card(g)).join('')}</div>` : '<div class="empty">No other games today.</div>'}</div></section>`;
  if (pre.length) h += `<section class="sec"><h2>Coming up</h2><p class="lede">Times are in your time zone (${tzName(now)}).</p><div class="body grid two">${pre.slice(0, 4).map(g => card(g)).join('')}</div></section>`;
  if (recent.length) h += `<section class="sec"><h2>Earlier</h2><div class="body grid two">${recent.map(g => card(g)).join('')}</div></section>`;
  return h;
}

function viewStandings() {
  const rows = C.fam.map(x => {
    const cash = x.rank <= 10;
    return `<li><button type="button" class="lead ${x.frank === 1 && x.pts > 0 ? 'top' : ''}" data-p="${x.f.id}">
      <span class="rk">${x.frank}</span>${av(x.f, '', { inert: true })}
      <span class="who"><b>${esc(x.f.name)}</b><small>${x.tied ? 'T-' : ''}${ord(x.rank)} of ${M.pool.entries} in the pool</small></span>
      <span class="pts"><b>${x.pts}</b><small>points</small></span>
      <span class="meta"><span><b>${x.w}</b> right, <b>${x.l}</b> wrong</span><span>Best case <b>${x.max}</b></span>${cash ? `<span class="chip cash">${money(x.place)} spot</span>` : ''}</span>
    </button></li>`;
  }).join('');

  const left = M.games.reduce((s, g) => s + (C.state[g.id] === 'final' ? 0 : g.w), 0);
  let h = `<section class="sec"><h2>Family standings</h2><p class="lede">Tap anyone to see every pick they made.</p><div class="body"><ol class="lb">${rows}</ol></div></section>`;
  h += `<section class="sec"><h2>The pool</h2><div class="body stats">
    <div class="stat"><b>${C.leader}</b><small>Leader's points</small></div>
    <div class="stat"><b>${C.cash}</b><small>Points at the cash line (10th)</small></div>
    <div class="stat"><b>${left}</b><small>Points still on the table</small></div></div></section>`;
  h += `<section class="sec"><h2>Where we sit</h2><p class="lede">Each bar is how many of the ${M.pool.entries} entries have that many points.</p><div class="body hist-wrap"><div class="hist" id="hist"></div><div class="hist-axis" id="histAxis"></div><p class="hist-note"><i class="swatch cash"></i>Bars in amber are inside the top 10 payout places.</p></div></section>`;
  const pay = M.pool.places.map((p, i) => `<span><small>${ord(i + 1)}</small>${money(p)}</span>`).join('');
  h += `<details class="how"><summary>How scoring and payouts work</summary><div class="in"><p>Every bowl is worth 1 point. College Football Playoff games are worth more: first round 2, quarterfinals 3, semifinals 4, national championship 5. The tiebreaker is the closest guess to the total points scored in the championship game.</p><p>${M.pool.entries} entries at ${money(M.pool.fee)} makes a ${money(M.pool.purse)} pool. The top 10 get paid, and last place gets ${money(M.pool.last)} back.</p><div class="pay">${pay}</div></div></details>`;
  return h;
}

function viewGames() {
  const all = [...M.games].sort((a, b) => C.ko[a.id] - C.ko[b.id]);
  const isFin = g => C.state[g.id] === 'final';
  const up = all.filter(g => !isFin(g)), fin = all.filter(isFin).reverse();
  const list = gFilter === 'up' ? up : gFilter === 'fin' ? fin : all;
  const chips = `<div class="chips" role="group" aria-label="Filter games">
    <button type="button" data-f="up" aria-pressed="${gFilter === 'up'}">Upcoming<span>${up.length}</span></button>
    <button type="button" data-f="fin" aria-pressed="${gFilter === 'fin'}">Final<span>${fin.length}</span></button>
    <button type="button" data-f="all" aria-pressed="${gFilter === 'all'}">All<span>${all.length}</span></button></div>`;
  let h = chips;
  if (!list.length) return h + '<div class="empty">Nothing here yet.</div>';
  let last = '';
  for (const g of list) {
    const k = dayKey(C.ko[g.id]);
    if (k !== last) {
      if (last) h += '</div>';
      const n = list.filter(x => dayKey(C.ko[x.id]) === k).length;
      h += `<div class="day"><h3>${fmtLong(C.ko[g.id])}</h3><small>${n} game${n > 1 ? 's' : ''}</small></div><div class="grid two">`;
      last = k;
    }
    h += card(g);
  }
  return h + '</div>';
}

function viewBracket() {
  const G = id => M.byId[id];
  const qfOf = { g36: 'g40', g37: 'g41', g38: 'g42', g39: 'g43' };
  const hint = g => {
    if (g.round === 'r1') { const q = G(qfOf[g.id]); return `Winner plays ${nm(q.teams[0])} in the ${q.name}`; }
    if (g.round === 'qf') { const s = M.games.find(x => x.feeds && x.feeds.includes(g.id)); return `Winner goes to the ${s.name}`; }
    if (g.round === 'sf') return 'Winner plays for the title';
    return '';
  };
  // champion picks
  const champ = {};
  for (const f of M.family) { const k = f.picks.g46; if (k) (champ[k] = champ[k] || []).push(f); }
  const champRows = Object.keys(champ).sort((a, b) => champ[b].length - champ[a].length).map(k => {
    const out = C.elim.has(k);
    return `<div class="champ ${out ? 'out' : ''}">${badge(k)}<span class="nm">${esc(nm(k))}</span><div class="avs">${champ[k].map(f => av(f, out ? 'dead' : '')).join('')}</div></div>`;
  }).join('');
  // pool-wide champion odds
  const sp = M.split[M.byId.g46.i];
  const crowd = Object.keys(sp.counts).map(i => ({ k: M.order[i], n: sp.counts[i] })).sort((a, b) => b.n - a.n).slice(0, 6).map((x, i, arr) => {
    const out = C.elim.has(x.k);
    const col = M.teams[x.k].color;
    return `<div class="crow ${out ? 'out' : ''}">${badge(x.k, true)}<div><div style="display:flex;justify-content:space-between"><span>${esc(nm(x.k))}</span></div><div class="b"><i style="width:${x.n / arr[0].n * 100}%;background:${col}"></i></div></div><span class="p">${pct(x.n, sp.total)}%</span></div>`;
  }).join('');

  const rows = ['r1', 'qf', 'sf', 'nc'];
  const heads = [['First round', '2 points each'], ['Quarterfinals', '3 points each'], ['Semifinals', '4 points each'], ['National championship', '5 points']];
  let grid = heads.map((hd, i) => `<div class="col-h" style="grid-column:${i + 1}">${hd[0]}<small>${hd[1]}</small></div>`).join('');
  rows.forEach((rnd, ci) => {
    M.games.filter(g => g.round === rnd).forEach((g, ri) => {
      let rowSpec;
      if (rnd === 'r1' || rnd === 'qf') rowSpec = `${ri + 2}`;
      else if (rnd === 'sf') rowSpec = `${ri * 2 + 2} / span 2`;
      else rowSpec = '2 / span 4';
      grid += `<div class="${rnd === 'sf' ? 'sf' : rnd === 'nc' ? 'nc' : ''}" style="grid-column:${ci + 1};grid-row:${rowSpec};display:grid">${card(g, { hint: hint(g), noVenue: true })}</div>`;
    });
  });
  return `<section class="sec"><h2>Our champion picks</h2><div class="body champs">${champRows}</div></section>
    <section class="sec"><h2>The pool's champion picks</h2><div class="body crowd">${crowd}</div></section>
    <section class="sec"><h2>College Football Playoff</h2><p class="lede">Swipe sideways to follow the bracket. Faded faces picked a team that is already out.</p><div class="body bk-scroll"><div class="bk">${grid}</div></div></section>`;
}

function viewDivide() {
  // how often each of us sides with the plurality of the pool
  const stats = M.family.map(f => {
    let withC = 0, against = 0, bold = null;
    M.games.forEach((g, gi) => {
      const k = f.picks[g.id]; if (!k) return;
      const sp = M.split[gi]; if (!sp.total) return;
      const n = sp.counts[M.idx[k]] || 0, mx = Math.max(...Object.values(sp.counts));
      if (n >= mx) withC++; else against++;
      const alive = C.state[g.id] !== 'final' && C.P[g.id].has(k);
      if (alive && (!bold || n / sp.total < bold.p)) bold = { g, k, p: n / sp.total };
    });
    return { f, withC, against, bold };
  }).sort((a, b) => b.against - a.against);
  const ag = stats.map(s => {
    const tot = s.withC + s.against;
    return `<div class="ag">${av(s.f)}<div><b>${esc(s.f.name)}</b><div class="meter" role="img" aria-label="${s.withC} with the crowd, ${s.against} against"><i style="width:${s.withC / tot * 100}%"></i><i style="width:${s.against / tot * 100}%"></i></div><div class="line">With the crowd on ${s.withC}, against it on ${s.against}.${s.bold ? ` Boldest live pick: ${esc(nm(s.bold.k))} in the ${esc(s.bold.g.name)} (${Math.round(s.bold.p * 100)}% of the pool).` : ''}</div></div></div>`;
  }).join('');

  const pending = M.games.filter(g => C.state[g.id] !== 'final' && (g.round === 'bowl' || g.round === 'r1')).sort((a, b) => C.ko[a.id] - C.ko[b.id]);
  const famSplit = pending.filter(g => new Set(M.family.map(f => f.picks[g.id])).size > 1);
  const close = [...pending].filter(g => M.split[g.i].total && C.teams[g.id].filter(Boolean).length === 2).sort((a, b) => {
    const m = g => { const t = C.teams[g.id].map(k => M.split[g.i].counts[M.idx[k]] || 0); return Math.abs(t[0] - t[1]) / M.split[g.i].total; };
    return m(a) - m(b);
  }).slice(0, 4);
  const against = pending.filter(g => M.family.some(f => { const k = f.picks[g.id]; const sp = M.split[g.i]; return k && sp.total && (sp.counts[M.idx[k]] || 0) / sp.total < .35; })).slice(0, 6);

  const sect = (t, lede, gs, empty) => `<section class="sec"><h2>${t}</h2><p class="lede">${lede}</p><div class="body">${gs.length ? `<div class="grid two">${gs.map(g => card(g, { noVenue: true })).join('')}</div>` : `<div class="empty">${empty}</div>`}</div></section>`;
  return `<section class="sec"><h2>Us against the crowd</h2><p class="lede">The solid part of each bar is how often we sided with the pool's favorite. Amber is how often we went our own way.</p><div class="body agree">${ag}</div></section>`
    + sect('Closest calls in the pool', 'Upcoming games where the pool is nearly split down the middle.', close, 'No upcoming games.')
    + sect('We disagree with each other', 'Upcoming games where the family picked both sides.', famSplit, 'We agree on everything left.')
    + sect('Going against the grain', 'Games where one of us picked a team that under 35% of the pool is backing.', against, 'Nobody is out on a limb right now.');
}

/* ============================ person sheet ============================ */
function sheetHTML(f) {
  const x = C.famRank[f.id];
  const rows = M.games.map(g => {
    const k = f.picks[g.id], st = C.state[g.id];
    const t = C.teams[g.id];
    const sp = M.split[g.i];
    const share = k && sp.total ? pct(sp.counts[M.idx[k]] || 0, sp.total) : null;
    let res, cls;
    if (st === 'final') { const ok = C.win[g.id] === k; res = ok ? `+${g.w}` : 'Missed'; cls = ok ? 'ok' : 'bad'; }
    else if (k && C.P[g.id].has(k)) { res = 'Alive'; cls = 'alive'; }
    else { res = 'Out'; cls = 'dead'; }
    let opp = '';
    if (g.round === 'bowl' || g.round === 'r1') { const o = g.teams.find(z => z && z !== k); opp = o ? `vs ${nm(o)}` : ''; }
    else if (g.round === 'qf') { const o = t.find(z => z && z !== k); opp = o ? `vs ${nm(o)}` : ''; }
    const ko = C.ko[g.id];
    return { g, k, st, res, cls, opp, share, ko, html: `<li><div class="l1"><b>${esc(g.name)}${g.w > 1 ? `<span class="wt">${g.w} pts</span>` : ''}</b><span class="res ${cls}">${res}</span></div>
      <div class="l2">${k ? badge(k, true) : ''}<span class="pk">${esc(nm(k))}</span><small>${esc(opp)}</small></div>
      <div class="l1"><small>${st === 'final' ? 'Final' : `${dayLabel(ko, C.now)} ${fmtTime(ko)}`}</small><small>${share != null ? `${share}% of the pool picked this` : ''}</small></div></li>` };
  });
  const todo = rows.filter(r => r.st !== 'final').sort((a, b) => a.ko - b.ko);
  const done = rows.filter(r => r.st === 'final').sort((a, b) => b.ko - a.ko);
  return `<div class="sh-head" style="--c:${f.color}">${av(f, '', { inert: true })}
      <div><b>${esc(f.full)}</b><small>${x.pts} points, ${x.tied ? 'T-' : ''}${ord(x.rank)} of ${M.pool.entries}${x.rank <= 10 ? `, ${money(x.place)} spot` : ''}</small><small>Best case ${x.max} points. Title game guess: ${f.tb ?? 'none'} total points.</small></div>
      <button type="button" class="sh-close" id="shClose" aria-label="Close">&#10005;</button></div>
    <div class="sh-body">
      <h3>Still to play (${todo.length})</h3><ul class="pl">${todo.map(r => r.html).join('') || '<li><small>Nothing left.</small></li>'}</ul>
      <h3>Final (${done.length})</h3><ul class="pl">${done.map(r => r.html).join('') || '<li><small>No games final yet.</small></li>'}</ul>
    </div>`;
}
function openSheet(id) {
  const f = M.famById[id]; if (!f) return;
  sheetFor = id;
  const d = $('#sheet');
  d.innerHTML = sheetHTML(f);
  if (!d.open) d.showModal();
}

/* ============================ histogram ============================ */
function layoutHist() {
  const el = $('#hist'); if (!el) return;
  const pts = C.entries.map(e => e.pts);
  const max = Math.max(...pts, 1) + 1;                       // bins 0..max
  const bins = Array.from({ length: max + 1 }, () => 0);
  pts.forEach(p => bins[p]++);
  const top = Math.max(...bins);
  const H = 120, W = el.clientWidth || 300, binW = W / (max + 1);
  const people = C.fam.map(x => ({ x, cx: (x.pts + .5) * binW })).sort((a, b) => a.cx - b.cx);
  const lastX = [];
  people.forEach(p => { let l = 0; while (lastX[l] !== undefined && p.cx - lastX[l] < 34) l++; lastX[l] = p.cx; p.level = l; });
  const levels = Math.max(...people.map(p => p.level)) + 1;
  el.style.height = `${H + levels * 36 + 6}px`;
  el.innerHTML = `<div class="bars" style="height:${H}px">${bins.map((n, i) => `<i class="${i >= C.cash && C.cash > 0 ? 'in' : ''}" style="height:${n ? Math.max(3, n / top * H) : 0}px" title="${n} entries with ${i} points"></i>`).join('')}</div>`
    + people.map(p => `<span class="stem" style="left:${p.cx}px;height:${H + p.level * 36 + 8}px;--c:${p.x.f.color}"></span>`).join('')
    + people.map(p => av(p.x.f, '', { style: `left:${p.cx}px;bottom:${H + p.level * 36 + 8}px` })).join('');
  const ax = $('#histAxis');
  const step = max > 40 ? 10 : 5;
  ax.innerHTML = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => `<span style="left:${(i * step + .5) / (max + 1) * 100}%">${i * step}</span>`).join('');
}

/* ============================ render ============================ */
function currentTab() { const h = location.hash.slice(1); return TABS.includes(h) ? h : 'now'; }

function render(o = {}) {
  C = compute(new Date());
  const tab = currentTab();
  renderHero();
  document.querySelectorAll('#tabs button').forEach(b => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const view = $('#view');
  view.innerHTML = { now: viewNow, standings: viewStandings, games: viewGames, bracket: viewBracket, divide: viewDivide }[tab]();
  if (o.enter) { view.classList.add('enter'); setTimeout(() => view.classList.remove('enter'), 600); }
  if (tab === 'standings') layoutHist();
  const upd = M.results.updated ? new Date(M.results.updated) : null;
  $('#foot').innerHTML = `<p>Scores from ESPN${upd ? `, last updated ${dayLabel(upd, C.now)} ${fmtTime(upd)} ${tzName(upd)}` : ''}. This page refreshes itself during games.</p><p>Family picks and the pool's pick split come from the Herrmann / Hall pool sheets. Other entrants are anonymous.</p>`;
  if (sheetFor && $('#sheet').open) $('#sheet').innerHTML = sheetHTML(M.famById[sheetFor]);
}

/* ============================ events + timers ============================ */
function bindEvents() {
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]'); if (!b) return;
    if (currentTab() === b.dataset.tab) { scrollTo({ top: 0, behavior: 'smooth' }); return; }
    location.hash = b.dataset.tab;
  });
  addEventListener('hashchange', () => { render({ enter: true }); scrollTo({ top: 0 }); });
  document.addEventListener('click', e => {
    const p = e.target.closest('[data-p]');
    if (p) { openSheet(p.dataset.p); return; }
    const f = e.target.closest('button[data-f]');
    if (f) { gFilter = f.dataset.f; render({ enter: true }); return; }
    if (e.target.closest('#shClose') || e.target === $('#sheet')) $('#sheet').close();
  });
  $('#sheet').addEventListener('close', () => { sheetFor = null; });
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(layoutHist, 120); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { pullResults(); render(); } });
}

function scheduleTick() { setInterval(() => { if (!document.hidden) render(); }, 30e3); }

async function pullResults() {
  try { M.results = await getJSON('data/results.json', true); render(); } catch (e) { /* keep what we have */ }
}
function schedulePull() {
  const busy = C && (C.live.length || M.games.some(g => C.state[g.id] === 'pre' && C.ko[g.id] - C.now < 3 * HOUR));
  setTimeout(async () => { await pullResults(); schedulePull(); }, busy ? 60e3 : 300e3);
}

init();
})();
