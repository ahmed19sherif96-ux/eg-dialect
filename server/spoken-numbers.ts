// Egyptian spoken numbers <-> digit groups, for mobile numbers.
// Callers group digits however they like ("صفر مية وعشرة، خمسة وتلاتين، سبعة وأربعين...").
// The transcript comes back as words, so we turn it into digit groups in code (the text
// model is bad at that) and read the number back using the caller's own grouping.
// Pure functions: used by the browser (transcript, save_phone) and the server.

// The agent reads numbers back in spoken Fusha with a fixed ending ("مئة وعشرين", not
// "مئة وعشرون"). Callers still speak Egyptian; the parser below accepts both.
export const DIGIT_WORDS = ['صفر', 'واحد', 'اثنين', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
const TEEN_WORDS = ['عشرة', 'أحد عشر', 'اثني عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const TENS_WORDS = ['', '', 'عشرين', 'ثلاثين', 'أربعين', 'خمسين', 'ستين', 'سبعين', 'ثمانين', 'تسعين'];
const HUNDRED_WORDS = ['', 'مئة', 'مئتين', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];
// How the mobile prefixes are read back.
export const PREFIX_WORDS: Record<string, string> = {
  '010': 'صفر مئة وعشرة',
  '011': 'صفر مئة وأحد عشر',
  '012': 'صفر مئة واثني عشر',
  '015': 'صفر مئة وخمسة عشر',
};

// ---- words -> digits ----

type Kind = 'zero' | 'unit' | 'teen' | 'tens' | 'hund';
type Item = { k: 'num'; kind: Kind; v: number } | { k: 'lit'; s: string } | { k: 'and' } | { k: 'break' };

// Spelling variants the transcriber may produce, after `fold` (alef/ta-marbuta/ya folded).
const WORDS: Record<string, [Kind, number]> = {};
const add = (kind: Kind, v: number, ...spellings: string[]) => spellings.forEach((s) => (WORDS[fold(s)] = [kind, v]));
add('zero', 0, 'صفر', 'زيرو');
add('unit', 1, 'واحد', 'واحده');
add('unit', 2, 'اتنين', 'اثنين', 'إتنين', 'اثنان');
add('unit', 3, 'تلاتة', 'ثلاثة', 'تلاته', 'تلات');
add('unit', 4, 'أربعة', 'اربعة', 'اربع');
add('unit', 5, 'خمسة', 'خمس');
add('unit', 6, 'ستة', 'ست');
add('unit', 7, 'سبعة', 'سبع');
add('unit', 8, 'تمانية', 'ثمانية', 'تمنية', 'تماني', 'تمن');
add('unit', 9, 'تسعة', 'تسع');
add('teen', 10, 'عشرة', 'عشره', 'عشر');
add('teen', 11, 'حداشر', 'احداشر', 'حدشر', 'إحداشر');
add('teen', 12, 'اتناشر', 'اطناشر', 'اثناشر', 'إتناشر');
add('teen', 13, 'تلتاشر', 'تلاتاشر', 'ثلاثطاشر', 'تلطاشر');
add('teen', 14, 'أربعتاشر', 'اربعتاشر', 'اربعطاشر');
add('teen', 15, 'خمستاشر', 'خمسطاشر');
add('teen', 16, 'ستاشر', 'سطاشر');
add('teen', 17, 'سبعتاشر', 'سبعطاشر');
add('teen', 18, 'تمنتاشر', 'تمانتاشر', 'تمنطاشر');
add('teen', 19, 'تسعتاشر', 'تسعطاشر');
add('tens', 20, 'عشرين');
add('tens', 30, 'تلاتين', 'ثلاثين', 'تلتين');
add('tens', 40, 'أربعين', 'اربعين');
add('tens', 50, 'خمسين');
add('tens', 60, 'ستين');
add('tens', 70, 'سبعين');
add('tens', 80, 'تمانين', 'ثمانين', 'تمنين');
add('tens', 90, 'تسعين');
add('hund', 100, 'مية', 'مائة', 'ميه', 'ماية', 'مئة');
add('hund', 200, 'ميتين', 'مائتين', 'ميتان', 'مئتين', 'مئتان');
add('hund', 300, 'تلتمية', 'تلاتمية', 'ثلاثمائة', 'تلتماية', 'ثلاثمئة');
add('hund', 400, 'ربعمية', 'اربعمية', 'أربعمائة', 'ربعماية', 'أربعمئة');
add('hund', 500, 'خمسمية', 'خمسمائة', 'خمسماية', 'خمسمئة');
add('hund', 600, 'ستمية', 'ستمائة', 'ستماية', 'ستمئة');
add('hund', 700, 'سبعمية', 'سبعمائة', 'سبعماية', 'سبعمئة');
add('hund', 800, 'تمنمية', 'تمانمية', 'ثمانمائة', 'تمنماية', 'ثمانمئة');
add('hund', 900, 'تسعمية', 'تسعمائة', 'تسعماية', 'تسعمئة');

function fold(s: string): string {
  return s
    .replace(/[ً-ْـ]/g, '') // harakat, tatweel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function toWesternDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .replace(/[۰-۹]/g, (c) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)));
}

// Classify one word of the transcript (may carry a leading "و" = "and").
function classify(word: string): Item[] | null {
  const f = fold(word);
  if (/^\d+$/.test(f)) return [{ k: 'lit', s: f }];
  if (f === 'و') return [{ k: 'and' }];
  const hit = WORDS[f];
  if (hit) return [{ k: 'num', kind: hit[0], v: hit[1] }];
  if (f.startsWith('و') && f.length > 1) {
    const rest = classify(f.slice(1));
    if (rest && rest[0].k !== 'and') return [{ k: 'and' }, ...rest];
  }
  return null;
}

const tensValue = (it: Item | undefined): number | null => {
  if (!it) return null;
  if (it.k === 'num' && it.kind === 'tens') return it.v;
  if (it.k === 'lit' && /^[2-9]0$/.test(it.s)) return Number(it.s);
  return null;
};
const unitValue = (it: Item | undefined): number | null => {
  if (!it) return null;
  if (it.k === 'num' && it.kind === 'unit') return it.v;
  if (it.k === 'lit' && /^[1-9]$/.test(it.s)) return Number(it.s);
  return null;
};

// One run of number items -> digit groups, one group per spoken number.
function parseRun(items: Item[]): string[] {
  const groups: string[] = [];
  let i = 0;
  // Reads "unit و tens" | teen | tens | unit starting at i; returns [value, nextIndex].
  const twoDigit = (j: number): [number, number] | null => {
    const it = items[j];
    const u = unitValue(it);
    if (u !== null) {
      const t = items[j + 1]?.k === 'and' ? tensValue(items[j + 2]) : null;
      return t !== null ? [u + t, j + 3] : [u, j + 1];
    }
    if (it?.k === 'num' && (it.kind === 'teen' || it.kind === 'tens')) return [it.v, j + 1];
    const t = tensValue(it);
    return t !== null ? [t, j + 1] : null;
  };
  while (i < items.length) {
    const it = items[i];
    if (it.k === 'and' || it.k === 'break') {
      i++;
      continue;
    }
    if (it.k === 'num' && it.kind === 'zero') {
      groups.push('0');
      i++;
      continue;
    }
    if (it.k === 'num' && it.kind === 'hund') {
      let v = it.v;
      i++;
      // "مية وعشرة" and "تلتمية خمسة وأربعين" (no "و") are both one number.
      const rest = twoDigit(items[i]?.k === 'and' ? i + 1 : i);
      if (rest) [v, i] = [v + rest[0], rest[1]];
      groups.push(String(v));
      continue;
    }
    if (it.k === 'lit' && !/^[1-9]$/.test(it.s)) {
      groups.push(it.s);
      i++;
      continue;
    }
    const two = twoDigit(i);
    if (two) {
      groups.push(String(two[0]));
      i = two[1];
    } else {
      i++;
    }
  }
  // "صفر مية وعشرة" / "صفر عشرة" at the start means the prefix 010 (011, 012, 015; a wrong
  // one like "صفر مية وتلاتاشر" becomes 013 so validation can say what is wrong).
  if (groups[0] === '0' && /^1?1\d$/.test(groups[1] ?? '')) {
    groups.splice(0, 2, '0' + groups[1].slice(-2));
  }
  return groups;
}

/**
 * Replace spoken numbers in a transcript with digit groups, keeping the caller's grouping:
 * "صفر مية وعشرة خمسة وتلاتين سبعة" -> "010 35 7".
 * Only runs with at least `minDigits` digits are rewritten (so "اتنين كشري" stays as is,
 * unless we are in the middle of taking a phone number).
 */
// Fusha teens are two words ("اثني عشر"); join them into the one-word Egyptian form first.
const FUSHA_TEENS: [RegExp, string][] = [
  [/(أحد|احد|إحدى|احدى)/, 'حداشر'],
  [/(اثني|اثنا|إثنا|إثني|اتنا)/, 'اتناشر'],
  [/(ثلاثة|ثلاث|تلاتة)/, 'تلتاشر'],
  [/(أربعة|اربعة|أربع|اربع)/, 'أربعتاشر'],
  [/(خمسة|خمس)/, 'خمستاشر'],
  [/(ستة|ست)/, 'ستاشر'],
  [/(سبعة|سبع)/, 'سبعتاشر'],
  [/(ثمانية|ثماني|تمانية)/, 'تمنتاشر'],
  [/(تسعة|تسع)/, 'تسعتاشر'],
].map(([re, w]) => [new RegExp(`(^|[\\sو])${(re as RegExp).source}\\s+عشر[ةه]?(?=$|[\\s،,.؟?!:;\\-–])`, 'g'), w as string]);
function joinFushaTeens(text: string): string {
  return FUSHA_TEENS.reduce((t, [re, w]) => t.replace(re, `$1${w}`), text);
}

export function digitizeNumbers(text: string, minDigits = 5): string {
  const tokens = joinFushaTeens(toWesternDigits(text)).split(/(\s+|[،,.؟?!:;\-–])/);
  type Part = { raw: string; items: Item[] | null; sep: boolean };
  const parts: Part[] = tokens.map((raw) => {
    if (raw === '' || /^\s+$/.test(raw)) return { raw, items: [], sep: true };
    if (/^[،,.؟?!:;\-–]$/.test(raw)) return { raw, items: [{ k: 'break' }], sep: true };
    return { raw, items: classify(raw), sep: false };
  });
  const isNum = (p: Part) => !p.sep && !!p.items && p.items.some((x) => x.k === 'num' || x.k === 'lit');
  const inRun = (p: Part) => p.sep || !!p.items;

  let out = '';
  let i = 0;
  while (i < parts.length) {
    if (!isNum(parts[i])) {
      out += parts[i].raw;
      i++;
      continue;
    }
    // Extend the run, then drop trailing separators / "و" so they stay in the text.
    let j = i;
    let lastNum = i;
    while (j < parts.length && inRun(parts[j])) {
      if (isNum(parts[j])) lastNum = j;
      j++;
    }
    const run = parts.slice(i, lastNum + 1);
    const groups = parseRun(run.flatMap((p) => p.items ?? []));
    const digits = groups.join('').length;
    out += groups.length && digits >= minDigits ? groups.join(' ') : run.map((p) => p.raw).join('');
    i = lastNum + 1;
  }
  return out;
}

// ---- digits -> words ----

function twoDigitWords(n: number): string {
  if (n < 10) return DIGIT_WORDS[n];
  if (n < 20) return TEEN_WORDS[n - 10];
  const u = n % 10;
  const t = TENS_WORDS[Math.floor(n / 10)];
  return u ? `${DIGIT_WORDS[u]} و${t}` : t;
}

const digitByDigit = (s: string) => [...s].map((c) => DIGIT_WORDS[Number(c)]).join(' ');

function groupWords(g: string, first: boolean): string {
  if (first && PREFIX_WORDS[g]) return PREFIX_WORDS[g];
  if (g.length === 1) return DIGIT_WORDS[Number(g)];
  if (g.length === 2) return g[0] === '0' ? `صفر ${DIGIT_WORDS[Number(g[1])]}` : twoDigitWords(Number(g));
  if (g.length === 3 && g[0] !== '0') {
    const n = Number(g);
    const rest = n % 100;
    const h = HUNDRED_WORDS[Math.floor(n / 100)];
    if (!rest) return h;
    // Fusha always joins with "و": "مئة وعشرة"، "ثلاثمئة وخمسة وأربعين".
    return `${h} و${twoDigitWords(rest)}`;
  }
  return digitByDigit(g);
}

/** Read digit groups back the way they were said: ["010","35","7"] -> "صفر مئة وعشرة، خمسة وثلاثين، سبعة". */
export function groupReadback(groups: string[]): string {
  // One long unbroken block (the transcriber wrote the whole number as digits): split it 3-4-4.
  if (groups.length === 1 && groups[0].length > 4) return phoneReadback(groups[0]);
  // Single digits said one by one stay together ("تلاتة أربعة خمسة"); a comma (short
  // pause) only between bigger groups.
  let out = '';
  groups.forEach((g, i) => {
    if (i > 0) out += g.length === 1 && groups[i - 1].length === 1 ? ' ' : '، ';
    out += groupWords(g, i === 0);
  });
  return out;
}

/** Fallback readback of a normalized number, digit by digit, grouped 3-4-4. */
export function phoneReadback(digits: string): string {
  const parts = [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].filter(Boolean);
  return parts.map((p, i) => (i === 0 && PREFIX_WORDS[p]) || digitByDigit(p)).join('، ');
}

// ---- English (burger restaurant) ----
const EN_DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const enDigitByDigit = (g: string) => [...g].map((c) => EN_DIGITS[Number(c)] ?? c).join(' ');

/** Fallback English readback of a normalized number, digit by digit, grouped 3-4-4. */
export function phoneReadbackEn(digits: string): string {
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].filter(Boolean).map(enDigitByDigit).join(', ');
}

/** English readback in the caller's grouping: ["010","35","7"] -> "zero one zero, three five, seven". */
export function groupReadbackEn(groups: string[]): string {
  if (groups.length === 1 && groups[0].length > 4) return phoneReadbackEn(groups[0]);
  // Single digits said one by one stay together; a comma (short pause) only between bigger groups.
  return groups
    .map((g, i) => (i === 0 ? '' : g.length === 1 && groups[i - 1].length === 1 ? ' ' : ', ') + enDigitByDigit(g))
    .join('');
}
