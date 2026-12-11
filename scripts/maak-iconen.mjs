// Genereert de app-iconen (PNG) in Hevotec-stijl: gele achtergrond met de zwarte H uit het logo.
// Zonder extra pakketten: tekent rechthoeken en schrijft zelf een PNG met zlib.
// Gebruik: node scripts/maak-iconen.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';

const GEEL = [0xfd, 0xc6, 0x00, 255];
const ZWART = [0x17, 0x19, 0x1c, 255];
const WIT = [255, 255, 255, 255];
const LEEG = [0, 0, 0, 0];

// Vormen in een vlak van 100×100 (de H uit het logo, geschaald met 1,6 en gecentreerd).
const H = [
  [32.5, 28.5, 44.2, 72],   // linkerpoot
  [55.9, 28.5, 67.6, 72],   // rechterpoot
  [44.2, 42.2, 55.9, 52.2], // dwarsbalk
];
const ONDERSTREEP = [[30, 78, 70, 83]];

function teken(maat, achtergrond, vormen, kleur) {
  const px = Buffer.alloc(maat * maat * 4);
  const ss = 4; // supersampling voor zachte randen
  for (let y = 0; y < maat; y++) {
    for (let x = 0; x < maat; x++) {
      let raak = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = ((x + (sx + .5) / ss) / maat) * 100;
          const v = ((y + (sy + .5) / ss) / maat) * 100;
          if (vormen.some(([x1, y1, x2, y2]) => u >= x1 && u < x2 && v >= y1 && v < y2)) raak++;
        }
      }
      const a = raak / (ss * ss);
      const i = (y * maat + x) * 4;
      for (let c = 0; c < 4; c++) px[i + c] = Math.round(achtergrond[c] * (1 - a) + kleur[c] * a);
    }
  }
  return png(maat, px);
}

function png(maat, px) {
  const crcTabel = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTabel[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const blok = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(maat, 0); ihdr.writeUInt32BE(maat, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bit, RGBA
  const rauw = Buffer.alloc(maat * (maat * 4 + 1));
  for (let y = 0; y < maat; y++) px.copy(rauw, y * (maat * 4 + 1) + 1, y * maat * 4, (y + 1) * maat * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    blok('IHDR', ihdr), blok('IDAT', zlib.deflateSync(rauw, { level: 9 })), blok('IEND', Buffer.alloc(0)),
  ]);
}

const map = new URL('../public/icons/', import.meta.url);
fs.writeFileSync(new URL('hevotec-192.png', map), teken(192, GEEL, [...H, ...ONDERSTREEP], ZWART));
fs.writeFileSync(new URL('hevotec-512.png', map), teken(512, GEEL, [...H, ...ONDERSTREEP], ZWART));
// Meldingsbadge (Android): wit op transparant
fs.writeFileSync(new URL('hevotec-badge-96.png', map), teken(96, LEEG, [[22, 18, 40, 82], [60, 18, 78, 82], [40, 42, 60, 58]], WIT));
console.log('Iconen gemaakt in public/icons/');
