/**
 * 税負担シミュレーター UI
 * - 入力は即時反映（ボタン不要）
 * - 条件は localStorage と URL ハッシュに保存（共有可能）
 */
(function () {
  'use strict';
  const T = window.TaxEngine;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const STORAGE_KEY = 'tsuboku-tax-sim-v2';
  const KOKUHO_KEYS = ['kMedRate', 'kMedFlat', 'kSupRate', 'kSupFlat', 'kCareRate', 'kCareFlat', 'kChildRate', 'kChildFlat'];

  // 内訳の定義（表示順）
  const PARTS = [
    { key: 'incomeTax', label: '所得税', color: 'var(--c-it)' },
    { key: 'residenceTax', label: '住民税', color: 'var(--c-rt)' },
    { key: 'bizTax', label: '事業税', color: 'var(--c-biz)' },
    { key: 'consumptionTax', label: '消費税', color: 'var(--c-ct)' },
    { key: 'kokuho', label: '健康保険', color: 'var(--c-kok)' },
    { key: 'pension', label: '国民年金', color: 'var(--c-pen)' }
  ];
  const TAKE = { key: 'takeHome', label: '手取り', color: 'var(--c-take)' };

  // ---------- フォーマット ----------
  const yen = (v) => '¥' + Math.round(v).toLocaleString('ja-JP');
  const comma = (v) => Math.round(v).toLocaleString('ja-JP');
  const pct = (v, d = 1) => (v * 100).toFixed(d) + '%';
  function man(v) {
    const m = v / 10000;
    if (Math.abs(m) >= 10000) return (m / 10000).toFixed(m % 10000 === 0 ? 0 : 2).replace(/\.?0+$/, '') + '億円';
    return (Math.round(m * 10) / 10).toLocaleString('ja-JP') + '万円';
  }
  function manShort(v) {
    if (v >= 1e8) return (v / 1e8) + '億';
    if (v >= 1e7 && v % 1e7 === 0) return (v / 1e7) + '千万';
    return (v / 1e4).toLocaleString('ja-JP') + '万';
  }
  // 早見表用：万円単位の数字のみ（例 1,234.5）
  const tMan = (v) => (Math.round(v / 1000) / 10).toLocaleString('ja-JP') + '<small class="u">万円</small>';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- 状態 ----------
  let state = loadState();
  let result = null;
  let chartMode = 'share';
  let chartMax = 0;               // 0 = 自動
  let hoverGross = null;          // グラフでタップした所得
  let series = [];

  function loadState() {
    const s = Object.assign({}, T.DEFAULTS);
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') Object.assign(s, pick(saved));
    } catch (e) { /* 無視 */ }
    try {
      const m = location.hash.match(/[#&]s=([^&]+)/);
      if (m) Object.assign(s, pick(JSON.parse(decodeURIComponent(escape(atob(m[1]))))));
    } catch (e) { /* 無視 */ }
    return s;
  }
  function pick(obj) {
    const out = {};
    Object.keys(T.DEFAULTS).forEach((k) => {
      if (k in obj && typeof obj[k] === typeof T.DEFAULTS[k]) out[k] = obj[k];
    });
    return out;
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* 無視 */ }
  }
  function shareUrl() {
    const diff = {};
    Object.keys(state).forEach((k) => { if (state[k] !== T.DEFAULTS[k]) diff[k] = state[k]; });
    const enc = btoa(unescape(encodeURIComponent(JSON.stringify(diff))));
    return location.origin + location.pathname + '#s=' + enc;
  }

  // ---------- 入力 → 状態 ----------
  function parseValue(el, raw) {
    const type = el.dataset.type;
    if (type === 'bool') return !!raw;
    if (type === 'float') { const v = parseFloat(String(raw).replace(/[^\d.]/g, '')); return isNaN(v) ? 0 : v; }
    const v = parseInt(String(raw).replace(/[^\d]/g, ''), 10);
    return isNaN(v) ? 0 : v;
  }
  function clamp(el, v) {
    const min = el.getAttribute('min'), max = el.getAttribute('max');
    if (min !== null && v < +min) v = +min;
    if (max !== null && v > +max) v = +max;
    return v;
  }

  // 入力中もカンマ区切りを維持しつつ、キャレット位置を保つ
  function formatMoneyLive(input) {
    const pos = input.selectionStart;
    const digitsRight = input.value.slice(pos).replace(/[^\d]/g, '').length;
    const digits = input.value.replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '');
    const formatted = digits ? Number(digits).toLocaleString('ja-JP') : '';
    input.value = formatted;
    let p = formatted.length, count = 0;
    while (p > 0 && count < digitsRight) { p--; if (/\d/.test(formatted[p])) count++; }
    if (digitsRight === 0) p = formatted.length;
    try { input.setSelectionRange(p, p); } catch (e) { /* 無視 */ }
  }

  function bindInputs() {
    // テキスト系
    $$('input[data-key]:not([type=checkbox]):not([type=range])').forEach((el) => {
      el.addEventListener('input', () => {
        if (el.dataset.type === 'money') formatMoneyLive(el);
        state[el.dataset.key] = parseValue(el, el.value);
        if (el.dataset.key === 'sales' && state.expenses > state.sales) { /* 経費は売上以下に丸めて計算（入力値は保持） */ }
        update({ skipField: el });
      });
      el.addEventListener('focus', () => { if (el.dataset.type === 'money') setTimeout(() => el.select(), 0); });
      el.addEventListener('blur', () => {
        state[el.dataset.key] = clamp(el, parseValue(el, el.value));
        update();
      });
    });
    // スライダー
    $$('input[type=range][data-key]').forEach((el) => {
      el.addEventListener('input', () => { state[el.dataset.key] = parseValue(el, el.value); update(); });
    });
    $$('input[type=range][data-slider-for]').forEach((el) => {
      el.addEventListener('input', () => { state[el.dataset.sliderFor] = +el.value; update(); });
    });
    // チェックボックス
    $$('input[type=checkbox][data-key]').forEach((el) => {
      el.addEventListener('change', () => { state[el.dataset.key] = el.checked; update(); });
    });
    // セレクト
    $$('select[data-key]').forEach((el) => {
      el.addEventListener('change', () => { state[el.dataset.key] = parseValue(el, el.value); update(); });
    });
    // セグメント
    $$('.seg[data-key], .choices[data-key]').forEach((seg) => {
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        const key = seg.dataset.key;
        state[key] = seg.dataset.type === 'int' ? parseInt(b.dataset.value, 10) : b.dataset.value;
        update();
      });
    });
    // ステッパー
    $$('[data-stepper]').forEach((wrap) => {
      const input = $('input', wrap);
      wrap.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-step]'); if (!b) return;
        state[input.dataset.key] = clamp(input, (state[input.dataset.key] || 0) + parseInt(b.dataset.step, 10));
        update();
      });
    });

    $('#kokuho-reset').addEventListener('click', () => {
      KOKUHO_KEYS.forEach((k) => { state[k] = T.DEFAULTS[k]; });
      update();
    });
    $('#reset-btn').addEventListener('click', () => {
      if (!confirm('すべての入力を初期値に戻しますか？')) return;
      state = Object.assign({}, T.DEFAULTS);
      history.replaceState(null, '', location.pathname);
      update();
      toast('初期値に戻しました');
    });
    $('#share-btn').addEventListener('click', async () => {
      const url = shareUrl();
      try {
        if (navigator.share && matchMedia('(pointer: coarse)').matches) {
          await navigator.share({ title: document.title, url });
          return;
        }
        await navigator.clipboard.writeText(url);
        toast('リンクをコピーしました');
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        prompt('このURLをコピーしてください', url);
      }
    });

    // グラフ切替
    $('#chart-mode').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      chartMode = b.dataset.value; renderChart();
      $$('#chart-mode button').forEach((x) => x.classList.toggle('on', x === b));
    });
    $('#chart-range').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      chartMax = +b.dataset.value; hoverGross = null; buildSeries(); renderChart(); renderReadout();
    });
  }

  // ---------- 状態 → 入力 ----------
  function syncForm(skipField) {
    $$('input[data-key]').forEach((el) => {
      if (el === skipField) return;
      const v = state[el.dataset.key];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (el.type === 'range') { el.value = v; }
      else if (el.dataset.type === 'money') el.value = comma(v);
      else el.value = v;
    });
    $$('select[data-key]').forEach((el) => { el.value = String(state[el.dataset.key]); });
    $$('.seg[data-key], .choices[data-key]').forEach((seg) => {
      $$('button', seg).forEach((b) => {
        const on = String(state[seg.dataset.key]) === b.dataset.value;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on);
      });
    });
    // 売上・経費スライダー（上限は値に合わせて拡張）
    $$('input[data-slider-for]').forEach((el) => {
      const v = state[el.dataset.sliderFor];
      const max = Math.max(30000000, Math.ceil(v / 10000000) * 10000000);
      el.max = max; el.value = v;
    });
    $$('input[type=range]').forEach((el) => {
      const f = (el.value - el.min) / (el.max - el.min || 1) * 100;
      el.style.setProperty('--fill', f + '%');
    });
    $$('[data-man-for]').forEach((el) => { el.textContent = man(state[el.dataset.manFor]); });
    $$('[data-yen-for]').forEach((el) => {
      const v = state[el.dataset.yenFor];
      el.textContent = v ? `${comma(v)}円/月（年${man(v * 12)}）` : 'なし';
    });
    $$('[data-pct-for]').forEach((el) => { el.textContent = state[el.dataset.pctFor] + '%'; });
    $$('[data-show-when]').forEach((el) => {
      const [k, v] = el.dataset.showWhen.split('=');
      el.hidden = String(state[k]) !== v;
    });
  }

  // ---------- 描画 ----------
  function renderHints(r) {
    const gh = $('#gross-hint');
    if (state.expenses > state.sales) {
      gh.className = 'hint warn';
      gh.textContent = '経費が売上を上回っています（赤字の場合は所得0円として計算します）。';
    } else {
      gh.className = 'hint';
      const ratio = state.sales ? state.expenses / state.sales : 0;
      gh.innerHTML = `所得（売上−経費）<b>${man(r.gross)}</b>・経費率 ${pct(ratio, 0)}`;
    }
    const a = state.age;
    const notes = [];
    notes.push(a < 60 ? '国民年金あり' : '国民年金なし（60歳以上）');
    if (a >= 40 && a < 65) notes.push('介護保険料あり（40〜64歳）');
    $('#age-hint').textContent = notes.join('・');
    const ins = $('#ins-hint');
    const careAge = a >= 40 && a < 65;
    const insText = {
      kokuho: `国民健康保険 月${comma(r.kokuho / 12)}円（年${man(r.kokuho)}）。所得から自動で計算します（東京23区の料率）。`,
      bunbi: `文美国保 月${comma(r.kokuho / 12)}円。所得に関係なく定額です（令和8年度${careAge ? '・介護保険料込み' : ''}）。`,
      ninkei: `任意継続 月${comma(r.kokuho / 12)}円。月給（上限32万円）×${careAge ? '11.70%' : '10.08%'}を全額自己負担（協会けんぽ東京都・令和8年度）。`,
      fuyou: '保険料0円で計算します。所得が増えると扶養から外れる場合があります。'
    };
    ins.textContent = insText[state.insType] || insText.kokuho;

    const blueLabel = { 650000: '青色65万', 550000: '青色55万', 100000: '青色10万', 0: '白色' }[state.blue] || '青色';
    const ctLabel = { exempt: '消費税なし', twenty: '消費税 2割特例', simplified: '消費税 簡易課税', standard: '消費税 本則' }[state.ctMethod];
    const extra = [];
    if (state.smallBizMonthly || state.idecoMonthly) extra.push('共済・iDeCoあり');
    if (state.spouse || state.depGeneral || state.depSpecific || state.children) extra.push('家族あり');
    $('#adv-summary').textContent = ['いまの設定：' + blueLabel, ctLabel, state.bizTaxRate ? `事業税${state.bizTaxRate}%` : '事業税なし'].concat(extra).join('・');

    $('#pension-hint').textContent = a < 60
      ? `国民年金 年${comma(r.pension)}円（令和8年度 月${comma(T.PENSION_MONTHLY_R8)}円）`
      : '60歳以上のため国民年金の保険料はかかりません。';

    const ct = $('#ct-hint');
    const msgs = {
      exempt: 'インボイス登録をしていなくて、売上1,000万円以下なら、たいていこれです。',
      twenty: 'インボイス登録で課税事業者になった人向け。売上の消費税の2割を納付（令和8年分まで）。',
      simplified: '前々年の課税売上5,000万円以下で届出をした場合。業種ごとのみなし仕入率で計算。',
      standard: '売上の消費税 − 経費で支払った消費税 を納付します。'
    };
    ct.className = 'hint';
    ct.textContent = msgs[state.ctMethod];
    if (state.ctMethod === 'exempt' && state.sales > 10000000) {
      ct.className = 'hint warn';
      ct.textContent = '売上が1,000万円を超えると、2年後から消費税の課税事業者になります（免税のままでの計算です）。';
    }
  }

  function renderHero(r) {
    $('#r-take').textContent = yen(r.takeHome);
    $('#r-take-month').textContent = yen(r.takeHome / 12);
    $('#r-rate').textContent = pct(r.rate);
    $('#r-ring').style.setProperty('--p', Math.min(100, r.rate * 100).toFixed(1));
    $('#d-take').textContent = man(r.takeHome);
    $('#d-rate').textContent = pct(r.rate);

    const g = r.gross || 1;
    const items = PARTS.map((p) => ({ ...p, v: r[p.key] })).concat([{ ...TAKE, v: Math.max(0, r.takeHome) }]);
    $('#r-bar').innerHTML = items.filter((i) => i.v > 0)
      .map((i) => `<span style="width:${(i.v / g * 100).toFixed(2)}%;background:${i.color}" title="${i.label} ${yen(i.v)}"></span>`).join('');
    $('#r-bar').setAttribute('aria-label', items.map((i) => `${i.label} ${pct(i.v / g)}`).join('、'));

    $('#r-legend').innerHTML = items.map((i) => `
      <li><span class="dot" style="background:${i.color}"></span>
        <span class="nm">${i.label}<small>${r.gross ? pct(i.v / g) : '—'}</small></span>
        <b>${yen(i.v)}</b></li>`).join('') +
      `<li class="total"><span></span><span class="nm">税・保険料の合計<small>月${yen(r.burden / 12)}</small></span><b>${yen(r.burden)}</b></li>`;

    $('#r-foot').innerHTML = r.kyosai > 0
      ? `手取りのうち共済・iDeCo掛金 ${yen(r.kyosai)} は将来の貯蓄。自由に使えるお金は <b>${yen(r.spendable)}</b>（月${yen(r.spendable / 12)}）です。`
      : `所得（売上−経費）${yen(r.gross)} に対する内訳です。`;
  }

  function renderInsights(r) {
    const cards = [];

    // 1. 限界負担率
    const step = 100000;
    const next = T.calculate(Object.assign({}, state, scaleSales(r.gross + step)));
    const keep = next.takeHome - r.takeHome;
    cards.push({
      tag: 'あと10万円 稼ぐと',
      big: `${yen(keep)} 残る`,
      text: `増えた分への負担率（限界負担率）は約${pct(1 - keep / step, 0)}。所得税率は${pct(r.marginalITRate, 0)}の段階です。`
    });

    // 2. ふるさと納税
    cards.push({
      tag: 'ふるさと納税の上限目安',
      big: r.furusato > 0 ? yen(r.furusato) : '—',
      cls: 'good',
      text: r.furusato > 0
        ? `自己負担2,000円で寄附できる金額の目安。返礼品（3割）なら約${yen(r.furusato * 0.3)}相当。`
        : '住民税の所得割がかからない所得のため、メリットはほぼありません。'
    });

    // 3. 共済・iDeCo の節税効果
    const noKyosai = T.calculate(Object.assign({}, state, { smallBizMonthly: 0, idecoMonthly: 0 }));
    if (r.kyosai > 0) {
      const saved = noKyosai.burden - r.burden;
      cards.push({
        tag: '共済・iDeCoの節税効果', big: `年 ${yen(saved)}`, cls: 'good',
        text: `掛金 ${yen(r.kyosai)} に対して約${pct(saved / r.kyosai, 0)}が税・保険料の軽減で戻ってくる計算です。`
      });
    } else if (r.gross > 2000000) {
      const max = T.calculate(Object.assign({}, state, { smallBizMonthly: 70000 }));
      const saved = r.burden - max.burden;
      cards.push({
        tag: '小規模企業共済を月7万円にすると', big: `年 ${yen(saved)} 節税`, cls: 'good',
        text: `年84万円を積み立てつつ、税金が約${pct(saved / 840000, 0)}分軽くなります（国保料は変わりません）。`
      });
    }

    // 4. 消費税
    if (state.ctMethod === 'exempt' && r.sales > 0) {
      const tw = T.calculate(Object.assign({}, state, { ctMethod: 'twenty' }));
      cards.push({
        tag: 'インボイス登録した場合（2割特例）', big: `手取り −${yen(r.takeHome - tw.takeHome)}`,
        text: `消費税 ${yen(tw.consumptionTax)} を納付。経費算入で所得税などが少し下がるため、実質の減少はこの金額です。`
      });
    }

    // 5. 青色申告
    if (state.blue < 650000 && r.gross > 0) {
      const b65 = T.calculate(Object.assign({}, state, { blue: 650000 }));
      const diff = b65.takeHome - r.takeHome;
      if (diff > 0) cards.push({
        tag: '青色申告65万円控除にすると', big: `年 +${yen(diff)}`, cls: 'good',
        text: '複式簿記での記帳とe-Tax提出で、所得税・住民税・国保がまとめて下がります。'
      });
    }

    // 6. 健康保険の比較（文美国保）
    if (state.insType === 'kokuho' && r.gross > 0) {
      const bunbi = T.calculate(Object.assign({}, state, { insType: 'bunbi' }));
      const diff = bunbi.takeHome - r.takeHome;
      if (diff > 10000) cards.push({
        tag: '文美国保に入れる職種なら', big: `年 +${yen(diff)}`, cls: 'good',
        text: 'デザイナー・イラストレーター・写真家などは文芸美術国保に加入でき、保険料が定額になります（加入には所属団体が必要）。'
      });
    }

    // 7. 免税なのに売上1000万超
    if (state.ctMethod === 'exempt' && r.sales > 10000000) {
      cards.push({ tag: '消費税に注意', big: '課税事業者に', cls: '', warn: true,
        text: '売上1,000万円超の年の2年後から消費税の納税義務が生じます。' });
    }

    $('#insights').innerHTML = cards.map((c) => `
      <div class="insight${c.warn ? ' warn' : ''}">
        <span class="tag">${c.tag}</span>
        <span class="big ${c.cls || ''}">${c.big}</span>
        <p>${c.text}</p>
      </div>`).join('');
  }

  /** 所得（売上−経費）を指定したときの売上・経費（経費率を維持） */
  function scaleSales(gross) {
    const ratio = state.sales > 0 ? Math.min(0.95, Math.max(0, state.expenses / state.sales)) : 0;
    const sales = Math.round(gross / (1 - ratio));
    return { sales, expenses: sales - Math.round(gross) };
  }

  // ---------- グラフ ----------
  function autoMax() {
    const g = result ? result.gross : 0;
    if (chartMax) return chartMax;
    if (g <= 7000000) return 10000000;
    if (g <= 15000000) return 20000000;
    return 50000000;
  }
  function buildSeries() {
    const max = autoMax();
    $$('#chart-range button').forEach((b) => b.classList.toggle('on', +b.dataset.value === max));
    const N = 120;
    series = [];
    for (let i = 2; i <= N; i++) {
      const g = max * i / N;
      series.push(T.calculate(Object.assign({}, state, scaleSales(g))));
    }
    // 限界負担率（前の点との差分）
    series.forEach((s, i) => {
      const prev = i ? series[i - 1] : T.calculate(Object.assign({}, state, scaleSales(0)));
      const dg = s.gross - prev.gross;
      s.marginal = dg > 0 ? Math.max(0, Math.min(1, (s.burden - prev.burden) / dg)) : 0;
    });
  }

  function niceStep(range, target) {
    const raw = range / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }

  function renderChart() {
    const svg = $('#chart');
    const W = $('#chart-wrap').clientWidth;
    const H = W < 500 ? 260 : 330;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('height', H);
    const m = { l: chartMode === 'amount' ? 46 : 38, r: 12, t: 14, b: 28 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const max = autoMax();
    const x = (g) => m.l + g / max * iw;

    let yMax, yFmt, layers = [], lines = [];
    if (chartMode === 'share') {
      yMax = 1; yFmt = (v) => Math.round(v * 100) + '%';
      layers = PARTS.concat([TAKE]).map((p) => ({ ...p, val: (s) => s.gross ? Math.max(0, s[p.key]) / s.gross : 0 }));
    } else if (chartMode === 'amount') {
      yMax = max; yFmt = manShort;
      layers = PARTS.concat([TAKE]).map((p) => ({ ...p, val: (s) => Math.max(0, s[p.key]) }));
    } else {
      yMax = Math.min(1, Math.max(0.6, Math.ceil(Math.max(...series.map((s) => Math.max(s.rate, s.marginal))) * 10) / 10));
      yFmt = (v) => Math.round(v * 100) + '%';
      lines = [
        { label: '平均負担率', color: 'var(--c-kok)', val: (s) => s.rate, width: 3 },
        { label: '限界負担率', color: 'var(--c-it)', val: (s) => s.marginal, width: 2, step: true }
      ];
    }
    const y = (v) => m.t + ih - Math.min(v, yMax) / yMax * ih;

    let html = '<g class="grid">';
    const ys = yMax === 1 ? 0.2 : (chartMode === 'rate' ? 0.1 : niceStep(yMax, 4));
    for (let v = 0; v <= yMax + 1e-9; v += ys) {
      html += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
      html += `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${yFmt(v)}</text>`;
    }
    html += '</g>';
    const xs = niceStep(max, W < 500 ? 4 : 6);
    for (let v = 0; v <= max + 1; v += xs) {
      html += `<text x="${x(v)}" y="${H - 8}" text-anchor="middle">${v === 0 ? '0' : manShort(v)}</text>`;
    }

    // 積み上げエリア
    if (layers.length) {
      const acc = series.map(() => 0);
      layers.forEach((L) => {
        const top = series.map((s, i) => acc[i] + L.val(s));
        let d = `M${x(0)},${y(0 + (acc[0] || 0))}`;
        series.forEach((s, i) => { d += `L${x(s.gross)},${y(top[i])}`; });
        for (let i = series.length - 1; i >= 0; i--) d += `L${x(series[i].gross)},${y(acc[i])}`;
        d += `L${x(0)},${y(acc[0])}Z`;
        const op = L.key === 'takeHome' ? 0.35 : 0.85;
        html += `<path d="${d}" fill="${L.color}" fill-opacity="${op}" stroke="${L.color}" stroke-width="1"/>`;
        top.forEach((t, i) => { acc[i] = t; });
      });
    }
    // 折れ線
    lines.forEach((L) => {
      let d = '';
      series.forEach((s, i) => {
        const px = x(s.gross), py = y(L.val(s));
        if (!i) d += `M${px},${py}`;
        else if (L.step) d += `H${px}V${py}`;
        else d += `L${px},${py}`;
      });
      html += `<path d="${d}" fill="none" stroke="${L.color}" stroke-width="${L.width}" stroke-linejoin="round"/>`;
    });
    if (lines.length) {
      html += lines.map((L, i) => `<g transform="translate(${m.l + 8 + i * 104},${m.t + 4})"><rect width="14" height="4" y="4" rx="2" fill="${L.color}"/><text x="20" y="10">${L.label}</text></g>`).join('');
    }

    // 現在の所得
    if (result && result.gross > 0 && result.gross <= max) {
      const cx = x(result.gross);
      html += `<line class="current" x1="${cx}" x2="${cx}" y1="${m.t}" y2="${m.t + ih}"/>`;
      const anchor = cx > W - 60 ? 'end' : cx < m.l + 40 ? 'start' : 'middle';
      html += `<text class="current-label" x="${cx}" y="${m.t - 2}" text-anchor="${anchor}">現在</text>`;
    }

    // カーソル
    const hg = hoverGross;
    if (hg != null) {
      const s = nearest(hg);
      const cx = x(s.gross);
      html += `<line class="cursor" x1="${cx}" x2="${cx}" y1="${m.t}" y2="${m.t + ih}"/>`;
      if (lines.length) {
        lines.forEach((L) => { html += `<circle class="dot" cx="${cx}" cy="${y(L.val(s))}" r="5" fill="${L.color}"/>`; });
      } else {
        let acc = 0;
        layers.forEach((L) => { acc += L.val(s); if (L.key !== 'takeHome') html += `<circle class="dot" cx="${cx}" cy="${y(acc)}" r="3.5" fill="${L.color}"/>`; });
      }
    }
    html += `<rect class="hit" x="${m.l}" y="0" width="${iw}" height="${H}" fill="transparent"/>`;
    svg.innerHTML = html;
    svg._geom = { m, iw, max };
  }

  function nearest(g) {
    let best = series[0];
    series.forEach((s) => { if (Math.abs(s.gross - g) < Math.abs(best.gross - g)) best = s; });
    return best;
  }

  function bindChart() {
    const svg = $('#chart');
    const handle = (e) => {
      const geo = svg._geom; if (!geo) return;
      const rect = svg.getBoundingClientRect();
      const px = (e.clientX - rect.left) * (svg.viewBox.baseVal.width / rect.width);
      const g = Math.max(0, Math.min(geo.max, (px - geo.m.l) / geo.iw * geo.max));
      hoverGross = g;
      renderChart();
      renderReadout();
    };
    svg.addEventListener('pointerdown', handle);
    svg.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) handle(e); });
    new ResizeObserver(() => renderChart()).observe($('#chart-wrap'));
  }

  function renderReadout() {
    const box = $('#readout');
    const s = hoverGross != null ? nearest(hoverGross) : result;
    if (!s) return;
    const isCurrent = hoverGross == null;
    box.innerHTML = `
      <div class="readout-head">
        <span class="ttl">所得 ${man(s.gross)}<small>${isCurrent ? '（現在の入力）' : `売上 ${man(s.sales)}`}</small></span>
        ${isCurrent ? '' : '<button type="button" class="btn primary apply" id="apply-hover">この所得で計算する</button>'}
      </div>
      <div class="readout-grid">
        <div><span><i style="background:var(--c-take)"></i>手取り</span><b>${man(s.takeHome)}</b></div>
        <div><span>負担率</span><b>${pct(s.rate)}</b></div>
        ${PARTS.map((p) => `<div><span><i style="background:${p.color}"></i>${p.label}</span><b>${man(s[p.key])}</b></div>`).join('')}
      </div>`;
    const btn = $('#apply-hover');
    if (btn) btn.addEventListener('click', () => {
      Object.assign(state, scaleSales(Math.round(s.gross / 10000) * 10000));
      hoverGross = null;
      update();
      toast(`所得${man(state.sales - state.expenses)}で再計算しました`);
    });
  }

  // ---------- 早見表 ----------
  function renderTable() {
    const base = [];
    for (let g = 1000000; g <= 10000000; g += 1000000) base.push(g);
    [12000000, 15000000, 20000000, 25000000, 30000000, 40000000, 50000000].forEach((g) => base.push(g));
    const cur = Math.round(result.gross);
    const list = base.filter((g) => g !== cur);
    if (cur > 0) list.push(cur);
    list.sort((a, b) => a - b);

    const tbody = $('#sim-table tbody');
    tbody.innerHTML = list.map((g) => {
      const r = g === cur ? result : T.calculate(Object.assign({}, state, scaleSales(g)));
      const detail = PARTS.map((p) => `<div><span>${p.label}</span><b>${yen(r[p.key])}</b></div>`).join('') +
        `<div><span>売上</span><b>${yen(r.sales)}</b></div><div><span>課税所得</span><b>${yen(r.taxableIT)}</b></div>`;
      return `<tr class="row${g === cur ? ' is-current' : ''}" tabindex="0" aria-expanded="false">
          <td>${tMan(g)}</td><td>${tMan(r.burden)}</td><td class="take">${tMan(r.takeHome)}</td>
          <td>${pct(r.rate)}</td>
        </tr>
        <tr class="detail" hidden><td colspan="4"><div class="detail-grid">${detail}</div></td></tr>`;
    }).join('');
  }
  function bindTable() {
    const toggleRow = (tr) => {
      const d = tr.nextElementSibling;
      d.hidden = !d.hidden;
      tr.classList.toggle('open', !d.hidden);
      tr.setAttribute('aria-expanded', !d.hidden);
    };
    $('#sim-table tbody').addEventListener('click', (e) => {
      const tr = e.target.closest('tr.row'); if (tr) toggleRow(tr);
    });
    $('#sim-table tbody').addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr.row')) { e.preventDefault(); toggleRow(e.target); }
    });
  }

  // ---------- 計算内訳 ----------
  function renderDetail(r) {
    const row = (a, b, cls = '') => `<tr class="${cls}"><td>${a}</td><td>${b}</td></tr>`;
    const dedNames = { basic: '基礎控除', social: '社会保険料控除', kyosai: '小規模企業共済等掛金控除', life: '生命保険料控除', medical: '医療費控除', spouse: '配偶者控除', dependents: '扶養控除', other: 'その他' };
    const dedRows = (d) => Object.keys(d).filter((k) => d[k] > 0).map((k) => row(dedNames[k], yen(d[k]), 'sub')).join('');
    const kp = r.kokuhoParts;
    $('#calc-detail').innerHTML = `
      <table class="calc-table"><caption>① 所得</caption>
        ${row('売上（税込）', yen(r.sales))}
        ${row('経費（税込）', '−' + yen(r.expenses))}
        ${row('消費税（租税公課）', '−' + yen(r.consumptionTax))}
        ${state.includeBizTaxExpense ? row('前年分の事業税（租税公課）', '−' + yen(r.bizTax)) : ''}
        ${row('青色申告特別控除', '−' + yen(r.blue))}
        ${row('合計所得金額', yen(r.totalIncome), 'sum')}
      </table>
      <table class="calc-table"><caption>② 所得税</caption>
        ${row('所得控除 合計', '−' + yen(r.dedITTotal))}
        ${dedRows(r.dedIT)}
        ${row('課税所得（千円未満切捨）', yen(r.taxableIT))}
        ${row(`税率 ${pct(r.marginalITRate, 0)}・復興特別所得税 2.1% 込み`, yen(r.incomeTax), 'sum')}
      </table>
      <table class="calc-table"><caption>③ 住民税</caption>
        ${row('所得控除 合計', '−' + yen(r.dedRTTotal))}
        ${dedRows(r.dedRT)}
        ${row('課税標準額', yen(r.taxableRT))}
        ${row('所得割（10% − 調整控除）', yen(r.rtIncomePart), 'sub')}
        ${row('均等割（森林環境税含む）', yen(r.rtFlat), 'sub')}
        ${row('住民税 合計', yen(r.residenceTax), 'sum')}
      </table>
      <table class="calc-table"><caption>④ 社会保険料</caption>
        ${kp ? row('国保 医療分', yen(kp.medical), 'sub') + row('国保 後期高齢者支援金分', yen(kp.support), 'sub') +
          (kp.care ? row('国保 介護分', yen(kp.care), 'sub') : '') + row('国保 子ども・子育て支援金分', yen(kp.child), 'sub') +
          (r.kokuhoReduction ? row('均等割の軽減', `${Math.round(r.kokuhoReduction * 10)}割軽減`, 'sub') : '')
          : row(r.kokuhoNote || '健康保険', yen(r.kokuho), 'sub')}
        ${row('健康保険 合計', yen(r.kokuho), 'sum')}
        ${row('国民年金', yen(r.pension), 'sum')}
      </table>
      <table class="calc-table"><caption>⑤ 事業税・消費税</caption>
        ${row(`個人事業税（${state.bizTaxRate}%・事業主控除290万円）`, yen(r.bizTax))}
        ${row('消費税', yen(r.consumptionTax))}
      </table>`;
  }

  // ---------- 共通 ----------
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  let raf = 0;
  function update(opts = {}) {
    syncForm(opts.skipField);
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      result = T.calculate(state);
      renderHints(result);
      renderHero(result);
      renderInsights(result);
      buildSeries();
      renderChart();
      renderReadout();
      renderTable();
      if ($('#detail-calc').open) renderDetail(result);
      saveState();
    });
  }

  function bindDock() {
    const dock = $('#dock');
    const hero = $('.hero');
    const io = new IntersectionObserver((ents) => {
      ents.forEach((e) => dock.classList.toggle('hide', e.isIntersecting || e.boundingClientRect.top < 0));
    }, { threshold: 0 });
    io.observe(hero);
    $('#detail-calc').addEventListener('toggle', () => { if ($('#detail-calc').open) renderDetail(result); });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindInputs();
    bindChart();
    bindTable();
    bindDock();
    update();
  });
})();
