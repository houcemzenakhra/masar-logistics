"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { MapData, MapWilaya } from "@/server/services/map";
import { useLocale, useT } from "../i18n-client";

const ZONE = ["", "#4fa3d9", "#9bbf6a", "#e7b65c"];
const ZONE_NAME = ["", "North", "Highlands", "South"];
const SIGNAL = "#ff5b24";
const DELIVERED = "#3ddc97";

/**
 * Which wilaya names get a label first when there is not room for all 69: the big cities, then
 * the far south so the whole country reads, then the rest in order.
 */
const RANK = [16, 31, 25, 23, 19, 5, 9, 6, 15, 13, 7, 30, 47, 8, 11, 1, 17, 21, 39, 37, 33, 3, 27, 2, 18, 12, 22, 14, 28, 26, 32, 49, 53, 56, 50, 54, 55, 58, 52, 45];
const rankOf = (id: number) => {
  const i = RANK.indexOf(id);
  return i === -1 ? 100 + id : i;
};

/**
 * The coast is too crowded to name every city beside its dot, so these get their names in a row
 * above the sea, on two staggered lines, each tied to its city by a thin leader (west to east).
 */
const COAST = [31, 27, 42, 16, 35, 15, 6, 19, 18, 21, 25, 23, 36];
const COAST_PHONE = [31, 16, 19, 25, 23];

type Seg = { ax: number; ay: number; cx: number; cy: number; bx: number; by: number; len: number };
type Parcel = { segs: Seg[]; total: number; start: number; dur: number; dx: number; dy: number; wilaya: number };
type Glow = { x: number; y: number; start: number };
type Label = { id: number; x: number; y: number; side: "r" | "l" | "t" | "b" | "c"; delay: number; lx?: number; ly?: number; off?: number };

/** A gentle arc between two points: the control point sits off to one side of the midpoint. */
function seg(ax: number, ay: number, bx: number, by: number, bend: number): Seg {
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  return { ax, ay, bx, by, cx: mx - (dy / len) * len * bend, cy: my + (dx / len) * len * bend, len };
}

const at = (s: Seg, t: number) => {
  const u = 1 - t;
  return [u * u * s.ax + 2 * u * t * s.cx + t * t * s.bx, u * u * s.ay + 2 * u * t * s.cy + t * t * s.by] as const;
};

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
/** Overshoots a little and settles: dots and labels land with a small bounce. */
const back = (t: number) => {
  const c = 1.8;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
};

/** The intro wave leaves Algiers and crosses the country in this long. */
const WAVE_MS = 2200;

/**
 * Coastal callouts: each name goes on the upper line straight above its city if there is room,
 * else on the lower line, else it slides east of the previous one; a last pass pulls the row back
 * inside the map from the east edge.
 */
function placeCallouts(ws: MapWilaya[], name: (w: MapWilaya) => string, X: (x: number) => number, Y: (y: number) => number, w: number, font: number, rows: number[], delayOf: (w: MapWilaya) => number): Label[] {
  const gap = 10;
  const ends = rows.map(() => -Infinity);
  const out: (Label & { width: number; row: number })[] = [];
  for (const v of [...ws].sort((a, b) => a.x - b.x)) {
    const width = name(v).length * font * 0.58 + (v.hasHub ? font * 0.6 : 0);
    const want = X(v.x) - width / 2;
    let row = ends.findIndex((e) => want >= e + gap);
    let left = want;
    if (row === -1) {
      row = ends.indexOf(Math.min(...ends));
      left = ends[row] + gap;
    }
    left = Math.max(2, left);
    ends[row] = left + width;
    out.push({ id: v.id, x: X(v.x), y: Y(v.y), side: "c", delay: delayOf(v), lx: left, ly: rows[row], width, row });
  }
  for (let r = 0; r < rows.length; r++) {
    let limit = w - 2;
    for (const l of [...out].filter((o) => o.row === r).reverse()) {
      if (l.lx! + l.width > limit) l.lx = limit - l.width;
      limit = l.lx! - gap;
    }
  }
  return out.map(({ width, ...l }) => ({ ...l, lx: l.lx! + width / 2 }));
}

/**
 * Greedy label placement: by rank, each name tries the right, left, top and bottom of its dot
 * and takes the first spot that overlaps no other name or marker. What does not fit is left out
 * (it still shows on hover), so phones get fewer names than desktops.
 */
function placeLabels(ws: MapWilaya[], taken: Set<number>, name: (w: MapWilaya) => string, X: (x: number) => number, Y: (y: number) => number, w: number, h: number, top: number, font: number, hubR: number, delayOf: (w: MapWilaya) => number): Label[] {
  const boxes: [number, number, number, number][] = ws.map((v) => [X(v.x) - 3, Y(v.y) - 3, X(v.x) + 3, Y(v.y) + 3]);
  const out: Label[] = [];
  const max = w < 520 ? 12 : w < 900 ? 30 : 69;
  for (const v of [...ws].filter((v) => !taken.has(v.id)).sort((a, b) => rankOf(a.id) - rankOf(b.id))) {
    if (out.length >= max) break;
    const tw = name(v).length * font * 0.56;
    const th = font + 4;
    const x = X(v.x);
    const y = Y(v.y);
    // Clear of the hub's ring, where there is one.
    const o = v.hasHub ? hubR + 5 : 7;
    const tries: [Label["side"], number, number, number, number][] = [
      ["r", x + o, y - th / 2, x + o + tw, y + th / 2],
      ["l", x - o - tw, y - th / 2, x - o, y + th / 2],
      ["t", x - tw / 2, y - o - th, x + tw / 2, y - o],
      ["b", x - tw / 2, y + o, x + tw / 2, y + o + th],
    ];
    for (const [side, x1, y1, x2, y2] of tries) {
      if (x1 < 2 || y1 < top || x2 > w - 2 || y2 > h - 2) continue;
      if (boxes.some(([a, b, c, d]) => x1 < c && x2 > a && y1 < d && y2 > b)) continue;
      boxes.push([x1 - 2, y1 - 1, x2 + 2, y2 + 1]);
      out.push({ id: v.id, x, y, side, delay: delayOf(v), off: o });
      break;
    }
  }
  return out;
}

/**
 * The hero: every commune of Algeria as a dot, coloured by price zone, with the 69 wilayas named
 * where they fit and parcels travelling from the hubs (hub to hub first, as linehaul does).
 *
 * Motion: a wave leaves Algiers and lights the communes as it passes; the wilaya names land as it
 * reaches them; hubs pulse and linehaul lanes flow; a wilaya flashes when a parcel arrives.
 * Pointing at a wilaya lights its communes and tells its zone, communes and hub, and the map
 * tilts slightly with the pointer. Drawn on a canvas, paused off screen or in a background tab,
 * and still (but still explorable) when the visitor asks for less motion.
 */
export function HeroMap({ data }: { data: MapData }) {
  const t = useT();
  const locale = useLocale();
  const wrap = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labelEls = useRef(new Map<number, HTMLSpanElement>());
  const hoverRef = useRef<number | null>(null);
  const [fit, setFit] = useState<{ s: number; ox: number; oy: number; w: number; font: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [labels, setLabels] = useState<Label[]>([]);
  const byId = useMemo(() => new Map(data.wilayas.map((w) => [w.id, w])), [data]);
  const name = useMemo(() => (w: MapWilaya) => (locale === "ar" ? w.nameAr : w.name), [locale]);

  useEffect(() => {
    const el = wrap.current!;
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const S = 5;
    const n = data.points.length / S;
    const P = (i: number) => [data.points[i * S], data.points[i * S + 1], data.points[i * S + 2], data.points[i * S + 3], data.points[i * S + 4]] as const;
    const algiers = data.hubs[0] ?? { x: data.width / 2, y: 0 };
    // How far each commune is from Algiers, as a share of the farthest: when the wave reaches it.
    const far = Math.max(...Array.from({ length: n }, (_, i) => Math.hypot(P(i)[0] - algiers.x, P(i)[1] - algiers.y)));
    const arrive = (x: number, y: number) => (Math.hypot(x - algiers.x, y - algiers.y) / far) * WAVE_MS;

    let dpr = 1;
    let s = 1;
    let ox = 0;
    let oy = 0;
    let base: HTMLCanvasElement | null = null;
    let dots: HTMLCanvasElement | null = null;
    let raf = 0;
    let visible = true;
    let born = 0;
    const parcels: Parcel[] = [];
    const glows: Glow[] = [];
    let nextSpawn = 0;
    let callouts: Label[] = [];
    let fit0 = 12;
    const X = (x: number) => ox + x * s;
    const Y = (y: number) => oy + y * s;

    function layout() {
      const w = el.clientWidth;
      const h = el.clientHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = w * dpr;
      cv.height = h * dpr;
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
      const font = w < 520 ? 10.5 : 12;
      fit0 = font;
      const band = Math.round(font * 4.4);
      s = Math.min(w / data.width, (h - band) / data.height) * 0.96;
      ox = (w - data.width * s) / 2;
      oy = band + (h - band - data.height * s) / 2;
      setFit({ s, ox, oy, w, font });
      const delayOf = (v: MapWilaya) => (reduce ? 0 : arrive(v.x, v.y) + 150);
      const coastIds = w < 520 ? COAST_PHONE : COAST;
      callouts = placeCallouts(data.wilayas.filter((v) => coastIds.includes(v.id)), name, X, Y, w, font, [font * 0.9, font * 2.6], delayOf);
      const taken = new Set(callouts.map((c) => c.id));
      setLabels([...callouts, ...placeLabels(data.wilayas, taken, name, X, Y, w, h, band, font, Math.max(4, s * 9), delayOf)]);

      // The land: a faint halftone inside the border, so the empty south still reads as land.
      base = document.createElement("canvas");
      base.width = cv.width;
      base.height = cv.height;
      const b = base.getContext("2d")!;
      b.scale(dpr, dpr);
      const shape = new Path2D();
      for (let i = 0; i < data.outline.length; i += 2) {
        if (i === 0) shape.moveTo(X(data.outline[i]), Y(data.outline[i + 1]));
        else shape.lineTo(X(data.outline[i]), Y(data.outline[i + 1]));
      }
      shape.closePath();
      b.save();
      b.clip(shape);
      const glow = b.createRadialGradient(X(algiers.x), Y(algiers.y), 0, X(algiers.x), Y(algiers.y), data.height * s * 0.9);
      glow.addColorStop(0, "rgba(255,91,36,0.10)");
      glow.addColorStop(1, "rgba(255,91,36,0)");
      b.fillStyle = glow;
      b.fill(shape);
      b.fillStyle = "rgba(255,255,255,0.11)";
      const gap = Math.max(5, s * 11);
      for (let gy = oy; gy < oy + data.height * s; gy += gap)
        for (let gx = ox; gx < ox + data.width * s; gx += gap) {
          b.beginPath();
          b.arc(gx, gy, Math.max(0.7, s * 1.3), 0, Math.PI * 2);
          b.fill();
        }
      b.restore();
      b.strokeStyle = "rgba(255,255,255,0.16)";
      b.lineWidth = 1;
      b.stroke(shape);

      // The communes, once the wave has passed: cached, they never change.
      dots = document.createElement("canvas");
      dots.width = cv.width;
      dots.height = cv.height;
      const d = dots.getContext("2d")!;
      d.scale(dpr, dpr);
      const r = Math.max(1.1, s * 2.4);
      d.globalAlpha = 0.62;
      for (let i = 0; i < n; i++) {
        const [x, y, z] = P(i);
        d.fillStyle = ZONE[z];
        d.beginPath();
        d.arc(X(x), Y(y), r, 0, Math.PI * 2);
        d.fill();
      }
      d.globalAlpha = 1;
      for (const v of data.wilayas) {
        d.fillStyle = "rgba(255,255,255,0.85)";
        d.beginPath();
        d.arc(X(v.x), Y(v.y), Math.max(1.6, s * 3), 0, Math.PI * 2);
        d.fill();
      }
    }

    function spawn(now: number) {
      // Most parcels leave Algiers, where most sellers are. Four in ten go to a wilaya's seat, so
      // the named cities light up; the rest to any commune.
      const from = Math.random() < 0.65 ? 0 : 1 + Math.floor(Math.random() * (data.hubs.length - 1));
      let dx: number, dy: number, dh: number, wid: number;
      if (Math.random() < 0.4) {
        const v = data.wilayas[Math.floor(Math.random() * data.wilayas.length)];
        [dx, dy, dh, wid] = [v.x, v.y, v.hub, v.id];
      } else {
        const p = P(Math.floor(Math.random() * n));
        [dx, dy, dh, wid] = [p[0], p[1], p[3], p[4]];
      }
      const a = data.hubs[from];
      const segs: Seg[] = [];
      if (dh !== from) segs.push(seg(X(a.x), Y(a.y), X(data.hubs[dh].x), Y(data.hubs[dh].y), 0.18));
      const last = dh !== from ? data.hubs[dh] : a;
      segs.push(seg(X(last.x), Y(last.y), X(dx), Y(dy), 0.12));
      const total = segs.reduce((sum, g) => sum + g.len, 0);
      parcels.push({ segs, total, start: now, dur: 1400 + total * 7, dx: X(dx), dy: Y(dy), wilaya: wid });
    }

    function position(p: Parcel, k: number) {
      let d = k * p.total;
      for (const g of p.segs) {
        if (d <= g.len) return { g, u: d / g.len };
        d -= g.len;
      }
      return { g: p.segs[p.segs.length - 1], u: 1 };
    }

    /** A wilaya whose parcel just arrived: its name flashes. */
    function flash(id: number) {
      const node = labelEls.current.get(id);
      if (!node || !node.animate) return;
      node.animate(
        [
          { color: "#ffffff", textShadow: "0 0 0 rgba(61,220,151,0)", transform: "translateY(0)" },
          { color: DELIVERED, textShadow: "0 0 14px rgba(61,220,151,.75)", transform: "translateY(-2px)" },
          { color: "", textShadow: "0 0 0 rgba(61,220,151,0)", transform: "translateY(0)" },
        ],
        { duration: 1100, easing: "cubic-bezier(.2,.7,.2,1)" },
      );
    }

    function frame(now: number) {
      if (!born) born = now;
      const age = reduce ? Infinity : now - born;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      if (base) ctx.drawImage(base, 0, 0);
      ctx.scale(dpr, dpr);

      // Opening: the wave. A ring leaves Algiers; each commune pops in, a little too big, as it
      // passes, then settles. After that the cached layer is used.
      if (age < WAVE_MS + 500) {
        const radius = (age / WAVE_MS) * far * s;
        ctx.strokeStyle = "rgba(255,91,36,0.5)";
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = Math.max(0, 1 - age / (WAVE_MS + 500));
        ctx.beginPath();
        ctx.arc(X(algiers.x), Y(algiers.y), radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
        const r = Math.max(1.1, s * 2.4);
        for (let i = 0; i < n; i++) {
          const [x, y, z] = P(i);
          const k = (age - arrive(x, y)) / 420;
          if (k <= 0) continue;
          const q = Math.min(1, k);
          ctx.fillStyle = q < 0.6 ? "#ffffff" : ZONE[z];
          ctx.globalAlpha = 0.62 + (1 - q) * 0.38;
          ctx.beginPath();
          ctx.arc(X(x), Y(y), r * Math.max(0.2, back(q)), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      } else if (dots) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(dots, 0, 0);
        ctx.restore();
      }

      // Linehaul lanes from Algiers to each hub, flowing outwards.
      const lanes = Math.min(1, Math.max(0, (age - 600) / 900));
      if (lanes > 0) {
        ctx.setLineDash([3, 7]);
        ctx.lineDashOffset = reduce ? 0 : -now / 60;
        ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(255,255,255,${0.22 * lanes})`;
        for (const h of data.hubs.slice(1)) {
          const g = seg(X(algiers.x), Y(algiers.y), X(h.x), Y(h.y), 0.18);
          ctx.beginPath();
          ctx.moveTo(g.ax, g.ay);
          ctx.quadraticCurveTo(g.cx, g.cy, g.bx, g.by);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      // Leaders from the coastal cities up to their names, drawn as the wave reaches them.
      ctx.lineWidth = 1;
      for (const c of callouts) {
        const k = Math.min(1, Math.max(0, (age - c.delay + 150) / 600));
        if (k <= 0) continue;
        const hot = hoverRef.current === c.id;
        const top = c.ly! + fit0 + 3;
        const yEnd = c.y - 4;
        const e = ease(k);
        ctx.strokeStyle = hot ? "rgba(255,255,255,0.9)" : `rgba(255,255,255,${0.3 * k})`;
        ctx.beginPath();
        ctx.moveTo(c.x, yEnd);
        ctx.lineTo(c.x + (c.lx! - c.x) * e, yEnd + (top - yEnd) * e);
        ctx.stroke();
      }

      // Hubs: a white marker and a slow radar ping, each hub out of step with the next.
      data.hubs.forEach((h, i) => {
        const hx = X(h.x);
        const hy = Y(h.y);
        const shown = Math.min(1, Math.max(0, (age - arrive(h.x, h.y)) / 500));
        if (shown <= 0) return;
        const R = Math.max(4, s * 9);
        if (!reduce) {
          const k = ((now / 2600 + i * 0.37) % 1 + 1) % 1;
          ctx.strokeStyle = `rgba(255,255,255,${0.45 * (1 - k) * shown})`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(hx, hy, R + k * R * 2.6, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = shown;
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(hx, hy, R * back(shown), 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(hx, hy, Math.max(1.8, s * 3.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      });

      // The wilaya under the pointer: its communes light up around a ring on its seat.
      const hv = hoverRef.current;
      if (hv != null) {
        const v = data.wilayas.find((w) => w.id === hv);
        const r = Math.max(1.4, s * 3.2);
        ctx.fillStyle = "#ffffff";
        for (let i = 0; i < n; i++) {
          const [x, y, , , wid] = P(i);
          if (wid !== hv) continue;
          ctx.globalAlpha = 0.95;
          ctx.beginPath();
          ctx.arc(X(x), Y(y), r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        if (v) {
          const pulse = reduce ? 0.5 : (Math.sin(now / 260) + 1) / 2;
          ctx.strokeStyle = ZONE[v.zone];
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(X(v.x), Y(v.y), 7 + pulse * 3, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (reduce) return;

      if (age > WAVE_MS * 0.7 && now > nextSpawn && parcels.length < 18) {
        spawn(now);
        nextSpawn = now + 320 + Math.random() * 360;
      }

      for (let i = parcels.length - 1; i >= 0; i--) {
        const p = parcels[i];
        const k = Math.min(1, (now - p.start) / p.dur);
        const e = ease(k);
        // Trail: the route behind the parcel, fading towards its start.
        const steps = 28;
        const from = Math.max(0, e - 0.35);
        ctx.lineWidth = 1.4;
        ctx.lineCap = "round";
        let prev: readonly [number, number] | null = null;
        for (let j = 0; j <= steps; j++) {
          const q = from + ((e - from) * j) / steps;
          const { g, u } = position(p, q);
          const pt = at(g, u);
          if (prev) {
            ctx.strokeStyle = `rgba(255,91,36,${(0.55 * j) / steps})`;
            ctx.beginPath();
            ctx.moveTo(prev[0], prev[1]);
            ctx.lineTo(pt[0], pt[1]);
            ctx.stroke();
          }
          prev = pt;
        }
        const { g, u } = position(p, e);
        const [hx, hy] = at(g, u);
        ctx.fillStyle = "rgba(255,91,36,0.25)";
        ctx.beginPath();
        ctx.arc(hx, hy, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = SIGNAL;
        ctx.beginPath();
        ctx.arc(hx, hy, 2.4, 0, Math.PI * 2);
        ctx.fill();
        if (k >= 1) {
          glows.push({ x: p.dx, y: p.dy, start: now });
          flash(p.wilaya);
          parcels.splice(i, 1);
        }
      }

      // Delivered: a ring that turns green and fades.
      for (let i = glows.length - 1; i >= 0; i--) {
        const g = glows[i];
        const k = (now - g.start) / 1600;
        if (k >= 1) {
          glows.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = DELIVERED;
        ctx.globalAlpha = 1 - k;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(g.x, g.y, 2 + ease(k) * 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = DELIVERED;
        ctx.beginPath();
        ctx.arc(g.x, g.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    function loop(now: number) {
      frame(now);
      if (!reduce && visible && !document.hidden) raf = requestAnimationFrame(loop);
    }
    const resume = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };

    // Pointing: the nearest wilaya seat within reach is the one shown. With less motion the
    // map is still, so it is redrawn on each change instead.
    function nearest(px: number, py: number) {
      let best: number | null = null;
      let bd = 26 * 26;
      for (const v of data.wilayas) {
        const d = (X(v.x) - px) ** 2 + (Y(v.y) - py) ** 2;
        if (d < bd) {
          bd = d;
          best = v.id;
        }
      }
      return best;
    }
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const id = nearest(e.clientX - r.left, e.clientY - r.top);
      if (id !== hoverRef.current) {
        hoverRef.current = id;
        setHover(id);
        if (reduce) resume();
      }
      // A slight tilt towards the pointer, on devices with a mouse.
      if (!reduce && e.pointerType === "mouse" && stage.current) {
        const tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
        const ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
        stage.current.style.transform = `perspective(1400px) rotateX(${(-ty * 3).toFixed(2)}deg) rotateY(${(tx * 4).toFixed(2)}deg)`;
      }
    };
    const onLeave = (e: PointerEvent) => {
      // A finger lifting off is not leaving: on touch screens the last wilaya tapped stays shown.
      if (e.pointerType !== "mouse") return;
      hoverRef.current = null;
      setHover(null);
      if (stage.current) stage.current.style.transform = "";
      if (reduce) resume();
    };

    layout();
    resume();
    const ro = new ResizeObserver(() => {
      layout();
      resume();
    });
    ro.observe(el);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) resume();
    });
    io.observe(el);
    const onVis = () => !document.hidden && resume();
    document.addEventListener("visibilitychange", onVis);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerdown", onMove);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerdown", onMove);
      el.removeEventListener("pointerleave", onLeave);
    };
  }, [data, name]);

  const hv = hover != null ? byId.get(hover) : null;
  const hubOf = (v: MapWilaya) => data.hubs[v.hub];
  const nf = new Intl.NumberFormat("en-US");

  return (
    <figure className="relative h-full w-full">
      <div ref={stage} className="absolute inset-0 transition-transform duration-500 ease-out will-change-transform [transform-style:preserve-3d]">
        <div ref={wrap} className="absolute inset-0 touch-pan-y">
          <canvas ref={canvas} aria-hidden className="block" />
          {fit &&
            labels.map((l) => {
              const v = byId.get(l.id)!;
              const pos =
                l.side === "c"
                  ? { left: l.lx, top: l.ly, transform: "translateX(-50%)" }
                  : l.side === "r"
                    ? { left: l.x + (l.off ?? 7), top: l.y, transform: "translateY(-50%)" }
                    : l.side === "l"
                      ? { left: l.x - (l.off ?? 7), top: l.y, transform: "translate(-100%, -50%)" }
                      : l.side === "t"
                        ? { left: l.x, top: l.y - (l.off ?? 7), transform: "translate(-50%, -100%)" }
                        : { left: l.x, top: l.y + (l.off ?? 7), transform: "translateX(-50%)" };
              return (
                <span key={l.id} className="pointer-events-none absolute" style={pos} data-wilaya={l.id} data-x={Math.round(l.x)} data-y={Math.round(l.y)}>
                  <span
                    ref={(node) => {
                      if (node) labelEls.current.set(l.id, node);
                      else labelEls.current.delete(l.id);
                    }}
                    className={`map-label inline-block whitespace-nowrap leading-none transition-opacity duration-300 ${v.hasHub ? "font-semibold text-white" : l.side === "c" ? "text-white/85" : "text-white/70"} ${hover != null && hover !== l.id ? "opacity-40" : ""}`}
                    style={{ fontSize: fit.font, animationDelay: `${l.delay}ms`, textShadow: "0 1px 2px rgba(7,20,34,.95), 0 0 8px rgba(7,20,34,.85)" }}
                  >
                    {name(v)}
                  </span>
                </span>
              );
            })}
          {fit && hv && (
            <div
              role="status"
              className="map-tip pointer-events-none absolute z-10 w-max max-w-[220px] rounded-xl bg-white px-3 py-2.5 text-ink shadow-[0_12px_32px_-8px_rgba(0,0,0,.45)]"
              style={
                fit.oy + hv.y * fit.s < 96
                  ? { left: Math.min(Math.max(fit.ox + hv.x * fit.s, 110), fit.w - 110), top: fit.oy + hv.y * fit.s + 16, transform: "translateX(-50%)" }
                  : { left: Math.min(Math.max(fit.ox + hv.x * fit.s, 110), fit.w - 110), top: fit.oy + hv.y * fit.s - 16, transform: "translate(-50%, -100%)" }
              }
            >
              <p className="flex items-center gap-2 text-sm font-semibold">
                <span className="size-2 rounded-full" style={{ background: ZONE[hv.zone] }} />
                {name(hv)}
                <span className="tnum text-[11px] font-normal text-muted">{String(hv.id).padStart(2, "0")}</span>
              </p>
              <p className="mt-1 text-[12px] text-ink-2">
                {t("{n} communes", { n: nf.format(hv.communes) })} · {t(ZONE_NAME[hv.zone])}
              </p>
              {hubOf(hv) && <p className="mt-0.5 text-[12px] text-muted">{t("Through {hub}", { hub: t(hubOf(hv).name) })}</p>}
            </div>
          )}
        </div>
      </div>
      <figcaption className="sr-only">
        {t("Map of Algeria. Each dot is one of {n} communes, coloured by price zone. Orange dots are parcels travelling from the hubs.", { n: data.communes })}{" "}
        {t("Wilayas served: {list}.", { list: data.wilayas.map((w) => name(w)).join(", ") })}
      </figcaption>
    </figure>
  );
}

export function MapLegend({ communes, wilayas }: { communes: number; wilayas?: number }) {
  const t = useT();
  const items: [string, string][] = [
    [ZONE[1], t("North")],
    [ZONE[2], t("Highlands")],
    [ZONE[3], t("South")],
    [SIGNAL, t("Parcel on its way")],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-white/60">
      <span>
        {t("Each dot is a commune: {n} in all.", { n: new Intl.NumberFormat("en-US").format(communes) })}
        {wilayas ? ` ${t("{n} wilayas: point at one to see it.", { n: wilayas })}` : ""}
      </span>
      {items.map(([c, l]) => (
        <span key={l} className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full" style={{ background: c }} />
          {l}
        </span>
      ))}
    </div>
  );
}
