import * as turf from '@turf/turf';
import { latLngToUtm, utmToLatLng } from './utm';
import { gridArea } from './geoUtils';

// Morcellement of a parcel into lots of a given area, cut in parallel strips. Cuts run across the
// longest side (each lot keeps a share of the long side) or along it. Each cut is placed by
// bisection so that every lot has the requested area on the UTM 33S grid, like the Cadastre surfaces.

export const MIN_LOT_M2 = 300; // arrêté n° 0022 du 20 février 2025: no lot under 300 m²

const toXY = ([lng, lat]) => {
  const { easting, northing } = latLngToUtm(lat, lng);
  return [easting, northing];
};
const toLngLat = ([x, y]) => {
  const { lat, lng } = utmToLatLng(x, y);
  return [lng, lat];
};

// Area (m²) of the part of the ring with u < cut, u = coordinate along the cutting axis
function areaBelow(ring, axis, cut) {
  // Sutherland–Hodgman clip by the half-plane u <= cut (area is exact even for concave rings)
  const out = [];
  const u = (p) => p[0] * axis[0] + p[1] * axis[1];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ua = u(a) - cut;
    const ub = u(b) - cut;
    if (ua <= 0) out.push(a);
    if ((ua < 0 && ub > 0) || (ua > 0 && ub < 0)) {
      const t = ua / (ua - ub);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  let s = 0;
  out.forEach(([x, y], i) => {
    const [x2, y2] = out[(i + 1) % out.length];
    s += x * y2 - x2 * y;
  });
  return Math.abs(s) / 2;
}

/**
 * @param {object} parcel  GeoJSON Feature (Polygon, [lng, lat])
 * @param {{ mode: 'size'|'count', lotHa?: number, count?: number, remainder?: 'merge'|'separate', direction?: 'across'|'along' }} opts
 * @returns {{ pieces: Array<{ geometry: object, areaM2: number }>, areaM2: number, error?: string }}
 */
export function splitParcel(parcel, opts) {
  const outer = parcel?.geometry?.coordinates?.[0];
  if (!outer || outer.length < 4) return { pieces: [], areaM2: 0, error: 'Parcelle sans contour.' };
  const areaM2 = gridArea(parcel);
  const ring = outer.slice(0, -1).map(toXY);

  // Target areas
  let targets = [];
  if (opts.mode === 'count') {
    const n = Math.max(2, Math.round(Number(opts.count) || 2));
    targets = Array(n).fill(areaM2 / n);
  } else {
    const lotM2 = Number(opts.lotHa) * 10000;
    if (!(lotM2 > 0)) return { pieces: [], areaM2, error: 'Indiquez la superficie d’un lot.' };
    const whole = Math.floor(areaM2 / lotM2 + 1e-9);
    const rest = areaM2 - whole * lotM2;
    if (whole < 1 || (whole === 1 && rest < 1)) return { pieces: [], areaM2, error: 'La parcelle est trop petite pour ce découpage.' };
    targets = Array(whole).fill(lotM2);
    if (rest >= 1) {
      if (opts.remainder === 'separate') targets.push(rest);
      else targets[targets.length - 1] += rest;
    }
  }
  if (targets.length < 2) return { pieces: [], areaM2, error: 'Il faut au moins deux lots.' };
  if (targets.some((t) => t < MIN_LOT_M2)) {
    return { pieces: [], areaM2, error: `Un lot ferait moins de ${MIN_LOT_M2} m² : la loi l’interdit (arrêté n° 0022 du 20 février 2025).` };
  }

  // Cutting axis: across the longest side (default) or along it
  let longest = 0;
  let dir = [1, 0];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len > longest) {
      longest = len;
      dir = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    }
  });
  const axis = opts.direction === 'along' ? [-dir[1], dir[0]] : dir;
  const perp = [-axis[1], axis[0]];
  const us = ring.map((p) => p[0] * axis[0] + p[1] * axis[1]);
  const vs = ring.map((p) => p[0] * perp[0] + p[1] * perp[1]);
  const [uMin, uMax, vMin, vMax] = [Math.min(...us), Math.max(...us), Math.min(...vs) - 10, Math.max(...vs) + 10];
  const total = areaBelow(ring, axis, uMax + 1);

  // Cut positions: cumulative areas found by bisection
  const cuts = [uMin - 1];
  let acc = 0;
  targets.slice(0, -1).forEach((t) => {
    acc += t * (total / areaM2); // planar area of this ring vs the grid area (equal, kept for safety)
    let lo = uMin;
    let hi = uMax;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if (areaBelow(ring, axis, mid) < acc) lo = mid;
      else hi = mid;
    }
    cuts.push((lo + hi) / 2);
  });
  cuts.push(uMax + 1);

  // Each strip = parcel ∩ band between two cuts
  const point = (u, v) => toLngLat([u * axis[0] + v * perp[0], u * axis[1] + v * perp[1]]);
  const pieces = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const band = [point(cuts[i], vMin), point(cuts[i + 1], vMin), point(cuts[i + 1], vMax), point(cuts[i], vMax)];
    let part = null;
    try {
      part = turf.intersect(turf.featureCollection([turf.polygon([[...band, band[0]]]), turf.polygon(parcel.geometry.coordinates)]));
    } catch {
      part = null;
    }
    if (!part) return { pieces: [], areaM2, error: 'Découpage impossible pour cette forme : essayez l’autre sens de coupe.' };
    let geometry = part.geometry;
    if (geometry.type === 'MultiPolygon') {
      // A concave parcel can make a lot in two pieces: refused, a lot must be in one block
      return { pieces: [], areaM2, error: 'Avec ce sens de coupe, un lot serait en deux morceaux : essayez l’autre sens.' };
    }
    pieces.push({ geometry, areaM2: gridArea(geometry) });
  }
  return { pieces, areaM2 };
}
