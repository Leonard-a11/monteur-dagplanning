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
/** "08:00–10:30", of alleen de begintijd, of "tot 10:30". */
const tijdTekst = (k) => (k.tijd && k.eindtijd ? `${k.tijd}–${k.eindtijd}` : k.tijd || (k.eindtijd ? `tot ${k.eindtijd}` : ''));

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

  // Keuzebalk: wie werkt er op deze dag (klik = aanwezig/afwezig wisselen)
  const aanwezig = plan.monteurs.filter((m) => !m.afwezig).length;
  $('#bezetting').innerHTML = `<span class="titel">👷 Wie werkt er?</span>${plan.monteurs.map((m) => `
    <button class="chip ${m.afwezig ? 'uit' : ''}" data-bezetting="${m.id}" title="${m.afwezig ? `Afwezig (${esc(m.afwezig)}) – klik om aanwezig te zetten` : 'Aanwezig – klik om afwezig te zetten'}">
      <span class="letter">${esc(m.naam.trim().charAt(0).toUpperCase())}</span><span class="naam">${esc(m.naam)}</span>${m.afwezig ? `<span class="reden">${esc(m.afwezig)}</span>` : ''}
    </button>`).join('')}<span class="telling">${aanwezig} van ${plan.monteurs.length} aan het werk</span>`;

  // Afwezige monteurs zonder klussen alleen in de keuzebalk; met klussen blijven ze zichtbaar (met label).
  $('#raster').innerHTML = plan.monteurs.filter((m) => !m.afwezig || m.klussen.length).map((m) => `
    <section class="monteur ${m.afwezig ? 'is-afwezig' : ''}" data-monteur="${m.id}">
      <header>
        <span class="avatar" aria-hidden="true">${esc(m.naam.trim().charAt(0).toUpperCase())}</span>
        <h2>${esc(m.naam)}</h2>
        ${m.afwezig ? `<span class="afwezig-label">${esc(m.afwezig)}</span>` : ''}
        <span class="apparaat ${apparaten[m.id] ? 'aan' : ''}" title="Telefoons met meldingen aan">
          ${apparaten[m.id] ? `🔔 ${apparaten[m.id]}` : '🔕 geen melding'}
        </span>
        <button class="klein primair geen-print" data-actie="nieuw">+ Klus</button>
        <div class="menu">
          <button class="klein" data-actie="menu" aria-label="Meer">⋯</button>
          <div class="menu-lijst" hidden>
            <button data-actie="kopieer-monteur">📋 Kopieer van ${esc(mooi(vorigeWerkdag(datum), { weekday: 'long' }))}</button>
            <button data-actie="sorteer">⏱ Sorteer op tijd</button>
            <button data-actie="melding-monteur">🔔 Melding nu sturen</button>
            <button data-actie="afwezig">${m.afwezig ? '✅ Weer aanwezig' : '🌴 Afwezig melden (vrij/ziek)'}</button>
            <button data-actie="pdf-monteur">🖨️ Afdruk van ${esc(m.naam)}</button>
          </div>
        </div>
      </header>
      <div class="lijst">
        ${m.klussen.length ? m.klussen.map((k, i) => `
          <div class="klus ${k.gedaan ? 'gedaan' : ''}" data-klus="${k.id}">
            <div>
              <div class="kop">${tijdTekst(k) ? `<span class="tijd">${esc(tijdTekst(k))}</span>` : ''}${esc(k.klant || k.adres || 'Klus')}</div>
              ${k.klant && k.adres ? `<div class="adres">📍 ${esc(k.adres)}</div>` : ''}
              ${k.telefoon || k.werkbon ? `<div class="extra">${k.telefoon ? `📞 <a href="tel:${esc(k.telefoon)}">${esc(k.telefoon)}</a>` : ''}${k.telefoon && k.werkbon ? ' · ' : ''}${k.werkbon ? `Werkbon ${esc(k.werkbon)}` : ''}</div>` : ''}
              ${k.omschrijving ? `<div class="omschrijving">${esc(k.omschrijving)}</div>` : ''}
              ${k.onderdelen.length ? `<ul>${k.onderdelen.map((o) => `<li class="${o.ingeladen ? 'ingeladen' : ''}">${esc(o.aantal)} ${esc(o.naam)}</li>`).join('')}</ul>` : ''}
              ${k.opmerking_monteur ? `<div class="terugmelding">💬 ${esc(m.naam)}: ${esc(k.opmerking_monteur)}</div>` : ''}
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
let alleMonteurs = [];
async function laadApparaten() {
  const monteurs = await api('/monteurs');
  alleMonteurs = monteurs;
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

let klantenCache = [];
async function laadKlanten() {
  klantenCache = await api('/klanten');
  $('#klantenlijst').innerHTML = klantenCache.map((k) => `<option value="${esc(k.klant)}">${esc(k.adres)}</option>`).join('');
}
// Bekende klant gekozen: adres en telefoon invullen (als die nog leeg zijn).
$('#k-klant').addEventListener('change', () => {
  const k = klantenCache.find((x) => x.klant.toLowerCase() === $('#k-klant').value.trim().toLowerCase());
  if (!k) return;
  if (!$('#k-adres').value) $('#k-adres').value = k.adres;
  if (!$('#k-telefoon').value) $('#k-telefoon').value = k.telefoon;
});

function openKlus(monteur, klus = null) {
  bewerkt = { id: klus?.id || null };
  laadKlanten().catch(() => {});
  $('#k-monteur').innerHTML = alleMonteurs.filter((m) => m.actief || m.id === monteur.id)
    .map((m) => `<option value="${m.id}" ${m.id === monteur.id ? 'selected' : ''}>${esc(m.naam)}</option>`).join('');
  $('#k-datum').value = datum;
  $('#k-telefoon').value = klus?.telefoon || '';
  $('#k-werkbon').value = klus?.werkbon || '';
  $('#k-opmerking').hidden = !klus?.opmerking_monteur;
  $('#k-opmerking').textContent = klus?.opmerking_monteur ? `💬 Terugmelding ${monteur.naam}: ${klus.opmerking_monteur}` : '';
  $('#klus-titel').textContent = `${klus ? 'Klus bewerken' : 'Nieuwe klus'} – ${monteur.naam}`;
  $('#k-tijd').value = klus?.tijd || '';
  $('#k-eindtijd').value = klus?.eindtijd || '';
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
    monteur_id: Number($('#k-monteur').value),
    datum: $('#k-datum').value || datum,
    telefoon: $('#k-telefoon').value.trim(),
    werkbon: $('#k-werkbon').value.trim(),
    tijd: $('#k-tijd').value.trim(),
    eindtijd: $('#k-eindtijd').value.trim(),
    klant: $('#k-klant').value.trim(),
    adres: $('#k-adres').value.trim(),
    omschrijving: $('#k-omschrijving').value.trim(),
    onderdelen: tekstNaarOnderdelen($('#k-onderdelen').value),
  };
  bewerkt = null;
  const minuten = (t) => { const m = /^\s*(\d{1,2})[:.](\d{2})/.exec(t || ''); return m ? m[1] * 60 + +m[2] : null; };
  if (minuten(klus.tijd) !== null && minuten(klus.eindtijd) !== null && minuten(klus.eindtijd) <= minuten(klus.tijd)) {
    toast('Let op: de eindtijd ligt vóór de begintijd');
  }
  if (!klus.tijd && !klus.eindtijd && !klus.klant && !klus.adres && !klus.omschrijving && !klus.onderdelen.length) return;
  try {
    await api('/klussen', { methode: 'POST', body: klus });
    if (klus.datum !== datum) toast(`Klus verplaatst naar ${mooi(klus.datum)}`);
    await laad();
  } catch (err) { toast(err.message); }
});

// ---------- Acties in het raster ----------
$('#bezetting').addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-bezetting]');
  if (!chip) return;
  const m = plan.monteurs.find((x) => String(x.id) === chip.dataset.bezetting);
  const reden = m.afwezig ? '' : 'Vrij';
  m.afwezig = reden || null; // direct tonen, daarna opslaan
  toon();
  try {
    await api(`/afwezig/${datum}/${m.id}`, { methode: 'PUT', body: { reden } });
    if (reden && m.klussen.length) toast(`Let op: ${m.naam} heeft nog ${m.klussen.length} klus(sen) op deze dag`);
  } catch (err) {
    toast(err.message);
  }
  laad().catch(() => {});
});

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
      case 'sorteer':
        await api('/sorteer', { methode: 'POST', body: { datum, monteur_id: monteur.id } });
        return laad();
      case 'pdf-monteur': return openPdf('per-monteur', monteur.id);
      case 'afwezig': {
        let reden = '';
        if (!monteur.afwezig) {
          reden = prompt(`${monteur.naam} afwezig op ${mooi(datum)}. Reden?`, 'Vrij');
          if (reden === null) return;
          reden = reden.trim() || 'Vrij';
        }
        await api(`/afwezig/${datum}/${monteur.id}`, { methode: 'PUT', body: { reden } });
        return laad();
      }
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
function openPdf(indeling, monteurId = null) {
  const url = `/api/afdruk/${datum}?indeling=${indeling}${monteurId ? `&monteur=${monteurId}` : ''}`;
  window.open(url, '_blank');
}
function vulPrintMenu() {
  const opties = Object.entries(sessie.indelingen).map(([k, naam], i) =>
    `<button data-pdf="${k}">${i === 0 ? '<strong>📄 ' : '📄 '}${esc(naam)}${i === 0 ? '</strong>' : ''}</button>`);
  opties.push('<button data-pdf="scherm">🖥️ Dit scherm afdrukken</button>');
  opties.push('<p class="klein-grijs" style="margin:.4rem .6rem;max-width:260px">Tip: aan het eind van de dag eerst op <em>Morgen</em> klikken, dan druk je de planning van morgen af.</p>');
  $('#print-menu').innerHTML = opties.join('');
}
$('#print').addEventListener('click', () => { $('#print-menu').hidden = !$('#print-menu').hidden; });
$('#print-menu').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-pdf]');
  if (!b) return;
  $('#print-menu').hidden = true;
  const keuze = b.dataset.pdf;
  if (keuze === 'scherm') return window.print();
  openPdf(keuze);
});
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
document.querySelectorAll('[data-kopieer]').forEach((b) => b.addEventListener('click', async () => {
  await navigator.clipboard.writeText($(`#${b.dataset.kopieer}`).value);
  toast('URL gekopieerd');
}));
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
  vulPrintMenu();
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
