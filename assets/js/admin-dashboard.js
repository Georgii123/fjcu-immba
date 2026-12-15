/**
 * Back-office Dashboard (admin-dashboard.html): 4 KPIs computed only from imMBA Market orders.
 * Read-only (admins can read orders, never change them). Every KPI is compared with the period before it.
 *   1. Order value      = sum of order totals, cancelled orders excluded   (how big is the market?)
 *   2. Commission       = platform fee of COMPLETED orders                 (what does the platform earn?)
 *   3. Completion rate  = completed / (completed + cancelled)              (do orders actually finish?)
 *   4. Needs attention  = open orders with no change for 7+ days           (what must a human fix today?)
 */
(() => {
  const $ = id => document.getElementById(id);
  const cfg = window.SUPABASE_CONFIG;
  let sb = null, orders = [], ctx = null;
  const STUCK_DAYS = 7, DAY = 864e5;
  const money = n => 'NT$' + Math.round(Number(n || 0)).toLocaleString('en-US');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dmy = t => new Date(t).toLocaleDateString('en-GB');
  const isStuck = o => !['completed', 'cancelled'].includes(o.status) && Date.now() - new Date(o.updated_at) > STUCK_DAYS * DAY;

  /** KPI numbers for orders created in [from, to). Exposed on window for the tests. */
  function compute(list, from, to) {
    const inR = list.filter(o => { const t = +new Date(o.created_at); return t >= from && t < to; });
    const done = inR.filter(o => o.status === 'completed'), canc = inR.filter(o => o.status === 'cancelled');
    return {
      n: inR.length,
      value: inR.filter(o => o.status !== 'cancelled').reduce((n, o) => n + (o.total || 0), 0),
      commission: done.reduce((n, o) => n + (o.platform_fee || 0), 0),
      completed: done.length, cancelled: canc.length, open: inR.length - done.length - canc.length,
      rate: done.length + canc.length ? done.length / (done.length + canc.length) : null
    };
  }
  window.DashboardKpi = { compute };

  function delta(cur, prev, kind) {
    if (prev == null || cur == null) return '';
    let txt, up;
    if (kind === 'pp') { const d = Math.round((cur - prev) * 100); if (d === 0) return '<span class="text-slate-500">no change vs previous period</span>'; up = d > 0; txt = `${Math.abs(d)} pts`; }
    else {
      if (prev === 0) return cur === 0 ? '<span class="text-slate-500">no change vs previous period</span>' : '<span class="text-slate-500">new: nothing in the previous period</span>';
      const d = Math.round((cur - prev) / prev * 100); if (d === 0) return '<span class="text-slate-500">no change vs previous period</span>'; up = d > 0; txt = `${Math.abs(d)}%`;
    }
    return `<span class="font-bold ${up ? 'text-emerald-700' : 'text-red-700'}">${up ? '▲' : '▼'} ${txt}</span> <span class="text-slate-500">vs previous period</span>`;
  }


  // ---------- charts (plain SVG, no library) ----------
  const NAVY = '#0f172a', BURG = '#800020', GREY = '#cbd5e1', GREEN = '#047857', AMBER = '#b45309';
  const short = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(n));
  const lab = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const svg = (inner, label) => `<svg viewBox="0 0 360 160" class="w-full h-auto mt-4" role="img" aria-label="${esc(label)}" font-family="Inter, sans-serif" font-size="10">${inner}</svg>`;
  const empty = msg => `<p class="mt-4 py-10 text-center text-xs text-slate-400 bg-slate-50">${msg}</p>`;

  /** Time buckets for the chosen range: up to 7 days -> one per day, up to 31 -> 6, up to 92 -> 9, longer -> one per month (max 12). */
  function buckets() {
    const { from, end } = ctx, len = Math.round((end - from) / DAY), out = [];
    if (len <= 92) {
      const n = len <= 7 ? Math.max(1, len) : len <= 31 ? 6 : 9, size = (end - from) / n;
      for (let i = 0; i < n; i++) { const a = from + i * size; out.push({ a, b: i === n - 1 ? end : a + size, label: lab(a) }); }
      return out;
    }
    let d = new Date(new Date(from).getFullYear(), new Date(from).getMonth(), 1);
    while (+d < end) { const e = new Date(d.getFullYear(), d.getMonth() + 1, 1); out.push({ a: Math.max(+d, from), b: Math.min(+e, end), label: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }) }); d = e; }
    return out.slice(-12);
  }
  const inB = (o, b) => { const t = +new Date(o.created_at); return t >= b.a && t < b.b; };
  const nice = v => { const e = Math.pow(10, Math.floor(Math.log10(v))), m = v / e; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e; };   // round axis top to 1/2/5 x 10^n
  const frame = (max, w = 360, h = 160, L = 34, R = 8, T = 14, B = 26) => {
    const y = v => T + (h - T - B) * (1 - v / max);
    const grid = [0, .5, 1].map(f => `<line x1="${L}" x2="${w - R}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="#e2e8f0"/><text x="${L - 4}" y="${y(max * f) + 3}" text-anchor="end" fill="#64748b">${short(max * f)}</text>`).join('');
    return { y, grid, L, R, T, B, w, h };
  };
  const xlabels = (bs, x) => bs.map((b, i) => (bs.length > 8 && i % 2) ? '' : `<text x="${x(i)}" y="154" text-anchor="middle" fill="#64748b">${b.label}</text>`).join('');

  /** Column chart: order value per time bucket. */
  function columnChart() {
    const bs = buckets(); if (!bs.length) return empty('No orders yet.');
    const vals = bs.map(b => orders.filter(o => inB(o, b) && o.status !== 'cancelled').reduce((n, o) => n + (o.total || 0), 0));
    const max = nice(Math.max(10, ...vals) * 1.1), f = frame(max), step = (f.w - f.L - f.R) / bs.length, bw = Math.min(34, step * .62);
    const x = i => f.L + step * i + step / 2;
    const bars = vals.map((v, i) => `<g><rect x="${x(i) - bw / 2}" y="${f.y(v)}" width="${bw}" height="${Math.max(0, f.y(0) - f.y(v))}" fill="${NAVY}"><title>${bs[i].label}: ${money(v)}</title></rect>${v ? `<text x="${x(i)}" y="${f.y(v) - 3}" text-anchor="middle" fill="${NAVY}" font-weight="700">${short(v)}</text>` : ''}</g>`).join('');
    return svg(f.grid + bars + xlabels(bs, x), 'Column chart of order value per period: ' + vals.map((v, i) => bs[i].label + ' ' + money(v)).join(', '));
  }

  /** Line chart: commission earned (running total) per time bucket. */
  function lineChart() {
    const bs = buckets(); if (!bs.length) return empty('No orders yet.');
    let run = 0; const vals = bs.map(b => (run += orders.filter(o => inB(o, b) && o.status === 'completed').reduce((n, o) => n + (o.platform_fee || 0), 0)));
    const max = nice(Math.max(4, ...vals) * 1.15), f = frame(max), step = (f.w - f.L - f.R) / bs.length, x = i => f.L + step * i + step / 2;
    const pts = vals.map((v, i) => `${x(i)},${f.y(v)}`).join(' ');
    const area = `${x(0)},${f.y(0)} ${pts} ${x(vals.length - 1)},${f.y(0)}`;
    const dots = vals.map((v, i) => `<circle cx="${x(i)}" cy="${f.y(v)}" r="3.5" fill="${BURG}"><title>${bs[i].label}: ${money(v)} earned so far</title></circle>`).join('');
    return svg(f.grid + `<polygon points="${area}" fill="${BURG}" opacity=".08"/><polyline points="${pts}" fill="none" stroke="${BURG}" stroke-width="2.5" stroke-linejoin="round"/>` + dots +
      `<text x="${x(vals.length - 1)}" y="${f.y(vals[vals.length - 1]) - 8}" text-anchor="end" fill="${BURG}" font-weight="700">${money(vals[vals.length - 1])}</text>` + xlabels(bs, x),
      'Line chart of commission earned, running total: ' + vals.map((v, i) => bs[i].label + ' ' + money(v)).join(', '));
  }

  /** Donut (pie) chart: completed / cancelled / still open. */
  function pieChart() {
    const c = ctx.c, parts = [['Completed', c.completed, GREEN], ['Cancelled', c.cancelled, '#94a3b8'], ['Still open', c.open, AMBER]], tot = c.n;
    if (!tot) return empty('No orders in this period.');
    const R = 52, CX = 80, CY = 80, C2 = 2 * Math.PI * R; let off = 0;
    const arcs = parts.filter(x => x[1]).map(([n, v, col]) => { const len = v / tot * C2, a = `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="${col}" stroke-width="22" stroke-dasharray="${len} ${C2 - len}" stroke-dashoffset="${-off}" transform="rotate(-90 ${CX} ${CY})"><title>${n}: ${v} of ${tot}</title></circle>`; off += len; return a; }).join('');
    const legend = parts.map(([n, v, col], i) => `<rect x="170" y="${48 + i * 26}" width="11" height="11" fill="${col}"/><text x="188" y="${58 + i * 26}" fill="#0f172a" font-size="11"><tspan font-weight="700">${v}</tspan> ${n}</text>`).join('');
    const mid = c.rate == null ? '—' : Math.round(c.rate * 100) + '%';
    return svg(arcs + `<text x="${CX}" y="${CY + 2}" text-anchor="middle" font-size="18" font-weight="700" fill="#0f172a">${mid}</text><text x="${CX}" y="${CY + 15}" text-anchor="middle" fill="#64748b" font-size="9">completed</text>` + legend,
      `Pie chart of ${tot} orders: ${c.completed} completed, ${c.cancelled} cancelled, ${c.open} still open`);
  }

  /** Column chart: stuck orders grouped by how long they have waited. */
  function attentionChart() {
    const g = [['7-13 days', 7, 14], ['14-29 days', 14, 30], ['30+ days', 30, 1e9]];
    const vals = g.map(([, a, b]) => ctx.stuck.filter(o => { const d = (Date.now() - new Date(o.updated_at)) / DAY; return d >= a && d < b; }).length);
    const max = nice(Math.max(2, ...vals) * 1.2), f = frame(max), step = (f.w - f.L - f.R) / g.length, bw = 44, x = i => f.L + step * i + step / 2;
    const bars = vals.map((v, i) => `<g><rect x="${x(i) - bw / 2}" y="${f.y(v)}" width="${bw}" height="${Math.max(0, f.y(0) - f.y(v))}" fill="${i === 0 ? AMBER : '#b91c1c'}"><title>${g[i][0]}: ${v} order(s)</title></rect><text x="${x(i)}" y="${f.y(v) - 3}" text-anchor="middle" font-weight="700" fill="${NAVY}">${v}</text></g>`).join('');
    const xl = g.map((gg, i) => `<text x="${x(i)}" y="154" text-anchor="middle" fill="#64748b">${gg[0]}</text>`).join('');
    return svg(f.grid + bars + xl, 'Column chart of stuck orders by waiting time: ' + g.map((gg, i) => gg[0] + ' ' + vals[i]).join(', '));
  }

  function card(key, title, big, line, sub, why, chart) {
    return `<button type="button" data-kpi="${key}" class="text-left bg-white border border-slate-200 border-t-2 border-t-burgundy p-6 cursor-pointer transition duration-200 hover:-translate-y-1 hover:shadow-lg hover:border-burgundy focus:outline-none focus-visible:ring-2 focus-visible:ring-burgundy" aria-haspopup="dialog">
      <p class="text-[11px] uppercase tracking-wider font-bold text-slate-500">${title}</p>
      <p class="font-num text-4xl font-bold text-slate-900 mt-2 leading-none">${big}</p>
      <p class="text-xs mt-3">${line}</p>
      ${chart}
      <p class="text-xs text-slate-600 mt-3">${sub}</p>
      <p class="text-[11px] text-slate-400 mt-3 pt-3 border-t border-slate-100">${why}</p>
      <p class="text-[11px] font-bold text-burgundy mt-2 uppercase tracking-wider">View the orders &rarr;</p></button>`;
  }

  function render() {
    const fv = $('p-from').value, tv = $('p-to').value, note = $('kpi-note');
    if (!fv || !tv) { note.textContent = 'Choose both a From and a To date.'; return; }
    const from = +new Date(fv + 'T00:00:00'), end = +new Date(tv + 'T00:00:00') + DAY;   // To day is included
    if (end <= from) { note.textContent = 'The From date must be on or before the To date.'; return; }
    const prevFrom = from - (end - from);
    const c = compute(orders, from, end), p = compute(orders, prevFrom, from);
    const stuck = orders.filter(isStuck);
    const oldest = stuck.length ? Math.floor((Date.now() - Math.min(...stuck.map(o => +new Date(o.updated_at)))) / DAY) : 0;
    const label = `from ${dmy(from)} to ${dmy(end - 1)}`;
    ctx = { from, end, label, stuck, oldest, c, p };
    $('kpis').innerHTML =
      card('value', 'Order value', money(c.value), p ? delta(c.value, p.value) : '<span class="text-slate-500">all time</span>',
        `${c.n - c.cancelled} order${c.n - c.cancelled === 1 ? '' : 's'} placed ${label} (cancelled orders not counted).`,
        'Why: shows how big the marketplace is and whether it is growing.', columnChart()) +
      card('commission', 'Platform commission', money(c.commission), p ? delta(c.commission, p.commission) : '<span class="text-slate-500">all time</span>',
        `${c.completed} completed order${c.completed === 1 ? '' : 's'}. Only finished orders earn the fee.`,
        'Why: this is the income the platform really keeps.', lineChart()) +
      card('rate', 'Completion rate', c.rate == null ? '—' : Math.round(c.rate * 100) + '%', p ? delta(c.rate, p.rate, 'pp') : '<span class="text-slate-500">all time</span>',
        `${c.completed} completed · ${c.cancelled} cancelled · ${c.open} still open.`,
        'Why: tells whether buyers and sellers can finish a deal, the trust signal of a marketplace.', pieChart()) +
      card('attention', 'Needs attention', String(stuck.length), stuck.length ? `<span class="font-bold text-red-700">Act now</span>` : '<span class="font-bold text-emerald-700">All clear</span>',
        stuck.length ? `Open orders with no change for ${STUCK_DAYS}+ days. The oldest has waited ${oldest} days.` : `No open order has been stuck for ${STUCK_DAYS}+ days.`,
        'Why: the only KPI that asks a person to do something today. It does not depend on the period.', attentionChart());
    $('kpi-note').textContent = `Period uses the date each order was placed. "Previous period" is the same number of days just before your From date. Updated ${new Date().toLocaleTimeString('en-GB', { hour12: false })}.`;
  }

  // ---------- windows (one <dialog>) ----------
  const STATUS = { pending_payment: 'Waiting for payment', ready_to_ship: 'Ready to ship', shipped: 'Shipped', completed: 'Completed', cancelled: 'Cancelled' };
  const day = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const inPeriod = o => { const t = +new Date(o.created_at); return t >= ctx.from && t < ctx.end; };

  function table(rows, cols) {
    if (!rows.length) return '<p class="text-sm text-slate-500 py-6 text-center">No orders to show for this period.</p>';
    return `<div class="overflow-x-auto"><table class="w-full text-xs text-left"><thead><tr class="text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-200">${cols.map(c => `<th class="py-2 pr-3 font-bold ${c.r ? 'text-right' : ''}">${c.h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(o => `<tr class="border-b border-slate-100">${cols.map(c => `<td class="py-2 pr-3 ${c.r ? 'text-right font-semibold' : ''}">${c.f(o)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  const C = {
    id: { h: 'Order', f: o => `<span class="font-mono">${esc(String(o.id).slice(0, 8))}</span>` },
    date: { h: 'Placed', f: o => day(o.created_at) },
    buyer: { h: 'Buyer', f: o => esc(o.buyer_name || '') },
    seller: { h: 'Seller', f: o => esc(o.seller_name || '') },
    status: { h: 'Status', f: o => STATUS[o.status] || esc(o.status) },
    total: { h: 'Total', r: 1, f: o => money(o.total) },
    fee: { h: 'Commission', r: 1, f: o => money(o.platform_fee) },
    wait: { h: 'No change for', r: 1, f: o => Math.floor((Date.now() - new Date(o.updated_at)) / DAY) + ' days' }
  };
  function detail(key) {
    const per = ctx.label, inR = orders.filter(inPeriod);
    if (key === 'value') {
      const rows = inR.filter(o => o.status !== 'cancelled');
      return { title: 'Order value', formula: `Sum of the totals of every order placed ${per}, cancelled orders left out. Total = items + shipping.`,
        summary: `${rows.length} orders = ${money(ctx.c.value)}`, body: table(rows, [C.id, C.date, C.buyer, C.seller, C.status, C.total]) };
    }
    if (key === 'commission') {
      const rows = inR.filter(o => o.status === 'completed');
      return { title: 'Platform commission', formula: `Commission of every completed order placed ${per}. Orders that are still open or cancelled earn nothing.`,
        summary: `${rows.length} completed orders = ${money(ctx.c.commission)}`, body: table(rows, [C.id, C.date, C.buyer, C.seller, C.total, C.fee]) };
    }
    if (key === 'rate') {
      const c = ctx.c, rows = inR.slice().sort((a, b) => a.status.localeCompare(b.status));
      return { title: 'Completion rate', formula: `Completed ÷ (completed + cancelled) for orders placed ${per}. Orders still open are not counted yet.`,
        summary: `${c.completed} completed · ${c.cancelled} cancelled · ${c.open} still open`, body: table(rows, [C.id, C.date, C.buyer, C.seller, C.status, C.total]) };
    }
    const rows = ctx.stuck.slice().sort((a, b) => new Date(a.updated_at) - new Date(b.updated_at));
    return { title: 'Needs attention', formula: `Open orders (not completed, not cancelled) with no change for ${STUCK_DAYS}+ days. Does not depend on the period.`,
      summary: rows.length ? `${rows.length} order${rows.length === 1 ? '' : 's'}, oldest waiting ${ctx.oldest} days` : 'Nothing is stuck', body: table(rows, [C.id, C.buyer, C.seller, C.status, C.total, C.wait]) };
  }
  function openWindow(key) {
    const d = detail(key), dlg = $('kpi-dialog');
    $('kpi-title').textContent = d.title; $('kpi-formula').textContent = d.formula; $('kpi-summary').textContent = d.summary; $('kpi-body').innerHTML = d.body;
    if (!dlg.open) dlg.showModal();
  }

  async function enterApp(session) {
    $('auth').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('btn-logout').classList.remove('hidden');
    const em = $('user-email'); em.textContent = session.user.email || ''; em.classList.toggle('hidden', !em.textContent);
    const { data, error } = await sb.from('market_orders').select('id,status,total,platform_fee,created_at,updated_at,buyer_name,seller_name').order('created_at', { ascending: false });
    if (error) { const m = $('status-msg'); m.textContent = error.message; m.className = 'mb-4 text-sm font-semibold text-red-700'; return; }
    orders = data || [];
    const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10), t = new Date();
    $('p-to').value = iso(t); $('p-from').value = iso(new Date(t.getTime() - 29 * DAY));   // default: last 30 days
    render();
  }

  function initPage() {
    const box = $('auth');
    const problem = msg => { box.classList.remove('hidden'); box.innerHTML = `<p class="text-sm text-red-700" role="alert">${esc(msg)}</p>`; };
    if (!cfg || !cfg.url || !cfg.key) return problem('Supabase is not configured (assets/js/supabase-config.js).');
    if (!window.supabase || !window.supabase.createClient) return problem('Could not load the Supabase library. Check your internet connection and reload.');
    sb = window.supabase.createClient(cfg.url, cfg.key);
    $('btn-logout').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });
    $('p-from').addEventListener('change', render); $('p-to').addEventListener('change', render);
    $('kpis').addEventListener('click', e => { const b = e.target.closest('[data-kpi]'); if (b && ctx) openWindow(b.dataset.kpi); });
    $('kpi-close').addEventListener('click', () => $('kpi-dialog').close());
    $('kpi-dialog').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });   // click on the dark backdrop
    AdminAuth.init({ sb, area: 'the dashboard', onSession: enterApp });
  }
  initPage();
})();
