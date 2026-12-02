/** API money values are decimal taka strings backed by integer paisa. */
export function formatMoney(value: string | undefined): string {
  const raw = value ?? '0';
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return '—';
  const [, sign, whole, fraction = ''] = match;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}৳${grouped}.${fraction.padEnd(2, '0')}`;
}
