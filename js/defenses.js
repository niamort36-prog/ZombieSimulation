/* ═══════════════════════════════════════════════════════
   defenses.js — ouvrages de campagne, mines et napalm
   Sacs de sable et barbelés bloquent physiquement les zombies là où
   les barrages n'étaient qu'un ralentissement ; une pièce automatique
   tient la position tant qu'elle a des munitions. S'y ajoutent les
   champs de mines et les nappes de feu.
   ═══════════════════════════════════════════════════════ */

import { T, KIND, FORT, BLOCKADE, MINEFIELD, NAPALM, WEAPON } from './config.js';
import { dist, clamp, rand } from './geo.js';

/* ═══ Ouvrages ════════════════════════════════════════ */

/**
 * Matérialise un ouvrage : parapet de sacs de sable au cœur, nappe de
 * barbelés autour. Le parapet ne se pose que sur la voirie pour un barrage
 * (c'est l'axe qu'on ferme) ; autour de la base il ceinture tout le pourtour.
 */
export function raiseFortification(grid, x, y, inner, { roadOnly = false } = {}) {
  const sand = grid.paintRing(x, y, 0, inner, T.SANDBAG | T.BLOCKADE,
                              roadOnly ? { require: T.ROAD } : {});
  const wire = grid.paintRing(x, y, inner, inner + FORT.wireBand, T.WIRE);
  return { sand, wire };
}

/** Ceinture la base : un anneau de parapet, doublé de barbelés à l'extérieur. */
export function raiseBaseRing(grid, base) {
  const r = base.r;
  const sand = grid.paintRing(x0(base), y0(base), r - FORT.baseRing, r, T.SANDBAG | T.BLOCKADE);
  const wire = grid.paintRing(x0(base), y0(base), r, r + FORT.wireBand, T.WIRE);
  return { sand, wire };
}
const x0 = b => b.x, y0 = b => b.y;

/** L'ouvrage cède : on rend le terrain à la circulation. */
export function razeFortification(grid, x, y, outer) {
  grid.paintRing(x, y, 0, outer + FORT.wireBand + 1, T.SANDBAG | T.BLOCKADE | T.WIRE, { clear: true });
}

/**
 * Avancement des chantiers et vie des ouvrages.
 * Un barrage se monte tant que des hommes sont dessus ; une fois debout il
 * encaisse les coups, sa pièce automatique consomme ses munitions, et il finit
 * par s'effondrer.
 */
export function updateFortifications(sim, dt) {
  for (let i = sim.blockades.length - 1; i >= 0; i--) {
    const bl = sim.blockades[i];

    /* — Chantier — */
    if (!bl.built) {
      let ouvriers = 0;
      sim.hash.query(bl.x, bl.y, 15, (e) => {
        if (e.alive && (e.kind === KIND.MIL || e.kind === KIND.POL) && !e.vehicle) ouvriers++;
      });
      if (!ouvriers) continue;
      bl.progress += dt * Math.min(ouvriers, 6);
      if (bl.progress >= BLOCKADE.buildTime) {
        bl.built = true;
        bl.hp = bl.maxHp = FORT.sandbagHp;
        /* Un barrage n'a pas de magasin : sa dotation est tout ce qu'il aura. */
        bl.mg = { x: bl.x, y: bl.y, ammo: FORT.mgAmmo, atBase: false, fireT: 0 };
        raiseFortification(sim.grid, bl.x, bl.y, BLOCKADE.halfWidth, { roadOnly: true });
        sim._fields.clear();
        sim.emitNoise(bl.x, bl.y, 80, 0.3);
        if (sim.command) sim.logOrder?.(`Barrage tenu en ${Math.round(bl.x)}/${Math.round(bl.y)} — sacs, barbelés et pièce automatique.`);
      }
      continue;
    }

    /* — Ouvrage debout — */
    if (bl.hp <= 0) {
      razeFortification(sim.grid, bl.x, bl.y, BLOCKADE.halfWidth);
      sim._fields.clear();
      sim.blockades.splice(i, 1);
    }
  }

  /* — Enceinte de la base — */
  const b = sim.base;
  if (b) {
    if (!b.fort) b.fort = { x: b.x, y: b.y, progress: 0, built: false, hp: 0, maxHp: FORT.baseHp, mgs: [] };
    const f = b.fort;
    if (!f.built) {
      let ouvriers = 0;
      sim.hash.query(b.x, b.y, b.r, (e) => {
        if (e.alive && (e.kind === KIND.MIL || e.kind === KIND.POL) && !e.vehicle) ouvriers++;
      });
      if (ouvriers) {
        f.progress += dt * Math.min(ouvriers, 8);
        if (f.progress >= FORT.baseBuildTime) {
          f.built = true;
          f.hp = f.maxHp;
          raiseBaseRing(sim.grid, b);
          /* Deux pièces en batterie, dos à dos sur le pourtour. */
          for (const a of [rand(0, 6.283), rand(0, 6.283) + Math.PI]) {
            const spot = sim.grid.nearestFree(b.x + Math.cos(a) * (b.r - 8),
                                              b.y + Math.sin(a) * (b.r - 8), 12);
            if (spot) f.mgs.push({ x: spot.x, y: spot.y, ammo: FORT.mgAmmo, atBase: true, fireT: 0 });
          }
          sim._fields.clear();
          sim.logOrder?.('Base ceinturée : parapet, barbelés et deux pièces automatiques.');
        }
      }
    } else if (f.hp <= 0) {
      f.built = false; f.progress = 0; f.mgs.length = 0;
      razeFortification(sim.grid, b.x, b.y, b.r);
      sim._fields.clear();
      sim.logOrder?.('Enceinte de la base enfoncée.', 'alert');
    }
  }
}

/** Ouvrage encore debout le plus proche, s'il est à portée d'assaut. */
export function nearestFortification(sim, x, y, range = 16) {
  let best = null, bd = range;
  for (const bl of sim.blockades) {
    if (!bl.built || bl.hp <= 0) continue;
    const d = dist(x, y, bl.x, bl.y);
    if (d < bd + BLOCKADE.halfWidth) { bd = d; best = bl; }
  }
  const b = sim.base;
  if (b?.fort?.built && b.fort.hp > 0) {
    const d = Math.abs(dist(x, y, b.x, b.y) - b.r);
    if (d < range) best = best || b.fort;
  }
  return best;
}

/** Un zombie s'acharne sur le parapet. */
export function clawFortification(sim, z, fort, dt) {
  fort.hp -= FORT.clawDps * dt;
  if (sim.time - (fort.noiseT || -9) > 2) {
    fort.noiseT = sim.time;
    sim.emitNoise(z.x, z.y, 70, 0.35);
  }
}

/** Barbelés : ils déchirent ce qui s'y prend, zombies compris. */
export function wireBite(sim, e, dt) {
  if (!(sim.grid.flagAt(e.x, e.y) & T.WIRE)) return;
  if (e.kind !== KIND.ZOM) return;      // les vivants passent en s'écorchant
  sim.damage(e, FORT.wireDps * dt, null);
  if (Math.random() < dt * 0.6) sim.addBlood(e.x, e.y, 0.5);
}

/* ═══ Pièces automatiques ═════════════════════════════ */

/**
 * Les pièces tirent d'elles-mêmes, à condition qu'un combattant vivant les
 * couvre.
 *
 * On a d'abord essayé de faire marcher un soldat jusqu'à l'affût pour le
 * servir : l'IA d'escouade le ramenait à sa place au tick suivant et la pièce
 * restait muette. Une pièce servie dès qu'un combattant est à proximité donne
 * le même résultat de jeu sans entrer en conflit avec les ordres de groupe.
 */
export function updateGunPosts(sim, dt) {
  const w = WEAPON.hmg;
  const servir = (mg) => {
    mg.fireT = (mg.fireT || 0) - dt;
    if (mg.ammo <= 0) return;

    /* Un servant : n'importe quel combattant vivant à portée de l'affût. */
    let servant = null;
    sim.hash.query(mg.x, mg.y, FORT.postRange, (e) => {
      if (servant || !e.alive || e.vehicle) return;
      if (e.kind === KIND.MIL || e.kind === KIND.POL) servant = e;
    });
    mg.manned = !!servant;
    if (!servant) return;

    /* À la base, un ravitailleur regarnit la pièce — bien plus lentement
       qu'un tir soutenu ne la vide. */
    if (mg.atBase && mg.ammo < FORT.mgAmmo)
      mg.ammo = Math.min(FORT.mgAmmo, mg.ammo + FORT.mgRebuild * dt);

    if (mg.fireT > 0) return;

    /* Cible : le zombie le plus proche en vue directe. */
    let cible = null, bd = w.range;
    sim.hash.query(mg.x, mg.y, w.range, (e, d2) => {
      if (!e.alive || e.kind !== KIND.ZOM) return;
      const d = Math.sqrt(d2);
      if (d >= bd) return;
      if (!sim.grid.hasLOS(mg.x, mg.y, e.x, e.y)) return;
      bd = d; cible = e;
    });
    if (!cible) return;

    mg.fireT = 60 / w.rpm;
    mg.ammo--;
    mg.dir = Math.atan2(cible.y - mg.y, cible.x - mg.x);

    const portee = clamp(1 - (bd / w.range) * 0.8, 0.1, 1);
    const touche = Math.random() < clamp(0.78 * portee, 0.05, 0.95);
    sim.effects.push({
      type: 'tracer', x0: mg.x, y0: mg.y,
      x1: touche ? cible.x : cible.x + rand(-3, 3),
      y1: touche ? cible.y : cible.y + rand(-3, 3),
      t: 0.09, kind: KIND.MIL,
    });
    if (sim.time - (mg.noiseT || -9) > 0.5) {
      mg.noiseT = sim.time;
      sim.emitNoise(mg.x, mg.y, 260, 1);
    }
    if (touche) {
      const tete = Math.random() < w.hs;
      sim.damage(cible, tete ? 9999 : w.dmg * rand(0.85, 1.15), servant);
      sim.addBlood(cible.x, cible.y, tete ? 1.6 : 0.7);
    }
  };

  for (const bl of sim.blockades) if (bl.built && bl.mg) servir(bl.mg);
  if (sim.base?.fort?.built) for (const mg of sim.base.fort.mgs) servir(mg);
}

/* ═══ Champs de mines ═════════════════════════════════ */

export function layMinefield(sim, x, y) {
  const spot = sim.grid.nearestFreeMain(x, y, 40);
  if (!spot) return null;
  const mf = {
    x: spot.x, y: spot.y, r: MINEFIELD.radius,
    charges: MINEFIELD.charges, armT: MINEFIELD.armTime,
  };
  sim.minefields.push(mf);
  sim.grid.paintRing(spot.x, spot.y, 0, mf.r, T.MINED);
  sim._fields.clear();
  return mf;
}

export function updateMinefields(sim, dt) {
  for (let i = sim.minefields.length - 1; i >= 0; i--) {
    const mf = sim.minefields[i];
    if (mf.armT > 0) { mf.armT -= dt; continue; }

    /* On ne teste qu'un pas de temps sur quatre : une mine se déclenche au
       passage, pas en continu. */
    mf.tick = (mf.tick || 0) - dt;
    if (mf.tick > 0) continue;
    mf.tick = 0.25;

    let cible = null;
    sim.hash.query(mf.x, mf.y, mf.r, (e) => {
      if (cible || !e.alive || e.vehicle) return;
      /* Les vivants savent où elles sont posées : seuls les zombies s'y
         aventurent réellement, et un malchanceux de temps en temps. */
      if (e.kind !== KIND.ZOM && Math.random() > 0.04) return;
      if (Math.random() < MINEFIELD.triggerChance) cible = e;
    });
    if (!cible) continue;

    mf.charges--;
    sim.detonate(cible.x, cible.y, MINEFIELD.blast, MINEFIELD.damage, 'mine');
    if (mf.charges <= 0) {
      sim.grid.paintRing(mf.x, mf.y, 0, mf.r + 1, T.MINED, { clear: true });
      sim._fields.clear();
      sim.minefields.splice(i, 1);
    }
  }
}

/* ═══ Napalm ══════════════════════════════════════════ */

export function callNapalm(sim, x, y) {
  const s = { x, y, r: NAPALM.radius, t: NAPALM.delay, total: NAPALM.delay, napalm: true };
  sim.strikes.push(s);
  return s;
}

/** À l'impact : plusieurs foyers qui se recouvrent, et qui durent. */
export function igniteNapalm(sim, x, y, r) {
  for (let i = 0; i < NAPALM.spread; i++) {
    const a = rand(0, 6.283), d = i === 0 ? 0 : rand(0.25, 0.85) * r;
    sim.fires.push({
      x: clamp(x + Math.cos(a) * d, 2, sim.frame.width - 2),
      y: clamp(y + Math.sin(a) * d, 2, sim.frame.height - 2),
      r: r * rand(0.45, 0.7), t: NAPALM.burnTime * rand(0.8, 1.2), total: NAPALM.burnTime,
    });
  }
  sim.emitNoise(x, y, 420, 1.3);
}

export function updateFires(sim, dt) {
  for (let i = sim.fires.length - 1; i >= 0; i--) {
    const f = sim.fires[i];
    f.t -= dt;
    if (f.t <= 0) { sim.fires.splice(i, 1); continue; }

    /* Dégâts continus, et panique alentour */
    f.tick = (f.tick || 0) - dt;
    if (f.tick > 0) continue;
    f.tick = 0.3;
    sim.hash.query(f.x, f.y, f.r, (e, d2) => {
      if (!e.alive || e.vehicle) return;
      const k = 1 - Math.sqrt(d2) / f.r;
      sim.damage(e, NAPALM.dps * 0.3 * (0.4 + k), null);
      if (e.kind !== KIND.ZOM) e.alert = 2;
    });
  }
}

/** Le feu compte comme une menace : vivants comme escouades l'évitent. */
export function stampFiresOnThreat(sim) {
  for (const f of sim.fires) sim.addThreat(f.x, f.y, 6);
}
