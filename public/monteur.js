const token = location.pathname.split('/')[2];
const api = (p) => `/api/m/${token}${p}`;
document.getElementById('manifest').href = `/m/${token}/manifest.webmanifest`;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let dagOffset = 0;
let plan = null;

function toast(tekst) {
  const t = document.createElement('div');
  t.className = 'melding-toast';
  t.textContent = tekst;
  document.body.append(t);
  setTimeout(() => t.remove(), 3000);
}

function datumPlus(iso, dagen) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + dagen);
  return d.toISOString().slice(0, 10);
}

function mooieDatum(iso) {
  return new Date(iso + 'T12:00:00Z').toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}

async function laad() {
  const vandaag = plan?.vandaag;
  const datum = vandaag ? datumPlus(vandaag, dagOffset) : '';
  try {
    const res = await fetch(api(`/planning${datum ? `?datum=${datum}` : ''}`));
    const data = await res.json();
    if (!res.ok) throw new Error(data.fout || 'Laden mislukt');
    // Eerste keer kenden we "vandaag" nog niet: dan alsnog de juiste dag ophalen.
    if (!vandaag && dagOffset) { plan = data; return laad(); }
    plan = data;
    toon();
  } catch (err) {
    if (!plan) $('#inhoud').innerHTML = `<p class="fout">${esc(err.message === 'Failed to fetch' ? 'Geen verbinding. Probeer het zo opnieuw.' : err.message)}</p>`;
    else toast('Geen verbinding – je ziet de laatst geladen planning.');
  }
}

/** "08:00–10:30", of alleen de begintijd, of "tot 10:30". */
const tijdTekst = (k) => (k.tijd && k.eindtijd ? `${k.tijd}–${k.eindtijd}` : k.tijd || (k.eindtijd ? `tot ${k.eindtijd}` : ''));

function toon() {
  const { naam, klussen, mededeling, datum, afwezig } = plan;
  document.title = `Dagplanning – ${naam}`;
  const uur = Number(new Date().toLocaleTimeString('nl-NL', { hour: '2-digit', timeZone: 'Europe/Amsterdam' }).slice(0, 2));
  const groet = dagOffset ? 'Morgen' : uur < 12 ? 'Goedemorgen' : uur < 18 ? 'Goedemiddag' : 'Goedenavond';

  const onderdelen = klussen.flatMap((k) => k.onderdelen.map((o) => ({ ...o, klus: k })));
  const ingeladen = onderdelen.filter((o) => o.ingeladen).length;
  const gedaan = klussen.filter((k) => k.gedaan).length;

  const samenvatting = klussen.length
    ? `${klussen.length} ${klussen.length === 1 ? 'klus' : 'klussen'}${onderdelen.length ? ` · ${onderdelen.length} ${onderdelen.length === 1 ? 'onderdeel' : 'onderdelen'} meenemen` : ''}`
    : 'Geen klussen gepland';
  $('#hero').innerHTML = `
    <span class="tag">${esc(mooieDatum(datum))}</span>
    <h1>${groet}${dagOffset ? '' : `, ${esc(naam)}`}</h1>
    <p>${samenvatting}</p>
    <img class="truck" src="/img/heftruck.webp" alt="" width="640" height="480">`;

  let html = '';
  if (afwezig) html += `<div class="kaart"><strong>🌴 Je staat ${dagOffset ? 'morgen' : 'vandaag'} als afwezig: ${esc(afwezig)}</strong></div>`;
  if (mededeling) html += `<div class="mededeling">📢 ${esc(mededeling)}</div>`;

  if (!klussen.length) {
    html += `<div class="kaart rustig"><img src="/img/heftruck.webp" alt=""><p>Geen klussen gepland voor ${dagOffset ? 'morgen' : 'vandaag'}.</p></div>`;
  } else {
    if (onderdelen.length) {
      html += `<section class="kaart"><h2>📦 Inladen <span class="teller">${ingeladen}/${onderdelen.length}</span></h2>
        ${onderdelen.map((o) => `
          <label class="vink ${o.ingeladen ? 'klaar' : ''}">
            <input type="checkbox" data-onderdeel="${o.id}" ${o.ingeladen ? 'checked' : ''}>
            <span><span class="wat">${o.aantal ? `<strong>${esc(o.aantal)}</strong> ` : ''}${esc(o.naam)}</span><br>
            <span class="waar">voor ${esc(o.klus.klant || o.klus.adres || 'klus')}</span></span>
          </label>`).join('')}
      </section>`;
    }

    html += `<h2 class="sectie">🔧 Klussen <span class="teller">${gedaan}/${klussen.length} gedaan</span></h2>`;
    html += klussen.map((k) => `
      <section class="kaart klus ${k.gedaan ? 'klaar' : ''}">
        <div class="klus-kop">
          <input type="checkbox" data-klus="${k.id}" ${k.gedaan ? 'checked' : ''} aria-label="Klus gedaan">
          <div>
            ${tijdTekst(k) ? `<div class="tijd">${esc(tijdTekst(k))}</div>` : ''}
            ${k.klant ? `<div class="klant">${esc(k.klant)}</div>` : ''}
            ${k.adres ? `<a class="adres" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(k.adres)}" target="_blank" rel="noopener">📍 ${esc(k.adres)}</a>` : ''}
            ${k.telefoon || k.werkbon ? `<div class="extra">${k.telefoon ? `<a href="tel:${esc(k.telefoon.replace(/[^+\d]/g, ''))}">📞 ${esc(k.telefoon)}</a>` : ''}${k.werkbon ? `<span>Werkbon ${esc(k.werkbon)}</span>` : ''}</div>` : ''}
            ${k.omschrijving ? `<div class="omschrijving">${esc(k.omschrijving)}</div>` : ''}
            ${k.onderdelen.length ? `<ul>${k.onderdelen.map((o) => `<li class="${o.ingeladen ? 'ingeladen' : ''}">${o.aantal ? `${esc(o.aantal)} ` : ''}${esc(o.naam)}</li>`).join('')}</ul>` : ''}
            ${k.opmerking_monteur ? `<div class="terugmelding">💬 ${esc(k.opmerking_monteur)}</div>` : ''}
            <button class="klein opmerking-knop" data-opmerking="${k.id}">💬 ${k.opmerking_monteur ? 'Opmerking wijzigen' : 'Opmerking voor planning'}</button>
          </div>
        </div>
      </section>`).join('');
  }
  $('#inhoud').innerHTML = `<div style="display:grid;gap:.9rem">${html}</div>`;
}

// Opmerking terugmelden aan de planning (bv. "klant niet thuis", "onderdeel te kort")
$('#inhoud').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-opmerking]');
  if (!b) return;
  const klus = plan.klussen.find((k) => String(k.id) === b.dataset.opmerking);
  const tekst = prompt('Opmerking voor de planning (leeg = verwijderen):', klus.opmerking_monteur || '');
  if (tekst === null) return;
  try {
    const res = await fetch(api(`/klus/${klus.id}/opmerking`), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tekst }),
    });
    if (!res.ok) throw new Error();
    klus.opmerking_monteur = tekst.trim();
    toon();
    toast('Opmerking doorgegeven aan de planning');
  } catch {
    toast('Opslaan mislukt – geen verbinding?');
  }
});

// Afvinken (optimistisch bijwerken, bij fout terugdraaien)
$('#inhoud').addEventListener('change', async (e) => {
  const cb = e.target;
  const [soort, id] = cb.dataset.klus ? ['klus', cb.dataset.klus] : ['onderdeel', cb.dataset.onderdeel];
  if (!id) return;
  const veld = soort === 'klus' ? 'gedaan' : 'ingeladen';
  const zet = (waarde) => {
    for (const k of plan.klussen) {
      if (soort === 'klus' && String(k.id) === id) k.gedaan = waarde;
      for (const o of k.onderdelen) if (soort === 'onderdeel' && String(o.id) === id) o.ingeladen = waarde;
    }
    toon();
  };
  zet(cb.checked);
  try {
    const res = await fetch(api(`/${soort}/${id}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [veld]: cb.checked }),
    });
    if (!res.ok) throw new Error();
  } catch {
    zet(!cb.checked);
    toast('Opslaan mislukt – geen verbinding?');
  }
});

document.querySelectorAll('.dagkeuze button').forEach((b) =>
  b.addEventListener('click', () => {
    dagOffset = Number(b.dataset.dag);
    document.querySelectorAll('.dagkeuze button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    laad();
  })
);
$('#vernieuw').addEventListener('click', laad);
document.addEventListener('visibilitychange', () => { if (!document.hidden) laad(); });
// Elke 2 minuten verversen zolang de app open staat, zodat wijzigingen van de planning doorkomen.
setInterval(() => { if (!document.hidden) laad(); }, 120000);

// ---------- Pushmeldingen ----------
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isGeinstalleerd = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function base64NaarBytes(b64) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function pushStatus(reg) {
  const blok = $('#push-blok');
  const uitleg = $('#push-uitleg');
  const knop = $('#push-aan');
  const tijd = plan?.meldingTijd || '08:00';

  if (isIOS && !isGeinstalleerd) {
    blok.hidden = false;
    knop.hidden = true;
    uitleg.innerHTML = `Op iPhone werken meldingen alleen als je deze pagina op je beginscherm zet:
      tik op <strong>Deel</strong> (vierkantje met pijl) → <strong>Zet op beginscherm</strong>. Open daarna de app via het nieuwe icoon.`;
    return;
  }
  if (!('PushManager' in window) || !reg) { blok.hidden = true; return; }

  const abo = await reg.pushManager.getSubscription();
  if (abo && Notification.permission === 'granted') {
    blok.hidden = true;
    // Abonnement opnieuw doorgeven (bv. na nieuwe link of serverreset).
    fetch(api('/push'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(abo) });
    return;
  }
  blok.hidden = false;
  knop.hidden = false;
  if (Notification.permission === 'denied') {
    uitleg.textContent = 'Meldingen zijn geblokkeerd. Zet ze aan via de instellingen van je telefoon/browser voor deze site.';
    knop.hidden = true;
  } else {
    uitleg.textContent = `Krijg elke werkdag om ${tijd} je planning als melding op je telefoon.`;
  }
}

let registratie = null;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then(async (reg) => {
    registratie = await navigator.serviceWorker.ready;
    pushStatus(registratie);
  });
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'vernieuw') laad(); });
} else {
  pushStatus(null);
}

$('#push-aan').addEventListener('click', async () => {
  try {
    const toestemming = await Notification.requestPermission();
    if (toestemming !== 'granted') return pushStatus(registratie);
    const { sleutel } = await (await fetch(api('/vapid'))).json();
    const abo = await registratie.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64NaarBytes(sleutel) });
    const res = await fetch(api('/push'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(abo) });
    if (!res.ok) throw new Error();
    toast('Meldingen staan aan 👍');
    pushStatus(registratie);
  } catch (err) {
    console.error(err);
    toast('Aanzetten mislukt. Probeer het opnieuw.');
  }
});

laad().then(() => registratie && pushStatus(registratie));
