/**
 * Live external data (assignment #14): two keyless public APIs, called straight from the browser.
 *   - Weather:  Open-Meteo  https://api.open-meteo.com/v1/forecast        (refresh every 15 min)
 *   - Currency: Frankfurter https://api.frankfurter.dev/v2/rates (NT$ base) (refresh every 60 min)
 * No API key is needed, so nothing secret is stored in this file. Each feed keeps its own state
 * (loading / ok / refreshing / error), the provider's source time, our last successful fetch time,
 * and a stale-data warning. The last good answer is cached in localStorage only as a fallback.
 */
(function () {
  'use strict';

  const CURRENCIES = ['USD', 'EUR', 'JPY', 'KRW', 'CNY', 'GBP', 'HKD', 'SGD', 'THB'];
  const FEEDS = {
    weather: {
      ttl: 15 * 60 * 1000,
      // Fu Jen Catholic University (Xinzhuang, New Taipei City)
      url: 'https://api.open-meteo.com/v1/forecast?latitude=25.0357&longitude=121.4318' +
        '&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&timezone=Asia%2FTaipei',
      parse(j) {
        const c = j && j.current;
        const ok = c && ['temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'wind_speed_10m']
          .every(k => typeof c[k] === 'number');
        if (!ok) throw new Error('Unexpected weather data');
        return { temp: c.temperature_2m, humidity: c.relative_humidity_2m, feels: c.apparent_temperature,
          wind: c.wind_speed_10m, sourceTime: c.time };
      }
    },
    rates: {
      ttl: 60 * 60 * 1000,
      url: 'https://api.frankfurter.dev/v2/rates?base=TWD&quotes=' + CURRENCIES.join(','),
      parse(j) {
        if (!Array.isArray(j)) throw new Error('Unexpected rate data');
        const rates = {}; let date = '';
        j.forEach(r => { if (r && typeof r.rate === 'number' && r.quote) { rates[r.quote] = r.rate; if (r.date > date) date = r.date; } });
        if (!rates.USD) throw new Error('Unexpected rate data');
        return { rates, sourceDate: date };
      }
    }
  };

  // Same serif look as the Announcements titles, but a serif with even-height (lining) digits.
  if (!document.getElementById('live-api-css')) {
    const st = document.createElement('style'); st.id = 'live-api-css';
    st.textContent = ".font-num{font-family:Palatino,'Palatino Linotype','Book Antiqua','Times New Roman',serif;font-variant-numeric:lining-nums tabular-nums}";
    document.head.appendChild(st);
  }

  const feeds = {};
  Object.keys(FEEDS).forEach(k => { feeds[k] = { state: { status: 'idle', data: null, fetchedAt: 0, error: '' }, subs: new Set(), p: null }; });

  function restore(k) {
    try {
      const c = JSON.parse(localStorage.getItem('immba_live_' + k) || 'null');
      if (c && c.data && c.fetchedAt) { feeds[k].state.data = c.data; feeds[k].state.fetchedAt = c.fetchedAt; }
    } catch (e) { /* storage blocked */ }
  }
  function emit(k) { feeds[k].subs.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }

  /** Steps: send request -> receive response -> check response.ok -> parse JSON -> store -> (renderers redraw) -> catch errors. */
  function load(k) {
    const f = feeds[k];
    if (f.p) return f.p;
    f.state.status = f.state.data ? 'refreshing' : 'loading';
    f.p = (async () => {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 10000);
      try {
        const res = await fetch(FEEDS[k].url, { signal: ctl.signal, cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = FEEDS[k].parse(await res.json());
        f.state.data = data; f.state.fetchedAt = Date.now(); f.state.error = ''; f.state.status = 'ok';
        try { localStorage.setItem('immba_live_' + k, JSON.stringify({ data, fetchedAt: f.state.fetchedAt })); } catch (e) { /* ignore */ }
      } catch (e) {
        f.state.error = e.name === 'AbortError' ? 'timeout' : (e.message || 'error');
        f.state.status = 'error';
      } finally { clearTimeout(timer); f.p = null; emit(k); }   // loading always ends, even on error
    })();
    emit(k);
    return f.p;
  }

  function isStale(k) {
    const s = feeds[k].state;
    return !!s.data && (s.status === 'error' || Date.now() - s.fetchedAt > 2 * FEEDS[k].ttl);
  }

  // ---------- helpers ----------
  const lang = o => (o && o.lang) || ((document.documentElement.lang || '').toLowerCase().startsWith('en') ? 'en' : 'zh');
  const tr = (o, en, zh) => (lang(o) === 'en' ? en : zh);
  const clock = ms => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
  const fmtMoney = (n, cur, o) => new Intl.NumberFormat(lang(o) === 'en' ? 'en-US' : 'zh-TW', { style: 'currency', currency: cur, currencyDisplay: 'code', maximumFractionDigits: n >= 1000 ? 0 : (cur === 'JPY' || cur === 'KRW' ? 0 : 2) }).format(n);
  const ago = ms => { const m = Math.max(0, Math.round((Date.now() - ms) / 60000)); return m < 1 ? '<1' : String(m); };

  function badge(k, o) {
    const s = feeds[k].state;
    if (s.status === 'loading' || s.status === 'refreshing') return `<span class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500"><span class="w-2 h-2 rounded-full bg-slate-400 animate-pulse"></span>${tr(o, 'Updating…', '更新中…')}</span>`;
    if (s.status === 'error' && !s.data) return `<span class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-red-700"><span class="w-2 h-2 rounded-full bg-red-500"></span>${tr(o, 'Offline', '無法連線')}</span>`;
    if (isStale(k)) return `<span class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-700"><span class="w-2 h-2 rounded-full bg-amber-500"></span>${tr(o, 'Stale', '資料已過時')}</span>`;
    return `<span class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>${tr(o, 'Live', '即時')}</span>`;
  }
  const refreshBtn = (k, o, label) => `<button type="button" data-live-refresh="${k}" class="text-[11px] font-bold uppercase tracking-wider text-burgundy hover:underline">${label || tr(o, 'Refresh now', '立即更新')}</button>`;

  function errorBox(k, o) {
    return `<div class="text-sm" role="alert"><p class="font-semibold text-red-700">${tr(o, 'Service unavailable. Could not load live data.', '服務暫時無法使用，無法載入即時資料。')}</p>
      <p class="mt-2">${refreshBtn(k, o, tr(o, 'Retry', '重試'))}</p></div>`;
  }
  function loadingBox(o, what) { return `<p class="text-sm text-slate-500 animate-pulse" role="status">${what}</p>`; }

  function metaLine(k, src, o) {
    const s = feeds[k].state;
    const warn = isStale(k) ? `<p class="mt-2 text-xs font-semibold text-amber-700">${tr(o, `Warning: showing saved data from ${ago(s.fetchedAt)} min ago. The live service did not answer.`, `警告：目前顯示 ${ago(s.fetchedAt)} 分鐘前的資料，即時服務沒有回應。`)}</p>` : '';
    return `<p class="mt-3 text-[11px] text-slate-500 leading-relaxed">${src}<br>${tr(o, 'Last fetched', '最後取得')} ${clock(s.fetchedAt)} · ${tr(o, k === 'weather' ? 'refreshes every 15 min' : 'refreshes every 60 min', k === 'weather' ? '每 15 分鐘更新' : '每 60 分鐘更新')} · ${refreshBtn(k, o)}</p>${warn}`;
  }

  // ---------- weather card ----------
  function weatherHTML(o) {
    const s = feeds.weather.state, d = s.data;
    const head = `<div class="flex items-center justify-between gap-3 mb-3"><p class="text-[11px] uppercase tracking-wider font-bold text-slate-500">${tr(o, 'Weather at Fu Jen (Xinzhuang)', '輔大校園天氣（新莊）')}</p>${badge('weather', o)}</div>`;
    if (!d) return head + (s.status === 'error' ? errorBox('weather', o) : loadingBox(o, tr(o, 'Fetching live weather…', '正在取得即時天氣…')));
    const cell = (l, v) => `<div><p class="text-[11px] text-slate-500">${l}</p><p class="font-num text-xl font-bold text-slate-900">${v}</p></div>`;
    return head + `<div class="flex items-end gap-5 flex-wrap"><p class="font-num text-5xl font-bold text-burgundy leading-none" data-live="temp">${d.temp.toFixed(1)}°C</p>
      <div class="grid grid-cols-3 gap-5">${cell(tr(o, 'Feels like', '體感溫度'), d.feels.toFixed(1) + '°C')}${cell(tr(o, 'Humidity', '相對濕度'), Math.round(d.humidity) + '%')}${cell(tr(o, 'Wind', '風速'), d.wind.toFixed(1) + ' km/h')}</div></div>` +
      metaLine('weather', `${tr(o, 'Source: Open-Meteo · data time', '來源：Open-Meteo · 資料時間')} ${String(d.sourceTime).replace('T', ' ')} (${tr(o, 'Taipei time', '台北時間')})`, o);
  }

  // ---------- exchange-rate card ----------
  function ratesHTML(o) {
    const s = feeds.rates.state, d = s.data;
    const head = `<div class="flex items-center justify-between gap-3 mb-3"><p class="text-[11px] uppercase tracking-wider font-bold text-slate-500">${tr(o, 'Exchange rates (New Taiwan dollar)', '匯率（新台幣）')}</p>${badge('rates', o)}</div>`;
    if (!d) return head + (s.status === 'error' ? errorBox('rates', o) : loadingBox(o, tr(o, 'Fetching live exchange rates…', '正在取得即時匯率…')));
    const row = c => `<div class="flex items-baseline justify-between gap-4 py-2 border-b border-slate-100 last:border-0 font-num text-xl font-bold text-slate-900"><span>1 ${c}</span><span class="text-burgundy">NT$${(1 / d.rates[c]).toFixed(c === 'JPY' || c === 'KRW' ? 4 : 2)}</span></div>`;
    return head + `<div>${['USD', 'EUR', 'JPY'].filter(c => d.rates[c]).map(row).join('')}</div>` +
      metaLine('rates', `${tr(o, 'Source: Frankfurter (reference rates) · rate date', '來源：Frankfurter（參考匯率）· 匯率日期')} ${d.sourceDate}`, o);
  }

  const card = html => `<div class="bg-white p-6 border border-slate-200 border-t-2 border-t-burgundy">${html}</div>`;

  // ---------- mounting ----------
  const mounted = [];
  function mount(el, usesFeeds, draw) {
    if (!el) return null;
    const h = { el, draw, render() { draw(el); } };
    usesFeeds.forEach(k => feeds[k].subs.add(h.render));
    mounted.push(h);
    h.render();
    return h;
  }
  // keep every widget in the right language when the language switch is used
  new MutationObserver(() => mounted.forEach(h => { if (h.opts && h.opts.lang) return; h.render(); })).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

  /** Home page strip: weather + exchange rates side by side, with its own heading. */
  function mountCampus(el) {
    return mount(el, ['weather', 'rates'], e => {
      e.innerHTML = `<div class="max-w-3xl mb-8"><h2 class="font-num text-3xl font-bold text-slate-900">${tr(null, 'Campus live info', '校園即時資訊')}</h2>
        <p class="text-slate-500 text-xs mt-1">${tr(null, 'Live data from two public services: useful for visiting students and international applicants planning a trip to Taiwan.', '來自兩個公開服務的即時資料，方便來訪學生與國際申請者規劃來台行程。')}</p></div>
        <div class="grid md:grid-cols-2 gap-6">${card(weatherHTML(null))}${card(ratesHTML(null))}</div>`;
    });
  }

  /** Admissions converter: NT$ amount -> visitor's own currency. */
  function mountConverter(el) {
    const INPUT = 'w-full border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-burgundy';
    let amount = '10000', cur = 'USD';
    const result = e => {
      const d = feeds.rates.state.data, n = parseFloat(amount), out = e.querySelector('[data-conv-out]');
      if (!out) return;
      e.querySelector('[data-conv-badge]').innerHTML = badge('rates', null);
      if (!d) { out.innerHTML = feeds.rates.state.status === 'error' ? errorBox('rates', null) : loadingBox(null, tr(null, 'Fetching live exchange rates…', '正在取得即時匯率…')); return; }
      if (!(n >= 0)) { out.innerHTML = `<p class="text-sm text-amber-700 font-semibold">${tr(null, 'Please enter a number.', '請輸入數字。')}</p>`; return; }
      out.innerHTML = `<p class="font-num text-3xl font-bold text-burgundy">${fmtMoney(n * d.rates[cur], cur, null)}</p>
        <p class="text-xs text-slate-500 mt-1">NT$${n.toLocaleString('en-US')} × ${d.rates[cur]} ${cur}</p>` +
        metaLine('rates', `${tr(null, 'Source: Frankfurter (reference rates) · rate date', '來源：Frankfurter（參考匯率）· 匯率日期')} ${d.sourceDate}. ${tr(null, 'Not a bank rate; for planning only.', '非銀行匯率，僅供規劃參考。')}`, null);
    };
    const h = mount(el, ['rates'], e => {
      if (e.querySelector('[data-conv-amount]') && e.dataset.lang === lang(null)) { result(e); return; }   // only the result changes
      e.dataset.lang = lang(null);
      e.innerHTML = card(`<div class="flex items-center justify-between gap-3 mb-4"><p class="text-[11px] uppercase tracking-wider font-bold text-slate-500">${tr(null, 'Currency converter', '匯率換算')}</p><span data-conv-badge></span></div>
        <div class="grid sm:grid-cols-2 gap-4 mb-5">
          <label class="block text-xs font-bold text-slate-600">${tr(null, 'Amount in NT$ (e.g. tuition or living costs)', '金額（新台幣，例如學費或生活費）')}
            <input data-conv-amount type="number" min="0" inputmode="decimal" value="${amount}" class="${INPUT} mt-1"></label>
          <label class="block text-xs font-bold text-slate-600">${tr(null, 'Convert to', '換算成')}
            <select data-conv-cur class="${INPUT} mt-1">${CURRENCIES.map(c => `<option value="${c}" ${c === cur ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        </div><div data-conv-out></div>`);
      e.querySelector('[data-conv-amount]').addEventListener('input', ev => { amount = ev.target.value; result(e); });
      e.querySelector('[data-conv-cur]').addEventListener('change', ev => { cur = ev.target.value; result(e); });
      result(e);
    });
    return h;
  }

  /** Market: choose the currency prices are also shown in. NT$ stays the real price. */
  const FXKEY = 'immba_fx';
  function currency() { try { const c = localStorage.getItem(FXKEY); return CURRENCIES.includes(c) ? c : 'TWD'; } catch (e) { return 'TWD'; } }
  const changeFns = [];
  function setCurrency(c) { try { localStorage.setItem(FXKEY, c); } catch (e) { /* ignore */ } changeFns.forEach(fn => fn()); }
  /** "≈ US$30.20" for a NT$ amount, or '' when NT$ is chosen or rates are not available. */
  function approx(twd, o) {
    const c = currency(), d = feeds.rates.state.data;
    if (c === 'TWD' || !d || !d.rates[c]) return '';
    return '≈ ' + fmtMoney(twd * d.rates[c], c, o);
  }
  function mountPicker(el, opts) {
    const h = mount(el, ['rates'], e => {
      const s = feeds.rates.state, d = s.data, c = currency();
      let note = '';
      if (c !== 'TWD') {
        if (!d) note = s.status === 'error' ? `<span class="text-red-700 font-semibold">${tr(null, 'Rates unavailable. Showing NT$ only.', '匯率暫時無法使用，僅顯示新台幣。')}</span> ${refreshBtn('rates', null, tr(null, 'Retry', '重試'))}` : tr(null, 'Fetching live exchange rates…', '正在取得即時匯率…');
        else note = `${tr(null, 'Frankfurter rate date', 'Frankfurter 匯率日期')} ${d.sourceDate} · ${tr(null, 'fetched', '取得於')} ${clock(s.fetchedAt)}${isStale('rates') ? ` · <span class="text-amber-700 font-semibold">${tr(null, 'stale', '已過時')}</span>` : ''} · ${refreshBtn('rates', null)}`;
      }
      e.innerHTML = `<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600"><label class="font-bold" for="fx-pick">${tr(null, 'Also show prices in', '同時以此幣別顯示價格')}</label>
        <select id="fx-pick" class="border border-slate-300 px-2 py-1.5 bg-white text-sm focus:outline-none focus:border-burgundy"><option value="TWD" ${c === 'TWD' ? 'selected' : ''}>NT$ (${tr(null, 'default', '預設')})</option>${CURRENCIES.map(x => `<option value="${x}" ${x === c ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <span>${note}</span></div>`;
      e.querySelector('#fx-pick').addEventListener('change', ev => setCurrency(ev.target.value));
    });
    if (h) changeFns.push(h.render);   // redraw the note when another picker/tab choice changes
    return h;
  }
  function onCurrencyChange(fn) { changeFns.push(fn); feeds.rates.subs.add(fn); }

  /** Back-office tiles (English). `getCommission` returns the owner's commission in NT$. */
  function mountTiles(el, getCommission) {
    const o = { lang: 'en' };
    const h = mount(el, ['weather', 'rates'], e => {
      const d = feeds.rates.state.data, c = getCommission ? getCommission() : null;
      const usd = d && c != null ? `<p class="font-num text-2xl font-bold text-slate-900 mt-1">${fmtMoney(c * d.rates.USD, 'USD', o)}</p><p class="text-[11px] text-slate-500 mt-1">NT$${Number(c).toLocaleString('en-US')} at the live USD rate</p>` :
        (feeds.rates.state.status === 'error' ? '<p class="text-xs text-red-700 font-semibold mt-1">Rate unavailable</p>' : '<p class="text-xs text-slate-500 mt-1 animate-pulse">Fetching…</p>');
      e.innerHTML = `<div class="grid md:grid-cols-3 gap-3">
        <div class="bg-white border border-slate-200 p-4">${weatherHTML(o)}</div>
        <div class="bg-white border border-slate-200 p-4">${ratesHTML(o)}</div>
        <div class="bg-white border border-slate-200 p-4"><div class="flex items-center justify-between gap-3"><p class="text-[11px] uppercase tracking-wider font-bold text-slate-500">Your commission in USD</p>${badge('rates', o)}</div>${usd}</div></div>`;
    });
    if (h) h.opts = o;
    return h;
  }

  // ---------- refresh policy ----------
  document.addEventListener('click', ev => {
    const b = ev.target.closest && ev.target.closest('[data-live-refresh]');
    if (b) { ev.preventDefault(); load(b.getAttribute('data-live-refresh')); }
  });
  function start(k) {
    restore(k); emit(k);
    load(k);                                         // always fetch fresh data when a page opens
    setInterval(() => { if (!document.hidden) load(k); }, FEEDS[k].ttl);   // then every 15 / 60 minutes
  }
  document.addEventListener('visibilitychange', () => {   // coming back to a tab: refresh if older than its interval
    if (document.hidden) return;
    Object.keys(FEEDS).forEach(k => { if (feeds[k].subs.size && Date.now() - feeds[k].state.fetchedAt > FEEDS[k].ttl) load(k); });
  });
  // start only the feeds a page actually uses (decided at first mount)
  const started = {};
  function ensure(keys) { keys.forEach(k => { if (!started[k]) { started[k] = true; start(k); } }); }

  window.LiveAPI = {
    CURRENCIES, currency, setCurrency, approx, onCurrencyChange, refresh: load,
    state: k => feeds[k].state,
    mountCampus: el => { ensure(['weather', 'rates']); return mountCampus(el); },
    mountConverter: el => { ensure(['rates']); return mountConverter(el); },
    mountPicker: el => { ensure(['rates']); return mountPicker(el); },
    mountTiles: (el, fn) => { ensure(['weather', 'rates']); return mountTiles(el, fn); }
  };
})();
