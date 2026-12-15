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
  let sb = null, orders = [];
  const STUCK_DAYS = 7, DAY = 864e5;
  const money = n => 'NT$' + Math.round(Number(n || 0)).toLocaleString('en-US');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

  function card(title, big, line, sub, why) {
    return `<div class="bg-white border border-slate-200 border-t-2 border-t-burgundy p-6">
      <p class="text-[11px] uppercase tracking-wider font-bold text-slate-500">${title}</p>
      <p class="font-num text-4xl font-bold text-slate-900 mt-2 leading-none">${big}</p>
      <p class="text-xs mt-3">${line}</p>
      <p class="text-xs text-slate-600 mt-2">${sub}</p>
      <p class="text-[11px] text-slate-400 mt-3 pt-3 border-t border-slate-100">${why}</p></div>`;
  }

  function render() {
    const days = +$('period').value, now = Date.now();
    const from = days ? now - days * DAY : 0, prevFrom = days ? from - days * DAY : null;
    const c = compute(orders, from, now + 1), p = days ? compute(orders, prevFrom, from) : null;
    const stuck = orders.filter(isStuck);
    const oldest = stuck.length ? Math.floor((now - Math.min(...stuck.map(o => +new Date(o.updated_at)))) / DAY) : 0;
    const label = days ? `in the last ${days} days` : 'so far';
    $('kpis').innerHTML =
      card('Order value', money(c.value), p ? delta(c.value, p.value) : '<span class="text-slate-500">all time</span>',
        `${c.n} order${c.n === 1 ? '' : 's'} placed ${label} (cancelled orders not counted).`,
        'Why: shows how big the marketplace is and whether it is growing.') +
      card('Platform commission', money(c.commission), p ? delta(c.commission, p.commission) : '<span class="text-slate-500">all time</span>',
        `${c.completed} completed order${c.completed === 1 ? '' : 's'}. Only finished orders earn the fee.`,
        'Why: this is the income the platform really keeps.') +
      card('Completion rate', c.rate == null ? '—' : Math.round(c.rate * 100) + '%', p ? delta(c.rate, p.rate, 'pp') : '<span class="text-slate-500">all time</span>',
        `${c.completed} completed · ${c.cancelled} cancelled · ${c.open} still open.`,
        'Why: tells whether buyers and sellers can finish a deal, the trust signal of a marketplace.') +
      card('Needs attention', String(stuck.length), stuck.length ? `<span class="font-bold text-red-700">Act now</span>` : '<span class="font-bold text-emerald-700">All clear</span>',
        stuck.length ? `Open orders with no change for ${STUCK_DAYS}+ days. The oldest has waited ${oldest} days.` : `No open order has been stuck for ${STUCK_DAYS}+ days.`,
        'Why: the only KPI that asks a person to do something today. It does not depend on the period.');
    $('kpi-note').textContent = `Period uses the date each order was placed. "Previous period" is the same number of days just before it. Updated ${new Date().toLocaleTimeString('en-GB', { hour12: false })}.`;
  }

  async function enterApp(session) {
    $('auth').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('btn-logout').classList.remove('hidden');
    const em = $('user-email'); em.textContent = session.user.email || ''; em.classList.toggle('hidden', !em.textContent);
    const { data, error } = await sb.from('market_orders').select('id,status,total,platform_fee,created_at,updated_at').order('created_at', { ascending: false });
    if (error) { const m = $('status-msg'); m.textContent = error.message; m.className = 'mb-4 text-sm font-semibold text-red-700'; return; }
    orders = data || [];
    render();
  }

  function initPage() {
    const box = $('auth');
    const problem = msg => { box.classList.remove('hidden'); box.innerHTML = `<p class="text-sm text-red-700" role="alert">${esc(msg)}</p>`; };
    if (!cfg || !cfg.url || !cfg.key) return problem('Supabase is not configured (assets/js/supabase-config.js).');
    if (!window.supabase || !window.supabase.createClient) return problem('Could not load the Supabase library. Check your internet connection and reload.');
    sb = window.supabase.createClient(cfg.url, cfg.key);
    $('btn-logout').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });
    $('period').addEventListener('change', render);
    AdminAuth.init({ sb, area: 'the dashboard', onSession: enterApp });
  }
  initPage();
})();
