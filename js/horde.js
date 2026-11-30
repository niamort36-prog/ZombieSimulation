/* ═══════════════════════════════════════════════════════
   horde.js — attirance des zombies vers les vivants
   Un zombie ne se contente plus de voir et d'entendre : il « sent » la
   présence des vivants à travers un champ de potentiel qu'il remonte par
   gradient. Plus un groupe est nombreux, plus son signal porte loin ; et
   plus un zombie jeûne, plus loin il devient capable de le percevoir.
   ═══════════════════════════════════════════════════════ */

import { KIND, THREAT, HORDE } from './config.js';
import { clamp } from './geo.js';

export function initLure(sim) {
  sim.lure = new Float32Array(sim.tw * sim.th);
  sim._lureRaw = new Float32Array(sim.tw * sim.th);
  sim._lureT = 0;
  sim._lureMax = 0;
}

/**
 * Recalcule le champ d'attirance.
 *
 * On ne diffuse pas un flou (il faudrait autant de passes que de cellules à
 * parcourir) : on somme directement le potentiel des foyers peuplés, avec une
 * décroissance en 1/(1+(d/λ)²). Un rassemblement de quarante personnes reste
 * ainsi perceptible à plusieurs centaines de mètres là où un isolé s'éteint en
 * une centaine — c'est ce qui fait que le nombre attire.
 */
export function updateLure(sim, dt) {
  sim._lureT -= dt;
  if (sim._lureT > 0) return;
  sim._lureT = HORDE.refresh;

  const tw = sim.tw, th = sim.th, cell = THREAT.cell;
  const raw = sim._lureRaw, lure = sim.lure;
  raw.fill(0);

  for (const e of sim.entities) {
    if (!e.alive || e.kind === KIND.ZOM) continue;
    const cx = clamp((e.x / cell) | 0, 0, tw - 1);
    const cy = clamp((e.y / cell) | 0, 0, th - 1);
    /* Un abri atténue l'odeur et le bruit, il ne les supprime pas. */
    raw[cy * tw + cx] += e.indoor ? HORDE.indoorWeight : 1;
  }

  /* On ne garde que les foyers les plus peuplés : au-delà, leur contribution
     est noyée et ne vaut pas le coût du calcul. */
  const hot = [];
  for (let i = 0; i < raw.length; i++) if (raw[i] > 0) hot.push(i);
  if (hot.length > HORDE.hotCells) {
    hot.sort((a, b) => raw[b] - raw[a]);
    hot.length = HORDE.hotCells;
  }

  lure.fill(0);
  sim._lureMax = 0;
  if (!hot.length) return;

  const inv = 1 / (HORDE.lambda * HORDE.lambda);
  for (let cy = 0; cy < th; cy++) {
    const py = (cy + 0.5) * cell, row = cy * tw;
    for (let cx = 0; cx < tw; cx++) {
      const px = (cx + 0.5) * cell;
      let v = 0;
      for (let h = 0; h < hot.length; h++) {
        const i = hot[h];
        const hx = ((i % tw) + 0.5) * cell, hy = (((i / tw) | 0) + 0.5) * cell;
        const d2 = (px - hx) ** 2 + (py - hy) ** 2;
        v += raw[i] / (1 + d2 * inv);
      }
      lure[row + cx] = v;
      if (v > sim._lureMax) sim._lureMax = v;
    }
  }
}

/** Valeur du champ en coordonnées monde (0 hors zone). */
export function lureAt(sim, x, y) {
  if (!sim.lure) return 0;
  const cx = (x / THREAT.cell) | 0, cy = (y / THREAT.cell) | 0;
  if (cx < 0 || cy < 0 || cx >= sim.tw || cy >= sim.th) return 0;
  return sim.lure[cy * sim.tw + cx];
}

/**
 * Cap que l'instinct dicte à ce zombie, ou null s'il ne sent rien.
 *
 * La portée de perception dépend du jeûne : repu il ne flaire qu'à portée de
 * rue, affamé il perçoit un rassemblement à l'autre bout de la zone. On
 * échantillonne le champ en couronne et l'on retient la meilleure direction.
 *
 * @returns {{x:number, y:number, gain:number}|null} direction unitaire
 */
export function hordeHeading(sim, e) {
  if (!sim.lure || sim._lureMax <= 0) return null;

  /* Le curseur « instinct de horde » module la portée : à 0 le zombie ne
     compte plus que sur ses yeux et ses oreilles. */
  const k = (sim.params.zInstinct ?? 100) / 100;
  if (k <= 0) return null;
  const faim = clamp(e.hunger || 0, 0, 1);
  const portee = (HORDE.nearSense + (HORDE.farSense - HORDE.nearSense) * faim) * k;
  const ici = lureAt(sim, e.x, e.y);

  let best = null, bestV = ici * HORDE.margin;
  /* Deux couronnes : une proche pour suivre la pente fine, une lointaine pour
     accrocher un gros rassemblement par-dessus un creux du champ. */
  for (const frac of [0.4, 1]) {
    const r = portee * frac;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * 6.283 + (e.dir || 0) * 0.0;
      const sx = e.x + Math.cos(a) * r, sy = e.y + Math.sin(a) * r;
      const v = lureAt(sim, sx, sy);
      if (v > bestV) {
        bestV = v;
        best = { x: Math.cos(a), y: Math.sin(a), gain: v / (ici || 1e-6) };
      }
    }
  }
  if (!best) return null;
  /* Seuil absolu de perception. Deux effets s'y combinent :
     — le nombre : le signal reçu croît avec l'effectif du foyer, donc une
       foule franchit le seuil de beaucoup plus loin qu'un isolé ;
     — le jeûne : repu, le zombie exige un signal `satiety` fois plus fort,
       si bien qu'il ne réagit qu'au voisinage immédiat ; affamé, il se
       contente du plancher et perçoit à l'autre bout de la zone.
     L'interpolation est géométrique : c'est une échelle de sensibilité. */
  const seuil = HORDE.floor * Math.pow(HORDE.satiety, 1 - faim) / k;
  if (bestV < seuil) return null;
  return best;
}
