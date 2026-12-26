import { TaxLine, TaxRule } from './types';

export function formatMoney(kobo: number, currency?: string): string {
  const neg = kobo < 0;
  const abs = Math.abs(Math.round(kobo));
  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  const formattedMajor = major.toLocaleString('en-US');
  const num =
    minor === 0
      ? formattedMajor
      : `${formattedMajor}.${String(minor).padStart(2, '0')}`;
  const signed = neg ? `-${num}` : num;
  return currency ? `${currency} ${signed}` : signed;
}

export function formatMoneyExact(kobo: number, currency?: string): string {
  const neg = kobo < 0;
  const abs = Math.abs(Math.round(kobo));
  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  const num = `${major.toLocaleString('en-US')}.${String(minor).padStart(2, '0')}`;
  const signed = neg ? `-${num}` : num;
  return currency ? `${currency} ${signed}` : signed;
}

export function parseMoneyToKobo(input: string): number {
  const cleaned = input.replace(/,/g, '').trim();
  if (!cleaned) return 0;
  const val = Number(cleaned);
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 100);
}

export function koboToInput(kobo: number): string {
  if (!kobo) return '';
  const major = kobo / 100;
  return Number.isInteger(major) ? String(major) : major.toFixed(2);
}

export function computeTaxesClient(
  rules: TaxRule[],
  subtotalKobo: number,
  discountKobo = 0,
): { taxLines: TaxLine[]; taxTotal: number; total: number } {
  const taxable = Math.max(0, subtotalKobo - discountKobo);
  const taxLines: TaxLine[] = [];
  let exclusiveSum = 0;
  let inclusiveSum = 0;

  for (const r of rules) {
    if (!r.active || r.rate_bp <= 0) continue;
    let amt: number;
    if (r.inclusive) {
      const denom = 10000 + r.rate_bp;
      amt = Math.floor((taxable * r.rate_bp + Math.floor(denom / 2)) / denom);
      inclusiveSum += amt;
    } else {
      amt = Math.floor((taxable * r.rate_bp + 5000) / 10000);
      exclusiveSum += amt;
    }
    taxLines.push({
      name: r.name,
      rate_bp: r.rate_bp,
      inclusive: r.inclusive,
      amount: amt,
    });
  }

  return {
    taxLines,
    taxTotal: exclusiveSum + inclusiveSum,
    total: taxable + exclusiveSum,
  };
}
