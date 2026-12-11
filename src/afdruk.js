// Maakt de afdruk van de dagplanning als PDF (A4):
//   totaal       – overzicht van alle monteurs + picklijst (standaard)
//   overzicht    – alle monteurs compact onder elkaar (zoals het oude A4'tje)
//   per-monteur  – elke monteur een eigen pagina om mee te geven (met afvinkvakjes)
//   picklijst    – alle onderdelen van de dag per monteur, voor het magazijn
import PDFDocument from 'pdfkit';
import { dagplanning, picklijst } from './db.js';

export const INDELINGEN = {
  totaal: 'Totaaloverzicht + picklijst',
  overzicht: 'Alleen overzicht',
  'per-monteur': 'Per monteur een pagina',
  picklijst: 'Alleen picklijst magazijn',
};

const BLAUW = '#1f4e79';
const GRIJS = '#5f6b78';
const LICHT = '#e8f0f8';
const GEEL = '#fff4d6';
const M = 40; // marge in punten

const mooieDatum = (iso) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('nl-NL', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });

/** Maakt een PDF-buffer. `indelingen` is een lijst, bijv. ['per-monteur', 'picklijst']. */
export function maakPdf(datum, indelingen = ['totaal'], { monteurId = null } = {}) {
  const plan = dagplanning(datum);
  if (monteurId) plan.monteurs = plan.monteurs.filter((m) => m.id === Number(monteurId));
  const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `Dagplanning ${datum}` } });
  const delen = [];
  doc.on('data', (d) => delen.push(d));
  const klaar = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(delen))));

  const breedte = doc.page.width - 2 * M;
  let eerstePagina = true;
  const nieuwePagina = () => {
    if (!eerstePagina) doc.addPage();
    eerstePagina = false;
  };
  const ruimte = () => doc.page.height - M - 20 - doc.y; // 20pt voor de voettekst
  const zorgVoorRuimte = (h, kopOpnieuw) => {
    if (ruimte() < h) {
      doc.addPage();
      kopOpnieuw?.();
    }
  };

  const vakje = (x, y, maat = 10) => doc.save().lineWidth(1).strokeColor('#333').rect(x, y, maat, maat).stroke().restore();
  const vinkje = (x, y, maat = 10) =>
    doc.save().lineWidth(1.6).strokeColor('#2e7d32')
      .moveTo(x + 2, y + maat * 0.55).lineTo(x + maat * 0.42, y + maat - 2).lineTo(x + maat - 1, y + 1).stroke().restore();

  const paginaKop = (titel, sub) => {
    doc.font('Helvetica-Bold').fontSize(18).fillColor(BLAUW).text(titel, M, M, { width: breedte * 0.6 });
    doc.font('Helvetica').fontSize(11).fillColor(GRIJS)
      .text(mooieDatum(datum), M + breedte * 0.5, M + 4, { width: breedte * 0.5, align: 'right' });
    if (sub) doc.fontSize(9).text(sub, M + breedte * 0.5, M + 19, { width: breedte * 0.5, align: 'right' });
    const y = Math.max(doc.y, M + 26) + 4;
    doc.moveTo(M, y).lineTo(M + breedte, y).lineWidth(1.5).strokeColor(BLAUW).stroke();
    doc.x = M;
    doc.y = y + 10;
  };

  const mededelingBlok = () => {
    if (!plan.mededeling) return;
    doc.font('Helvetica').fontSize(10);
    const h = doc.heightOfString(plan.mededeling, { width: breedte - 20 }) + 22;
    doc.save().rect(M, doc.y, breedte, h).fill(GEEL).restore();
    doc.fillColor('#6b5300').font('Helvetica-Bold').fontSize(8).text('MEDEDELING', M + 10, doc.y + 6);
    doc.fillColor('#000').font('Helvetica').fontSize(10).text(plan.mededeling, M + 10, doc.y + 1, { width: breedte - 20 });
    doc.x = M;
    doc.y += 12;
  };

  const sectieKop = (tekst) => {
    zorgVoorRuimte(40);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(BLAUW).text(tekst, M, doc.y);
    doc.moveDown(0.3);
  };

  // ---------- Per monteur een pagina ----------
  const perMonteur = () => {
    const monteurs = plan.monteurs.filter((m) => m.klussen.length || m.afwezig);
    for (const m of monteurs) {
      nieuwePagina();
      const kop = () => paginaKop(`Dagplanning ${m.naam}`, m.afwezig ? `Afwezig: ${m.afwezig}` : `${m.klussen.length} klus(sen)`);
      kop();
      mededelingBlok();

      if (m.afwezig && !m.klussen.length) {
        doc.font('Helvetica-Bold').fontSize(14).fillColor('#000').text(`Afwezig: ${m.afwezig}`);
        continue;
      }

      const onderdelen = m.klussen.flatMap((k) => k.onderdelen.map((o) => ({ ...o, voor: k.klant || k.adres })));
      if (onderdelen.length) {
        sectieKop('Inladen');
        doc.font('Helvetica').fontSize(10).fillColor('#000');
        for (const o of onderdelen) {
          zorgVoorRuimte(16, kop);
          const y = doc.y;
          vakje(M, y);
          if (o.ingeladen) vinkje(M, y);
          doc.font('Helvetica-Bold').text(o.aantal ? `${o.aantal} ` : '', M + 18, y, { continued: true })
            .font('Helvetica').text(o.naam, { continued: !!o.voor })
            .fillColor(GRIJS).text(o.voor ? `   voor ${o.voor}` : '')
            .fillColor('#000');
          doc.y = Math.max(doc.y, y + 12) + 3;
        }
        doc.moveDown(0.6);
      }

      sectieKop('Klussen');
      m.klussen.forEach((k, i) => {
        const regels = [
          k.adres && `Adres: ${k.adres}`,
          [k.telefoon && `Tel: ${k.telefoon}`, k.werkbon && `Werkbon: ${k.werkbon}`].filter(Boolean).join('     '),
          k.omschrijving,
          k.onderdelen.length && `Onderdelen: ${k.onderdelen.map((o) => `${o.aantal} ${o.naam}`.trim()).join(', ')}`,
        ].filter(Boolean);
        doc.font('Helvetica').fontSize(10);
        const tekstH = regels.reduce((h, r) => h + doc.heightOfString(r, { width: breedte - 28 }) + 2, 0);
        const blokH = 18 + tekstH + 34; // kop + tekst + notitieregels
        zorgVoorRuimte(blokH, kop);

        const y0 = doc.y;
        doc.save().rect(M, y0, breedte, blokH - 6).fill(i % 2 ? '#ffffff' : '#f7f9fb').restore();
        vakje(M + 6, y0 + 6, 12);
        if (k.gedaan) vinkje(M + 6, y0 + 6, 12);
        doc.font('Helvetica-Bold').fontSize(11).fillColor(BLAUW)
          .text(k.tijd ? `${k.tijd}   ` : '', M + 26, y0 + 6, { continued: true })
          .fillColor('#000').text(k.klant || k.adres || 'Klus', { width: breedte - 30 });
        doc.font('Helvetica').fontSize(10).fillColor('#222');
        let y = y0 + 22;
        for (const r of regels) {
          doc.text(r, M + 26, y, { width: breedte - 28 });
          y = doc.y + 2;
        }
        // Lijntjes voor aantekeningen
        doc.fontSize(8).fillColor(GRIJS).text('Aantekening:', M + 26, y + 6);
        doc.moveTo(M + 85, y + 14).lineTo(M + breedte - 8, y + 14).lineWidth(0.5).strokeColor('#bbb').stroke();
        doc.moveTo(M + 26, y + 26).lineTo(M + breedte - 8, y + 26).stroke();
        doc.x = M;
        doc.y = y0 + blokH;
      });
    }
    if (!monteurs.length) {
      nieuwePagina();
      paginaKop('Dagplanning');
      doc.font('Helvetica').fontSize(12).fillColor('#000').text('Geen klussen gepland.');
    }
  };

  // ---------- Overzicht ----------
  const overzicht = () => {
    nieuwePagina();
    const kop = () => paginaKop('Planning monteurs');
    kop();
    mededelingBlok();
    for (const m of plan.monteurs) {
      zorgVoorRuimte(40, kop);
      const y = doc.y;
      doc.save().rect(M, y, breedte, 18).fill(LICHT).restore();
      doc.font('Helvetica-Bold').fontSize(11).fillColor(BLAUW).text(m.naam, M + 6, y + 4, { continued: !!m.afwezig })
        .fillColor('#c62828').text(m.afwezig ? `   Afwezig: ${m.afwezig}` : '');
      doc.y = y + 22;
      if (!m.klussen.length) {
        doc.font('Helvetica-Oblique').fontSize(9).fillColor(GRIJS).text(m.afwezig ? '' : 'Geen klussen', M + 6);
        doc.moveDown(0.5);
        continue;
      }
      for (const k of m.klussen) {
        const details = [
          k.adres, k.telefoon && `tel ${k.telefoon}`, k.werkbon && `wb ${k.werkbon}`, k.omschrijving,
        ].filter(Boolean).join('  ·  ');
        const onderdelen = k.onderdelen.map((o) => `${o.aantal} ${o.naam}`.trim()).join(', ');
        doc.font('Helvetica').fontSize(9);
        const h = doc.heightOfString(details || ' ', { width: breedte - 70 }) +
          (onderdelen ? doc.heightOfString(onderdelen, { width: breedte - 70 }) : 0) + 16;
        zorgVoorRuimte(h, kop);
        const yk = doc.y;
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(BLAUW).text(k.tijd || '', M + 6, yk, { width: 50 });
        doc.fillColor('#000').text(k.klant || k.adres || 'Klus', M + 60, yk, { width: breedte - 70 });
        doc.font('Helvetica').fontSize(9).fillColor('#333');
        if (details && k.klant) doc.text(details, M + 60, doc.y, { width: breedte - 70 });
        else if (details) doc.text(details.replace(`${k.adres}  ·  `, ''), M + 60, doc.y, { width: breedte - 70 });
        if (onderdelen) doc.fillColor(GRIJS).text(`Mee: ${onderdelen}`, M + 60, doc.y, { width: breedte - 70 });
        doc.y += 5;
      }
      doc.moveDown(0.4);
    }
  };

  // ---------- Picklijst ----------
  const pick = () => {
    nieuwePagina();
    const kop = () => paginaKop('Picklijst magazijn');
    kop();
    const lijst = picklijst(plan);
    if (!lijst.length) {
      doc.font('Helvetica').fontSize(12).fillColor('#000').text('Geen onderdelen voor deze dag.');
      return;
    }
    for (const m of lijst) {
      zorgVoorRuimte(50, kop);
      const y = doc.y;
      doc.save().rect(M, y, breedte, 18).fill(LICHT).restore();
      doc.font('Helvetica-Bold').fontSize(11).fillColor(BLAUW).text(m.naam, M + 6, y + 4);
      doc.y = y + 24;
      for (const r of m.regels) {
        zorgVoorRuimte(16, kop);
        const yr = doc.y;
        vakje(M + 6, yr);
        if (r.ingeladen) vinkje(M + 6, yr);
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#000').text(r.aantal || '', M + 24, yr, { width: 50 });
        doc.font('Helvetica').text(r.naam, M + 78, yr, { width: breedte * 0.5 });
        const yEind = doc.y;
        doc.fillColor(GRIJS).fontSize(9).text(r.klant || '', M + 82 + breedte * 0.5, yr + 1, { width: breedte * 0.5 - 90 });
        doc.y = Math.max(yEind, doc.y, yr + 12) + 4;
      }
      doc.moveDown(0.6);
    }
  };

  const bouwers = { totaal: () => { overzicht(); pick(); }, 'per-monteur': perMonteur, overzicht, picklijst: pick };
  for (const i of indelingen) bouwers[i]?.();
  if (eerstePagina) overzicht();

  // Voettekst op elke pagina
  const gemaakt = new Date().toLocaleString('nl-NL', { timeZone: process.env.TIJDZONE || 'Europe/Amsterdam', dateStyle: 'short', timeStyle: 'short' });
  const bereik = doc.bufferedPageRange();
  for (let i = 0; i < bereik.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - M + 8;
    doc.page.margins.bottom = 0; // voorkomt automatische nieuwe pagina bij tekst in de marge
    doc.font('Helvetica').fontSize(7.5).fillColor('#999')
      .text(`Afgedrukt ${gemaakt}`, M, y, { width: breedte / 2, lineBreak: false })
      .text(`Pagina ${i + 1} van ${bereik.count}`, M + breedte / 2, y, { width: breedte / 2, align: 'right', lineBreak: false });
  }
  doc.end();
  return klaar;
}
