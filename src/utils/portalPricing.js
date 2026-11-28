import * as turf from '@turf/turf';
import { getOceanZoneInfo } from './coastalZones';

// Price estimate of the client portal, in USD per m²:
//   base price of the concession zone containing the point (or the default price outside every zone)
//   × coefficient of the coastal band (A 101-200 m, B 201-400 m, C 401-600 m, D beyond).
// The 0-100 m band is public land: never for sale.

export const COASTAL_BANDS = [
  { code: 'A', label: 'Zone A', range: '101 à 200 m de l’océan' },
  { code: 'B', label: 'Zone B', range: '201 à 400 m de l’océan' },
  { code: 'C', label: 'Zone C', range: '401 à 600 m de l’océan' },
  { code: 'D', label: 'Zone D', range: 'au-delà de 600 m de l’océan' }
];

export const DEFAULT_PORTAL_SETTINGS = {
  defaultPriceM2: null,
  bandCoefficients: { A: 1.3, B: 1.15, C: 1.05, D: 1 },
  intro: '',
  contactPhone: '',
  contactWhatsapp: ''
};

// Standard lot sizes shown in the estimate
export const LOT_PRESETS = [
  { label: '20 × 25 m', m2: 500 },
  { label: '25 × 40 m', m2: 1000 },
  { label: '50 × 50 m', m2: 2500 }
];

export function mergeSettings(data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    ...DEFAULT_PORTAL_SETTINGS,
    ...d,
    bandCoefficients: { ...DEFAULT_PORTAL_SETTINGS.bandCoefficients, ...(d.bandCoefficients || {}) }
  };
}

const isPrice = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Zone (GeoJSON Feature with properties.price_m2) containing the [lng, lat] point, or null */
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
 * Estimate at a [lng, lat] point.
 * @returns {{ zone, band, distanceMeters, basePrice, coefficient, priceM2, forSale, inConcession }}
 *   priceM2 null = price on request (no base price set)
 */
export function estimateAt([lng, lat], { zones, settings, concession }) {
  const s = mergeSettings(settings);
  let inConcession = true;
  if (concession?.geometry || concession?.type === 'Polygon') {
    try {
      inConcession = turf.booleanPointInPolygon(turf.point([lng, lat]), concession);
    } catch {
      inConcession = true;
    }
  }
  const ocean = getOceanZoneInfo([lng, lat]);
  const bandCode = ocean?.zone || 'D';
  const zone = zoneAt([lng, lat], zones);
  const forSale = inConcession && bandCode !== 'UP';
  const zonePrice = zone ? Number(zone.properties?.price_m2) : NaN;
  const basePrice = isPrice(zonePrice) ? zonePrice : isPrice(Number(s.defaultPriceM2)) ? Number(s.defaultPriceM2) : null;
  const coef = Number(s.bandCoefficients[bandCode]);
  const coefficient = Number.isFinite(coef) && coef > 0 ? coef : 1;
  return {
    zone,
    band: { code: bandCode, name: ocean?.zoneName || 'Zone D', color: ocean?.color || '#10B981' },
    distanceMeters: ocean?.distanceMeters ?? null,
    basePrice,
    coefficient,
    priceM2: forSale && basePrice != null ? Math.round(basePrice * coefficient * 100) / 100 : null,
    forSale,
    inConcession
  };
}

const usd0 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });

export const formatUsd = (v) => (v >= 1000 ? usd0.format(v) : usd2.format(v));
