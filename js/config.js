/* ═══════════════════════════════════════════════════════
   config.js — toutes les constantes de réglage du moteur
   ═══════════════════════════════════════════════════════ */

export const CFG = {
  /* ── Grille de navigation ── */
  CELL: 2,                  // mètres par cellule
  MAX_ZONE_M: 4000,         // côté max d'une zone (garde-fou perfs)

  /* ── Boucle de simulation ── */
  TICK: 1 / 20,             // pas fixe : 20 Hz
  MAX_STEPS_PER_FRAME: 12,  // anti spirale de la mort

  /* ── Budget pathfinding (par tick) ── */
  PATH_BUDGET: 28,          // nb max de A* calculés par tick
  PATH_MAX_NODES: 30000,    // expansions max d'un A*
  PATH_REFRESH: 1.4,        // s entre deux recalculs pour une même entité

  /* ── Perception ── */
  LOS_REFRESH: 0.35,        // s entre deux tests de vision
  SENSE_REFRESH: 0.5,       // s entre deux acquisitions de cible

  /* ── Bruit (rayon d'attraction en m) ── */
  NOISE: {
    pistol: 130, rifle: 190, scream: 70,
    heli: 320, explosion: 550, crate: 90,
  },

  /* ── Estimation de population ── */
  POP: {
    /* m² de plancher BRUT par habitant : ~55 m² de logement + circulations,
       commerces en rez-de-chaussée et bureaux qui n'hébergent personne. */
    M2_PER_PERSON: 110,
    MAX_PER_BUILDING: 120,
    MIN_FOOTPRINT: 18,      // m² en dessous desquels un bâtiment est ignoré
    EMPTY_ZONE_DENSITY: 90, // civils/km² si aucun bâtiment (campagne)
  },

  /* ── Largeurs par défaut (m) pour les géométries linéaires OSM ── */
  WIDTH: {
    river: 22, stream: 5, canal: 12, ditch: 3, drain: 3,
    motorway: 18, trunk: 15, primary: 12, secondary: 10, tertiary: 8,
    residential: 7, unclassified: 6, service: 4, living_street: 6,
    footway: 2.5, path: 2, pedestrian: 5, track: 3, cycleway: 2.5,
    wall: 0.6, fence: 0.5, hedge: 1.2,
  },
};

/* Masques de bits de la grille (Uint16 : 11 drapeaux utilisés) */
export const T = {
  FREE:     0,
  BUILDING: 1 << 0,   // bloque déplacement + vue
  WATER:    1 << 1,   // bloque déplacement au sol
  WALL:     1 << 2,   // mur : bloque déplacement + vue
  FENCE:    1 << 3,   // clôture : bloque déplacement seulement
  ROAD:     1 << 4,   // circulable, bonus de vitesse à pied
  RUBBLE:   1 << 5,   // décombres : franchissable au ralenti
  BLOCKADE: 1 << 6,   // barrage : infranchissable en véhicule, escaladable à pied
  /* Natures de sol : franchissables, mais plus ou moins éprouvantes */
  FOREST:   1 << 7,   // bois, broussailles denses
  FIELD:    1 << 8,   // champs, prés, vignes, parcs
  ROUGH:    1 << 9,   // caillasse, sable, éboulis, lande
  MARSH:    1 << 10,  // zone humide : très pénible
  /* Ouvrages militaires */
  SANDBAG:  1 << 11,  // sacs de sable : infranchissable aux zombies
  WIRE:     1 << 12,  // barbelés : franchissables au ralenti, ça déchire
  MINED:    1 << 13,  // champ de mines : les vivants l'évitent, les zombies non
};
export const BLOCK_MOVE = T.BUILDING | T.WATER | T.WALL | T.FENCE;
export const BLOCK_SIGHT = T.BUILDING | T.WALL;
/**
 * Les sacs de sable arrêtent physiquement les zombies, mais les défenseurs
 * franchissent leur propre parapet — sans quoi une position fortifiée
 * couperait aussi la retraite des civils et scinderait la carte en deux.
 */
export const BLOCK_ZOMBIE = T.SANDBAG;
/* Un véhicule ne roule que sur la voirie ; tout ouvrage l'arrête net. */
export const BLOCK_DRIVE = BLOCK_MOVE | T.BLOCKADE | T.SANDBAG | T.WIRE | T.RUBBLE;

/* ── Fiches d'unités ─────────────────────────────────── */
export const KIND = { CIV: 0, POL: 1, MIL: 2, ZOM: 3 };

export const UNIT = {
  [KIND.CIV]: {
    name: 'Civil', color: '#ffd45e', radius: 0.42,
    speed: 1.35, run: 3.4, hp: 100,
    sight: 55, fov: 2.4, courage: 0.05,
  },
  [KIND.POL]: {
    name: 'Gendarme', color: '#4ea1ff', radius: 0.45,
    speed: 1.55, run: 3.3, hp: 110,
    sight: 90, fov: 2.6, courage: 0.55,
  },
  [KIND.MIL]: {
    name: 'Militaire', color: '#7ee787', radius: 0.46,
    speed: 1.5, run: 3.1, hp: 130,
    sight: 130, fov: 2.8, courage: 0.85,
  },
  [KIND.ZOM]: {
    name: 'Zombie', color: '#9d5cf0', radius: 0.44,
    speed: 0.8, run: 0.8, hp: 70,
    sight: 45, fov: 3.6, courage: 1,
    bite: { dps: 42, reach: 0.95, cooldown: 0.8 },
  },
};

/* ── Armes ───────────────────────────────────────────── */
/* `reserve` = cartouches hors chargeur. Dotation de référence d'un militaire :
   30 en chargeur + 270 en réserve = 300 cartouches, à reconstituer à la base,
   auprès d'un camion de ravitaillement ou par parachutage. */
export const WEAPON = {
  none:   null,
  pistol: { name:'Pistolet', dmg:26, rpm:220, mag:15,  reserve:105, range:45,  reload:2.2, spread:0.055, noise:'pistol', auto:false, hs:0.10 },
  smg:    { name:'PM',       dmg:24, rpm:750, mag:30,  reserve:270, range:70,  reload:2.6, spread:0.075, noise:'rifle',  auto:true,  hs:0.08 },
  rifle:  { name:'Fusil',    dmg:38, rpm:600, mag:30,  reserve:270, range:140, reload:2.9, spread:0.032, noise:'rifle',  auto:true,  hs:0.16 },
  shotgun:{ name:'Fusil à pompe', dmg:70, rpm:70, mag:6, reserve:54, range:28, reload:4.2, spread:0.13, noise:'rifle', auto:false, hs:0.22 },
  lmg:    { name:'Mitrailleuse', dmg:36, rpm:800, mag:100, reserve:500, range:160, reload:6.5, spread:0.06, noise:'rifle', auto:true, hs:0.10 },
  /* Pièce automatique sur affût : elle puise dans la dotation de l'ouvrage,
     pas dans le chargeur du servant. */
  hmg:    { name:'Pièce automatique', dmg:52, rpm:600, mag:9999, reserve:0, range:210, reload:0, spread:0.03, noise:'rifle', auto:true, hs:0.14 },
};

/* ── Véhicules ───────────────────────────────────────
   Ils ne circulent que sur la voirie OSM. `len` sert au rendu et à
   l'écrasement des zombies, `seats` inclut le conducteur. */
export const VEHICLE = {
  car:    { name:'Voiture',  seats:4,  speed:15, accel:5.5, brake:11, turn:2.2, half:2.1, wide:0.9, hp:200, faction:'civ', color:'#c9d4e0' },
  van:    { name:'Fourgon',  seats:9,  speed:13, accel:4.0, brake:9,  turn:1.7, half:2.7, wide:1.1, hp:300, faction:'mil', color:'#5c6b4a' },
  truck:  { name:'Camion',   seats:18, speed:11, accel:3.0, brake:8,  turn:1.3, half:3.7, wide:1.3, hp:480, faction:'mil', color:'#4a5540' },
  supply: { name:'Ravitaillement', seats:4, speed:11, accel:3.0, brake:8, turn:1.3, half:3.7, wide:1.3, hp:420, faction:'mil', color:'#6b5a2f', ammo:9000 },
};

/* ── Escouades ───────────────────────────────────────
   Les combattants ne raisonnent plus en individus : une escouade porte
   l'ordre, ses membres tiennent une formation autour du chef. */
export const SQUAD = {
  milSize: 6,          // effectif visé d'une escouade militaire
  polSize: 3,          // …et d'une patrouille de gendarmerie
  spacing: 7,          // mètres entre deux équipiers en formation
  leash: 55,           // au-delà, un équipier rompt le contact et rejoint
  regroup: 26,         // distance à partir de laquelle on se resserre
  lowAmmo: 60,         // cartouches restantes déclenchant un ravitaillement
  escortRadius: 45,    // rayon de collecte des civils à escorter
};

/* ── Base, barrages, fortification ───────────────────── */
export const BASE = {
  radius: 70,
  resupplyRate: 220,   // cartouches par seconde et par soldat
  healRate: 6,         // points de vie par seconde
};
export const BLOCKADE = {
  buildTime: 20,       // secondes de mise en place
  halfWidth: 11,       // demi-largeur du barrage en travers de la route
  climbCost: 3.5,      // surcoût de franchissement à pied
};

/* ── Ouvrages de campagne ────────────────────────────
   Sacs de sable, barbelés et pièce automatique. Un ouvrage se construit,
   s'use sous les coups et finit par céder. */
export const FORT = {
  sandbagHp: 900,       // résistance du parapet d'un barrage
  baseHp: 2600,         // …et de l'enceinte de la base
  wireBand: 7,          // largeur de la nappe de barbelés au-delà du parapet
  /* Dégâts par seconde à un zombie empêtré. À régler bas : la nappe fait
     7 m et se traverse en ~9 s, si bien que 26 dps tuait absolument tout et
     rendait le parapet décoratif. Le barbelé doit retenir sous le feu, pas
     tuer à lui seul. */
  wireDps: 7,
  clawDps: 34,          // ce qu'un zombie arrache au parapet, par seconde
  mgAmmo: 1200,         // dotation d'une pièce automatique
  /* Réalimentation d'une pièce à la base, en coups par seconde. Doit rester
     NETTEMENT sous la cadence de tir (10 coups/s) : sinon la dotation ne
     descend jamais et le décompte de munitions ne veut plus rien dire. */
  mgRebuild: 3,
  postRange: 26,        // un combattant à cette distance sert la pièce
  baseBuildTime: 45,    // secondes-homme pour ceinturer la base
  baseRing: 4,          // épaisseur du parapet autour de la base
};

/* ── Montée en puissance des forces ──────────────────
   Les effectifs n'apparaissent plus au coup d'envoi : les premiers morts
   font sortir les patrouilles des postes, puis l'armée se déploie depuis
   un bord par colonnes successives. */
export const DEPLOY = {
  policeInterval: 11,   // secondes entre deux patrouilles qui sortent
  policeTeamMin: 2,     // une patrouille, c'est deux hommes…
  policeTeamMax: 4,     // …jusqu'à quatre
  armyDelay: 50,        // délai de mise en route après la décision
  /* Cadence des colonnes. Mesurée : à 40 s et 5-9 hommes, le déploiement
     s'achevait bien après que la ville soit tombée. */
  armyInterval: 28,
  columnMin: 7,
  columnMax: 12,
};

/* ── Instinct de horde ───────────────────────────────
   Attirance des zombies vers les vivants, en plus de la vue et de l'ouïe.
   Le champ est calculé sur la maille de la carte de menace. */
export const HORDE = {
  refresh: 1.5,         // secondes entre deux recalculs du champ
  lambda: 115,          // distance de demi-extinction du signal, en mètres
  hotCells: 140,        // foyers peuplés retenus dans la somme
  indoorWeight: 0.45,   // un abri atténue l'odeur sans la masquer
  patience: 95,         // secondes de jeûne pour atteindre l'instinct maximal
  /* Rayons d'échantillonnage du gradient : repu on suit la pente de proche
     en proche, affamé on sonde loin pour accrocher un gros foyer par-dessus
     un creux du champ. Ce n'est PAS la portée de détection — celle-ci est
     fixée par le seuil ci-dessous. */
  nearSense: 70,
  farSense: 620,
  /* Exigence de signal à ventre plein, en multiples du seuil de jeûne. Le
     champ étant global, sans ce facteur un zombie repu flairerait une foule
     à l'autre bout de la carte : c'est lui, et non le rayon, qui traduit
     « un long moment sans trouver de survivant ». */
  satiety: 60,
  margin: 1.05,         // gain minimal exigé pour changer de cap
  /* Seuil ABSOLU de perception, exprimé en « équivalents-personnes » reçus.
     Il doit rester absolu : un seuil relatif au foyer le plus fort donnerait
     la même portée de détection à un isolé qu'à une foule, et le nombre
     n'attirerait plus. Avec λ=115 m, 0,25 se traduit par ~200 m pour une
     personne seule et ~1,8 km pour soixante. */
  floor: 0.25,
  recommit: 4.5,        // secondes avant de réévaluer son cap
  speed: 0.74,          // allure en marche d'approche (× vitesse de base)
  relayStep: 42,        // longueur du relais visé quand il faut un vrai chemin
};

/* Champ de mines : posé par les militaires, évité par les vivants. */
export const MINEFIELD = {
  radius: 34,
  charges: 26,          // nombre d'explosions avant épuisement
  blast: 13,            // rayon d'une détonation
  damage: 260,
  armTime: 8,           // secondes avant armement
  triggerChance: 0.55,  // probabilité qu'un pas déclenche une mine
};

/* Frappe au napalm : nappe de feu persistante. */
export const NAPALM = {
  radius: 55,
  delay: 9,
  burnTime: 26,         // durée de la nappe
  dps: 95,              // dégâts par seconde dans le feu
  spread: 4,            // nombre de foyers composant la nappe
};
export const FORTIFY = {
  rate: 0.055,         // niveau gagné par seconde et par occupant actif
  max: 3,
  breachPerLevel: 9,   // secondes d'effraction ajoutées par niveau
  windowRange: 34,     // portée de tir depuis une fenêtre
};

/* Carte de menace : grille grossière servant à juger si un secteur est sûr */
export const THREAT = { cell: 32, decay: 0.82, refresh: 1.0, radius: 1 };

/* ── Pénibilité du terrain ───────────────────────────
   Une seule valeur par cellule résume le coût du sol : 1 = terrain neutre.
   Elle sert à la fois à la vitesse, à la fatigue et au pathfinding, ce qui
   garantit que les survivants empruntent réellement les itinéraires qu'ils
   trouvent les moins coûteux. */
export const GROUND = {
  road: 0.85,        // bitume : on y court plus vite et on s'y fatigue moins
  neutral: 1,        // sol nu, cour, place
  field: 1.3,        // champs, prés, vignes : labours et hautes herbes
  forest: 1.75,      // sous-bois : branches, ronces, racines
  rough: 1.9,        // caillasse, sable, éboulis
  marsh: 2.4,        // zone humide
  rubble: 2.0,       // décombres après une frappe
  blockade: 3.5,     // franchissement d'un barrage
  sandbag: 4.0,      // on enjambe son propre parapet
  wire: 3.2,         // barbelés : on s'y reprend à deux fois
  /* Un champ de mines n'est pas pénible, il est mortel : le coût est là pour
     que les vivants le contournent au pathfinding. Les zombies l'ignorent. */
  minedPathCost: 40,
  /* Pente : chaque point de pourcentage ajoute ce coût (10 % ≈ +25 %). */
  slopePerPercent: 0.025,
  maxSlope: 45,      // au-delà, on plafonne
  /* Les zombies subissent le terrain, mais bien moins : ils ne contournent
     rien et ne se ménagent pas. */
  zombieShare: 0.4,
  /* …et n'en tiennent presque aucun compte pour choisir leur chemin. */
  zombiePathShare: 0.15,
};

/* ── Endurance ───────────────────────────────────────
   Réservée aux vivants. Courir la consomme d'autant plus vite que le sol est
   pénible ; marcher ou s'arrêter la reconstitue après un temps de souffle. */
export const STAMINA = {
  /* Calibré pour ~35 s de course soutenue sur terrain neutre, ~15 s en
     sous-bois pentu. Une allure de 12 km/h est un footing, pas un sprint :
     des valeurs plus sévères mettaient les deux tiers de la population à
     l'arrêt en permanence. */
  drainRun: 0.028,      // par seconde de course sur terrain neutre
  recover: 0.045,       // par seconde de récupération
  recoverDelay: 1.5,    // secondes de marche avant que la récupération démarre
  exhausted: 0.04,      // en dessous : impossible de courir
  recovered: 0.35,      // au-dessus : on peut repartir
  blownSpeed: 0.75,     // vitesse (× marche) quand on est à bout de souffle
  fitness: { civ: 1, pol: 0.78, mil: 0.62 },  // multiplicateur de consommation
};

/* ── Commandant ──────────────────────────────────────
   Tant qu'il est en vie, il coordonne les forces : il établit la base,
   déclenche les évacuations, ordonne barrages et frappes. S'il tombe, les
   escouades retombent sur leur seule initiative. */
export const COMMANDER = {
  hp: 150,
  think: 5,            // secondes entre deux décisions
  logMax: 60,          // lignes conservées dans le journal
  /* Dotations initiales et cadence de reconstitution (secondes) */
  assets: {
    heli:   { max: 2, reload: 200 },
    strike: { max: 3, reload: 260 },
    drop:   { max: 4, reload: 140 },
    napalm: { max: 2, reload: 420 },
    mines:  { max: 3, reload: 200 },
  },
  /* Seuils de doctrine */
  baseMinOpen: 0.55,         // dégagement minimal exigé pour asseoir la base
  napalmMinZombies: 26,      // le napalm, c'est pour les hordes
  strikeMinZombies: 14,      // densité minimale pour justifier une frappe
  strikeSafeRadius: 70,      // aucun ami ni civil à moins de ça
  evacMinCivilians: 12,      // groupe justifiant un hélicoptère
  lowAmmoDrop: 90,           // cartouches/homme déclenchant un largage
  baseMaxThreat: 1.5,        // menace tolérée à l'emplacement de la base
};

/* Compétence de tir par type d'unité (0..1) */
export const SKILL = { [KIND.CIV]: 0.32, [KIND.POL]: 0.68, [KIND.MIL]: 0.88 };

/* ── États d'IA ──────────────────────────────────────── */
export const ST = {
  IDLE:0, WANDER:1, FLEE:2, SEEK:3, ATTACK:4, PATROL:5,
  INDOOR:6, BOARD:7, EVACUATED:8, DOWNED:9, TURNING:10,
  FEED:11, GOTO:12, DEAD:13, RESUPPLY:14,
  FORMUP:15,     // rejoint sa place dans la formation
  ESCORT:16,     // encadre un groupe de civils
  BUILD:17,      // met en place un barrage
  GARRISON:18,   // tient la base
  DRIVING:19,    // au volant
  ABOARD:20,     // passager d'un véhicule
  BOARDVEH:21,   // rejoint un véhicule pour y monter
  FOLLOW:22,     // civil suivant une escorte
};

/* Ordres transmis à une escouade */
export const ORDER = {
  PATROL:'patrol', ESCORT:'escort', BLOCKADE:'blockade',
  GARRISON:'garrison', RESUPPLY:'resupply', SWEEP:'sweep',
};
