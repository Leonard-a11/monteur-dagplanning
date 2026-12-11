import webpush from 'web-push';
import { db, instelling, dagplanning } from './db.js';

export const TIJDZONE = process.env.TIJDZONE || 'Europe/Amsterdam';

const vapid = JSON.parse(instelling('vapid', () => JSON.stringify(webpush.generateVAPIDKeys())));
webpush.setVapidDetails(
  process.env.VAPID_CONTACT || 'mailto:planning@example.com',
  vapid.publicKey,
  vapid.privateKey
);
export const vapidPublicKey = vapid.publicKey;

/** Datum (YYYY-MM-DD) in de ingestelde tijdzone. */
export function vandaag(offsetDagen = 0) {
  const d = new Date(Date.now() + offsetDagen * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIJDZONE }).format(d);
}

async function stuurNaarMonteur(monteurId, payload) {
  const abos = db.prepare('SELECT * FROM push_abonnementen WHERE monteur_id = ?').all(monteurId);
  let verstuurd = 0;
  for (const a of abos) {
    try {
      await webpush.sendNotification(
        { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
        JSON.stringify(payload),
        { TTL: 6 * 3600, urgency: 'high' }
      );
      verstuurd++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        // Abonnement bestaat niet meer (app verwijderd / meldingen uitgezet).
        db.prepare('DELETE FROM push_abonnementen WHERE id = ?').run(a.id);
      } else {
        console.error(`Push naar monteur ${monteurId} mislukt:`, err.statusCode || '', err.body || err.message);
      }
    }
  }
  return verstuurd;
}

/**
 * Stuur iedere monteur (of één monteur) een melding met de planning van `datum`.
 * Monteurs zonder klussen op die dag krijgen niets, tenzij er een algemene mededeling is.
 */
export async function verstuurDagmeldingen(datum = vandaag(), { monteurId = null, gewijzigd = false } = {}) {
  const plan = dagplanning(datum, monteurId);
  const resultaat = [];
  for (const m of plan.monteurs) {
    if (m.afwezig) continue; // vrij/ziek: geen melding
    if (!m.klussen.length && !plan.mededeling) continue;
    const onderdelen = m.klussen.reduce((n, k) => n + k.onderdelen.length, 0);
    const delen = [];
    if (m.klussen.length) delen.push(`${m.klussen.length} ${m.klussen.length === 1 ? 'klus' : 'klussen'}`);
    if (onderdelen) delen.push(`${onderdelen} ${onderdelen === 1 ? 'onderdeel' : 'onderdelen'} meenemen`);
    const eerste = m.klussen[0];
    const body = [
      delen.join(', ') || 'Geen klussen gepland',
      eerste ? `Eerste: ${[eerste.tijd, eerste.klant || eerste.adres].filter(Boolean).join(' – ')}` : '',
      plan.mededeling ? `📢 ${plan.mededeling}` : '',
    ].filter(Boolean).join('\n');

    const token = db.prepare('SELECT token FROM monteurs WHERE id = ?').get(m.id).token;
    const verstuurd = await stuurNaarMonteur(m.id, {
      url: `/m/${token}`,
      title: gewijzigd ? `Planning gewijzigd, ${m.naam}` : `Goedemorgen ${m.naam}`,
      body,
      tag: `planning-${datum}`,
      datum,
    });
    resultaat.push({ monteur: m.naam, verstuurd });
  }
  return resultaat;
}

/** Zorgt dat een dagelijkse taak hooguit één keer per dag draait (ook als zowel de
 *  interne planner als een externe cron-aanroep afgaat). Geeft false als al gedaan. */
export function claimVandaag(soort, datum = vandaag()) {
  return db.prepare(`
    INSERT INTO instellingen (sleutel, waarde) VALUES (?, ?)
    ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde WHERE waarde <> excluded.waarde
  `).run(`laatste_${soort}`, datum).changes > 0;
}

/** De dagelijkse ochtendmelding (hooguit één keer per dag). */
export async function verstuurOchtendmelding() {
  const datum = vandaag();
  if (!claimVandaag('ochtendmelding', datum)) return { datum, overgeslagen: 'vandaag al verstuurd' };
  return { datum, resultaat: await verstuurDagmeldingen(datum) };
}
