// Genereert de app-iconen (PNG) uit een SVG met de voorgeïnstalleerde Playwright/Chromium.
// Gebruik: NODE_PATH=$(npm root -g) node scripts/maak-iconen.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // werkt ook met NODE_PATH=$(npm root -g)
import fs from 'node:fs';

const icoon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="#1f4e79"/>
  <rect x="26" y="20" width="48" height="62" rx="5" fill="#fff"/>
  <rect x="38" y="15" width="24" height="10" rx="3" fill="#f2b632"/>
  <g stroke="#1f4e79" stroke-width="4" stroke-linecap="round" fill="none">
    <path d="M33 38l4 4 7-8"/><path d="M50 39h17"/>
    <path d="M33 55l4 4 7-8"/><path d="M50 56h17"/>
    <path d="M50 72h17"/>
  </g>
</svg>`;
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <g stroke="#fff" stroke-width="10" stroke-linecap="round" fill="none">
    <path d="M20 30l8 8 14-16"/><path d="M55 30h30"/><path d="M20 70l8 8 14-16"/><path d="M55 70h30"/>
  </g>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [naam, svg, maat, transparant] of [
  ['icon-192', icoon, 192, false], ['icon-512', icoon, 512, false], ['badge-96', badge, 96, true],
]) {
  await page.setViewportSize({ width: maat, height: maat });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${maat}px;height:${maat}px}</style>${svg}`);
  fs.writeFileSync(`public/icons/${naam}.png`, await page.screenshot({ omitBackground: transparant }));
}
await browser.close();
console.log('Iconen gemaakt in public/icons/');
