import * as turf from '@turf/turf';
import { latLngToUtm, utmToLatLng } from './utm';

// Automatic lotissement of a measured area: rows of lots back to back, a road between every two rows,
// and a cross road after every few lots, so that every lot opens onto a road. The grid follows the
// longest side of the area; the orientation and the position giving the most whole lots are kept.
// Only whole lots, fully inside the area, are drawn. Computed on the UTM 33S grid, in metres.

const toXY = ([lat, lng]) => {
  const { easting, northing } = latLngToUtm(lat, lng);
  return [easting, northing];
};
const toLngLat = ([x, y]) => {
  const { lat, lng } = utmToLatLng(x, y);
  return [lng, lat];
};

// Ray casting, point in polygon (plane coordinates)
function inside([x, y], ring) {
  let ok = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ok = !ok;
  }
  return ok;
}

const rotate = ([x, y], c, s) => [x * c + y * s, -x * s + y * c]; // by -angle
const unrotate = ([x, y], c, s) => [x * c - y * s, x * s + y * c]; // by +angle

function layout(ring, angle, { lotW, lotL, roadW, perBlock, edgeAccess }, ox, oy) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const r = ring.map((p) => rotate(p, c, s));
  const xs = r.map((p) => p[0]);
  const ys = r.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const P = roadW + 2 * lotL; // road + two rows of lots
  const Q = perBlock * lotW + roadW; // a block of lots + a cross road
  const lots = [];
  const x0 = minX - ox;
  const y0 = minY - oy;
  for (let k = 0; y0 + k * P < maxY; k++) {
    for (let row = 0; row < 2; row++) {
      const ya = y0 + k * P + roadW + row * lotL;
      const yb = ya + lotL;
      if (yb < minY || ya > maxY) continue;
      for (let j = 0; x0 + j * Q < maxX; j++) {
        for (let i = 0; i < perBlock; i++) {
          const xa = x0 + j * Q + i * lotW;
          const xb = xa + lotW;
          if (xb < minX || xa > maxX) continue;
          const corners = [
            [xa, ya],
            [xb, ya],
            [xb, yb],
            [xa, yb]
          ];
          // Whole lot inside: its corners and edge midpoints inside, no corner of the area inside it
          // (probed 1 cm inside, so a lot lying exactly on the limit of the area still counts)
          const e = 0.01;
          const probes = [
            [xa + e, ya + e],
            [xb - e, ya + e],
            [xb - e, yb - e],
            [xa + e, yb - e],
            [(xa + xb) / 2, ya + e],
            [(xa + xb) / 2, yb - e],
            [xa + e, (ya + yb) / 2],
            [xb - e, (ya + yb) / 2]
          ];
          if (!probes.every((p) => inside(p, r))) continue;
          if (r.some(([px, py]) => px > xa + 1e-6 && px < xb - 1e-6 && py > ya + 1e-6 && py < yb - 1e-6)) continue;
          // Access: the road in front of the lot must lie inside the area, unless the limit of the
          // area runs along an existing road (edgeAccess)
          if (!edgeAccess && roadW > 0) {
            const mid = row === 0 ? ya - roadW / 2 : yb + roadW / 2;
            if (![[xa + e, mid], [(xa + xb) / 2, mid], [xb - e, mid]].every((p) => inside(p, r))) continue;
          }
          lots.push({ k, row, j, i, xa, xb, ya, yb });
        }
      }
    }
  }
  return { lots, c, s, P, Q, x0, y0 };
}

/**
 * @param {Array<[number, number]>} points  area corners as [lat, lng]
 * @param {{ lotW: number, lotL: number, roadW: number, perBlock: number, edgeAccess?: boolean }} opts
 *   edgeAccess: the limit of the area runs along an existing road, so lots may open onto it
 * @returns {{ lots: Array<Array<[number, number]>>, roads: object|null, stats: object } | null}
 *   lots: closed rings as [lng, lat]; roads: GeoJSON (Multi)Polygon feature clipped to the area
 */
export function autoSubdivide(points, opts) {
  const lotW = Number(opts.lotW);
  const lotL = Number(opts.lotL);
  const roadW = Math.max(0, Number(opts.roadW) || 0);
  const perBlock = Math.max(1, Math.round(Number(opts.perBlock) || 1));
  const edgeAccess = !!opts.edgeAccess;
  if (!(lotW > 0 && lotL > 0) || !points || points.length < 3) return null;

  const xy = points.map(toXY);
  const cx = xy.reduce((a, p) => a + p[0], 0) / xy.length;
  const cy = xy.reduce((a, p) => a + p[1], 0) / xy.length;
  const ring = xy.map(([x, y]) => [x - cx, y - cy]); // local frame, centred

  // Direction of the longest side, and the perpendicular one
  let best = 0;
  let longest = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len > longest) {
      longest = len;
      best = Math.atan2(q[1] - p[1], q[0] - p[0]);
    }
  });

  const cfg = { lotW, lotL, roadW, perBlock, edgeAccess };
  const P = roadW + 2 * lotL;
  const Q = perBlock * lotW + roadW;
  // Grid positions tried: a row of lots or a road starting exactly on the limit of the area (a row of lots
  // along the limit is served by the road on its inner side), plus regular steps in between
  const steps = 6;
  const oys = [0, roadW, roadW + lotL, ...Array.from({ length: steps }, (_, b) => (b * P) / steps)];
  const oxs = [...Array.from({ length: perBlock }, (_, i) => i * lotW), ...Array.from({ length: steps }, (_, a) => (a * Q) / steps)];
  let winner = null;
  [best, best + Math.PI / 2].forEach((angle) => {
    oxs.forEach((ox) =>
      oys.forEach((oy) => {
        const res = layout(ring, angle, cfg, ox, oy);
        // Most lots first; for the same number, the fewest roads (long roads and cross roads)
        const roadsUsed = new Set(res.lots.map((l) => `r${l.row === 0 ? l.k : l.k + 1}`)).size + new Set(res.lots.map((l) => l.j)).size;
        if (!winner || res.lots.length > winner.lots.length || (res.lots.length === winner.lots.length && roadsUsed < winner.roadsUsed)) {
          winner = { ...res, angle, roadsUsed };
        }
      })
    );
  });
  if (!winner || winner.lots.length === 0) return { lots: [], roads: null, stats: { lots: 0, lotAreaM2: lotW * lotL, roadAreaM2: 0, leftoverM2: 0 } };

  const { c, s, x0, y0 } = winner;
  const back = (p) => {
    const [x, y] = unrotate(p, c, s);
    return toLngLat([x + cx, y + cy]);
  };
  const rect = (xa, xb, ya, yb) => {
    const r = [back([xa, ya]), back([xb, ya]), back([xb, yb]), back([xa, yb])];
    return [...r, r[0]];
  };

  // Lots in reading order: road strip by road strip, then along the road
  const sorted = [...winner.lots].sort((a, b) => a.k - b.k || a.row - b.row || a.j - b.j || a.i - b.i);
  const lots = sorted.map((l) => rect(l.xa, l.xb, l.ya, l.yb));

  // Roads only where they serve lots: each long road spans the lots on its two sides,
  // each cross road the lots of the two blocks it separates
  const strips = [];
  const byStrip = new Map();
  winner.lots.forEach((l) => {
    // the road below row 0 of period k, and the road above row 1 (= below row 0 of period k + 1)
    const key = l.row === 0 ? l.k : l.k + 1;
    const cur = byStrip.get(key) || [Infinity, -Infinity];
    byStrip.set(key, [Math.min(cur[0], l.xa), Math.max(cur[1], l.xb)]);
  });
  byStrip.forEach(([xa, xb], k) => {
    const ya = y0 + k * P;
    strips.push(rect(xa - roadW, xb + roadW, ya, ya + roadW));
  });
  const byBlock = new Map();
  winner.lots.forEach((l) => byBlock.set(l.j, [...(byBlock.get(l.j) || []), l]));
  byBlock.forEach((left, j) => {
    const right = byBlock.get(j + 1);
    if (!right) return; // a cross road only between two blocks that both have lots
    const both = [...left, ...right];
    const ya = Math.min(...both.map((l) => l.ya));
    const yb = Math.max(...both.map((l) => l.yb));
    const xa = x0 + j * Q + perBlock * lotW;
    strips.push(rect(xa, xa + roadW, ya - roadW, yb + roadW));
  });

  const area = turf.polygon([[...points.map(([lat, lng]) => [lng, lat]), [points[0][1], points[0][0]]]]);
  let roads = null;
  try {
    const clipped = strips
      .map((r) => turf.intersect(turf.featureCollection([turf.polygon([r]), area])))
      .filter(Boolean);
    roads = clipped.length > 1 ? turf.union(turf.featureCollection(clipped)) : clipped[0] || null;
  } catch {
    roads = null;
  }

  const areaM2 = turf.area(area);
  const lotAreaM2 = lotW * lotL;
  const roadAreaM2 = roads ? turf.area(roads) : 0;
  return {
    lots,
    roads,
    stats: {
      lots: lots.length,
      lotAreaM2,
      roadAreaM2,
      roadPct: areaM2 > 0 ? (roadAreaM2 / areaM2) * 100 : 0,
      leftoverM2: Math.max(0, areaM2 - lots.length * lotAreaM2 - roadAreaM2)
    }
  };
}
