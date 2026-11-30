/* ═══════════════════════════════════════════════════════
   grid.js — grille de navigation
   Rasterise les polygones/lignes OSM en cellules typées,
   fournit les tests de collision, de vision et de voisinage.
   ═══════════════════════════════════════════════════════ */

import { CFG, T, BLOCK_MOVE, BLOCK_SIGHT, BLOCK_DRIVE, BLOCK_ZOMBIE, GROUND } from './config.js';
import { clamp } from './geo.js';

const NDX = [1, -1, 0, 0, 1, 1, -1, -1];
const NDY = [0, 0, 1, -1, 1, -1, 1, -1];

export class Grid {
  constructor(frame, cell = CFG.CELL) {
    this.frame = frame;
    this.cell = cell;
    this.w = Math.max(1, Math.ceil(frame.width  / cell));
    this.h = Math.max(1, Math.ceil(frame.height / cell));
    this.n = this.w * this.h;
    /* 16 bits : il y a plus de huit natures de sol à distinguer. */
    this.flags = new Uint16Array(this.n);
    /* Pente en pourcentage, remplie depuis un modèle d'élévation si disponible. */
    this.slope = new Uint8Array(this.n);
    this.hasRelief = false;
    this.version = 0;           // incrémenté à chaque modif → invalide les flow-fields
  }

  idx(cx, cy) { return cy * this.w + cx; }
  cx(x) { return (x / this.cell) | 0; }
  cy(y) { return (y / this.cell) | 0; }
  inBounds(cx, cy) { return cx >= 0 && cy >= 0 && cx < this.w && cy < this.h; }

  flagAt(x, y) {
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return T.BUILDING; // hors zone = mur
    return this.flags[cy * this.w + cx];
  }

  /** Déplacement possible en (x,y) monde ? */
  walkable(x, y) { return (this.flagAt(x, y) & BLOCK_MOVE) === 0; }

  /** Idem pour un zombie : un parapet de sacs de sable l'arrête net. */
  walkableZ(x, y) { return (this.flagAt(x, y) & (BLOCK_MOVE | BLOCK_ZOMBIE)) === 0; }

  /**
   * Proportion de terrain dégagé autour de (x,y) : 1 = esplanade nue,
   * 0 = tissu bâti serré ou sous-bois. Un stade, une pelouse ou un champ
   * ressortent en tête, ce qui en fait les meilleurs emplacements de base.
   * @returns {{open:number, flat:number}} dégagement et platitude (0→1)
   */
  openness(x, y, r) {
    const c = this.cell, step = Math.max(1, Math.round(3 / c));
    let total = 0, libre = 0, pente = 0;
    const cx0 = clamp(Math.floor((x - r) / c), 0, this.w - 1);
    const cx1 = clamp(Math.ceil((x + r) / c), 0, this.w - 1);
    const cy0 = clamp(Math.floor((y - r) / c), 0, this.h - 1);
    const cy1 = clamp(Math.ceil((y + r) / c), 0, this.h - 1);
    const r2 = r * r;
    for (let cy = cy0; cy <= cy1; cy += step) {
      const py = (cy + 0.5) * c, row = cy * this.w;
      for (let cx = cx0; cx <= cx1; cx += step) {
        const px = (cx + 0.5) * c;
        if ((px - x) ** 2 + (py - y) ** 2 > r2) continue;
        total++;
        const f = this.flags[row + cx];
        if (f & (BLOCK_MOVE | T.FOREST)) continue;
        libre++;
        pente += this.slope ? this.slope[row + cx] : 0;
      }
    }
    if (!total) return { open: 0, flat: 0 };
    return {
      open: libre / total,
      flat: libre ? clamp(1 - (pente / libre) / 40, 0, 1) : 0,
    };
  }

  /** Y a-t-il un ouvrage franchissable seulement par les vivants ici ? */
  sandbagAt(x, y) { return (this.flagAt(x, y) & T.SANDBAG) !== 0; }

  /**
   * Un parapet est-il au contact, dans n'importe quelle direction ?
   * Sert à distinguer un zombie qui bute sur un ouvrage d'un zombie
   * simplement coincé contre un mur de maison.
   */
  sandbagNear(x, y, r = 3) {
    if (this.sandbagAt(x, y)) return true;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * 6.283;
      if (this.sandbagAt(x + Math.cos(a) * r, y + Math.sin(a) * r)) return true;
    }
    return false;
  }
  cellWalkable(cx, cy) {
    if (!this.inBounds(cx, cy)) return false;
    return (this.flags[cy * this.w + cx] & BLOCK_MOVE) === 0;
  }
  cellOpaque(cx, cy) {
    if (!this.inBounds(cx, cy)) return true;
    return (this.flags[cy * this.w + cx] & BLOCK_SIGHT) !== 0;
  }

  /* ══ Pénibilité du sol ════════════════════════════════
     `diff` résume en une valeur (×64, en entier) le coût de chaque cellule :
     nature du sol et pente combinées. Une seule table alimente la vitesse, la
     fatigue et le pathfinding — sans quoi les survivants emprunteraient des
     itinéraires « économiques » sur le papier mais épuisants en pratique. */
  ensureDifficulty() {
    if (this.diff && this.diffVersion === this.version) return;
    if (!this.diff) this.diff = new Uint8Array(this.n);
    const d = this.diff, fl = this.flags, sl = this.slope;
    let sum = 0, free = 0;
    for (let i = 0; i < this.n; i++) {
      const f = fl[i];
      let c;
      if (f & T.SANDBAG)     c = GROUND.sandbag;
      else if (f & T.WIRE)   c = GROUND.wire;
      else if (f & T.BLOCKADE) c = GROUND.blockade;
      else if (f & T.RUBBLE) c = GROUND.rubble;
      else if (f & T.ROAD)   c = GROUND.road;   // la voirie prime sur la nature du sol
      else if (f & T.MARSH)  c = GROUND.marsh;
      else if (f & T.ROUGH)  c = GROUND.rough;
      else if (f & T.FOREST) c = GROUND.forest;
      else if (f & T.FIELD)  c = GROUND.field;
      else c = GROUND.neutral;
      /* La pente s'ajoute partout, y compris sur la route. */
      if (sl[i]) c += Math.min(sl[i], GROUND.maxSlope) * GROUND.slopePerPercent;
      d[i] = Math.min(255, Math.round(c * 64));
      if ((f & BLOCK_MOVE) === 0) { sum += c; free++; }
    }
    /* Pénibilité typique du terrain praticable. Elle sert à calibrer
       l'heuristique de l'A* : une heuristique calée sur le coût d'une route
       est très mal informée dans une forêt, et l'A* y explore alors un disque
       énorme. */
    this.meanDiff = free ? sum / free : 1;
    this.diffVersion = this.version;
  }

  /** Coût du sol en (x,y) : 1 = neutre. */
  difficulty(x, y) {
    this.ensureDifficulty();
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (!this.inBounds(cx, cy)) return 1;
    return this.diff[cy * this.w + cx] / 64;
  }

  /**
   * Multiplicateur de vitesse. Les zombies subissent le terrain, mais
   * seulement pour une fraction : ils ne se ménagent pas et ne contournent rien.
   */
  speedMul(x, y, zombie = false) {
    const c = this.difficulty(x, y);
    return 1 / (zombie ? 1 + (c - 1) * GROUND.zombieShare : c);
  }

  /* ── Ligne de vue (Bresenham sur cellules) ───────────── */
  hasLOS(x0, y0, x1, y1) {
    const c = this.cell;
    let cx = (x0 / c) | 0, cy = (y0 / c) | 0;
    const ex = (x1 / c) | 0, ey = (y1 / c) | 0;
    let dx = Math.abs(ex - cx), dy = Math.abs(ey - cy);
    const sx = cx < ex ? 1 : -1, sy = cy < ey ? 1 : -1;
    let err = dx - dy, guard = dx + dy + 2;
    while (guard-- > 0) {
      if (cx === ex && cy === ey) return true;
      const e2 = err << 1;
      if (e2 > -dy) { err -= dy; cx += sx; }
      if (e2 <  dx) { err += dx; cy += sy; }
      if (cx === ex && cy === ey) return true;
      if (this.cellOpaque(cx, cy)) return false;
    }
    return true;
  }

  /* ══ Composantes connexes ═════════════════════════════
     Un tissu urbain dense contient des cours fermées et des impasses
     ceinturées de murs. Les indexer une fois permet :
       • de rejeter en O(1) un trajet vers une zone inatteignable
         (sinon chaque tentative coûte des milliers d'expansions A*) ;
       • de ne jamais faire apparaître d'unité dans une poche isolée.
     ═════════════════════════════════════════════════════ */
  /** Remplissage par diffusion générique : `passable(i)` définit le réseau. */
  _components(passable) {
    const n = this.n, W = this.w, H = this.h;
    const comp = new Int32Array(n).fill(-1);
    const sizes = [];
    const stack = new Int32Array(n);
    let nc = 0;
    for (let i = 0; i < n; i++) {
      if (comp[i] !== -1 || !passable(i)) continue;
      let sp = 0, size = 0;
      comp[i] = nc; stack[sp++] = i;
      while (sp) {
        const c = stack[--sp]; size++;
        const cx = c % W, cy = (c / W) | 0;
        for (let d = 0; d < 8; d++) {
          const nx = cx + NDX[d], ny = cy + NDY[d];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (comp[ni] !== -1 || !passable(ni)) continue;
          /* pas de passage en diagonale entre deux angles bloqués */
          if (d >= 4 && (!passable(cy * W + nx) || !passable(ny * W + cx))) continue;
          comp[ni] = nc; stack[sp++] = ni;
        }
      }
      sizes.push(size); nc++;
    }
    let main = 0;
    for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[main]) main = i;
    return { comp, sizes, main: sizes.length ? main : -1 };
  }

  ensureComponents() {
    if (this.comp && this.compVersion === this.version) return;
    const r = this._components(i => (this.flags[i] & BLOCK_MOVE) === 0);
    this.comp = r.comp;
    this.compSizes = r.sizes;
    this.mainComp = r.main;
    this.compVersion = this.version;
  }

  /** Composantes du réseau routier : un véhicule ne quitte jamais la voirie. */
  ensureRoadComponents() {
    if (this.rComp && this.rCompVersion === this.version) return;
    const r = this._components(i => {
      const f = this.flags[i];
      return (f & T.ROAD) !== 0 && (f & BLOCK_DRIVE) === 0;
    });
    this.rComp = r.comp;
    this.rCompSizes = r.sizes;
    this.mainRoad = r.main;
    this.rCompVersion = this.version;
  }

  /* ── Circulation ─────────────────────────────────────── */
  driveable(x, y) {
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (!this.inBounds(cx, cy)) return false;
    const f = this.flags[cy * this.w + cx];
    return (f & T.ROAD) !== 0 && (f & BLOCK_DRIVE) === 0;
  }
  roadCompAt(x, y) {
    this.ensureRoadComponents();
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (!this.inBounds(cx, cy)) return -1;
    return this.rComp[cy * this.w + cx];
  }
  onMainRoad(x, y) { return this.roadCompAt(x, y) === this.mainRoad; }

  /** Cellule de voirie principale la plus proche (garage, point de dépose…). */
  nearestRoad(x, y, maxRing = 60) {
    this.ensureRoadComponents();
    const main = this.mainRoad;
    let cx = clamp((x / this.cell) | 0, 0, this.w - 1);
    let cy = clamp((y / this.cell) | 0, 0, this.h - 1);
    if (this.rComp[cy * this.w + cx] === main) return { x, y };
    for (let r = 1; r <= maxRing; r++) {
      for (let i = -r; i <= r; i++) {
        const cand = [[cx + i, cy - r], [cx + i, cy + r], [cx - r, cy + i], [cx + r, cy + i]];
        for (const [ax, ay] of cand) {
          if (!this.inBounds(ax, ay)) continue;
          if (this.rComp[ay * this.w + ax] === main)
            return { x: (ax + 0.5) * this.cell, y: (ay + 0.5) * this.cell };
        }
      }
    }
    return null;
  }

  /**
   * Pose ou retire un drapeau sur une couronne (r0 → r1).
   * `require` restreint aux cellules portant déjà ce masque (0 = partout),
   * et l'on ne peint jamais sur du bâti ou de l'eau.
   * @returns {number} nombre de cellules touchées
   */
  paintRing(x, y, r0, r1, flag, { require = 0, clear = false } = {}) {
    const c = this.cell, r1s = r1 * r1, r0s = r0 * r0;
    const cx0 = clamp(Math.floor((x - r1) / c), 0, this.w - 1);
    const cx1 = clamp(Math.ceil((x + r1) / c), 0, this.w - 1);
    const cy0 = clamp(Math.floor((y - r1) / c), 0, this.h - 1);
    const cy1 = clamp(Math.ceil((y + r1) / c), 0, this.h - 1);
    let n = 0;
    for (let cy = cy0; cy <= cy1; cy++) {
      const py = (cy + 0.5) * c, row = cy * this.w;
      for (let cx = cx0; cx <= cx1; cx++) {
        const px = (cx + 0.5) * c;
        const d2 = (px - x) ** 2 + (py - y) ** 2;
        if (d2 > r1s || d2 < r0s) continue;
        const i = row + cx;
        if (clear) {
          if (this.flags[i] & flag) { this.flags[i] &= ~flag; n++; }
          continue;
        }
        if (this.flags[i] & BLOCK_MOVE) continue;
        if (require && !(this.flags[i] & require)) continue;
        this.flags[i] |= flag; n++;
      }
    }
    if (n) this.version++;
    return n;
  }

  /** Pose un barrage en travers de la route autour de (x,y). */
  addBlockade(x, y, halfWidth) {
    const c = this.cell, r2 = halfWidth * halfWidth;
    const cx0 = clamp(Math.floor((x - halfWidth) / c), 0, this.w - 1);
    const cx1 = clamp(Math.ceil((x + halfWidth) / c), 0, this.w - 1);
    const cy0 = clamp(Math.floor((y - halfWidth) / c), 0, this.h - 1);
    const cy1 = clamp(Math.ceil((y + halfWidth) / c), 0, this.h - 1);
    let n = 0;
    for (let cy = cy0; cy <= cy1; cy++) {
      const py = (cy + 0.5) * c, row = cy * this.w;
      for (let cx = cx0; cx <= cx1; cx++) {
        const px = (cx + 0.5) * c;
        if ((px - x) ** 2 + (py - y) ** 2 > r2) continue;
        if (!(this.flags[row + cx] & T.ROAD)) continue;      // uniquement sur la voirie
        if (this.flags[row + cx] & BLOCK_MOVE) continue;
        this.flags[row + cx] |= T.BLOCKADE; n++;
      }
    }
    if (n) this.version++;
    return n;
  }
  removeBlockade(x, y, halfWidth) {
    const c = this.cell, r2 = halfWidth * halfWidth;
    const cx0 = clamp(Math.floor((x - halfWidth) / c), 0, this.w - 1);
    const cx1 = clamp(Math.ceil((x + halfWidth) / c), 0, this.w - 1);
    const cy0 = clamp(Math.floor((y - halfWidth) / c), 0, this.h - 1);
    const cy1 = clamp(Math.ceil((y + halfWidth) / c), 0, this.h - 1);
    let n = 0;
    for (let cy = cy0; cy <= cy1; cy++) {
      const py = (cy + 0.5) * c, row = cy * this.w;
      for (let cx = cx0; cx <= cx1; cx++) {
        const px = (cx + 0.5) * c;
        if ((px - x) ** 2 + (py - y) ** 2 > r2) continue;
        if (this.flags[row + cx] & T.BLOCKADE) { this.flags[row + cx] &= ~T.BLOCKADE; n++; }
      }
    }
    if (n) this.version++;
    return n;
  }

  compAt(x, y) {
    this.ensureComponents();
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (!this.inBounds(cx, cy)) return -1;
    return this.comp[cy * this.w + cx];
  }
  inMainComponent(x, y) { return this.compAt(x, y) === this.mainComp; }

  /** Cellule libre la plus proche appartenant à la zone principale. */
  nearestFreeMain(x, y, maxRing = 80) {
    this.ensureComponents();
    const main = this.mainComp;
    let cx = clamp((x / this.cell) | 0, 0, this.w - 1);
    let cy = clamp((y / this.cell) | 0, 0, this.h - 1);
    if (this.inBounds(cx, cy) && this.comp[cy * this.w + cx] === main) return { x, y };
    for (let r = 1; r <= maxRing; r++) {
      for (let i = -r; i <= r; i++) {
        const cand = [[cx + i, cy - r], [cx + i, cy + r], [cx - r, cy + i], [cx + r, cy + i]];
        for (const [ax, ay] of cand) {
          if (!this.inBounds(ax, ay)) continue;
          if (this.comp[ay * this.w + ax] === main)
            return { x: (ax + 0.5) * this.cell, y: (ay + 0.5) * this.cell };
        }
      }
    }
    return null;
  }

  /* ── Recherche de la cellule libre la plus proche ─────── */
  nearestFree(x, y, maxRing = 40) {
    let cx = clamp((x / this.cell) | 0, 0, this.w - 1);
    let cy = clamp((y / this.cell) | 0, 0, this.h - 1);
    if (this.cellWalkable(cx, cy)) return { x, y };
    for (let r = 1; r <= maxRing; r++) {
      for (let i = -r; i <= r; i++) {
        const cand = [[cx + i, cy - r], [cx + i, cy + r], [cx - r, cy + i], [cx + r, cy + i]];
        for (const [ax, ay] of cand) {
          if (this.cellWalkable(ax, ay))
            return { x: (ax + 0.5) * this.cell, y: (ay + 0.5) * this.cell };
        }
      }
    }
    return null;
  }

  /* ═══ Rasterisation ═══════════════════════════════════ */

  /** Remplit un polygone (scanline, règle even-odd). pts en mètres. */
  fillPolygon(pts, flag) {
    const c = this.cell, N = pts.length;
    if (N < 3) return;
    let minY = Infinity, maxY = -Infinity;
    for (const p of pts) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    let y0 = clamp(Math.floor(minY / c), 0, this.h - 1);
    let y1 = clamp(Math.ceil(maxY / c),  0, this.h - 1);
    const xs = [];
    for (let cy = y0; cy <= y1; cy++) {
      const sy = (cy + 0.5) * c;
      xs.length = 0;
      for (let i = 0, j = N - 1; i < N; j = i++) {
        const a = pts[j], b = pts[i];
        if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy))
          xs.push(a.x + (sy - a.y) / (b.y - a.y) * (b.x - a.x));
      }
      if (!xs.length) continue;
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        let cxa = Math.floor(xs[k] / c), cxb = Math.ceil(xs[k + 1] / c) - 1;
        if (cxb < cxa) cxb = cxa;                       // polygone très fin
        cxa = clamp(cxa, 0, this.w - 1); cxb = clamp(cxb, 0, this.w - 1);
        const row = cy * this.w;
        for (let cx = cxa; cx <= cxb; cx++) this.flags[row + cx] |= flag;
      }
    }
    this.version++;
  }

  /** Trace une polyligne épaisse (capsules successives). */
  strokeLine(pts, width, flag) {
    const r = Math.max(this.cell * 0.5, width / 2);
    for (let i = 1; i < pts.length; i++) this.capsule(pts[i - 1], pts[i], r, flag);
    this.version++;
  }

  capsule(a, b, r, flag) {
    const c = this.cell;
    const minX = Math.min(a.x, b.x) - r, maxX = Math.max(a.x, b.x) + r;
    const minY = Math.min(a.y, b.y) - r, maxY = Math.max(a.y, b.y) + r;
    const cx0 = clamp(Math.floor(minX / c), 0, this.w - 1);
    const cx1 = clamp(Math.ceil(maxX / c),  0, this.w - 1);
    const cy0 = clamp(Math.floor(minY / c), 0, this.h - 1);
    const cy1 = clamp(Math.ceil(maxY / c),  0, this.h - 1);
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1e-9;
    const r2 = r * r;
    for (let cy = cy0; cy <= cy1; cy++) {
      const py = (cy + 0.5) * c, row = cy * this.w;
      for (let cx = cx0; cx <= cx1; cx++) {
        const px = (cx + 0.5) * c;
        let t = ((px - a.x) * dx + (py - a.y) * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = a.x + t * dx - px, qy = a.y + t * dy - py;
        if (qx * qx + qy * qy <= r2) this.flags[row + cx] |= flag;
      }
    }
  }

  /** Disque (explosions : retire les bâtiments, pose des décombres). */
  demolish(x, y, radius) {
    const c = this.cell, r2 = radius * radius;
    const cx0 = clamp(Math.floor((x - radius) / c), 0, this.w - 1);
    const cx1 = clamp(Math.ceil((x + radius) / c),  0, this.w - 1);
    const cy0 = clamp(Math.floor((y - radius) / c), 0, this.h - 1);
    const cy1 = clamp(Math.ceil((y + radius) / c),  0, this.h - 1);
    let touched = false;
    for (let cy = cy0; cy <= cy1; cy++) {
      const py = (cy + 0.5) * c, row = cy * this.w;
      for (let cx = cx0; cx <= cx1; cx++) {
        const px = (cx + 0.5) * c;
        if ((px - x) ** 2 + (py - y) ** 2 > r2) continue;
        const f = this.flags[row + cx];
        if (f & (T.BUILDING | T.WALL | T.FENCE)) {
          this.flags[row + cx] = (f & ~(T.BUILDING | T.WALL | T.FENCE)) | T.RUBBLE;
          touched = true;
        }
      }
    }
    if (touched) this.version++;
    return touched;
  }
}
