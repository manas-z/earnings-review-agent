export function buildResearch(rows) {
  const lookup = key => rows.find(row => (row.key ?? row.label.toLowerCase().replace(/^total /,'').replaceAll(' ','-')) === key);
  const revenue = lookup('revenue') ?? rows.find(row => row.label === 'Total net sales');
  const operating = lookup('operating-income');
  const net = lookup('net-income');
  const margin = revenue?.current > 0 && operating ? operating.current / revenue.current * 100 : null;
  const priorMargin = revenue?.prior > 0 && operating?.prior != null ? operating.prior / revenue.prior * 100 : null;
  return {
    revenueGrowth: revenue?.prior > 0 ? (revenue.current / revenue.prior - 1) * 100 : null,
    margin, marginChange: margin !== null && priorMargin !== null ? margin - priorMargin : null,
    net, operating,
  };
}

export function financeMoney(value, scale = 1, digits) {
  if (!Number.isFinite(value)) return '—';
  return (value < 0 ? '−' : '') + '$' + (Math.abs(value) / scale).toLocaleString('en-US',
    digits == null ? {maximumFractionDigits:3} : {minimumFractionDigits:digits,maximumFractionDigits:digits}) +
    (scale === 1000 ? 'B' : 'M');
}
