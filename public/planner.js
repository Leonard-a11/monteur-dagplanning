const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let sessie = null;
let datum = null;
let plan = null;

function toast(tekst) {
  const t = document.createElement('div');
  t.className = 'melding-toast';
  t.textContent = tekst;
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

async function api(pad, { methode = 'GET', body } = {}) {
  const res = await fetch(`/api${pad}`, {
    method: methode,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && pad !== '/login') { toonLogin(); throw new Error('Niet ingelogd'); }
  if (!res.ok) throw new Error(data.fout || 'Er ging iets mis');
  return data;
}

// ---------- Datums ----------
function plusDagen(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdag = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
function vorigeWerkdag(iso) {
  let d = plusDagen(iso, -1);
  while ([0, 6].includes(weekdag(d))) d = plusDagen(d, -1);
  return d;
}
const mooi = (iso, opties = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('nl-NL', { ...opties, timeZone: 'UTC' });

// ---------- Login ----------
function toonLogin() {
  $('#planner').hidden = true;
  $('#login').hidden = false;
  $('#wachtwoord').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-fout').textContent = '';
  try {
    await api('/login', { methode: 'POST', body: { wachtwoord: $('#wachtwoord').value } });
    $('#wachtwoord').value = '';
    start();
  } catch (err) {
    $('#login-fout').textContent = err.message;
  }
});

$('#uitloggen').addEventListener('click', async () => {
  await api('/logout', { methode: 'POST' });
  toonLogin();
});

// ---------- Planning tonen ----------
async function zetDatum(d) {
  datum = d;
  $('#datum').value = d;
  history.replaceState(null, '', `#${d}`);
  await laad();
}

async function laad() {
  plan = await api(`/planning/${datum}`);
  toon();
}

function toon() {
  const isVandaag = datum === sessie.vandaag;
  $('#datumlabel').textContent = mooi(datum) + (isVandaag ? ' (vandaag)' : datum === plusDagen(sessie.vandaag, 1) ? ' (morgen)' : '');
  $('#print-titel').textContent = `Planning ${mooi(datum, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
  $('#kopieer').textContent = `📋 Kopieer van ${mooi(vorigeWerkdag(datum), { weekday: 'long' })}`;
  $('#melding-info').textContent = `Automatische melding: werkdagen om ${sessie.meldingTijd}`;
  const med = $('#mededeling');
  if (document.activeElement !== med) med.value = plan.mededeling;
  groei(med);

  if (!plan.monteurs.length) {
    $('#raster').innerHTML = `<div class="geen-monteurs"><img src="/img/heftruck.webp" alt=""><p>Nog geen monteurs. Klik op <strong>👷 Monteurs</strong> om ze toe te voegen.</p></div>`;
    return;
  }

  $('#raster').innerHTML = plan.monteurs.map((m) => `
    <section class="monteur" data-monteur="${m.id}">
      <header>
        <span class="avatar" aria-hidden="true">${esc(m.naam.trim().charAt(0).toUpperCase())}</span>
        <h2>${esc(m.naam)}</h2>
        <span class="apparaat ${apparaten[m.id] ? 'aan' : ''}" title="Telefoons met meldingen aan">
          ${apparaten[m.id] ? `🔔 ${apparaten[m.id]}` : '🔕 geen melding'}
        </span>
        <button class="klein primair geen-print" data-actie="nieuw">+ Klus</button>
        <div class="menu">
          <button class="klein" data-actie="menu" aria-label="Meer">⋯</button>
          <div class="menu-lijst" hidden>
            <button data-actie="kopieer-monteur">📋 Kopieer van ${esc(mooi(vorigeWerkdag(datum), { weekday: 'long' }))}</button>
            <button data-actie="melding-monteur">🔔 Melding nu sturen</button>
          </div>
        </div>
      </header>
      <div class="lijst">
        ${m.klussen.length ? m.klussen.map((k, i) => `
          <div class="klus ${k.gedaan ? 'gedaan' : ''}" data-klus="${k.id}">
            <div>
              <div class="kop">${k.tijd ? `<span class="tijd">${esc(k.tijd)}</span>` : ''}${esc(k.klant || k.adres || 'Klus')}</div>
              ${k.klant && k.adres ? `<div class="adres">📍 ${esc(k.adres)}</div>` : ''}
              ${k.omschrijving ? `<div class="omschrijving">${esc(k.omschrijving)}</div>` : ''}
              ${k.onderdelen.length ? `<ul>${k.onderdelen.map((o) => `<li class="${o.ingeladen ? 'ingeladen' : ''}">${esc(o.aantal)} ${esc(o.naam)}</li>`).join('')}</ul>` : ''}
            </div>
            <div class="bediening">
              <button data-actie="bewerk" title="Bewerken">✏️</button>
              <button data-actie="omhoog" title="Omhoog" ${i === 0 ? 'disabled' : ''}>▲</button>
              <button data-actie="omlaag" title="Omlaag" ${i === m.klussen.length - 1 ? 'disabled' : ''}>▼</button>
              <button data-actie="verwijder" title="Verwijderen" class="gevaar">✕</button>
            </div>
          </div>`).join('') : '<p class="leeg">Geen klussen</p>'}
      </div>
    </section>`).join('');
}

let apparaten = {};
async function laadApparaten() {
  const monteurs = await api('/monteurs');
  apparaten = Object.fromEntries(monteurs.map((m) => [m.id, m.apparaten]));
  return monteurs;
}

function groei(el) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}

// ---------- Mededeling ----------
let mededelingTimer;
$('#mededeling').addEventListener('input', (e) => {
  groei(e.target);
  clearTimeout(mededelingTimer);
  mededelingTimer = setTimeout(slaMededelingOp, 800);
});
$('#mededeling').addEventListener('blur', slaMededelingOp);
async function slaMededelingOp() {
  clearTimeout(mededelingTimer);
  const tekst = $('#mededeling').value.trim();
  if (tekst === plan.mededeling) return;
  await api(`/mededeling/${datum}`, { methode: 'PUT', body: { tekst } });
  plan.mededeling = tekst;
  toast('Mededeling opgeslagen');
}

// ---------- Klus bewerken ----------
const klusDialoog = $('#klus-dialoog');
let bewerkt = null;

function onderdelenNaarTekst(onderdelen) {
  return onderdelen.map((o) => (o.aantal ? `${o.aantal} ${o.naam}` : o.naam)).join('\n');
}
function tekstNaarOnderdelen(tekst) {
  return tekst.split('\n').map((r) => r.trim()).filter(Boolean).map((r) => {
    // "2x filter", "2 x filter", "2 st. filter", "10m kabel" → aantal + naam
    const m = r.match(/^(\d+(?:[.,]\d+)?\s*(?:x|st\.?|stuks?|m|mtr|meter|kg|l|ltr|rol|doos|pak)?)\s+(.+)$/i);
    return m ? { aantal: m[1].replace(/\s+/g, ''), naam: m[2] } : { aantal: '', naam: r };
  });
}

function openKlus(monteur, klus = null) {
  bewerkt = { monteur_id: monteur.id, id: klus?.id || null };
  $('#klus-titel').textContent = `${klus ? 'Klus bewerken' : 'Nieuwe klus'} – ${monteur.naam}`;
  $('#k-tijd').value = klus?.tijd || '';
  $('#k-klant').value = klus?.klant || '';
  $('#k-adres').value = klus?.adres || '';
  $('#k-omschrijving').value = klus?.omschrijving || '';
  $('#k-onderdelen').value = klus ? onderdelenNaarTekst(klus.onderdelen) : '';
  klusDialoog.showModal();
  $('#k-tijd').focus();
}

klusDialoog.addEventListener('close', async () => {
  if (klusDialoog.returnValue !== 'opslaan' || !bewerkt) return;
  const klus = {
    ...bewerkt,
    datum,
    tijd: $('#k-tijd').value.trim(),
    klant: $('#k-klant').value.trim(),
    adres: $('#k-adres').value.trim(),
    omschrijving: $('#k-omschrijving').value.trim(),
    onderdelen: tekstNaarOnderdelen($('#k-onderdelen').value),
  };
  bewerkt = null;
  if (!klus.tijd && !klus.klant && !klus.adres && !klus.omschrijving && !klus.onderdelen.length) return;
  try {
    await api('/klussen', { methode: 'POST', body: klus });
    await laad();
  } catch (err) { toast(err.message); }
});

// ---------- Acties in het raster ----------
$('#raster').addEventListener('click', async (e) => {
  const knop = e.target.closest('button[data-actie]');
  if (!knop) return;
  const kaart = knop.closest('[data-monteur]');
  const monteur = plan.monteurs.find((m) => String(m.id) === kaart.dataset.monteur);
  const klusEl = knop.closest('[data-klus]');
  const klus = klusEl && monteur.klussen.find((k) => String(k.id) === klusEl.dataset.klus);
  const actie = knop.dataset.actie;
  document.querySelectorAll('.menu-lijst').forEach((m) => { if (!m.parentElement.contains(knop)) m.hidden = true; });

  try {
    switch (actie) {
      case 'nieuw': return openKlus(monteur);
      case 'bewerk': return openKlus(monteur, klus);
      case 'menu': knop.nextElementSibling.hidden = !knop.nextElementSibling.hidden; return;
      case 'omhoog':
      case 'omlaag':
        await api(`/klussen/${klus.id}/verplaats`, { methode: 'POST', body: { richting: actie } });
        return laad();
      case 'verwijder':
        if (!confirm(`Klus "${klus.klant || klus.adres || klus.omschrijving}" verwijderen?`)) return;
        await api(`/klussen/${klus.id}`, { methode: 'DELETE' });
        return laad();
      case 'kopieer-monteur': return kopieer(monteur);
      case 'melding-monteur': return stuurMelding(monteur);
    }
  } catch (err) { toast(err.message); }
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu')) document.querySelectorAll('.menu-lijst').forEach((m) => { m.hidden = true; });
});

async function kopieer(monteur = null) {
  const van = vorigeWerkdag(datum);
  const wie = monteur ? monteur.naam : 'alle monteurs';
  const bestaand = monteur ? monteur.klussen.length : plan.monteurs.reduce((n, m) => n + m.klussen.length, 0);
  const vraag = `Klussen van ${mooi(van)} kopiëren naar ${mooi(datum)} voor ${wie}?` +
    (bestaand ? `\n\nLet op: er staan al ${bestaand} klus(sen); de gekopieerde komen erbij.` : '');
  if (!confirm(vraag)) return;
  const { gekopieerd } = await api('/kopieer', { methode: 'POST', body: { van, naar: datum, monteur_id: monteur?.id || null } });
  toast(gekopieerd ? `${gekopieerd} klus(sen) gekopieerd` : `Geen klussen gevonden op ${mooi(van)}`);
  await laad();
}

async function stuurMelding(monteur = null) {
  if (!confirm(`Nu een melding sturen naar ${monteur ? monteur.naam : 'alle monteurs met klussen'} met de planning van ${mooi(datum)}?`)) return;
  const { resultaat } = await api('/melding', { methode: 'POST', body: { datum, monteur_id: monteur?.id || null } });
  const ok = resultaat.filter((r) => r.verstuurd).map((r) => r.monteur);
  const niet = resultaat.filter((r) => !r.verstuurd).map((r) => r.monteur);
  toast([
    ok.length ? `Verstuurd naar: ${ok.join(', ')}` : '',
    niet.length ? `Geen melding aan (nog niet aangezet): ${niet.join(', ')}` : '',
  ].filter(Boolean).join(' · ') || 'Niemand heeft klussen op deze dag');
}

$('#kopieer').addEventListener('click', () => kopieer().catch((e) => toast(e.message)));
$('#stuur').addEventListener('click', () => stuurMelding().catch((e) => toast(e.message)));
$('#print').addEventListener('click', () => window.print());
$('#vorige').addEventListener('click', () => zetDatum(plusDagen(datum, -1)));
$('#volgende').addEventListener('click', () => zetDatum(plusDagen(datum, 1)));
$('#vandaag').addEventListener('click', () => zetDatum(sessie.vandaag));
$('#morgen').addEventListener('click', () => zetDatum(plusDagen(sessie.vandaag, 1)));
$('#datum').addEventListener('change', (e) => e.target.value && zetDatum(e.target.value));

// ---------- Monteurs beheren ----------
const beheer = $('#monteurs-dialoog');
$('#beheer').addEventListener('click', async () => {
  await toonMonteurs();
  $('#cron-url').value = (await api('/cron-url')).url;
  beheer.showModal();
});
$('#cron-kopieer').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('#cron-url').value);
  toast('URL gekopieerd');
});
$('#beheer-sluit').addEventListener('click', () => beheer.close());
beheer.addEventListener('close', () => laad());

async function toonMonteurs() {
  const monteurs = await laadApparaten();
  $('#monteurs-lijst').innerHTML = monteurs.map((m) => {
    const link = `${location.origin}/m/${m.token}`;
    return `
      <div class="beheer-rij ${m.actief ? '' : 'inactief'}" data-id="${m.id}">
        <div>
          <strong>${esc(m.naam)}</strong> ${m.actief ? '' : '<span class="klein-grijs">(inactief)</span>'}
          <span class="apparaat ${m.apparaten ? 'aan' : ''}">${m.apparaten ? `🔔 meldingen aan op ${m.apparaten} apparaat` : '🔕 meldingen nog niet aan'}</span>
          <div class="link">${esc(link)}</div>
          <div class="knoppen-rij">
            <button class="klein" data-b="kopieer-link" data-link="${esc(link)}">🔗 Kopieer link</button>
            <a class="knop klein" style="padding:.25rem .5rem;font-size:.85rem" href="https://wa.me/?text=${encodeURIComponent(`Hoi ${m.naam}, hier is je link voor de dagplanning. Open hem op je telefoon, zet hem op je beginscherm en zet de meldingen aan: ${link}`)}" target="_blank" rel="noopener">💬 WhatsApp</a>
            <button class="klein" data-b="hernoem">✏️ Naam</button>
            <button class="klein" data-b="actief">${m.actief ? '⏸ Inactief maken' : '▶ Activeren'}</button>
            <button class="klein" data-b="nieuwe-link" title="Oude link werkt daarna niet meer">♻️ Nieuwe link</button>
            <button class="klein gevaar" data-b="verwijder">✕ Verwijderen</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:.2rem">
          <button class="klein" data-b="omhoog" title="Hoger in de lijst">▲</button>
          <button class="klein" data-b="omlaag" title="Lager in de lijst">▼</button>
        </div>
      </div>`;
  }).join('') || '<p class="leeg">Nog geen monteurs.</p>';
  beheer._monteurs = monteurs;
}

$('#nieuwe-monteur').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/monteurs', { methode: 'POST', body: { naam: $('#nieuwe-naam').value } });
    $('#nieuwe-naam').value = '';
    await toonMonteurs();
  } catch (err) { toast(err.message); }
});

$('#monteurs-lijst').addEventListener('click', async (e) => {
  const knop = e.target.closest('button[data-b]');
  if (!knop) return;
  const lijst = beheer._monteurs;
  const i = lijst.findIndex((x) => String(x.id) === knop.closest('[data-id]').dataset.id);
  const m = lijst[i];
  try {
    switch (knop.dataset.b) {
      case 'kopieer-link':
        await navigator.clipboard.writeText(knop.dataset.link);
        return toast('Link gekopieerd');
      case 'hernoem': {
        const naam = prompt('Nieuwe naam', m.naam);
        if (!naam?.trim()) return;
        await api(`/monteurs/${m.id}`, { methode: 'PATCH', body: { naam } });
        break;
      }
      case 'actief':
        await api(`/monteurs/${m.id}`, { methode: 'PATCH', body: { actief: !m.actief } });
        break;
      case 'nieuwe-link':
        if (!confirm(`Nieuwe link maken voor ${m.naam}? De oude link werkt dan niet meer en meldingen moeten opnieuw aangezet worden.`)) return;
        await api(`/monteurs/${m.id}/nieuwe-link`, { methode: 'POST' });
        break;
      case 'verwijder':
        if (!confirm(`${m.naam} en al zijn/haar klussen definitief verwijderen?\n\nTip: "Inactief maken" bewaart de geschiedenis.`)) return;
        await api(`/monteurs/${m.id}`, { methode: 'DELETE' });
        break;
      case 'omhoog':
      case 'omlaag': {
        const j = i + (knop.dataset.b === 'omhoog' ? -1 : 1);
        if (j < 0 || j >= lijst.length) return;
        [lijst[i], lijst[j]] = [lijst[j], lijst[i]];
        await Promise.all(lijst.map((x, n) => api(`/monteurs/${x.id}`, { methode: 'PATCH', body: { volgorde: n + 1 } })));
        break;
      }
    }
    await toonMonteurs();
  } catch (err) { toast(err.message); }
});

// ---------- Start ----------
async function start() {
  sessie = await api('/sessie');
  if (!sessie.ingelogd) return toonLogin();
  $('#login').hidden = true;
  $('#planner').hidden = false;
  await laadApparaten();
  const uitUrl = location.hash.slice(1);
  await zetDatum(/^\d{4}-\d{2}-\d{2}$/.test(uitUrl) ? uitUrl : sessie.vandaag);
}

// Elke minuut verversen zodat afvinkacties van monteurs zichtbaar worden.
setInterval(() => {
  if (!document.hidden && datum && !$('#planner').hidden && !document.querySelector('dialog[open]') && document.activeElement !== $('#mededeling')) {
    laadApparaten().then(laad).catch(() => {});
  }
}, 60000);

start();
