// All amounts are integers in the currency's smallest unit (cents, paise, yen).
const ZERO = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF', 'PYG', 'RWF']);
const THREE = new Set(['KWD', 'BHD', 'OMR', 'JOD', 'TND', 'IQD', 'LYD']);

export const CURRENCIES = [
  'USD', 'EUR', 'GBP', 'INR', 'PKR', 'AED', 'AUD', 'BDT', 'BHD', 'BRL', 'CAD', 'CHF', 'CLP', 'CNY',
  'COP', 'CZK', 'DKK', 'EGP', 'HKD', 'HUF', 'IDR', 'ILS', 'ISK', 'JOD', 'JPY', 'KES', 'KRW', 'KWD',
  'LKR', 'MAD', 'MXN', 'MYR', 'NGN', 'NOK', 'NPR', 'NZD', 'OMR', 'PEN', 'PHP', 'PLN', 'QAR', 'RON',
  'SAR', 'SEK', 'SGD', 'THB', 'TND', 'TRY', 'TWD', 'TZS', 'UAH', 'VND', 'ZAR',
];

const MAX = 1e13;

export const decimals = (currency) => (ZERO.has(currency) ? 0 : THREE.has(currency) ? 3 : 2);

/** Plain decimal text, suitable for an input or a CSV cell. */
export const toDecimal = (minor, currency) => {
  const d = decimals(currency);
  return (minor / 10 ** d).toFixed(d);
};

export function format(minor, currency) {
  const d = decimals(currency);
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d,
  }).format(minor / 10 ** d);
}

/** Reads "1,234.50", "1.234,50" or "12,5". Returns null when it isn't a valid amount. */
export function parse(text, currency) {
  let s = String(text ?? '').replace(/[\s'\u00a0\u202f]/g, '');
  if (!s) return null;
  const sign = s.startsWith('-') ? -1 : 1;
  s = s.replace(/^[-+]/, '');
  const dot = s.lastIndexOf('.');
  const comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    const thousands = dot > comma ? ',' : '.';
    s = s.split(thousands).join('').replace(',', '.');
  } else if (comma >= 0) {
    s = /^\d*,\d{1,2}$/.test(s) ? s.replace(',', '.') : /^\d{1,3}(,\d{2,3})*,\d{3}$/.test(s) ? s.replaceAll(',', '') : 'x';
  }
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const [whole, fraction = ''] = s.split('.');
  const d = decimals(currency);
  if (fraction.replace(/0+$/, '').length > d) return null;
  const minor = Number(whole || 0) * 10 ** d + Number(fraction.padEnd(d, '0').slice(0, d) || 0);
  return minor > MAX ? null : sign * minor || 0;
}

/**
 * Divides total in proportion to weights without losing a unit: the parts always
 * add up to total, and leftover units go to the largest remainders.
 */
export function allocate(total, weights) {
  const w = weights.map((x) => BigInt(Math.round(x * 1e6)));
  const sum = w.reduce((a, b) => a + b, 0n);
  if (sum <= 0n) throw new Error('Nothing to split between');
  const parts = w.map((x, i) => {
    const product = BigInt(total) * x;
    return { i, value: Number(product / sum), rest: product % sum };
  });
  let left = total - parts.reduce((a, p) => a + p.value, 0);
  const order = [...parts].sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1));
  for (const p of order) {
    if (left <= 0) break;
    p.value += 1;
    left -= 1;
  }
  return parts.map((p) => p.value);
}
