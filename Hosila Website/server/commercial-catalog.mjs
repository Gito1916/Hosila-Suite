export const HOLIDAY_PROMO = {
  active: true,
  badge: 'Hosila Holiday Discount',
  title: 'Holiday Lifetime Offer — Any Hosila Product for ₦250,000',
  subtitle:
    'Lock in permanent Lifetime access to Hosila PMS, Hosila IMS, or Hosila POS for ₦250,000 one-time during our Holiday Promo. Full access, zero monthly renewals.',
  ngn: 250000,
  usd: 199,
  note: 'Holiday Promo · One-time Lifetime license',
  code: 'HOLIDAY-250K',
};

export const COMMERCIAL_CATALOG = {
  'hosila-pms': {
    product: 'hosila-pms',
    name: 'Hosila PMS',
    tagline: 'Front desk, room reservations, guest billing, hotel dining, and daily accounting in one calm system.',
    architectureNote: 'One license per property · Connect front desk, restaurant & back-office computers over hotel Wi-Fi · Full access included',
    terms: {
      monthly: { label: 'Monthly', days: 30, ngn: 35000, usd: 29, note: '30-day full-access license' },
      yearly: { label: 'Annual', days: 365, ngn: 350000, usd: 290, note: '1-year full-access license (save 2 months)' },
      lifetime: {
        label: 'Lifetime',
        days: null,
        ngn: 250000,
        usd: 199,
        regularNgn: 950000,
        regularUsd: 790,
        note: 'Holiday Promo · One-time Lifetime license',
      },
    },
  },
  'hosila-ims': {
    product: 'hosila-ims',
    name: 'Hosila IMS',
    tagline: 'Kitchen, bar, and central store inventory—buy in crates or bags, issue in single units, and track exact stock value.',
    architectureNote: 'One license per store computer · Works completely offline · Full access included',
    terms: {
      monthly: { label: 'Monthly', days: 30, ngn: 20000, usd: 19, note: '30-day full-access license' },
      yearly: { label: 'Annual', days: 365, ngn: 200000, usd: 190, note: '1-year full-access license (save 2 months)' },
      lifetime: {
        label: 'Lifetime',
        days: null,
        ngn: 250000,
        usd: 199,
        regularNgn: 550000,
        regularUsd: 490,
        note: 'Holiday Promo · One-time Lifetime license',
      },
    },
  },
  'hosila-pos': {
    product: 'hosila-pos',
    name: 'Hosila POS',
    tagline: 'Fast offline point-of-sale for restaurants, bars, lounges, and supermarkets—touch tabs, barcode checkout, and multi-lane tills.',
    architectureNote: 'One license per Host PC · Connect extra checkout lanes over store Wi-Fi/LAN · Full access included',
    terms: {
      monthly: { label: 'Monthly', days: 30, ngn: 20000, usd: 19, note: '30-day full-access license' },
      yearly: { label: 'Annual', days: 365, ngn: 200000, usd: 190, note: '1-year full-access license (save 2 months)' },
      lifetime: {
        label: 'Lifetime',
        days: null,
        ngn: 250000,
        usd: 199,
        regularNgn: 550000,
        regularUsd: 490,
        note: 'Holiday Promo · One-time Lifetime license',
      },
    },
  },
};

export function formatMoneyAmount(amount, currency) {
  return currency === 'NGN'
    ? `\u20A6${Number(amount).toLocaleString('en-NG')}`
    : `$${Number(amount).toLocaleString('en-US')}`;
}
