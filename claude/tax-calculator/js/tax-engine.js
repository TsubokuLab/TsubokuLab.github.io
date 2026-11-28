/**
 * 個人事業主 税・社会保険料 計算エンジン（令和8年分 / 2026年）
 * DOM に依存しない純粋関数のみ。ブラウザでは window.TaxEngine、Node では module.exports。
 *
 * 前提（簡略化）
 * - 毎年同じ所得が続く「定常状態」を想定（住民税・国保・事業税は前年所得ベースだが同額とみなす）
 * - 売上・経費は税込金額。消費税納付額は租税公課として経費算入（税込経理・未払計上）
 * - 事業税は前年分を当年経費に算入（定常状態なので同額）
 */
(function (root) {
  'use strict';

  const YEN = (v) => Math.max(0, Math.floor(v));
  const floorTo = (v, unit) => Math.max(0, Math.floor(v / unit) * unit);

  // ---- 所得税 速算表 ----
  const INCOME_TAX_TABLE = [
    { upTo: 1950000, rate: 0.05, ded: 0 },
    { upTo: 3300000, rate: 0.10, ded: 97500 },
    { upTo: 6950000, rate: 0.20, ded: 427500 },
    { upTo: 9000000, rate: 0.23, ded: 636000 },
    { upTo: 18000000, rate: 0.33, ded: 1536000 },
    { upTo: 40000000, rate: 0.40, ded: 2796000 },
    { upTo: Infinity, rate: 0.45, ded: 4796000 }
  ];

  function incomeTaxBracket(taxable) {
    return INCOME_TAX_TABLE.find((b) => taxable <= b.upTo);
  }

  // ---- 基礎控除（令和8年分・所得税）----
  function basicDeductionIT(total) {
    if (total <= 4890000) return 1040000;   // 本則62万 + 特例42万
    if (total <= 6550000) return 670000;    // 本則62万 + 特例5万
    if (total <= 23500000) return 620000;
    if (total <= 24000000) return 480000;
    if (total <= 24500000) return 320000;
    if (total <= 25000000) return 160000;
    return 0;
  }
  // ---- 基礎控除（住民税）----
  function basicDeductionRT(total) {
    if (total <= 24000000) return 430000;
    if (total <= 24500000) return 290000;
    if (total <= 25000000) return 150000;
    return 0;
  }
  // ---- 配偶者控除（納税者本人の合計所得で逓減）----
  function spouseDeduction(total) {
    if (total <= 9000000) return { it: 380000, rt: 330000 };
    if (total <= 9500000) return { it: 260000, rt: 220000 };
    if (total <= 10000000) return { it: 130000, rt: 110000 };
    return { it: 0, rt: 0 };
  }

  // 国民年金（令和8年分 = 令和7年度3か月 + 令和8年度9か月）
  const PENSION_MONTHLY_R7 = 17510;
  const PENSION_MONTHLY_R8 = 17920;
  const PENSION_ANNUAL = PENSION_MONTHLY_R7 * 3 + PENSION_MONTHLY_R8 * 9; // 213,810

  // 国保プリセット（東京23区 令和8年度の目安。区ごとに異なる場合あり）
  const KOKUHO_PRESETS = {
    tokyo23: {
      label: '東京23区（令和8年度 目安）',
      medical: { rate: 0.0751, flat: 47600, cap: 670000 },
      support: { rate: 0.0280, flat: 17600, cap: 260000 },
      care:    { rate: 0.0243, flat: 17800, cap: 170000 },
      child:   { rate: 0.0027, flat: 1800,  cap: 30000 }
    }
  };

  // 文芸美術国保（令和8年度・月額）
  const BUNBI = { member: 26000, family: 15700, care: 6100, child: 600 };
  // 協会けんぽ 任意継続（東京都 令和8年度・%）
  const NINKEI = { health: 9.85, child: 0.23, care: 1.62, capStd: 320000 };

  // 簡易課税 みなし仕入率
  const SIMPLIFIED_RATES = { 1: 0.9, 2: 0.8, 3: 0.7, 4: 0.6, 5: 0.5, 6: 0.4 };

  const DEFAULTS = {
    sales: 8000000,          // 売上（税込）
    expenses: 2000000,       // 経費（税込）
    age: 35,
    blue: 650000,            // 青色申告特別控除（0 = 白色）
    insType: 'kokuho',       // kokuho | bunbi | ninkei | fuyou
    kokuhoPreset: 'tokyo23',
    kMedRate: 7.51, kMedFlat: 47600, kSupRate: 2.80, kSupFlat: 17600,
    kCareRate: 2.43, kCareFlat: 17800, kChildRate: 0.27, kChildFlat: 1800,
    ninkeiSalary: 300000,    // 任意継続：退職時の月給（額面）
    pensionExtra: false,     // 付加年金
    smallBizMonthly: 0,      // 小規模企業共済（月額）
    idecoMonthly: 0,         // iDeCo（月額）
    lifeIns: 0,              // 生命保険料控除額（所得税）
    medical: 0,              // 医療費控除額
    otherDed: 0,             // その他の所得控除
    spouse: false,           // 配偶者控除の対象配偶者
    depGeneral: 0,           // 一般扶養（16〜18歳・23〜69歳）
    depSpecific: 0,          // 特定扶養（19〜22歳）
    children: 0,             // 16歳未満の子（控除なし・国保均等割のみ）
    bizTaxRate: 5,           // 事業税率 % （0 = 非課税業種）
    ctMethod: 'exempt',      // exempt | twenty | simplified | standard
    ctSimpleType: 5,         // 簡易課税の事業区分
    ctTaxableExpRatio: 70,   // 本則課税：経費のうち課税仕入の割合 %
    includeBizTaxExpense: true
  };

  /** 消費税の年間納付額（売上・経費は税込） */
  function consumptionTax(p, sales, expenses) {
    const outTax = sales * 10 / 110;
    switch (p.ctMethod) {
      case 'twenty': return floorTo(outTax * 0.2, 100);
      case 'simplified': return floorTo(outTax * (1 - (SIMPLIFIED_RATES[p.ctSimpleType] || 0.5)), 100);
      case 'standard': {
        const inTax = expenses * (p.ctTaxableExpRatio / 100) * 10 / 110;
        return floorTo(outTax - inTax, 100);
      }
      default: return 0;
    }
  }

  /** 国民健康保険料 */
  function kokuhoPremium(p, totalIncome) {
    const isCareAge = p.age >= 40 && p.age < 65;
    const family = (p.spouse ? 1 : 0) + p.depGeneral + p.depSpecific; // 18歳以上とみなす家族
    if (p.insType === 'fuyou') {
      return { total: 0, parts: null, reduction: 0, note: '家族の扶養（保険料なし）' };
    }
    if (p.insType === 'bunbi') {
      // 文芸美術国保 令和8年度：組合員26,000円、家族15,700円、介護6,100円（40〜64歳）、子ども支援金600円（18歳以上）
      const self = BUNBI.member + BUNBI.child + (isCareAge ? BUNBI.care : 0);
      const fam = family * (BUNBI.family + BUNBI.child) + p.children * BUNBI.family;
      return { total: (self + fam) * 12, parts: null, reduction: 0, note: `文美国保 月${(self + fam).toLocaleString('ja-JP')}円` };
    }
    if (p.insType === 'ninkei') {
      // 協会けんぽ任意継続（東京都 令和8年度）：健保9.85%＋子ども0.23%＋介護1.62%（40〜64歳）、全額自己負担
      const std = Math.min(NINKEI.capStd, Math.max(58000, p.ninkeiSalary));
      const rate = NINKEI.health + NINKEI.child + (isCareAge ? NINKEI.care : 0);
      const monthly = Math.floor(std * rate / 100);
      return { total: monthly * 12, parts: null, reduction: 0, note: `任意継続 月${monthly.toLocaleString('ja-JP')}円（標準報酬${std.toLocaleString('ja-JP')}円×${rate.toFixed(2)}%）` };
    }
    const members = 1 + (p.spouse ? 1 : 0) + p.depGeneral + p.depSpecific + p.children;
    const base = Math.max(0, totalIncome - 430000); // 旧ただし書き所得
    // 均等割の軽減判定（目安：7割・5割・2割）
    const judge = totalIncome;
    let red = 0;
    if (judge <= 430000) red = 0.7;
    else if (judge <= 430000 + 305000 * members) red = 0.5;
    else if (judge <= 430000 + 560000 * members) red = 0.2;
    const part = (rate, flat, cap, heads) => {
      const v = base * rate / 100 + flat * heads * (1 - red);
      return Math.min(YEN(v), cap);
    };
    const parts = {
      medical: part(p.kMedRate, p.kMedFlat, 670000, members),
      support: part(p.kSupRate, p.kSupFlat, 260000, members),
      care: isCareAge ? part(p.kCareRate, p.kCareFlat, 170000, 1) : 0,
      child: part(p.kChildRate, p.kChildFlat, 30000, members)
    };
    // 100円未満切捨て
    const total = floorTo(parts.medical + parts.support + parts.care + parts.child, 100);
    return { total, parts, reduction: red };
  }

  /** 1パターンの計算 */
  function calculate(input) {
    const p = Object.assign({}, DEFAULTS, input);
    if (!['kokuho', 'bunbi', 'ninkei', 'fuyou'].includes(p.insType)) p.insType = 'kokuho';
    const sales = Math.max(0, p.sales);
    const expenses = Math.max(0, Math.min(p.expenses, sales));
    const gross = sales - expenses;                 // 所得（売上 − 経費）

    // 消費税
    const ct = Math.min(consumptionTax(p, sales, expenses), Math.max(0, gross));
    const afterCt = gross - ct;

    // 個人事業税（事業主控除290万円、青色控除は適用なし）
    // 定常状態：x = r(B − x − 290万) → x = r(B − 290万)/(1 + r)
    const r = p.bizTaxRate / 100;
    let bizTax;
    if (p.includeBizTaxExpense) {
      bizTax = floorTo(r * Math.max(0, afterCt - 2900000) / (1 + r), 100);
    } else {
      bizTax = floorTo(r * Math.max(0, afterCt - 2900000), 100);
    }
    const bizIncomeBeforeBlue = Math.max(0, afterCt - (p.includeBizTaxExpense ? bizTax : 0));

    // 事業所得
    const blue = Math.min(p.blue, bizIncomeBeforeBlue);
    const totalIncome = bizIncomeBeforeBlue - blue;   // 合計所得金額

    // 社会保険料
    const isPensionAge = p.age < 60;
    const pension = isPensionAge ? PENSION_ANNUAL + (p.pensionExtra ? 400 * 12 : 0) : 0;
    const kokuho = kokuhoPremium(p, totalIncome);
    const socialIns = pension + kokuho.total;

    const smallBiz = YEN(p.smallBizMonthly * 12);
    const ideco = YEN(p.idecoMonthly * 12);
    const kyosai = smallBiz + ideco;

    // ---- 所得税 ----
    const sp = p.spouse ? spouseDeduction(totalIncome) : { it: 0, rt: 0 };
    const basicIT = basicDeductionIT(totalIncome);
    const lifeIT = Math.min(p.lifeIns, 120000);
    const dedIT = {
      basic: basicIT, social: socialIns, kyosai, life: lifeIT, medical: p.medical,
      spouse: sp.it, dependents: p.depGeneral * 380000 + p.depSpecific * 630000, other: p.otherDed
    };
    const dedITTotal = Object.values(dedIT).reduce((a, b) => a + b, 0);
    const taxableIT = floorTo(totalIncome - dedITTotal, 1000);
    const br = incomeTaxBracket(taxableIT);
    const baseIT = Math.max(0, taxableIT * br.rate - br.ded);
    const incomeTax = floorTo(baseIT * 1.021, 100);  // 復興特別所得税込み
    const marginalITRate = taxableIT > 0 ? br.rate : 0;

    // ---- 住民税 ----
    const lifeRT = Math.min(70000, Math.round(lifeIT * 7 / 12));
    const dedRT = {
      basic: basicDeductionRT(totalIncome), social: socialIns, kyosai, life: lifeRT, medical: p.medical,
      spouse: sp.rt, dependents: p.depGeneral * 330000 + p.depSpecific * 450000, other: p.otherDed
    };
    const dedRTTotal = Object.values(dedRT).reduce((a, b) => a + b, 0);
    const taxableRT = floorTo(totalIncome - dedRTTotal, 1000);
    const familyN = 1 + (p.spouse ? 1 : 0) + p.depGeneral + p.depSpecific + p.children;
    const nonTaxLine = familyN === 1 ? 450000 : 350000 * familyN + 310000;
    let rtIncomePart = 0, rtFlat = 0, adjust = 0;
    if (totalIncome > nonTaxLine) {
      // 調整控除（人的控除差）
      if (totalIncome <= 25000000) {
        const diff = 50000 + (p.spouse && sp.it > 0 ? 50000 : 0) + p.depGeneral * 50000 + p.depSpecific * 180000;
        if (taxableRT <= 2000000) adjust = Math.min(diff, taxableRT) * 0.05;
        else adjust = Math.max((diff - (taxableRT - 2000000)) * 0.05, 2500);
      }
      rtIncomePart = floorTo(taxableRT * 0.10 - adjust, 100);
      rtFlat = 5000; // 均等割 4,000円 + 森林環境税 1,000円
    }
    const residenceTax = rtIncomePart + rtFlat;

    // ---- 集計 ----
    const burden = incomeTax + residenceTax + bizTax + ct + kokuho.total + pension;
    const takeHome = gross - burden;          // 手取り（共済・iDeCo掛金を含む）
    const spendable = takeHome - kyosai;       // 自由に使えるお金
    const rate = gross > 0 ? burden / gross : 0;

    // ふるさと納税 上限目安（住民税所得割の20%基準）
    const furusato = rtIncomePart > 0
      ? floorTo(rtIncomePart * 0.2 / (0.9 - marginalITRate * 1.021) + 2000, 1000)
      : 0;

    return {
      input: p, sales, expenses, gross, totalIncome, blue,
      consumptionTax: ct, bizTax, incomeTax, residenceTax, rtIncomePart, rtFlat,
      kokuho: kokuho.total, kokuhoParts: kokuho.parts, kokuhoReduction: kokuho.reduction, kokuhoNote: kokuho.note,
      pension, socialIns, smallBiz, ideco, kyosai,
      dedIT, dedITTotal, taxableIT, dedRT, dedRTTotal, taxableRT,
      marginalITRate, burden, takeHome, spendable, rate, furusato
    };
  }

  /** 所得（売上−経費）を指定して、経費率を保ったまま計算 */
  function calculateAtGross(input, gross) {
    const p = Object.assign({}, DEFAULTS, input);
    const ratio = p.sales > 0 ? Math.min(0.95, Math.max(0, p.expenses / p.sales)) : 0;
    const sales = gross / (1 - ratio);
    return calculate(Object.assign({}, p, { sales, expenses: sales - gross }));
  }

  const api = {
    calculate, calculateAtGross, DEFAULTS, KOKUHO_PRESETS, SIMPLIFIED_RATES,
    PENSION_ANNUAL, PENSION_MONTHLY_R8, basicDeductionIT, incomeTaxBracket
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TaxEngine = api;
})(typeof window !== 'undefined' ? window : this);
