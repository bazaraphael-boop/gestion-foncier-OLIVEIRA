import * as turf from '@turf/turf';
import { getOceanZoneInfo } from './coastalZones';

// Prices of the client portal: a fixed price (USD) per lot format and per distance from the ocean,
// as on the Concession's price sheet. Zone A covers 0 to 200 m; the first 100 m remain a public
// easement of the State, which the portal points out.

export const PRICE_BANDS = [
  { code: 'A', label: 'Zone A', range: '0 à 200\u00a0m' },
  { code: 'B', label: 'Zone B', range: '201 à 400\u00a0m' },
  { code: 'C', label: 'Zone C', range: '401 à 600\u00a0m' },
  { code: 'D', label: 'Zone D', range: 'Plus de 600\u00a0m' }
];

export const DEFAULT_PORTAL_SETTINGS = {
  logoPath: null,
  title: 'Nos tarifs',
  subtitle: 'Suivant la distance de l’Océan',
  promo: true,
  promoLabel: 'Promo',
  paymentNote: 'Avec la possibilité de payer par tranche',
  formats: [
    { id: 'f2030', label: '20/30', areaM2: 600, prices: { A: 30000, B: 18000, C: 9000, D: 4500 } },
    { id: 'f1ha', label: '1 ha', areaM2: 10000, prices: { A: 300000, B: 150000, C: 80000, D: 20000 } }
  ],
  phones: ['+243 81 81 23 576', '+243 99 83 74 495'],
  whatsapp: '+243 81 81 23 576',
  address: '200 Av. Kabinda, Kinshasa',
  intro: '',
  // Areas drawn by the admin for the portal: [{ id, name, status, geometry: Polygon }]
  // (key kept from the first version, when every area was « occupé »)
  occupied: [],
  // Registry parcels marked « Occupé », kept in step by the admin app: [{ id, geometry }]
  occupiedParcels: []
};

const isPrice = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function mergeSettings(data) {
  const d = data && typeof data === 'object' ? data : {};
  const s = { ...DEFAULT_PORTAL_SETTINGS };
  Object.keys(DEFAULT_PORTAL_SETTINGS).forEach((k) => {
    if (d[k] !== undefined && d[k] !== null && !(k === 'formats' && !Array.isArray(d[k])) && !(k === 'phones' && !Array.isArray(d[k])) && !(k === 'occupied' && !Array.isArray(d[k])) && !(k === 'occupiedParcels' && !Array.isArray(d[k]))) s[k] = d[k];
  });
  // Contact entered with the first version of the portal
  if (d.whatsapp === undefined && d.contactWhatsapp) s.whatsapp = d.contactWhatsapp;
  if (d.phones === undefined && d.contactPhone) s.phones = [d.contactPhone];
  s.formats = s.formats
    .filter((f) => f && String(f.label || '').trim())
    .map((f) => ({
      id: f.id || String(f.label),
      label: String(f.label),
      areaM2: Number(f.areaM2) > 0 ? Number(f.areaM2) : null,
      prices: Object.fromEntries(PRICE_BANDS.map((b) => [b.code, isPrice(Number(f.prices?.[b.code])) ? Number(f.prices[b.code]) : null]))
    }));
  s.phones = s.phones.map((p) => String(p).trim()).filter(Boolean);
  const validPolygon = (o) => o && o.geometry?.type === 'Polygon' && o.geometry.coordinates?.[0]?.length >= 4;
  s.occupied = s.occupied.filter(validPolygon);
  s.occupiedParcels = s.occupiedParcels.filter(validPolygon);
  return s;
}

/** Bands that have at least one price: the only rows shown on the price sheet */
export const pricedBands = (settings) => PRICE_BANDS.filter((b) => settings.formats.some((f) => isPrice(f.prices[b.code])));

/** Zone (GeoJSON Feature) of the concession containing the [lng, lat] point, or null */
export function zoneAt([lng, lat], zones) {
  const pt = turf.point([lng, lat]);
  return (
    (zones || []).find((z) => {
      try {
        return z.geometry && turf.booleanPointInPolygon(pt, z);
      } catch {
        return false;
      }
    }) || null
  );
}

/**
 * What the portal shows for a [lng, lat] point.
 * @returns {{ zone, band, distanceMeters, inConcession, inEasement, offers: Array<{ format, price }> }}
 */
// Status of an area on the portal: what the client sees and its colour
export const PORTAL_STATUS = {
  disponible: { label: 'Disponible', color: '#16a34a', stroke: '#22c55e' },
  reserve: { label: 'Réservé', color: '#0ea5e9', stroke: '#38bdf8' }, // sky blue: never mistaken for the orange of disputes
  occupe: { label: 'Déjà occupé', color: '#dc2626', stroke: '#ef4444' }
};
const statusOf = (s) => (PORTAL_STATUS[s] ? s : 'occupe');

/** Every area shown on the portal: drawn by the admin (any status) + registry parcels marked « Occupé » */
export function allPortalAreas(settings) {
  const s = settings || {};
  const drawn = (s.occupied || []).map((o) => ({ ...o, status: statusOf(o.status) }));
  const imported = new Set(drawn.map((o) => o.sourceId).filter(Boolean));
  const parcels = (s.occupiedParcels || [])
    .filter((p) => !imported.has(p.id))
    .map((p) => ({ id: `parcel_${p.id}`, name: '', status: 'occupe', geometry: p.geometry }));
  return [...drawn, ...parcels];
}
/** Kept for older calls */
export const allOccupied = allPortalAreas;

/** Area under the [lng, lat] point (the smallest one when several overlap), or null */
export function areaAt([lng, lat], areas) {
  const pt = turf.point([lng, lat]);
  const hits = (areas || []).filter((o) => {
    try {
      return turf.booleanPointInPolygon(pt, o.geometry);
    } catch {
      return false;
    }
  });
  if (hits.length < 2) return hits[0] || null;
  return hits.reduce((best, o) => (turf.area(o.geometry) < turf.area(best.geometry) ? o : best));
}
export const occupiedAt = areaAt;

/**
 * What the portal shows for a [lng, lat] point.
 * @returns {{ zone, area, band, distanceMeters, inConcession, inEasement, offers: Array<{ format, price }> }}
 */
export function estimateAt([lng, lat], { zones, settings, concession }) {
  const s = mergeSettings(settings);
  let inConcession = true;
  if (concession) {
    try {
      inConcession = turf.booleanPointInPolygon(turf.point([lng, lat]), concession);
    } catch {
      inConcession = true;
    }
  }
  const ocean = getOceanZoneInfo([lng, lat]);
  const distanceMeters = ocean?.distanceMeters ?? null;
  const code = distanceMeters == null ? 'D' : distanceMeters <= 200 ? 'A' : distanceMeters <= 400 ? 'B' : distanceMeters <= 600 ? 'C' : 'D';
  const band = PRICE_BANDS.find((b) => b.code === code);
  return {
    zone: zoneAt([lng, lat], zones),
    area: areaAt([lng, lat], allPortalAreas(s)),
    band,
    distanceMeters,
    inConcession,
    inEasement: distanceMeters != null && distanceMeters <= 100,
    offers: s.formats.map((format) => ({ format, price: format.prices[code] }))
  };
}

const usd = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
/** 50000 -> "50 000 $" */
export const formatUsd = (v) => `${usd.format(v)} $`;
