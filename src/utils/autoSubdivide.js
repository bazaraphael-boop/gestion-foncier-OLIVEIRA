import * as turf from '@turf/turf';
import { latLngToUtm, utmToLatLng } from './utm';

// Automatic lotissement of a measured area: rows of lots back to back, a road between every two rows,
// and a cross road after every few lots, so that every lot opens onto a road (or onto an existing road
// along the limit). The grid follows the longest side of the area; lots may face the road by their
// width or by their length, rows may mix both; the layout giving the most whole lots is kept.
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

const EDGE_SLACK_M = 3;

const rotate = ([x, y], c, s) => [x * c + y * s, -x * s + y * c]; // by -angle
const unrotate = ([x, y], c, s) => [x * c - y * s, x * s + y * c]; // by +angle

// One grid: pairs of rows separated by a road (period P), each row with its own lot depth d and
// frontage f (a 20 × 30 m lot can face the road by its 20 m or by its 30 m side), and a cross road
// after each block of lots. r: area in the rotated frame.
function layout(r, box, { roadW, perBlock, edgeAccess, rows }, ox, oy) {
  const [minX, maxX, minY, maxY] = box;
  const P = roadW + rows[0].d + rows[1].d;
  const fmax = Math.max(rows[0].f, rows[1].f);
  const Q = perBlock * fmax + roadW;
  const lots = [];
  const x0 = minX - ox;
  const y0 = minY - oy;
  const e = 0.01;
  for (let k = 0; y0 + k * P < maxY; k++) {
    for (let row = 0; row < 2; row++) {
      const { d, f } = rows[row];
      const ya = y0 + k * P + roadW + (row === 1 ? rows[0].d : 0);
      const yb = ya + d;
      if (yb < minY || ya > maxY) continue;
      const perRow = Math.max(1, Math.floor((perBlock * fmax + 1e-9) / f));
      // Without inner roads the rows are independent: each one slides along to fit the slanted ends best
      const shifts = roadW > 0 ? [0] : Array.from({ length: 10 }, (_, a) => (a * f) / 10);
      let bestRow = [];
      shifts.forEach((shift) => {
      const rowLots = [];
      for (let j = 0; x0 - shift + j * Q < maxX; j++) {
        for (let i = 0; i < perRow; i++) {
          const xa = x0 - shift + j * Q + i * f;
          const xb = xa + f;
          if (xb < minX || xa > maxX) continue;
          // Whole lot inside: corners and edge midpoints (probed 1 cm inside), no corner of the area inside it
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
          // Access by the front side (row 0 below, row 1 above): an inner road, or the limit of the area
          // when it runs along an existing road (edgeAccess)
          const front = row === 0 ? ya : yb;
          const out = row === 0 ? -1 : 1;
          const xsProbe = [xa + 0.5, (xa + xb) / 2, xb - 0.5];
          const onRoad = roadW > 0 && xsProbe.every((x) => inside([x, front + (out * roadW) / 2], r));
          // (a strip of up to 3 m left between the lot and the limit still gives access)
          const onLimit = edgeAccess && xsProbe.every((x) => !inside([x, front + out * EDGE_SLACK_M], r));
          if (!onRoad && !onLimit) continue;
          rowLots.push({ k, row, j, i, xa, xb, ya, yb });
        }
      }
      if (rowLots.length > bestRow.length) bestRow = rowLots;
      });
      lots.push(...bestRow);
    }
  }
  return { lots, P, Q, fmax, x0, y0 };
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
  const roadW0 = Math.max(0, Number(opts.roadW) || 0);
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

  // Row types: the lot faces the road by its width (depth = length) or by its length (depth = width).
  // Pairs of rows may mix both, which fills narrow strips better. Large areas: plain pairs only (speed).
  const A = { d: lotL, f: lotW };
  const B = { d: lotW, f: lotL };
  let areaApprox = 0;
  ring.forEach(([x, y], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    areaApprox += x * y2 - x2 * y;
  });
  areaApprox = Math.abs(areaApprox) / 2;
  const pairs = lotW === lotL ? [[A, A]] : areaApprox > 200000 ? [[A, A], [B, B]] : [[A, A], [B, B], [A, B], [B, A]];
  // Without any inner road, when the limits run along existing roads and every lot can open onto them
  const roadOptions = edgeAccess && roadW0 > 0 && areaApprox <= 200000 ? [roadW0, 0] : [roadW0];

  const steps = 6;
  let winner = null;
  [best, best + Math.PI / 2].forEach((angle) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const r = ring.map((p) => rotate(p, c, s));
    const xs = r.map((p) => p[0]);
    const ys = r.map((p) => p[1]);
    const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    roadOptions.forEach((roadW) =>
      pairs.forEach((rows) => {
        const cfg = { roadW, perBlock, edgeAccess, rows };
        const P = roadW + rows[0].d + rows[1].d;
        const fmax = Math.max(rows[0].f, rows[1].f);
        const Q = perBlock * fmax + roadW;
        // Grid positions tried: a row or a road starting exactly on the limit, plus regular steps
        const span = box[3] - box[2];
        const toFar = (((P - span) % P) + P) % P; // a pair of rows ending on the far limit
        const oys = [0, roadW, roadW + rows[0].d, toFar, ...Array.from({ length: steps }, (_, b) => (b * P) / steps)];
        const oxs = [...Array.from({ length: perBlock }, (_, i) => i * fmax), ...Array.from({ length: steps }, (_, a) => (a * Q) / steps)];
        oxs.forEach((ox) =>
          oys.forEach((oy) => {
            const res = layout(r, box, cfg, ox, oy);
            // Most lots first; for the same number, the fewest roads
            const roadsUsed =
              roadW > 0 ? new Set(res.lots.map((l) => `r${l.row === 0 ? l.k : l.k + 1}`)).size + new Set(res.lots.map((l) => l.j)).size : 0;
            if (!winner || res.lots.length > winner.lots.length || (res.lots.length === winner.lots.length && roadsUsed < winner.roadsUsed)) {
              winner = { ...res, c, s, roadW, perBlock, roadsUsed };
            }
          })
        );
      })
    );
  });
  if (!winner || winner.lots.length === 0) return { lots: [], roads: null, stats: { lots: 0, lotAreaM2: lotW * lotL, roadAreaM2: 0, leftoverM2: 0 } };

  const { c, s, x0, y0, P, Q, fmax, roadW } = winner;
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
  if (roadW > 0) {
    byStrip.forEach(([xa, xb], k) => {
      const ya = y0 + k * P;
      strips.push(rect(xa - roadW, xb + roadW, ya, ya + roadW));
    });
  }
  const byBlock = new Map();
  winner.lots.forEach((l) => byBlock.set(l.j, [...(byBlock.get(l.j) || []), l]));
  byBlock.forEach((left, j) => {
    const right = byBlock.get(j + 1);
    if (!right || roadW <= 0) return; // a cross road only between two blocks that both have lots
    const both = [...left, ...right];
    const ya = Math.min(...both.map((l) => l.ya));
    const yb = Math.max(...both.map((l) => l.yb));
    const xa = x0 + j * Q + perBlock * fmax;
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
