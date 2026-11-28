// QR codes as crisp SVG (uses the vendored, integrity-checked qrcode-generator, MIT).
import qrcode from '../../vendor/qrcode.js';

export function qrSvg(text, { ecc = 'L', color = '#0a1730' } = {}) {
  const qr = qrcode(0, ecc);
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const m = 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
  }
  return `<svg viewBox="0 0 ${n + 2 * m} ${n + 2 * m}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path fill="${color}" d="${d}"/></svg>`;
}
