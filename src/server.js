import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import cron from 'node-cron';
import { db, appMap, instelling, nieuwToken, dagplanning, slaKlusOp, kopieerDag, klanten, sorteerOpTijd } from './db.js';
import { vapidPublicKey, verstuurDagmeldingen, verstuurOchtendmelding, claimVandaag, vandaag, TIJDZONE } from './push.js';
import { maakPdf, INDELINGEN } from './afdruk.js';
import { stuurMail, mailIngesteld } from './mail.js';

const PORT = Number(process.env.PORT) || 3000;
const MELDING_TIJD = process.env.MELDING_TIJD || '08:00';
const MELDING_DAGEN = process.env.MELDING_DAGEN || '1-5'; // cron-notatie: ma t/m vr
const publicDir = path.join(appMap, 'public');
// Dagelijkse afdruk per e-mail (bijv. naar de planner of het e-mailadres van de printer)
const AFDRUK_TIJD = process.env.AFDRUK_TIJD || '07:00';
const AFDRUK_VOOR = process.env.AFDRUK_VOOR === 'morgen' ? 'morgen' : 'vandaag';
const AFDRUK_INDELING = (process.env.AFDRUK_INDELING || 'per-monteur,picklijst').split(',').map((s) => s.trim()).filter((s) => INDELINGEN[s]);

// ---------- Planner-wachtwoord en sessies ----------
let wachtwoord = process.env.PLANNER_WACHTWOORD;
if (!wachtwoord) {
  wachtwoord = instelling('planner_wachtwoord', () => crypto.randomBytes(6).toString('base64url'));
  console.log(`\n⚠️  Geen PLANNER_WACHTWOORD ingesteld. Tijdelijk wachtwoord voor de planner: ${wachtwoord}\n`);
}
const sessieGeheim = process.env.SESSIE_GEHEIM || instelling('sessie_geheim', () => crypto.randomBytes(32).toString('hex'));
const SESSIE_DUUR = 30 * 24 * 3600 * 1000;

const onderteken = (s) => crypto.createHmac('sha256', sessieGeheim).update(s).digest('base64url');
const gelijk = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function leesCookie(req, naam) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${naam}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

function isIngelogd(req) {
  const c = leesCookie(req, 'sessie');
  if (!c) return false;
  const [verloopt, handtekening] = c.split('.');
  return gelijk(handtekening, onderteken(verloopt)) && Number(verloopt) > Date.now();
}

const alleenPlanner = (req, res, next) =>
  isIngelogd(req) ? next() : res.status(401).json({ fout: 'Niet ingelogd' });

const isDatum = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);

// ---------- App ----------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '200kb' }));

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer'); // monteur-links bevatten een token
  next();
});

// Inloggen (met simpele vertraging tegen raden)
let laatsteFout = 0;
app.post('/api/login', async (req, res) => {
  const wacht = Math.max(0, laatsteFout + 1000 - Date.now());
  if (wacht) await new Promise((r) => setTimeout(r, wacht));
  if (!gelijk(req.body?.wachtwoord || '', wachtwoord)) {
    laatsteFout = Date.now();
    return res.status(401).json({ fout: 'Onjuist wachtwoord' });
  }
  const verloopt = String(Date.now() + SESSIE_DUUR);
  res.cookie('sessie', `${verloopt}.${onderteken(verloopt)}`, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSIE_DUUR,
  });
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('sessie');
  res.json({ ok: true });
});

app.get('/api/sessie', (req, res) =>
  res.json({
    ingelogd: isIngelogd(req), vandaag: vandaag(), meldingTijd: MELDING_TIJD, tijdzone: TIJDZONE,
    indelingen: INDELINGEN,
    afdruk: { aan: mailIngesteld(), tijd: AFDRUK_TIJD, voor: AFDRUK_VOOR, aan_adres: mailIngesteld() ? process.env.AFDRUK_EMAIL : null },
  })
);

// ---------- Planner: monteurs ----------
app.get('/api/monteurs', alleenPlanner, (req, res) => {
  res.json(db.prepare(`
    SELECT m.*, (SELECT COUNT(*) FROM push_abonnementen p WHERE p.monteur_id = m.id) AS apparaten
    FROM monteurs m ORDER BY m.actief DESC, m.volgorde, m.naam
  `).all().map((m) => ({ ...m, actief: !!m.actief })));
});

app.post('/api/monteurs', alleenPlanner, (req, res) => {
  const naam = (req.body?.naam || '').trim();
  if (!naam) return res.status(400).json({ fout: 'Naam is verplicht' });
  const volgorde = db.prepare('SELECT COALESCE(MAX(volgorde), 0) + 1 AS v FROM monteurs').get().v;
  const id = db.prepare('INSERT INTO monteurs (naam, token, volgorde) VALUES (?, ?, ?)')
    .run(naam, nieuwToken(), volgorde).lastInsertRowid;
  res.json({ id });
});

app.patch('/api/monteurs/:id', alleenPlanner, (req, res) => {
  const m = db.prepare('SELECT * FROM monteurs WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ fout: 'Onbekende monteur' });
  const { naam = m.naam, actief = !!m.actief, volgorde = m.volgorde } = req.body || {};
  db.prepare('UPDATE monteurs SET naam = ?, actief = ?, volgorde = ? WHERE id = ?')
    .run(String(naam).trim() || m.naam, actief ? 1 : 0, Number(volgorde) || 0, m.id);
  res.json({ ok: true });
});

app.post('/api/monteurs/:id/nieuwe-link', alleenPlanner, (req, res) => {
  // Oude link werkt daarna niet meer; meldingen op oude apparaten stoppen ook.
  db.prepare('UPDATE monteurs SET token = ? WHERE id = ?').run(nieuwToken(), req.params.id);
  db.prepare('DELETE FROM push_abonnementen WHERE monteur_id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.delete('/api/monteurs/:id', alleenPlanner, (req, res) => {
  db.prepare('DELETE FROM monteurs WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Planner: planning ----------
app.get('/api/planning/:datum', alleenPlanner, (req, res) => {
  if (!isDatum(req.params.datum)) return res.status(400).json({ fout: 'Ongeldige datum' });
  res.json(dagplanning(req.params.datum));
});

app.put('/api/mededeling/:datum', alleenPlanner, (req, res) => {
  if (!isDatum(req.params.datum)) return res.status(400).json({ fout: 'Ongeldige datum' });
  const tekst = (req.body?.tekst || '').trim();
  if (tekst) {
    db.prepare('INSERT INTO mededelingen (datum, tekst) VALUES (?, ?) ON CONFLICT(datum) DO UPDATE SET tekst = excluded.tekst')
      .run(req.params.datum, tekst);
  } else {
    db.prepare('DELETE FROM mededelingen WHERE datum = ?').run(req.params.datum);
  }
  res.json({ ok: true });
});

app.post('/api/klussen', alleenPlanner, (req, res) => {
  const k = req.body || {};
  if (!isDatum(k.datum) || !k.monteur_id) return res.status(400).json({ fout: 'Datum en monteur zijn verplicht' });
  if (!db.prepare('SELECT 1 FROM monteurs WHERE id = ?').get(k.monteur_id)) {
    return res.status(400).json({ fout: 'Onbekende monteur' });
  }
  res.json({ id: Number(slaKlusOp(k)) });
});

app.delete('/api/klussen/:id', alleenPlanner, (req, res) => {
  db.prepare('DELETE FROM klussen WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/klussen/:id/verplaats', alleenPlanner, (req, res) => {
  const k = db.prepare('SELECT * FROM klussen WHERE id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ fout: 'Onbekende klus' });
  const lijst = db.prepare('SELECT id FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id')
    .all(k.datum, k.monteur_id).map((r) => r.id);
  const i = lijst.indexOf(k.id);
  const j = i + (req.body?.richting === 'omhoog' ? -1 : 1);
  if (j >= 0 && j < lijst.length) {
    [lijst[i], lijst[j]] = [lijst[j], lijst[i]];
    const upd = db.prepare('UPDATE klussen SET volgorde = ? WHERE id = ?');
    db.transaction(() => lijst.forEach((id, n) => upd.run(n + 1, id)))();
  }
  res.json({ ok: true });
});

app.post('/api/kopieer', alleenPlanner, (req, res) => {
  const { van, naar, monteur_id = null } = req.body || {};
  if (!isDatum(van) || !isDatum(naar)) return res.status(400).json({ fout: 'Ongeldige datum' });
  res.json({ gekopieerd: kopieerDag(van, naar, monteur_id) });
});

app.post('/api/sorteer', alleenPlanner, (req, res) => {
  const { datum, monteur_id } = req.body || {};
  if (!isDatum(datum) || !monteur_id) return res.status(400).json({ fout: 'Datum en monteur zijn verplicht' });
  sorteerOpTijd(datum, monteur_id);
  res.json({ ok: true });
});

app.get('/api/klanten', alleenPlanner, (req, res) => res.json(klanten()));

app.put('/api/afwezig/:datum/:monteurId', alleenPlanner, (req, res) => {
  if (!isDatum(req.params.datum)) return res.status(400).json({ fout: 'Ongeldige datum' });
  const reden = String(req.body?.reden || '').trim().slice(0, 60);
  if (reden) {
    db.prepare('INSERT INTO afwezig (monteur_id, datum, reden) VALUES (?, ?, ?) ON CONFLICT(monteur_id, datum) DO UPDATE SET reden = excluded.reden')
      .run(req.params.monteurId, req.params.datum, reden);
  } else {
    db.prepare('DELETE FROM afwezig WHERE monteur_id = ? AND datum = ?').run(req.params.monteurId, req.params.datum);
  }
  res.json({ ok: true });
});

// ---------- Afdrukken ----------
const indelingUit = (q) => String(q || '').split(',').filter((s) => INDELINGEN[s]);

app.get('/api/afdruk/:datum', alleenPlanner, async (req, res) => {
  if (!isDatum(req.params.datum)) return res.status(400).json({ fout: 'Ongeldige datum' });
  const indeling = indelingUit(req.query.indeling);
  const pdf = await maakPdf(req.params.datum, indeling.length ? indeling : AFDRUK_INDELING, { monteurId: req.query.monteur });
  res.type('application/pdf')
    .set('Content-Disposition', `inline; filename="planning-${req.params.datum}.pdf"`)
    .set('Cache-Control', 'no-store')
    .send(pdf);
});

async function mailAfdruk(datum) {
  const pdf = await maakPdf(datum, AFDRUK_INDELING);
  const mooi = new Date(datum + 'T12:00:00Z').toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  await stuurMail({
    aan: process.env.AFDRUK_EMAIL,
    onderwerp: `Dagplanning ${mooi}`,
    tekst: `In de bijlage staat de dagplanning van ${mooi}.`,
    bijlagen: [{ filename: `planning-${datum}.pdf`, content: pdf, contentType: 'application/pdf' }],
  });
  return { datum, verstuurdNaar: process.env.AFDRUK_EMAIL };
}
const afdrukDatum = () => vandaag(AFDRUK_VOOR === 'morgen' ? 1 : 0);

async function dagelijkseAfdruk() {
  if (!mailIngesteld()) return { overgeslagen: 'AFDRUK_EMAIL / e-mail niet ingesteld' };
  if (!claimVandaag('afdruk')) return { overgeslagen: 'vandaag al verstuurd' };
  try {
    return await mailAfdruk(afdrukDatum());
  } catch (err) {
    db.prepare("DELETE FROM instellingen WHERE sleutel = 'laatste_afdruk'").run(); // later opnieuw proberen
    throw err;
  }
}

app.post('/api/afdruk/mail', alleenPlanner, async (req, res) => {
  if (!mailIngesteld()) return res.status(400).json({ fout: 'E-mail is niet ingesteld (AFDRUK_EMAIL). Zie de README.' });
  const datum = req.body?.datum || vandaag();
  if (!isDatum(datum)) return res.status(400).json({ fout: 'Ongeldige datum' });
  try {
    res.json(await mailAfdruk(datum));
  } catch (err) {
    console.error('Afdruk mailen mislukt:', err);
    res.status(500).json({ fout: `Mailen mislukt: ${err.message}` });
  }
});

app.post('/api/melding', alleenPlanner, async (req, res) => {
  const { datum = vandaag(), monteur_id = null } = req.body || {};
  if (!isDatum(datum)) return res.status(400).json({ fout: 'Ongeldige datum' });
  res.json({ resultaat: await verstuurDagmeldingen(datum, { monteurId: monteur_id, gewijzigd: true }) });
});

// ---------- Ochtendmelding via externe planner (bv. Plesk "Geplande taak") ----------
// Aanroepen met https://<domein>/api/cron/ochtendmelding?sleutel=<CRON_SLEUTEL>
// Verstuurt hooguit één keer per dag, dus veilig naast de interne planner.
const cronSleutel = process.env.CRON_SLEUTEL || instelling('cron_sleutel', () => crypto.randomBytes(18).toString('base64url'));
app.get('/api/cron/ochtendmelding', async (req, res) => {
  if (!gelijk(req.query.sleutel || '', cronSleutel)) return res.status(403).json({ fout: 'Onjuiste sleutel' });
  res.json(await verstuurOchtendmelding());
});

app.get('/api/cron/afdruk', async (req, res) => {
  if (!gelijk(req.query.sleutel || '', cronSleutel)) return res.status(403).json({ fout: 'Onjuiste sleutel' });
  try {
    res.json(await dagelijkseAfdruk());
  } catch (err) {
    console.error('Dagelijkse afdruk mislukt:', err);
    res.status(500).json({ fout: err.message });
  }
});

app.get('/api/cron-url', alleenPlanner, (req, res) => {
  const basis = `${req.protocol}://${req.get('host')}/api/cron`;
  res.json({ url: `${basis}/ochtendmelding?sleutel=${cronSleutel}`, afdruk: `${basis}/afdruk?sleutel=${cronSleutel}` });
});

// ---------- Monteur (via persoonlijke link) ----------
const monteurRouter = express.Router({ mergeParams: true });
monteurRouter.use((req, res, next) => {
  req.monteur = db.prepare('SELECT * FROM monteurs WHERE token = ? AND actief = 1').get(req.params.token);
  if (!req.monteur) return res.status(404).json({ fout: 'Deze link is niet (meer) geldig. Vraag de planning om een nieuwe.' });
  next();
});

monteurRouter.get('/planning', (req, res) => {
  const datum = isDatum(req.query.datum) ? req.query.datum : vandaag();
  const plan = dagplanning(datum, req.monteur.id);
  res.json({
    datum,
    vandaag: vandaag(),
    naam: req.monteur.naam,
    mededeling: plan.mededeling,
    klussen: plan.monteurs[0]?.klussen || [],
    afwezig: plan.monteurs[0]?.afwezig || null,
    meldingTijd: MELDING_TIJD,
  });
});

monteurRouter.post('/klus/:id', (req, res) => {
  const r = db.prepare('UPDATE klussen SET gedaan = ? WHERE id = ? AND monteur_id = ?')
    .run(req.body?.gedaan ? 1 : 0, req.params.id, req.monteur.id);
  res.status(r.changes ? 200 : 404).json({ ok: !!r.changes });
});

monteurRouter.post('/klus/:id/opmerking', (req, res) => {
  const r = db.prepare('UPDATE klussen SET opmerking_monteur = ? WHERE id = ? AND monteur_id = ?')
    .run(String(req.body?.tekst || '').trim().slice(0, 1000), req.params.id, req.monteur.id);
  res.status(r.changes ? 200 : 404).json({ ok: !!r.changes });
});

monteurRouter.post('/onderdeel/:id', (req, res) => {
  const r = db.prepare(`
    UPDATE onderdelen SET ingeladen = ?
    WHERE id = ? AND klus_id IN (SELECT id FROM klussen WHERE monteur_id = ?)
  `).run(req.body?.ingeladen ? 1 : 0, req.params.id, req.monteur.id);
  res.status(r.changes ? 200 : 404).json({ ok: !!r.changes });
});

monteurRouter.get('/vapid', (req, res) => res.json({ sleutel: vapidPublicKey }));

monteurRouter.post('/push', (req, res) => {
  const s = req.body;
  if (!s?.endpoint || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ fout: 'Ongeldig abonnement' });
  db.prepare(`
    INSERT INTO push_abonnementen (monteur_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET monteur_id = excluded.monteur_id, p256dh = excluded.p256dh, auth = excluded.auth
  `).run(req.monteur.id, s.endpoint, s.keys.p256dh, s.keys.auth);
  res.json({ ok: true });
});

monteurRouter.post('/push/test', async (req, res) => {
  const r = await verstuurDagmeldingen(vandaag(), { monteurId: req.monteur.id });
  res.json({ verstuurd: r[0]?.verstuurd || 0 });
});

app.use('/api/m/:token', monteurRouter);

// Persoonlijk manifest, zodat "Zet op beginscherm" de eigen link opent.
app.get('/m/:token/manifest.webmanifest', (req, res) => {
  const m = db.prepare('SELECT naam FROM monteurs WHERE token = ?').get(req.params.token);
  if (!m) return res.status(404).end();
  res.type('application/manifest+json').json({
    name: `Dagplanning – ${m.naam}`,
    short_name: 'Dagplanning',
    start_url: `/m/${req.params.token}`,
    scope: '/',
    display: 'standalone',
    background_color: '#f4f6f8',
    theme_color: '#1f4e79',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  });
});

app.get('/m/:token', (req, res) => res.sendFile(path.join(publicDir, 'monteur.html')));

app.use(express.static(publicDir, {
  setHeaders: (res, p) => { if (p.endsWith('sw.js')) res.set('Cache-Control', 'no-cache'); },
}));

app.use('/api', (req, res) => res.status(404).json({ fout: 'Niet gevonden' }));

// ---------- Ochtendmelding ----------
const [uur, minuut] = MELDING_TIJD.split(':').map(Number);
cron.schedule(`${minuut} ${uur} * * ${MELDING_DAGEN}`, async () => {
  try {
    console.log(`[${new Date().toISOString()}] Ochtendmelding:`, await verstuurOchtendmelding());
  } catch (err) {
    console.error('Ochtendmelding mislukt:', err);
  }
}, { timezone: TIJDZONE });

// ---------- Dagelijkse afdruk per e-mail ----------
const [auur, amin] = AFDRUK_TIJD.split(':').map(Number);
cron.schedule(`${amin} ${auur} * * ${MELDING_DAGEN}`, async () => {
  try {
    console.log(`[${new Date().toISOString()}] Dagelijkse afdruk:`, await dagelijkseAfdruk());
  } catch (err) {
    console.error('Dagelijkse afdruk mislukt:', err);
  }
}, { timezone: TIJDZONE });

app.listen(PORT, () => {
  console.log(`Dagplanning draait op poort ${PORT} (melding ${MELDING_TIJD}, dagen ${MELDING_DAGEN}, ${TIJDZONE}, ${db.motor})`);
  console.log(mailIngesteld()
    ? `Afdruk wordt om ${AFDRUK_TIJD} gemaild naar ${process.env.AFDRUK_EMAIL} (planning van ${AFDRUK_VOOR})`
    : 'Dagelijkse afdruk per e-mail staat uit (stel AFDRUK_EMAIL in).');
});
