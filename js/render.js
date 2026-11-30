/* ═══════════════════════════════════════════════════════
   render.js — rendu Canvas 2D par-dessus la carte Leaflet
   Projection : origine du repère monde → point conteneur
   Leaflet, échelle uniforme px/m (valable localement en
   Web Mercator).
   ═══════════════════════════════════════════════════════ */

import { KIND, ST, T, UNIT, WEAPON, BLOCK_MOVE, THREAT, FORT } from './config.js';
import { buildSprites, spriteFor, spriteForVehicle } from './sprites.js';

/* Un humain mesure moins d'un mètre de large : à l'échelle métrique exacte il
   occupe ~1 px au zoom 17, autrement dit il est invisible. Les sprites sont
   donc dessinés comme des pions de carte — jamais en dessous de cette taille —
   et ne repassent à l'échelle réelle qu'une fois très zoomé. */
const MIN_SPRITE_PX = 4.4;
const MIN_CORPSE_PX = 2.8;
/* En dessous de cette échelle (px/m) on ne dessine plus que des points colorés :
   la zone entière tient dans quelques centaines de pixels. */
const TINY_SCALE = 0.25;

export class Renderer {
  constructor(canvas, map, sim) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.map = map;
    this.sim = sim;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.W = 0; this.H = 0;
    this.S = buildSprites();
    this.opts = { terrain: false, los: false, paths: false, bars: true, blood: true, lure: false, spriteScale: 1 };
    this.terrainCache = null;
    this.terrainVersion = -1;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    /* La taille du canvas doit suivre sa boîte CSS quoi qu'il arrive : mise en
       page pas encore stabilisée au démarrage, feuille de style arrivée en
       retard, panneau replié, rotation d'écran… Sans cet observateur, une
       mesure fausse au premier rendu restait figée pour toute la session. */
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(this.cv);
    }
  }

  resize() {
    const w = this.cv.clientWidth, h = this.cv.clientHeight;
    if (!w || !h) return;                      // élément pas encore mesurable
    if (w === this.W && h === this.H) return;  // rien n'a bougé
    this.cv.width = Math.round(w * this.dpr);
    this.cv.height = Math.round(h * this.dpr);
    this.W = w; this.H = h;
  }

  /**
   * Met à jour origine + échelle depuis l'état courant de la carte.
   * On cale la projection sur les deux coins opposés de la zone plutôt que sur
   * une échelle déduite de 100 m : le repère monde est équirectangulaire alors
   * que la carte est en Mercator, et l'écart atteignait 0,5 % — soit près de
   * 30 px de décalage entre un personnage et son bâtiment sur une zone de 4 km.
   * Ancrer les coins rend l'erreur nulle aux bords et négligeable au milieu.
   */
  syncProjection() {
    const s = this.sim;
    if (!s.frame) return false;
    const f = s.frame;
    const nw = this.map.latLngToContainerPoint(L.latLng(f.b.north, f.b.west));
    const se = this.map.latLngToContainerPoint(L.latLng(f.b.south, f.b.east));
    this.ox = nw.x; this.oy = nw.y;
    this.kx = (se.x - nw.x) / f.width;        // pixels par mètre, en x
    this.ky = (se.y - nw.y) / f.height;       // …et en y
    this.k = this.kx;                         // échelle de référence des tailles
    return this.kx > 0 && this.ky > 0;
  }

  px(x) { return this.ox + x * this.kx; }
  py(y) { return this.oy + y * this.ky; }

  /** Rectangle monde visible (avec marge). */
  viewport() {
    const mx = 60 / this.kx, my = 60 / this.ky;
    return {
      x0: (-this.ox) / this.kx - mx, y0: (-this.oy) / this.ky - my,
      x1: (this.W - this.ox) / this.kx + mx, y1: (this.H - this.oy) / this.ky + my,
    };
  }

  draw() {
    const ctx = this.ctx, s = this.sim;
    if (!this.W || !this.H) { this.resize(); if (!this.W) return; }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (!s.ready || !this.syncProjection()) return;

    const k = this.k, vp = this.viewport();
    const vis = (x, y, pad = 4) => x > vp.x0 - pad && x < vp.x1 + pad && y > vp.y0 - pad && y < vp.y1 + pad;

    this.drawZoneMask();
    if (this.opts.terrain) this.drawTerrain();
    if (this.opts.lure) this.drawLure();
    if (this.opts.blood) this.drawBlood(vp);
    this.drawBase();
    this.drawCorpses(vp);
    this.drawBlockades();
    this.drawMinefields();
    this.drawCrates(vp);
    this.drawStrikes();
    if (this.opts.paths) this.drawPaths(vp);
    this.drawIndoor(vp);
    this.drawVehicles(vp);
    this.drawEntities(vp, vis);
    if (this.opts.squads) this.drawSquads();
    this.drawFires();
    this.drawHelis();
    this.drawEffects();
  }

  /**
   * Assombrit tout ce qui est hors du terrain de jeu, et signale la direction
   * de la zone quand elle est entièrement hors du champ. Sans ce repère, un
   * zoom un peu appuyé sur un parc ou un bord de zone donne l'impression que
   * la simulation ne dessine rien.
   */
  drawZoneMask() {
    const ctx = this.ctx, f = this.sim.frame;
    const x0 = this.px(0), y0 = this.py(0);
    const x1 = this.px(f.width), y1 = this.py(f.height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.W, this.H);
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = 'rgba(4,8,14,0.5)';
    ctx.fill('evenodd');
    ctx.restore();

    /* Contour de la zone */
    ctx.save();
    ctx.strokeStyle = 'rgba(78,161,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([9, 6]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.restore();

    /* Zone hors champ → flèche vers son centre */
    const off = x1 < 0 || y1 < 0 || x0 > this.W || y0 > this.H;
    if (!off) return;
    const cx = this.W / 2, cy = this.H / 2;
    const tx = (x0 + x1) / 2, ty = (y0 + y1) / 2;
    const a = Math.atan2(ty - cy, tx - cx);
    const rr = Math.min(this.W, this.H) * 0.3;
    ctx.save();
    ctx.translate(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    ctx.rotate(a);
    ctx.fillStyle = 'rgba(78,161,255,0.95)';
    ctx.beginPath();
    ctx.moveTo(22, 0); ctx.lineTo(-14, -13); ctx.lineTo(-6, 0); ctx.lineTo(-14, 13);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = 'rgba(230,237,243,0.95)';
    ctx.font = 'bold 13px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('Zone de jeu hors champ — touche F pour recadrer', cx, cy + rr + 34);
  }

  /* ── Grille de navigation (debug) ───────────────────── */
  drawTerrain() {
    const s = this.sim, g = s.grid;
    if (!this.terrainCache || this.terrainVersion !== g.version) {
      const c = document.createElement('canvas');
      c.width = g.w; c.height = g.h;
      const cx = c.getContext('2d');
      const img = cx.createImageData(g.w, g.h);
      const d = img.data;
      g.ensureDifficulty();
      for (let i = 0; i < g.n; i++) {
        const f = g.flags[i], o = i * 4;
        if (f & T.BUILDING)      { d[o] = 220; d[o+1] = 90;  d[o+2] = 90;  d[o+3] = 110; }
        else if (f & T.WATER)    { d[o] = 60;  d[o+1] = 140; d[o+2] = 255; d[o+3] = 120; }
        else if (f & T.WALL)     { d[o] = 255; d[o+1] = 160; d[o+2] = 60;  d[o+3] = 150; }
        else if (f & T.FENCE)    { d[o] = 255; d[o+1] = 220; d[o+2] = 90;  d[o+3] = 110; }
        else if (f & T.BLOCKADE) { d[o] = 255; d[o+1] = 180; d[o+2] = 84;  d[o+3] = 150; }
        else if (f & T.RUBBLE)   { d[o] = 150; d[o+1] = 140; d[o+2] = 130; d[o+3] = 120; }
        else if (f & T.ROAD)     { d[o] = 120; d[o+1] = 255; d[o+2] = 170; d[o+3] = 55; }
        else if (f & T.MARSH)    { d[o] = 90;  d[o+1] = 180; d[o+2] = 190; d[o+3] = 95; }
        else if (f & T.ROUGH)    { d[o] = 200; d[o+1] = 170; d[o+2] = 110; d[o+3] = 80; }
        else if (f & T.FOREST)   { d[o] = 40;  d[o+1] = 160; d[o+2] = 70;  d[o+3] = 85; }
        else if (f & T.FIELD)    { d[o] = 190; d[o+1] = 210; d[o+2] = 90;  d[o+3] = 55; }
        /* La pente se superpose en rouge : plus c'est raide, plus c'est marqué. */
        const s = g.slope[i];
        if (s > 6) {
          const a = Math.min(120, (s - 6) * 4);
          d[o] = Math.min(255, d[o] + a); d[o+3] = Math.max(d[o+3], a);
        }
      }
      cx.putImageData(img, 0, 0);
      this.terrainCache = c;
      this.terrainVersion = g.version;
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const w = this.sim.frame.width * this.kx, h = this.sim.frame.height * this.ky;
    ctx.drawImage(this.terrainCache, this.px(0), this.py(0), w, h);
    ctx.restore();
  }

  /* ── Décals ─────────────────────────────────────────── */
  drawBlood(vp) {
    const ctx = this.ctx, k = this.k;
    if (k < 0.12) return;
    ctx.save();
    for (const b of this.sim.blood) {
      if (b.x < vp.x0 || b.x > vp.x1 || b.y < vp.y0 || b.y > vp.y1) continue;
      ctx.fillStyle = b.c || 'rgba(150,20,25,0.5)';
      ctx.beginPath();
      ctx.arc(this.px(b.x), this.py(b.y), Math.max(1.8, b.r * k * 2.2), 0, 6.283);
      ctx.fill();
    }
    ctx.restore();
  }

  drawCorpses(vp) {
    const ctx = this.ctx, k = this.k;
    if (k < TINY_SCALE * 0.6) return;
    const r = Math.max(MIN_CORPSE_PX, 0.45 * k * 2.2) * this.opts.spriteScale;
    const px = (2.3 * r) / 9;
    ctx.save();
    ctx.globalAlpha = 0.7;
    for (const c of this.sim.corpses) {
      if (c.x < vp.x0 || c.x > vp.x1 || c.y < vp.y0 || c.y > vp.y1) continue;
      const spr = c.kind === KIND.ZOM ? this.S.corpseZom : this.S.corpseHuman;
      this.blit(spr, this.px(c.x), this.py(c.y), c.dir, px, false);
    }
    ctx.restore();
  }

  /* ── Civils à l'abri ────────────────────────────────── */
  drawIndoor(vp) {
    const ctx = this.ctx, k = this.k;
    if (k < TINY_SCALE) return;
    ctx.save();
    for (const b of this.sim.buildings) {
      const n = b.occupants.length;
      if (!n) continue;
      if (b.c.x < vp.x0 || b.c.x > vp.x1 || b.c.y < vp.y0 || b.c.y > vp.y1) continue;
      const x = this.px(b.c.x), y = this.py(b.c.y);
      const r = Math.max(4, Math.min(12, 3 + Math.sqrt(n) * 2.4));
      ctx.fillStyle = 'rgba(255,212,94,0.22)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
      ctx.strokeStyle = 'rgba(255,212,94,0.75)'; ctx.lineWidth = 1.3;
      ctx.stroke();
      /* pastille centrale : sans elle, un bâtiment habité se confond avec
         l'imagerie satellite */
      ctx.fillStyle = 'rgba(255,224,140,0.9)';
      ctx.beginPath(); ctx.arc(x, y, 1.8, 0, 6.283); ctx.fill();
      /* niveau de barricade : arc bleu autour du halo */
      if (b.fortify > 0.05) {
        ctx.strokeStyle = 'rgba(120,190,255,0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r + 2.5, -1.57, -1.57 + 6.283 * Math.min(1, b.fortify / 3));
        ctx.stroke();
      }
      if (k > 1.1 && n > 1) {
        ctx.fillStyle = 'rgba(255,236,190,0.85)';
        ctx.font = '9px system-ui';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(n, x, y);
      }
    }
    ctx.restore();
  }

  /**
   * Tire un sprite de l'atlas, centré sur son ancrage et orienté selon `dir`.
   * Lissage désactivé : les pixels restent francs.
   */
  blit(f, x, y, dir, pxSize, shadow = true) {
    const ctx = this.ctx;
    const w = f.w * pxSize, h = f.h * pxSize;
    const ox = -f.ax * pxSize, oy = -f.ay * pxSize;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(x, y);
    ctx.rotate(dir);
    /* En dessous d'un pixel de sprite par pixel écran, l'ombre n'est plus
       perceptible : on économise la moitié des tirages. */
    if (shadow && pxSize > 1.3) {
      ctx.globalAlpha = 0.3;
      ctx.drawImage(f.atlas, f.sx, f.shy, f.w, f.h, ox + pxSize, oy + pxSize, w, h);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(f.atlas, f.sx, f.sy, f.w, f.h, ox, oy, w, h);
    ctx.restore();
  }

  /* ── Entités ────────────────────────────────────────── */
  drawEntities(vp, vis) {
    const ctx = this.ctx, k = this.k, s = this.sim;
    const sc = this.opts.spriteScale;
    const tiny = k < TINY_SCALE;

    for (const e of s.entities) {
      if (e.indoor || e.state === ST.EVACUATED) continue;
      if (!vis(e.x, e.y)) continue;
      const x = this.px(e.x), y = this.py(e.y);
      const r = (tiny ? 2.6 : Math.max(MIN_SPRITE_PX, e.radius * k * 2.2)) * sc;

      /* cône de vision */
      if (this.opts.los && e.alive && !tiny) {
        const range = (e.kind === KIND.ZOM ? e.sight : Math.min(e.sight, e.weapon ? WEAPON[e.weapon].range : 40)) * k;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.arc(x, y, range, e.dir - e.fov / 2, e.dir + e.fov / 2);
        ctx.closePath();
        ctx.fillStyle = e.kind === KIND.ZOM ? 'rgba(157,92,240,0.07)' : 'rgba(120,200,255,0.06)';
        ctx.fill();
      }

      if (e.state === ST.DOWNED) {
        if (tiny) { ctx.fillStyle = '#8b2f3a'; ctx.fillRect(x - r * 0.6, y - r * 0.6, r * 1.2, r * 1.2); }
        else this.blit(this.S.downedCiv, x, y, e.dir, (2.3 * r) / 9);
        /* compte à rebours d'infection */
        if (!tiny) {
          ctx.strokeStyle = '#e05a7a'; ctx.lineWidth = 1.5;
          const p = 1 - e.turnT / Math.max(0.001, s.params.turnDelay * 1.5);
          ctx.beginPath(); ctx.arc(x, y, r * 2, -1.57, -1.57 + 6.283 * p); ctx.stroke();
        }
        continue;
      }

      this.sprite(ctx, e, x, y, r, tiny);

      /* Contaminé mais encore debout : compte à rebours violet autour du
         sprite. C'est la bombe à retardement au milieu des vivants. */
      if (e.infected && e.alive && !tiny) {
        const p = 1 - Math.max(0, e.turnT) / Math.max(0.001, s.params.turnDelay * 1.5);
        ctx.strokeStyle = 'rgba(180,90,240,0.9)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(x, y, r * 1.7, -1.57, -1.57 + 6.283 * Math.min(1, p));
        ctx.stroke();
      }

      /* Le commandant porte un galon : il faut pouvoir le suivre des yeux. */
      if (e.commander && !tiny) {
        ctx.strokeStyle = 'rgba(255,214,120,0.95)';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(x, y, r * 1.9, 0, 6.283); ctx.stroke();
        ctx.fillStyle = 'rgba(255,214,120,0.95)';
        ctx.beginPath();
        ctx.moveTo(x, y - r * 2.9); ctx.lineTo(x + r * 0.7, y - r * 2.1);
        ctx.lineTo(x - r * 0.7, y - r * 2.1);
        ctx.closePath(); ctx.fill();
      }

      /* barres vie / munitions */
      if (this.opts.bars && !tiny) {
        if (e.hp < e.maxHp) {
          const w = r * 3, h = 1.8;
          ctx.fillStyle = 'rgba(0,0,0,0.55)';
          ctx.fillRect(x - w / 2, y - r * 2.6, w, h);
          ctx.fillStyle = e.hp / e.maxHp > 0.5 ? '#7ee787' : e.hp / e.maxHp > 0.25 ? '#ffb454' : '#ff5b5b';
          ctx.fillRect(x - w / 2, y - r * 2.6, w * (e.hp / e.maxHp), h);
        }
        /* Endurance : seulement quand elle est entamée, pour ne pas saturer
           l'écran de jauges pleines. */
        if (e.kind !== KIND.ZOM && e.stamina < 0.99) {
          const w = r * 3, h = 1.4, yy = y - r * 2.6 + (e.hp < e.maxHp ? 2.4 : 0);
          ctx.fillStyle = 'rgba(0,0,0,0.5)';
          ctx.fillRect(x - w / 2, yy, w, h);
          ctx.fillStyle = e.blown ? '#ff8a5b' : '#5bc8ff';
          ctx.fillRect(x - w / 2, yy, w * e.stamina, h);
        }
        if (e.weapon && k > 1) {
          const w = WEAPON[e.weapon];
          const total = e.mag + e.reserve;
          if (total <= 0) {
            ctx.fillStyle = '#ff5b5b'; ctx.font = 'bold 8px system-ui'; ctx.textAlign = 'center';
            ctx.fillText('✕', x, y - r * 3.2);
          } else if (e.reloadT > 0) {
            ctx.fillStyle = '#ffb454'; ctx.font = 'bold 8px system-ui'; ctx.textAlign = 'center';
            ctx.fillText('⟳', x, y - r * 3.2);
          }
        }
      }
    }
  }

  /**
   * Sprite pixel art vu de dessus. La grille source est orientée vers l'est ;
   * on la fait pivoter et on la tire au zoom voulu, lissage désactivé pour
   * conserver des pixels francs.
   */
  sprite(ctx, e, x, y, r, tiny) {
    if (tiny) {
      /* Trop dézoomé pour lire un sprite : point coloré, la foule reste lisible. */
      ctx.fillStyle = e.kind === KIND.ZOM ? (e.zType === 'fast' ? '#c34bd8' : '#8f4bd8')
                    : e.kind === KIND.MIL ? '#7ee787'
                    : e.kind === KIND.POL ? '#4ea1ff' : '#ffd45e';
      ctx.fillRect(x - r * 0.6, y - r * 0.6, r * 1.2, r * 1.2);
      return;
    }

    const spr = spriteFor(this.S, e, KIND, ST);
    /* r est le demi-gabarit voulu : les 9 rangées du sprite (la largeur
       d'épaules) couvrent 2,3 r à l'écran. */
    this.blit(spr, x, y, e.dir, (2.3 * r) / 9);

    /* liseré d'état */
    if (e.state === ST.FLEE) {
      ctx.strokeStyle = 'rgba(255,180,84,0.9)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x, y, r * 1.5, 0, 6.283); ctx.stroke();
    } else if (e.state === ST.ATTACK && e.kind !== KIND.ZOM) {
      ctx.strokeStyle = 'rgba(255,91,91,0.8)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x, y, r * 1.5, 0, 6.283); ctx.stroke();
    } else if (e.state === ST.BOARD) {
      ctx.strokeStyle = 'rgba(78,224,192,0.95)'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(x, y, r * 1.6, 0, 6.283); ctx.stroke();
    }
  }

  /* ── Trajectoires ───────────────────────────────────── */
  drawPaths(vp) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 1;
    for (const e of this.sim.entities) {
      if (!e.path || e.indoor) continue;
      if (e.x < vp.x0 || e.x > vp.x1 || e.y < vp.y0 || e.y > vp.y1) continue;
      ctx.strokeStyle = e.kind === KIND.ZOM ? 'rgba(157,92,240,0.4)' : 'rgba(120,200,255,0.35)';
      ctx.beginPath();
      ctx.moveTo(this.px(e.x), this.py(e.y));
      for (let i = e.pathI; i < e.path.length; i++)
        ctx.lineTo(this.px(e.path[i].x), this.py(e.path[i].y));
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ── Base, barrages, véhicules, escouades ──────────── */

  drawBase() {
    const b = this.sim.base;
    if (!b) return;
    const ctx = this.ctx, x = this.px(b.x), y = this.py(b.y), r = b.r * this.k;
    ctx.save();
    const g = ctx.createRadialGradient(x, y, r * 0.2, x, y, Math.max(1, r));
    g.addColorStop(0, 'rgba(126,231,135,0.16)');
    g.addColorStop(1, 'rgba(126,231,135,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, Math.max(1, r), 0, 6.283); ctx.fill();
    ctx.strokeStyle = 'rgba(126,231,135,0.75)'; ctx.lineWidth = 1.6;
    ctx.setLineDash([8, 6]);
    ctx.beginPath(); ctx.arc(x, y, Math.max(1, r), 0, 6.283); ctx.stroke();
    ctx.setLineDash([]);
    /* mât et fanion */
    ctx.strokeStyle = '#7ee787'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 18); ctx.stroke();
    ctx.fillStyle = '#7ee787';
    ctx.beginPath(); ctx.moveTo(x, y - 18); ctx.lineTo(x + 13, y - 14); ctx.lineTo(x, y - 10);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(200,247,221,0.95)';
    ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('BASE', x, y + 14);
    ctx.restore();

    /* Enceinte : chantier en cours, puis parapet, barbelés et pièces. */
    const f = b.fort;
    if (!f) return;
    ctx.save();
    if (!f.built) {
      if (f.progress > 0.5) {
        ctx.strokeStyle = 'rgba(255,180,84,0.8)'; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, r), -1.57, -1.57 + 6.283 * Math.min(1, f.progress / 45));
        ctx.stroke();
      }
    } else {
      const usure = f.maxHp ? Math.max(0, f.hp / f.maxHp) : 1;
      drawWire(ctx, x, y, Math.max(1, r * 1.12), this.k, true);
      drawSandbagRing(ctx, x, y, Math.max(1, r), usure, this.k);
      for (const mg of f.mgs) drawGunPost(ctx, this.px(mg.x), this.py(mg.y), mg, this.k);
      if (usure < 0.999) drawFortBar(ctx, x, y - r - 9, Math.max(14, r * 0.5), usure);
    }
    ctx.restore();
  }

  drawBlockades() {
    const ctx = this.ctx, k = this.k;
    for (const bl of this.sim.blockades) {
      const x = this.px(bl.x), y = this.py(bl.y);
      const r = Math.max(6, 11 * k);
      ctx.save();
      if (!bl.built) {
        /* progression du montage */
        const p = bl.progress / 20;
        ctx.strokeStyle = 'rgba(255,180,84,0.85)'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(x, y, r, -1.57, -1.57 + 6.283 * Math.min(1, p)); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,180,84,0.25)';
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.stroke();
      } else {
        /* parapet de sacs de sable : chaque sac dessiné, l'usure les noircit */
        const usure = bl.maxHp ? Math.max(0, bl.hp / bl.maxHp) : 1;
        ctx.fillStyle = 'rgba(166,138,92,0.22)';
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
        drawWire(ctx, x, y, r * 1.55, k);
        drawSandbags(ctx, x, y, r, usure, k);
        if (bl.mg) drawGunPost(ctx, x, y, bl.mg, k);
        if (usure < 0.999) drawFortBar(ctx, x, y - r - 7, r, usure);
      }
      ctx.restore();
    }
  }

  /** Calque de diagnostic : le champ d'attirance que remontent les zombies. */
  drawLure() {
    const sim = this.sim;
    if (!sim.lure || !sim._lureMax) return;
    const ctx = this.ctx, cell = THREAT.cell;
    ctx.save();
    for (let cy = 0; cy < sim.th; cy++) {
      for (let cx = 0; cx < sim.tw; cx++) {
        const v = sim.lure[cy * sim.tw + cx] / sim._lureMax;
        if (v < 0.02) continue;
        const x = this.px(cx * cell), y = this.py(cy * cell);
        const w = cell * this.k;
        /* échelle perceptuelle : la racine rend les franges lointaines lisibles */
        const a = Math.sqrt(v) * 0.5;
        ctx.fillStyle = `rgba(${Math.round(120 + 135 * v)},${Math.round(70 * (1 - v))},190,${a})`;
        ctx.fillRect(x, y - w, w + 1, w + 1);
      }
    }
    ctx.restore();
  }

  drawMinefields() {
    const ctx = this.ctx, k = this.k;
    for (const mf of this.sim.minefields) {
      const x = this.px(mf.x), y = this.py(mf.y), r = Math.max(5, mf.r * k);
      ctx.save();
      /* hachures en diagonale : la convention du terrain interdit */
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.clip();
      ctx.strokeStyle = mf.armT > 0 ? 'rgba(255,180,84,0.30)' : 'rgba(255,91,91,0.26)';
      ctx.lineWidth = 1.5;
      for (let o = -r * 2; o < r * 2; o += Math.max(5, 9 * k * 0.5)) {
        ctx.beginPath(); ctx.moveTo(x + o, y - r); ctx.lineTo(x + o + r * 2, y + r); ctx.stroke();
      }
      ctx.restore();
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = mf.armT > 0 ? 'rgba(255,180,84,0.8)' : 'rgba(255,91,91,0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.stroke();
      ctx.setLineDash([]);
      if (k > 0.22) {
        ctx.fillStyle = mf.armT > 0 ? '#ffb454' : '#ff8b8b';
        ctx.font = 'bold 9px system-ui'; ctx.textAlign = 'center';
        ctx.fillText(mf.armT > 0 ? `armement ${mf.armT.toFixed(0)}s` : `MINES ${mf.charges}`, x, y + 3);
      }
      ctx.restore();
    }
  }

  drawFires() {
    const ctx = this.ctx, k = this.k, t = performance.now() / 1000;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const f of this.sim.fires) {
      const x = this.px(f.x), y = this.py(f.y), r = Math.max(4, f.r * k);
      /* la nappe faiblit sur la fin : l'intensité suit le temps restant */
      const vie = Math.min(1, f.t / (f.total * 0.35));
      const vacille = 0.78 + 0.22 * Math.sin(t * 7 + f.x);
      const a = vie * vacille;
      const g = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
      g.addColorStop(0,    `rgba(255,236,150,${0.52 * a})`);
      g.addColorStop(0.35, `rgba(255,150,46,${0.42 * a})`);
      g.addColorStop(0.72, `rgba(214,62,20,${0.24 * a})`);
      g.addColorStop(1,    'rgba(120,24,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
      /* quelques langues de feu */
      if (k > 0.25) {
        for (let i = 0; i < 7; i++) {
          const ang = (i / 7) * 6.283 + t * 0.8 + f.y;
          const d = r * (0.15 + 0.6 * ((i * 7919 % 97) / 97));
          const fx = x + Math.cos(ang) * d, fy = y + Math.sin(ang) * d;
          const h = Math.max(2, 4 * k) * (0.6 + 0.6 * Math.sin(t * 9 + i));
          ctx.fillStyle = `rgba(255,${180 + ((i * 31) % 60)},70,${0.35 * a})`;
          ctx.beginPath(); ctx.ellipse(fx, fy, h * 0.6, h, 0, 0, 6.283); ctx.fill();
        }
      }
    }
    ctx.restore();
    /* fumée, en mode normal */
    ctx.save();
    for (const f of this.sim.fires) {
      const x = this.px(f.x), y = this.py(f.y), r = Math.max(4, f.r * k);
      ctx.fillStyle = `rgba(30,24,22,${0.1 * Math.min(1, f.t / f.total + 0.3)})`;
      ctx.beginPath(); ctx.arc(x, y - r * 0.15, r * 1.1, 0, 6.283); ctx.fill();
    }
    ctx.restore();
  }

  drawVehicles(vp) {
    const ctx = this.ctx, k = this.k;
    for (const v of this.sim.vehicles) {
      if (v.x < vp.x0 || v.x > vp.x1 || v.y < vp.y0 || v.y > vp.y1) continue;
      const x = this.px(v.x), y = this.py(v.y);
      const spr = spriteForVehicle(this.S, v);
      /* Longueur réelle du véhicule à l'écran, avec un plancher de lisibilité. */
      const L = Math.max(9, v.spec.half * 2 * k);
      const px = L / spr.w;
      const W = spr.h * px;
      this.blit(spr, x, y, v.dir, px);

      /* occupants / état */
      if (k > 0.6 && v.alive) {
        const n = v.occupants.length;
        if (n || v.state === 'loading') {
          ctx.fillStyle = v.state === 'loading' ? '#ffb454' : '#4ee0c0';
          ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center';
          ctx.fillText(`${n}/${v.capacity}`, x, y - Math.max(9, W));
        }
        if (v.type === 'supply' && v.ammo > 0) {
          ctx.fillStyle = '#d9c47a'; ctx.font = 'bold 9px system-ui';
          ctx.fillText('⁂', x, y + Math.max(12, W * 1.6));
        }
      }
    }
  }

  /** Lien visuel chef ↔ équipiers ↔ civils escortés. */
  drawSquads() {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 1;
    for (const sq of this.sim.squads) {
      const L = sq.leader;
      if (!L || L.vehicle) continue;
      const lx = this.px(L.x), ly = this.py(L.y);
      ctx.strokeStyle = sq.kind === KIND.POL ? 'rgba(78,161,255,0.35)' : 'rgba(126,231,135,0.35)';
      ctx.beginPath();
      for (const m of sq.members) {
        if (m === L || m.vehicle) continue;
        ctx.moveTo(lx, ly); ctx.lineTo(this.px(m.x), this.py(m.y));
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,212,94,0.22)';
      ctx.beginPath();
      for (const c of sq.escorted) {
        if (!c.alive || c.vehicle) continue;
        ctx.moveTo(lx, ly); ctx.lineTo(this.px(c.x), this.py(c.y));
      }
      ctx.stroke();
      /* objectif de l'escouade */
      if (sq.anchor) {
        ctx.strokeStyle = 'rgba(126,231,135,0.5)';
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.moveTo(lx, ly); ctx.lineTo(this.px(sq.anchor.x), this.py(sq.anchor.y));
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  }

  /* ── Caisses / frappes / hélicos ────────────────────── */
  drawCrates(vp) {
    const ctx = this.ctx, k = this.k;
    for (const c of this.sim.crates) {
      const x = this.px(c.x), y = this.py(c.y);
      const s = Math.max(5, 2.4 * k);
      if (!c.landed) {
        /* parachute en descente */
        ctx.fillStyle = 'rgba(230,237,243,0.5)';
        ctx.beginPath(); ctx.arc(x, y - s * 2.2, s * 1.3, Math.PI, 0); ctx.fill();
        ctx.strokeStyle = 'rgba(230,237,243,0.6)'; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x - s * 1.2, y - s * 2.2); ctx.lineTo(x, y);
        ctx.moveTo(x + s * 1.2, y - s * 2.2); ctx.lineTo(x, y);
        ctx.stroke();
      }
      this.blit(this.S.crate, x, y, 0, s / this.S.crate.w, c.landed);
      if (c.landed && k > 0.6) {
        ctx.fillStyle = '#d9c47a'; ctx.font = 'bold 8px system-ui'; ctx.textAlign = 'center';
        ctx.fillText(c.uses, x, y + s * 1.6);
      }
    }
  }

  drawStrikes() {
    const ctx = this.ctx, k = this.k;
    for (const s of this.sim.strikes) {
      const x = this.px(s.x), y = this.py(s.y), r = s.r * k;
      const p = 1 - s.t / s.total;
      ctx.save();
      ctx.strokeStyle = `rgba(255,91,91,${0.45 + 0.4 * Math.abs(Math.sin(s.t * 6))})`;
      ctx.lineWidth = 2; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(255,91,91,0.9)';
      ctx.beginPath(); ctx.arc(x, y, r * (1 - p), 0, 6.283); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - r * .3, y); ctx.lineTo(x + r * .3, y);
      ctx.moveTo(x, y - r * .3); ctx.lineTo(x, y + r * .3);
      ctx.stroke();
      ctx.fillStyle = '#ff5b5b'; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'center';
      ctx.fillText(s.t.toFixed(1) + 's', x, y - r - 6);
      ctx.restore();
    }
  }

  drawHelis() {
    const ctx = this.ctx, k = this.k, t = performance.now() / 1000;
    for (const h of this.sim.helis) {
      const x = this.px(h.x), y = this.py(h.y);
      const s = Math.max(9, 7 * k);
      /* fuselage en pixel art, orienté comme le reste des sprites */
      this.blit(this.S.heli, x, y, h.dir, (s * 2.4) / this.S.heli.w);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(h.dir);
      /* rotor (vectoriel : il tourne) */
      const a = t * 26;
      ctx.strokeStyle = 'rgba(230,237,243,0.5)'; ctx.lineWidth = 1.6;
      for (let i = 0; i < 2; i++) {
        const aa = a + i * Math.PI / 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(aa) * s * 1.7, Math.sin(aa) * s * 1.7);
        ctx.lineTo(-Math.cos(aa) * s * 1.7, -Math.sin(aa) * s * 1.7);
        ctx.stroke();
      }
      ctx.restore();

      /* zone d'embarquement */
      if (h.state === 'landed') {
        ctx.strokeStyle = 'rgba(78,224,192,0.55)'; ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.arc(x, y, 6 * k, 0, 6.283); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#4ee0c0'; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'center';
        ctx.fillText(`${h.aboard}/${h.capacity} · ${Math.max(0, h.waitT) | 0}s`, x, y - Math.max(14, 9 * k));
      } else if (h.state === 'inbound') {
        const lx = this.px(h.lz.x), ly = this.py(h.lz.y);
        ctx.strokeStyle = 'rgba(126,231,135,0.4)'; ctx.setLineDash([4, 6]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(lx, ly); ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.arc(lx, ly, 6 * k, 0, 6.283); ctx.stroke();
      }
    }
  }

  /* ── Effets ─────────────────────────────────────────── */
  drawEffects() {
    const ctx = this.ctx, k = this.k;
    for (const fx of this.sim.effects) {
      if (fx.type === 'tracer') {
        ctx.strokeStyle = `rgba(255,236,160,${Math.min(1, fx.t * 9)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(this.px(fx.x0), this.py(fx.y0));
        ctx.lineTo(this.px(fx.x1), this.py(fx.y1));
        ctx.stroke();
        ctx.fillStyle = `rgba(255,220,120,${Math.min(1, fx.t * 9)})`;
        ctx.beginPath(); ctx.arc(this.px(fx.x0), this.py(fx.y0), 2.2, 0, 6.283); ctx.fill();
      } else if (fx.type === 'boom') {
        const p = 1 - fx.t / fx.total;
        const r = fx.r * k * (0.35 + p * 0.9);
        const g = ctx.createRadialGradient(this.px(fx.x), this.py(fx.y), 0, this.px(fx.x), this.py(fx.y), Math.max(1, r));
        g.addColorStop(0, `rgba(255,240,190,${(1 - p) * 0.95})`);
        g.addColorStop(0.4, `rgba(255,150,40,${(1 - p) * 0.75})`);
        g.addColorStop(1, `rgba(90,60,50,0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(this.px(fx.x), this.py(fx.y), Math.max(1, r), 0, 6.283); ctx.fill();
      }
    }
  }
}

/* ── Ouvrages de campagne ─────────────────────────────
   Dessinés en primitives plutôt qu'en sprites : un parapet suit un cercle
   de rayon variable, ce qu'un bitmap ne sait pas faire proprement. */

/** Chapelet de sacs de sable sur un disque (barrage). */
function drawSandbags(ctx, x, y, r, usure, k) {
  const n = Math.max(8, Math.round(r * 0.9));
  const sw = Math.max(2, 2.6 * k * 1.4), sh = Math.max(1.5, 1.8 * k * 1.4);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.283;
    const rr = r * (0.78 + 0.16 * ((i % 3) / 2));
    const sx = x + Math.cos(a) * rr, sy = y + Math.sin(a) * rr;
    /* un parapet entamé perd des sacs et noircit */
    if (usure < 0.9 && (i * 7919 % 100) / 100 > usure) continue;
    ctx.save();
    ctx.translate(sx, sy); ctx.rotate(a + 1.57);
    ctx.fillStyle = usure > 0.6 ? '#a68a5c' : usure > 0.3 ? '#8a7149' : '#6b5838';
    ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 0.6;
    ctx.strokeRect(-sw / 2, -sh / 2, sw, sh);
    ctx.restore();
  }
}

/** Même parapet, mais en anneau mince (enceinte de la base). */
function drawSandbagRing(ctx, x, y, r, usure, k) {
  const n = Math.max(16, Math.round(r * 0.55));
  const sw = Math.max(2, 2.4 * k * 1.4), sh = Math.max(1.5, 1.7 * k * 1.4);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.283;
    if (usure < 0.92 && (i * 6151 % 100) / 100 > usure) continue;
    const sx = x + Math.cos(a) * r, sy = y + Math.sin(a) * r;
    ctx.save();
    ctx.translate(sx, sy); ctx.rotate(a + 1.57);
    ctx.fillStyle = usure > 0.6 ? '#a68a5c' : usure > 0.3 ? '#8a7149' : '#6b5838';
    ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
    ctx.restore();
  }
}

/** Nappe de barbelés : un zigzag refermé, avec ses piquets. */
function drawWire(ctx, x, y, r, k, ring = false) {
  const n = Math.max(14, Math.round(r * 0.5));
  ctx.save();
  ctx.strokeStyle = 'rgba(190,198,208,0.62)';
  ctx.lineWidth = Math.max(0.7, 0.9 * k);
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 6.283;
    const rr = r * (i % 2 ? 1 : 0.9);
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.stroke();
  /* piquets */
  if (k > 0.3) {
    ctx.fillStyle = 'rgba(120,128,138,0.8)';
    for (let i = 0; i < n; i += 3) {
      const a = (i / n) * 6.283;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r * 0.95, y + Math.sin(a) * r * 0.95, Math.max(0.7, 0.9 * k), 0, 6.283);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** Pièce automatique sur affût, avec sa dotation restante. */
function drawGunPost(ctx, x, y, mg, k) {
  const s = Math.max(4, 3.4 * k);
  ctx.save();
  /* trépied */
  ctx.strokeStyle = '#3d4450'; ctx.lineWidth = Math.max(1, 0.9 * k);
  for (const a of [2.1, 4.2, 0]) {
    ctx.beginPath(); ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * s * 0.9, y + Math.sin(a) * s * 0.9); ctx.stroke();
  }
  /* bâti et canon, orientés vers la dernière cible */
  ctx.fillStyle = mg.ammo > 0 ? '#2f3540' : '#4a3030';
  ctx.fillRect(x - s * 0.45, y - s * 0.35, s * 0.9, s * 0.7);
  ctx.save();
  ctx.translate(x, y); ctx.rotate(mg.dir || 0);
  ctx.fillStyle = mg.ammo > 0 ? '#596270' : '#6b4a4a';
  ctx.fillRect(s * 0.4, -s * 0.12, s * 1.1, s * 0.24);
  ctx.restore();
  /* un liseré vert quand la pièce est servie */
  if (mg.manned) {
    ctx.strokeStyle = 'rgba(126,231,135,0.85)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(x, y, s * 0.78, 0, 6.283); ctx.stroke();
  }
  /* dotation : barre courte sous la pièce */
  if (k > 0.3) {
    const w = s * 1.6, p = Math.max(0, Math.min(1, mg.ammo / FORT.mgAmmo));
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(x - w / 2, y + s * 0.7, w, 1.8);
    ctx.fillStyle = p > 0.5 ? '#7ee787' : p > 0.2 ? '#ffb454' : '#ff5b5b';
    ctx.fillRect(x - w / 2, y + s * 0.7, w * p, 1.8);
  }
  ctx.restore();
}

/** Jauge d'intégrité d'un ouvrage. */
function drawFortBar(ctx, x, y, halfW, p) {
  const w = Math.max(12, halfW * 1.4);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(x - w / 2, y, w, 2.6);
  ctx.fillStyle = p > 0.5 ? '#a68a5c' : p > 0.25 ? '#ffb454' : '#ff5b5b';
  ctx.fillRect(x - w / 2, y, w * p, 2.6);
  ctx.restore();
}
