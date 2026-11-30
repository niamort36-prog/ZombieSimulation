/* ═══════════════════════════════════════════════════════
   reinforcements.js — montée en puissance des forces
   Les forces de l'ordre ne sont plus là d'entrée : les premiers morts
   font sortir les patrouilles des commissariats et des gendarmeries,
   puis l'armée se déploie depuis un bord de la carte, par colonnes.
   ═══════════════════════════════════════════════════════ */

import { KIND, ST, DEPLOY, VEHICLE } from './config.js';
import { dist, clamp, rand, randInt, pick } from './geo.js';
import { makeEntity, giveWeapon } from './entities.js';
import { formSquads } from './squads.js';
import { spawnCommander } from './commander.js';

/** Remet le dispositif à zéro et met les effectifs en réserve. */
export function initReinforcements(sim) {
  const p = sim.params;
  sim.deploy = {
    /* Effectifs en attente : ce sont les mêmes curseurs, mais les hommes
       arrivent quand ça tourne mal au lieu d'être plantés là au départ. */
    policeLeft: p.reinforce ? p.police : 0,
    armyLeft: p.reinforce ? p.military : 0,
    policeOn: false,
    armyOn: false,
    nextPolice: 0,
    nextArmy: 0,
    columns: 0,
    trucksLeft: p.reinforce ? p.milTrucks : 0,
    commanderSent: !p.reinforce,
  };
}

/** Postes de la force demandée, du plus proche des ennuis au plus loin. */
function postsFor(sim, force) {
  return (sim.stations || []).filter(s => s.force === force);
}

/**
 * Point de sortie d'un poste : sur la voirie au contact, sinon au plus
 * proche terrain libre. Un homme qui apparaît dans un mur ne sert à rien.
 */
function exitOf(sim, st) {
  return sim.grid.nearestRoad(st.x, st.y, 45) ||
         sim.grid.nearestFreeMain(st.x, st.y, 50);
}

/** Entrée sur la carte par un bord, sur une route si possible. */
function edgeEntry(sim, azimuth) {
  const f = sim.frame, m = 6;
  let x, y, hx = 0, hy = 0;
  switch (azimuth) {
    case 'N': x = rand(0, f.width);  y = rand(m, m + 14); hy = 1; break;
    case 'S': x = rand(0, f.width);  y = f.height - rand(m, m + 14); hy = -1; break;
    case 'O': x = rand(m, m + 14);   y = rand(0, f.height); hx = 1; break;
    default:  x = f.width - rand(m, m + 14); y = rand(0, f.height); hx = -1; break;
  }
  /* On privilégie une route : une colonne débouche par un axe, et ses
     camions ne roulent de toute façon que là. */
  const spot = sim.grid.nearestRoad(x, y, 90) || sim.grid.nearestFreeMain(x, y, 70);
  return spot ? { x: spot.x, y: spot.y, hx, hy } : null;
}

/** Bord d'arrivée de l'armée : au choix du joueur, ou face aux zombies. */
function armyAzimuth(sim) {
  const a = sim.params.armyAzimuth;
  if (a && a !== 'auto') return a;
  /* « auto » : on débarque à l'opposé de l'arrivée des zombies, pour avoir
     la ville entre soi et eux plutôt que de tomber dedans. */
  const oppose = { N: 'S', S: 'N', O: 'E', E: 'O' };
  const az = [...(sim.params.azimuths || [])];
  return oppose[az[0]] || 'S';
}

function makeCop(sim, x, y) {
  const e = makeEntity(KIND.POL, x, y, { weapon: Math.random() < 0.25 ? 'smg' : 'pistol' });
  e.state = ST.PATROL;
  sim.add(e);
  return e;
}

function makeSoldier(sim, x, y) {
  const w = Math.random() < 0.12 ? 'lmg' : Math.random() < 0.25 ? 'smg' : 'rifle';
  const e = makeEntity(KIND.MIL, x, y, { weapon: w });
  e.state = ST.PATROL;
  sim.add(e);
  return e;
}

/**
 * Montée en puissance, appelée à chaque pas.
 *
 * Le déclencheur est le nombre de morts, pas le temps : c'est l'ampleur
 * constatée qui met les forces en mouvement, de sorte qu'une épidémie lente
 * laisse la ville livrée à elle-même bien plus longtemps qu'une horde rapide.
 */
export function updateReinforcements(sim, dt) {
  const d = sim.deploy;
  if (!d || !sim.params.reinforce) return;
  const morts = sim.stats.dead;

  /* ── Forces de l'ordre : elles sortent des postes ── */
  if (!d.policeOn && d.policeLeft > 0 && morts >= sim.params.policeTrigger) {
    d.policeOn = true;
    const n = postsFor(sim, 'police').length;
    sim.logOrder?.(n
      ? `Premiers morts signalés : les patrouilles sortent de ${n} poste${n > 1 ? 's' : ''}.`
      : 'Premiers morts signalés : les forces de l\'ordre convergent vers la zone.', 'alert');
  }

  if (d.policeOn && d.policeLeft > 0) {
    d.nextPolice -= dt;
    if (d.nextPolice <= 0) {
      d.nextPolice = DEPLOY.policeInterval * rand(0.7, 1.3);
      const postes = postsFor(sim, 'police');
      const equipe = Math.min(d.policeLeft, randInt(DEPLOY.policeTeamMin, DEPLOY.policeTeamMax));
      /* Sans poste cartographié, les renforts arrivent par la route : il
         faut bien qu'ils viennent de quelque part. */
      const base = postes.length
        ? exitOf(sim, pick(postes))
        : edgeEntry(sim, pick(['N', 'S', 'E', 'O']));
      if (base) {
        let sortis = 0;
        for (let i = 0; i < equipe; i++) {
          const spot = sim.grid.nearestFreeMain(base.x + rand(-7, 7), base.y + rand(-7, 7), 20);
          if (!spot) continue;
          makeCop(sim, spot.x, spot.y);
          sortis++;
        }
        d.policeLeft -= sortis;
        if (sortis) {
          sim.emitNoise(base.x, base.y, 120, 0.4);
          formSquads(sim);
        }
      }
    }
  }

  /* ── Armée : colonnes successives par un bord ── */
  if (!d.armyOn && d.armyLeft > 0 && morts >= sim.params.armyTrigger) {
    d.armyOn = true;
    d.nextArmy = DEPLOY.armyDelay;
    sim.logOrder?.(`Situation hors de contrôle (${morts} morts) : l'armée est engagée, `
      + `arrivée par le ${azimuthName(armyAzimuth(sim))} dans ${DEPLOY.armyDelay | 0} s.`, 'alert');
  }

  if (d.armyOn && d.armyLeft > 0) {
    d.nextArmy -= dt;
    if (d.nextArmy <= 0) {
      d.nextArmy = DEPLOY.armyInterval * rand(0.85, 1.15);
      const az = armyAzimuth(sim);
      const entree = edgeEntry(sim, az);
      if (entree) {
        const effectif = Math.min(d.armyLeft, randInt(DEPLOY.columnMin, DEPLOY.columnMax));
        let arrives = 0;
        for (let i = 0; i < effectif; i++) {
          const spot = sim.grid.nearestFreeMain(entree.x + rand(-12, 12), entree.y + rand(-12, 12), 26);
          if (!spot) continue;
          const e = makeSoldier(sim, spot.x, spot.y);
          e.dir = Math.atan2(entree.hy, entree.hx);
          arrives++;
        }
        d.armyLeft -= arrives;

        /* La colonne amène ses camions, qui ne débarquent que sur un axe. */
        if (d.trucksLeft > 0 && arrives) {
          const route = sim.grid.nearestRoad(entree.x, entree.y, 60);
          if (route) { sim.spawnTruckAt(route.x, route.y); d.trucksLeft--; }
        }

        if (arrives) {
          d.columns++;
          formSquads(sim);
          sim.logOrder?.(`Colonne ${d.columns} : ${arrives} hommes débarqués par le ${azimuthName(az)}.`);
          /* Le commandant arrive avec le premier échelon. */
          if (!d.commanderSent && sim.params.commander) {
            d.commanderSent = true;
            spawnCommander(sim, entree);
          }
        }
      }
    }
  }
}

function azimuthName(a) {
  return { N: 'nord', S: 'sud', E: 'est', O: 'ouest' }[a] || a;
}

/** État du déploiement, pour l'affichage. */
export function deployStatus(sim) {
  const d = sim.deploy;
  if (!d || !sim.params.reinforce) return null;
  return {
    police: { reste: d.policeLeft, engagee: d.policeOn,
              postes: postsFor(sim, 'police').length },
    armee: { reste: d.armyLeft, engagee: d.armyOn, colonnes: d.columns,
             bord: azimuthName(armyAzimuth(sim)),
             attente: d.armyOn && d.armyLeft > 0 ? Math.max(0, d.nextArmy) : null },
  };
}
