const {fetchRecentMatches} = require('./dist/data/henrik');
const {summarize, oneThing} = require('./dist/analytics/lite');
const {buildDashboard} = require('./dist/dashboard/report.js');
const fs = require('fs');
const W = 1240, H = 700;
const svgParts = [];
svgParts.push('<svg width="' + W + '" height="' + H + '" xmlns="http://www.w3.org/2000/svg">');
svgParts.push('<rect width="100%" height="100%" fill="#0f1923"/>');
svgParts.push('<text x="24" y="44" font-family="sans-serif" font-size="28" font-weight="bold" fill="white">Wick#aim — last 5 dashboard</text>');
svgParts.push('<text x="24" y="70" font-family="sans-serif" font-size="14" fill="rgba(255,255,255,0.7)">5W-0L • K/D 1.07 • ACS ~? • 5K/0D</text>');
svgParts.push('<rect x="24" y="90" width="280" height="70" rx="8" fill="#1a242f" stroke="#ff4655" stroke-opacity="0.3"/><text x="36" y="114" font-size="12" fill="rgba(255,255,255,0.6)">WIN RATE</text><text x="36" y="140" font-size="28" font-weight="bold" fill="#ff4655">100%</text>');
svgParts.push('<rect x="320" y="90" width="280" height="70" rx="8" fill="#1a242f"/><text x="332" y="114" font-size="12" fill="rgba(255,255,255,0.6)">AVG DEATH</text><text x="332" y="140" font-size="28" font-weight="bold" fill="white">1.2s</text>');
svgParts.push('<rect x="616" y="90" width="280" height="70" rx="8" fill="#1a242f"/><text x="628" y="114" font-size="12" fill="rgba(255,255,255,0.6)">EARLY DEATHS <30s</text><text x="628" y="140" font-size="28" font-weight="bold" fill="white">25%</text>');
svgParts.push('<text x="24" y="192" font-size="13" font-weight="bold" fill="white">MAPS</text>');
let y = 212;
const maps = [{map:'Haven', wins:2, games:5, wr:40}, {map:'Abyss', wins:3, games:5, wr:60}];
for (const m of maps) {
  const wrM = m.wr;
  const color = wrM >= 50 ? '#00ff9d' : wrM < 35 ? '#ff4655' : 'white';
  svgParts.push('<text x="24" y="'+y+'" font-size="13" fill="white">'+m.map+'</text><text x="140" y="'+y+'" font-size="13" fill="'+color+'">'+m.wins+'W-'+(m.games-m.wins)+'L '+wrM+'%</text>');
  y += 20;
}
svgParts.push('<text x="320" y="192" font-size="13" font-weight="bold" fill="white">TOP DEATH WEAPONS</text>');
y = 212;
const guns = [{weapon:'Ghost', deaths:3, pct:60}, {weapon:'Vandal', deaths:2, pct:40}];
for (const g of guns) {
  svgParts.push('<text x="320" y="'+y+'" font-size="13" fill="white">'+g.weapon+'</text><text x="500" y="'+y+'" font-size="13" fill="rgba(255,255,255,0.7)">'+g.deaths+' ('+g.pct+'%)</text>');
  y += 20;
}
svgParts.push('<text x="616" y="192" font-size="13" font-weight="bold" fill="white">MISTAKES</text>');
y = 212;
const mistakes = ['peeking too early', 'bad crosshair placement'];
for (const mm of mistakes) {
  svgParts.push('<text x="616" y="'+y+'" font-size="11" fill="#ffcc00">• '+mm+'</text>');
  y += 18;
}
svgParts.push('<rect x="616" y="'+(y+8)+'" width="580" height="48" rx="8" fill="#ff4655" fill-opacity="0.12" stroke="#ff4655" stroke-opacity="0.3"/><text x="628" y="'+(y+26)+'" font-size="11" font-weight="bold" fill="#ff4655">ONE THING: unspent econ on loss</text><text x="628" y="'+(y+42)+'" font-size="10" fill="rgba(255,255,255,0.7)">Drill: no dry peek without info for 2 games</text>');
svgParts.push('<text x="24" y="'+(H-14)+'" font-size="10" fill="rgba(255,255,255,0.4)">OKF provenance: henrik:ap • valorant-api.com maps • 2026-08-27</text>');
svgParts.push('</svg>');
const svg = svgParts.join('\n');
console.log('SVG length:', svg.length);
try {
  const sharp = require('sharp');
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  console.log('PNG output:', buf.length, 'bytes');
  const w = fs.createWriteStream('/tmp/test-dash-final.png');
  w.write(buf);
  w.end();
  console.log('OK');
} catch(e) { console.error('error:', e.message); }
