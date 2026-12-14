<?php
// Afdruk van de dagplanning als printklare A4-pagina (HTML). Opent direct het afdrukvenster;
// daar kies je de printer of "Opslaan als PDF". Indelingen:
//   totaal       – overzicht van alle monteurs + picklijst (standaard)
//   overzicht    – alle monteurs compact onder elkaar
//   per-monteur  – elke monteur een eigen pagina om mee te geven (met afvinkvakjes)
//   picklijst    – alle onderdelen van de dag per monteur, voor het magazijn

declare(strict_types=1);

const INDELINGEN = [
    'totaal' => 'Totaaloverzicht + picklijst',
    'overzicht' => 'Alleen overzicht',
    'per-monteur' => 'Per monteur een pagina',
    'picklijst' => 'Alleen picklijst magazijn',
];

function h(?string $s): string
{
    return htmlspecialchars((string) $s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function mooieDatumLang(string $iso): string
{
    $dagen = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
    $maanden = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
    $t = new DateTimeImmutable($iso . ' 12:00:00');
    return $dagen[(int) $t->format('w')] . ' ' . (int) $t->format('j') . ' ' . $maanden[(int) $t->format('n') - 1] . ' ' . $t->format('Y');
}

function onderdeelTekst(array $o): string
{
    return trim($o['aantal'] . ' ' . $o['naam']);
}

function maakAfdruk(string $datum, array $indelingen, ?int $monteurId = null): string
{
    $plan = dagplanning($datum);
    if ($monteurId) {
        $plan['monteurs'] = array_values(array_filter($plan['monteurs'], fn ($m) => $m['id'] === $monteurId));
    }
    $datumTekst = mooieDatumLang($datum);
    $pagina = function (string $titel, string $inhoud, string $sub = '') use ($datumTekst) {
        return '<section class="pagina"><header class="kop"><img src="/img/hevotec.svg" alt="Hevotec"><div><h1>' . h($titel)
            . '</h1><div class="datum">' . h($datumTekst) . ($sub !== '' ? ' · ' . h($sub) : '') . '</div></div></header>'
            . $inhoud . '</section>';
    };
    $mededeling = $plan['mededeling'] !== ''
        ? '<div class="mededeling"><b>Mededeling</b>' . nl2br(h($plan['mededeling'])) . '</div>' : '';
    $vakje = fn (bool $aan) => '<span class="vakje' . ($aan ? ' aan' : '') . '"></span>';

    // Overzicht: alle monteurs als vakken in twee kolommen, zoals op het scherm (past meestal op één A4).
    $overzicht = function () use ($plan, $pagina, $mededeling) {
        $vakken = '';
        $afwezigen = [];
        foreach ($plan['monteurs'] as $m) {
            if ($m['afwezig'] && !$m['klussen']) {
                $afwezigen[] = h($m['naam']) . ' <span class="grijs">(' . h($m['afwezig']) . ')</span>';
                continue; // geen vak voor wie er niet is
            }
            $vakken .= '<div class="vak' . ($m['afwezig'] ? ' is-afwezig' : '') . ($m['klussen'] ? '' : ' kort') . '"><div class="vak-kop"><span class="avatar">'
                . h(strtoupper(kort(trim($m['naam']), 0, 1))) . '</span>' . h($m['naam'])
                . ($m['afwezig'] ? '<span class="afwezig">' . h($m['afwezig']) . '</span>' : '') . '</div>';
            if (!$m['klussen']) {
                $vakken .= '<p class="leeg">' . ($m['afwezig'] ? 'Afwezig' : 'Geen klussen') . '</p>';
            }
            foreach ($m['klussen'] as $k) {
                $extra = array_filter([$k['telefoon'] ? 'tel ' . $k['telefoon'] : '', $k['werkbon'] ? 'werkbon ' . $k['werkbon'] : '']);
                $vakken .= '<div class="vklus"><div class="vervolg">' . h($m['naam']) . ' (vervolg)</div>'
                    . '<div class="vklus-kop">' . (tijdTekst($k) !== '' ? '<span class="tijd">' . h(tijdTekst($k)) . '</span>' : '') . h($k['klant'] ?: $k['adres'] ?: 'Klus') . '</div>'
                    . ($k['klant'] && $k['adres'] ? '<div class="grijs">' . h($k['adres']) . '</div>' : '')
                    . ($extra ? '<div class="grijs">' . h(implode(' · ', $extra)) . '</div>' : '')
                    . ($k['omschrijving'] ? '<div>' . nl2br(h($k['omschrijving'])) . '</div>' : '')
                    . ($k['onderdelen'] ? '<ul>' . implode('', array_map(fn ($o) => '<li>' . h(onderdeelTekst($o)) . '</li>', $k['onderdelen'])) . '</ul>' : '')
                    . ($k['opmerking_monteur'] ? '<div class="terug">💬 ' . h($k['opmerking_monteur']) . '</div>' : '')
                    . '</div>';
            }
            $vakken .= '</div>';
        }
        $afwezigRegel = $afwezigen ? '<div class="afwezig-regel"><b>Afwezig:</b> ' . implode(', ', $afwezigen) . '</div>' : '';
        return $pagina('Planning monteurs', '<div class="past-op-1">' . $mededeling . $afwezigRegel . '<div class="raster">' . $vakken . '</div></div>');
    };

    $pick = function () use ($plan, $pagina, $vakje) {
        $html = '';
        foreach ($plan['monteurs'] as $m) {
            $regels = '';
            foreach ($m['klussen'] as $k) {
                foreach ($k['onderdelen'] as $o) {
                    $regels .= '<tr><td>' . $vakje($o['ingeladen']) . '</td><td class="aantal">' . h($o['aantal']) . '</td><td>' . h($o['naam'])
                        . '</td><td class="grijs">' . h($k['klant'] ?: $k['adres']) . '</td></tr>';
                }
            }
            if ($regels !== '') {
                $html .= '<div class="blok"><div class="monteur-kop">' . h($m['naam']) . '</div><table class="pick">' . $regels . '</table></div>';
            }
        }
        return $pagina('Picklijst magazijn', $html ?: '<p>Geen onderdelen voor deze dag.</p>');
    };

    $perMonteur = function () use ($plan, $pagina, $mededeling, $vakje) {
        $html = '';
        foreach ($plan['monteurs'] as $m) {
            if (!$m['klussen'] && !$m['afwezig']) {
                continue;
            }
            $inhoud = $mededeling;
            if ($m['afwezig'] && !$m['klussen']) {
                $html .= $pagina('Dagplanning ' . $m['naam'], $inhoud . '<p class="groot">Afwezig: ' . h($m['afwezig']) . '</p>');
                continue;
            }
            $inladen = '';
            foreach ($m['klussen'] as $k) {
                foreach ($k['onderdelen'] as $o) {
                    $inladen .= '<li>' . $vakje($o['ingeladen']) . '<b>' . h($o['aantal']) . '</b> ' . h($o['naam'])
                        . (($k['klant'] ?: $k['adres']) ? ' <span class="grijs">voor ' . h($k['klant'] ?: $k['adres']) . '</span>' : '') . '</li>';
                }
            }
            if ($inladen !== '') {
                $inhoud .= '<h2>Inladen</h2><ul class="inladen">' . $inladen . '</ul>';
            }
            $inhoud .= '<h2>Klussen</h2>';
            foreach ($m['klussen'] as $k) {
                $regels = array_filter([
                    $k['adres'] ? 'Adres: ' . h($k['adres']) : '',
                    implode('     ', array_filter([$k['telefoon'] ? 'Tel: ' . h($k['telefoon']) : '', $k['werkbon'] ? 'Werkbon: ' . h($k['werkbon']) : ''])),
                    nl2br(h($k['omschrijving'])),
                    $k['onderdelen'] ? 'Onderdelen: ' . h(implode(', ', array_map('onderdeelTekst', $k['onderdelen']))) : '',
                ]);
                $inhoud .= '<div class="klus">' . $vakje($k['gedaan']) . '<div><div class="klus-kop">'
                    . (tijdTekst($k) !== '' ? '<span class="tijd">' . h(tijdTekst($k)) . '</span>' : '') . h($k['klant'] ?: $k['adres'] ?: 'Klus') . '</div>'
                    . '<div>' . implode('</div><div>', $regels) . '</div>'
                    . '<div class="notitie">Aantekening:</div><div class="notitie"></div></div></div>';
            }
            $sub = $m['afwezig'] ? 'Afwezig: ' . $m['afwezig'] : count($m['klussen']) . ' klus(sen)';
            $html .= $pagina('Dagplanning ' . $m['naam'], $inhoud, $sub);
        }
        return $html ?: $pagina('Dagplanning', '<p>Geen klussen gepland.</p>');
    };

    $bouwers = [
        'totaal' => fn () => $overzicht() . $pick(),
        'overzicht' => $overzicht,
        'per-monteur' => $perMonteur,
        'picklijst' => $pick,
    ];
    $body = '';
    foreach ($indelingen as $i) {
        $body .= $bouwers[$i]();
    }
    $gemaakt = (new DateTimeImmutable())->format('d-m-Y H:i');
    $titel = 'Dagplanning ' . $datum;

    return <<<HTML
<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{$titel}</title>
<style>
  @font-face { font-family: 'Hanken Grotesk'; src: url('/fonts/hanken-grotesk.woff2') format('woff2'); font-weight: 100 900; font-display: swap; }
  @page { size: A4; margin: 14mm 13mm 16mm;
    @bottom-left { content: "Afgedrukt {$gemaakt}"; font: 7.5pt 'Hanken Grotesk', Arial, sans-serif; color: #999; }
    @bottom-right { content: "Pagina " counter(page) " van " counter(pages); font: 7.5pt 'Hanken Grotesk', Arial, sans-serif; color: #999; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 10pt/1.35 'Hanken Grotesk', Arial, sans-serif; color: #17191c; background: #e9e9e4; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .werkbalk { position: sticky; top: 0; background: #fdc600; padding: .6rem 1rem; display: flex; gap: .6rem; align-items: center; font-size: 11pt; z-index: 2; }
  .werkbalk button { font: inherit; font-weight: 700; border: 0; border-radius: 6px; padding: .45rem .9rem; background: #17191c; color: #fff; cursor: pointer; }
  .werkbalk span { margin-left: auto; font-size: 9.5pt; }
  .pagina { background: #fff; width: 210mm; min-height: 297mm; margin: 1rem auto; padding: 14mm 13mm; box-shadow: 0 4px 20px rgba(0,0,0,.12); }
  .kop { display: flex; align-items: flex-end; justify-content: space-between; border-bottom: 3px solid #fdc600; padding-bottom: 3mm; margin-bottom: 5mm; gap: 1rem; }
  .kop img { height: 15px; order: 2; margin-bottom: 4px; }
  h1 { font-size: 17pt; margin: 0; line-height: 1.1; }
  .datum { color: #6b6d70; font-size: 10pt; margin-top: 1mm; }
  h2 { font-size: 12pt; margin: 5mm 0 2mm; }
  .mededeling { background: #fff6d4; border-left: 4px solid #fdc600; padding: 2.5mm 3.5mm; margin-bottom: 4mm; }
  .mededeling b { display: block; font-size: 7.5pt; letter-spacing: .06em; text-transform: uppercase; color: #6b5300; }
  .blok { break-inside: avoid; margin-bottom: 4mm; }
  .monteur-kop { background: #17191c; color: #fff; font-weight: 700; font-size: 11pt; padding: 1.6mm 3mm; border-radius: 3px; }
  .afwezig { color: #ffb4b4; font-weight: 600; margin-left: .5rem; }
  .regel { display: grid; grid-template-columns: 15mm 1fr; gap: 2mm; padding: 1.8mm 3mm; border-bottom: 1px solid #e2e2dc; break-inside: avoid; }
  .tijd { font-weight: 700; }
  .klus-kop .tijd { background: #17191c; color: #fdc600; padding: 0 1.6mm; border-radius: 3px; margin-right: 2mm; }
  .grijs { color: #6b6d70; }
  .terug { background: #fff6d4; padding: .5mm 1.5mm; margin-top: .8mm; display: inline-block; }
  .leeg { color: #6b6d70; font-style: italic; margin: 1.5mm 3mm; }
  .vakje { display: inline-block; width: 3.4mm; height: 3.4mm; border: 1.2px solid #333; border-radius: 1px; vertical-align: -.5mm; margin-right: 2mm; position: relative; flex: none; }
  .vakje.aan::after { content: '✓'; position: absolute; left: .2mm; top: -1.6mm; color: #2e7d32; font-weight: 900; font-size: 10pt; }
  .inladen { list-style: none; padding: 0; margin: 0; }
  .inladen li { padding: 1mm 0; break-inside: avoid; }
  .klus { display: flex; gap: 1mm; padding: 2.5mm 3mm; border-left: 3px solid #fdc600; background: #fafaf7; margin-bottom: 2.5mm; break-inside: avoid; }
  .klus .vakje { width: 4.2mm; height: 4.2mm; margin-top: .6mm; }
  .klus-kop { font-weight: 700; font-size: 11pt; margin-bottom: 1mm; }
  .notitie { border-bottom: 1px solid #bbb; height: 6mm; color: #6b6d70; font-size: 8pt; display: flex; align-items: flex-end; }
  table.pick { width: 100%; border-collapse: collapse; margin-top: 1mm; }
  table.pick td { padding: 1.4mm 1.5mm; border-bottom: 1px solid #e2e2dc; vertical-align: top; }
  table.pick td:first-child { width: 7mm; }
  table.pick .aantal { width: 16mm; font-weight: 700; }
  /* Kolommen als in een krant: een monteur met veel klussen loopt door in de volgende kolom. */
  .raster { column-count: 2; column-gap: 4mm; }
  .vak { border: 1px solid #d6d6cf; border-radius: 2.5mm; font-size: 9pt; margin-bottom: 4mm; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
  .vak.kort { break-inside: avoid; }
  .afwezig-regel { margin: 0 0 3.5mm; font-size: 9.5pt; }
  .afwezig-regel b { color: #c62828; }
  .vak-kop { break-after: avoid; border-radius: 2.5mm 2.5mm 0 0; }
  .vervolg { display: none; background: #17191c; color: #fff; font-weight: 700; font-size: 8pt; padding: .8mm 2mm; margin: 0 0 1.2mm -2.2mm; border-radius: 1mm; }
  .vklus.toon-vervolg .vervolg { display: block; }
  .vak-kop { background: #17191c; color: #fff; font-weight: 700; font-size: 10.5pt; padding: 1.8mm 2.5mm; display: flex; align-items: center; gap: 2mm; }
  .avatar { width: 5.5mm; height: 5.5mm; border-radius: 50%; background: #fdc600; color: #17191c; display: inline-flex; align-items: center; justify-content: center; font-size: 8.5pt; flex: none; }
  .vak-kop .afwezig { margin-left: auto; background: #fde7e7; color: #c62828; border-radius: 99px; padding: 0 2mm; font-size: 8pt; }
  .vak.is-afwezig .vklus { opacity: .55; }
  .vak .leeg { margin: 2.5mm; }
  .vklus { margin: 2mm 2.5mm; padding: .3mm 0 .3mm 2.2mm; border-left: 2.5px solid #fdc600; break-inside: avoid; }
  .vklus + .vklus { border-top: 0; margin-top: 2.5mm; }
  .vklus-kop { font-weight: 700; font-size: 10pt; }
  .vklus-kop .tijd { background: #17191c; color: #fdc600; padding: 0 1.4mm; border-radius: 2px; margin-right: 1.5mm; font-size: 8.5pt; }
  .vklus ul { margin: .6mm 0 0; padding-left: 4mm; }
  .vklus li::marker { color: #e0af00; }
  .groot { font-size: 14pt; font-weight: 700; }
  @media print {
    body { background: #fff; }
    .werkbalk { display: none; }
    .pagina { width: auto; min-height: 0; margin: 0; padding: 0; box-shadow: none; break-after: page; }
    .pagina:last-child { break-after: auto; }
  }
</style>
</head>
<body>
<div class="werkbalk"><button onclick="print()">🖨️ Afdrukken / PDF</button><span>Tip: kies bij printer "Opslaan als PDF" voor een PDF-bestand.</span></div>
{$body}
<script>
// Het overzicht moet op één A4 passen: is het te lang, dan wordt het stapsgewijs kleiner gemaakt.
const MM = 96 / 25.4, HOOGTE = 262 * MM; // bruikbare hoogte van A4 binnen de marges (iets ruimte over)
function pasOpEenPagina() {
  document.querySelectorAll('.past-op-1').forEach((el) => {
    const raster = el.querySelector('.raster');
    const sectie = el.closest('.pagina');
    const hoogte = () => el.getBoundingClientRect().bottom - (sectie.getBoundingClientRect().top + 14 * MM);
    // Klus die in een nieuwe kolom begint: naam van de monteur erboven zetten.
    const markeer = () => {
      el.querySelectorAll('.toon-vervolg').forEach((k) => k.classList.remove('toon-vervolg'));
      el.querySelectorAll('.vak').forEach((v) => {
        let x = null;
        v.querySelectorAll('.vklus').forEach((k) => {
          const l = k.getBoundingClientRect().left;
          if (x !== null && Math.abs(l - x) > 5) k.classList.add('toon-vervolg');
          x = l;
        });
      });
    };
    const probeer = (z, k) => {
      raster.style.columnCount = k;
      el.style.zoom = z;
      markeer();
      markeer(); // tweede keer: het vervolgkopje zelf kan de verdeling verschuiven
      return hoogte() <= HOOGTE;
    };
    // Eerst op ware grootte met 2 of 3 kolommen, daarna stapje voor stapje kleiner (tot 50%).
    for (let z = 1; z >= 0.5; z = Math.round((z - 0.02) * 100) / 100) {
      if (probeer(z, 2) || probeer(z, 3)) return;
    }
    probeer(0.5, 3);
  });
}
document.fonts.ready.then(() => { pasOpEenPagina(); setTimeout(() => print(), 300); });
</script>
</body>
</html>
HTML;
}
