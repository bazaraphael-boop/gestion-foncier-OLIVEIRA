import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MapContainer, TileLayer, Polygon, Tooltip, Marker, CircleMarker, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as turf from '@turf/turf';
import { Loader2, WifiOff, X, Phone, MessageCircle, ChevronLeft, ChevronRight, ChevronsRight, MapPin, Hand, Info, Play, Maximize2 } from 'lucide-react';
import { COASTAL_ZONES, OCEAN_COASTLINE_LEAFLET } from '../utils/coastalZones';
import { fetchPortalData, mediaUrl } from '../services/portalService';
import { estimateAt, formatUsd, pricedBands, PRICE_BANDS, allPortalAreas, PORTAL_STATUS } from '../utils/portalPricing';
import PortalSplash from './PortalSplash';

const SPLASH_MIN_MS = 900;

// Public client portal (…/?portail), without an account. Same look as the Concession's price sheet:
// green banner, price grid per lot format and distance from the ocean, contacts at the bottom.
// Below the grid: places to visit in photos and short videos, and the map to locate a plot.

const GREEN = '#0b7a43';
const DEFAULT_CENTER = [-5.9, 12.33];
const toLatLng = (ring) => ring.map(([lng, lat]) => [lat, lng]);
const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const telHref = (phone) => `tel:${String(phone).replace(/[^\d+]/g, '')}`;
const waHref = (phone, text) => {
  const n = String(phone || '').replace(/[^\d]/g, '');
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
};

const placeIcon = (count) =>
  L.divIcon({
    className: '',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    html: `<div style="width:36px;height:36px;border-radius:9999px;background:${GREEN};border:2.5px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;color:#fff;cursor:pointer;position:relative">
      <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>
      ${count > 1 ? `<span style="position:absolute;top:-4px;right:-4px;min-width:17px;height:17px;padding:0 4px;border-radius:9999px;background:#f5a50b;color:#111;font:700 10px/17px system-ui;text-align:center">${count}</span>` : ''}
    </div>`
  });

// Coastal strips drawn for each price band (Zone A of the price sheet = 0 to 200 m: two strips)
const BAND_STRIPS = { A: ['zone_up', 'zone_a'], B: ['zone_b'], C: ['zone_c'], D: [] };

// Zone D: the part of the concession farther than 600 m from the ocean (same coastline as the
// distance shown to the client), i.e. the concession minus a 600 m band along the coast
const zoneDCache = new WeakMap();
function zoneDOf(concession) {
  if (!concession) return null;
  if (zoneDCache.has(concession)) return zoneDCache.get(concession);
  let result = null;
  try {
    const coast = turf.lineString(OCEAN_COASTLINE_LEAFLET.map(([lat, lng]) => [lng, lat]));
    const band600 = turf.buffer(coast, 600, { units: 'meters', steps: 16 });
    result = turf.difference(turf.featureCollection([concession, band600]));
  } catch {
    result = null;
  }
  zoneDCache.set(concession, result);
  return result;
}

/** Rings of a Polygon / MultiPolygon as Leaflet [lat, lng] positions */
const toLeafletPositions = (geometry) =>
  geometry.type === 'Polygon'
    ? geometry.coordinates.map(toLatLng)
    : geometry.coordinates.map((poly) => poly.map(toLatLng));

function bandBounds(code, concession) {
  if (code === 'D') {
    const d = zoneDOf(concession);
    if (!d) return null;
    const [minX, minY, maxX, maxY] = turf.bbox(d);
    return L.latLngBounds([minY, minX], [maxY, maxX]);
  }
  const pts = COASTAL_ZONES.filter((z) => BAND_STRIPS[code]?.includes(z.id)).flatMap((z) => z.coordinates);
  return pts.length ? L.latLngBounds(pts) : null;
}

/** Frames the concession, or the focused price band */
function FitView({ concession, focusBand, animate = false }) {
  const map = useMap();
  useEffect(() => {
    map.invalidateSize();
    const bounds = focusBand ? bandBounds(focusBand, concession) : null;
    if (bounds) {
      if (animate) map.flyToBounds(bounds, { padding: [24, 24], duration: 0.9 });
      else map.fitBounds(bounds, { padding: [24, 24] });
      return;
    }
    if (!concession) return;
    const [minX, minY, maxX, maxY] = turf.bbox(concession);
    map.fitBounds([[minY, minX], [maxY, maxX]], { padding: [12, 12] });
  }, [concession, focusBand, animate, map]);
  return null;
}

const BASE_LAYERS = {
  satellite: { lyrs: 'y', label: 'Satellite' },
  relief: { lyrs: 'p', label: 'Relief' },
  plan: { lyrs: 'm', label: 'Plan' }
};

function MapLayers({ data, focusBand, pickedPoint, onPlace, baseLayer = 'satellite' }) {
  return (
    <>
      {/* Satellite with roads and names, relief, or road map. scale=2: sharp tiles on phone screens */}
      <TileLayer
        key={baseLayer}
        attribution="© Google"
        url={`https://{s}.google.com/vt/lyrs=${BASE_LAYERS[baseLayer]?.lyrs || 'y'}&x={x}&y={y}&z={z}&hl=fr&scale=2`}
        subdomains={['mt0', 'mt1', 'mt2', 'mt3']}
        className={baseLayer === 'satellite' ? 'portal-satellite-tiles' : ''}
        maxNativeZoom={20}
        maxZoom={21}
      />
      {COASTAL_ZONES.map((band) => {
        const focused = focusBand && BAND_STRIPS[focusBand]?.includes(band.id);
        const dimmed = focusBand && !focused;
        return (
          <Polygon
            key={band.id}
            positions={band.coordinates}
            interactive={false}
            // Landscape stays visible: thin lines only, a fill only on the zone of the chosen price
            pathOptions={{
              color: focused ? '#e9f542' : '#ffffff',
              weight: focused ? 2.5 : 1,
              opacity: focused ? 1 : dimmed ? 0.25 : 0.55,
              dashArray: focused ? null : '3, 5',
              fillColor: '#e9f542',
              fillOpacity: focused ? 0.28 : 0
            }}
          />
        );
      })}
      {data.concession && (
        <Polygon
          positions={toLatLng(data.concession.geometry.coordinates[0])}
          interactive={false}
          pathOptions={{ color: '#fbbf24', weight: 2.5, opacity: 0.95, dashArray: '9, 6', fill: false }}
        />
      )}
      {focusBand === 'D' && zoneDOf(data.concession) && (
        <Polygon
          positions={toLeafletPositions(zoneDOf(data.concession).geometry)}
          interactive={false}
          pathOptions={{ color: '#e9f542', weight: 2.5, fillColor: '#e9f542', fillOpacity: 0.25 }}
        />
      )}
      {/* Areas of the portal: available (green), reserved (orange), occupied (red) */}
      {allPortalAreas(data.settings).map((o) => (
        <Polygon
          key={o.id}
          positions={toLatLng(o.geometry.coordinates[0])}
          interactive={false}
          pathOptions={{ color: PORTAL_STATUS[o.status].stroke, weight: 2, fillColor: PORTAL_STATUS[o.status].color, fillOpacity: o.status === 'disponible' ? 0.3 : 0.45 }}
        >
          {o.name && !['Parcelle occupée', 'Zone occupée', 'Zone disponible', 'Zone réservée'].includes(o.name) && (
            <Tooltip permanent direction="center" className="zone-name-label" opacity={0.95}>
              {o.name}
            </Tooltip>
          )}
        </Polygon>
      ))}
      {data.zones.map((z) => (
        <Polygon
          key={z.id}
          positions={toLatLng(z.geometry.coordinates[0])}
          interactive={false}
          pathOptions={{ color: z.properties.color, weight: 1.5, fillColor: z.properties.color, fillOpacity: 0.05 }}
        >
          <Tooltip permanent direction="center" className="zone-name-label" opacity={0.95}>
            {z.properties.name}
          </Tooltip>
        </Polygon>
      ))}
      {pickedPoint && <CircleMarker center={pickedPoint} radius={8} pathOptions={{ color: '#fff', weight: 3, fillColor: '#f5a50b', fillOpacity: 1 }} />}
      {onPlace &&
        data.places.map((p) => (
          <Marker key={p.id} position={[p.lat, p.lng]} icon={placeIcon((p.media || []).length)} title={p.title} eventHandlers={{ click: () => onPlace(p) }} />
        ))}
    </>
  );
}

/** Full-screen map: opened from the preview or from a price of the grid */
function MapOverlay({ data, focus, onFocusAll, pickedPoint, onPick, onPlace, onClose, sheetOpen }) {
  const [baseLayer, setBaseLayer] = useState('satellite');
  const band = focus ? PRICE_BANDS.find((b) => b.code === focus.band) : null;
  useEffect(() => {
    // Escape first closes the sheet opened above the map
    const onKey = (e) => e.key === 'Escape' && !sheetOpen && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, sheetOpen]);
  return (
    <div className="fixed inset-0 z-[1500] flex flex-col bg-slate-900" role="dialog" aria-modal="true" aria-label="Carte de la concession">
      <div className="flex-shrink-0 text-white pt-[env(safe-area-inset-top)]" style={{ background: GREEN }}>
        <div className="h-14 px-4 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <div className="font-extrabold uppercase text-[15px] tracking-tight truncate">Trouvez votre terrain</div>
            <div className="text-[11.5px] text-white/80 truncate">Touchez un endroit pour voir sa distance et son prix</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer la carte" className="w-10 h-10 -mr-1 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>
      <div className="flex-1 relative min-h-0">
        <MapContainer center={DEFAULT_CENTER} zoom={13} maxZoom={19} minZoom={8} className="w-full h-full z-0">
          <FitView concession={data.concession} focusBand={focus?.band} animate />
          <ClickToEstimate onPick={onPick} />
          <MapLayers data={data} focusBand={focus?.band} pickedPoint={pickedPoint} onPlace={onPlace} baseLayer={baseLayer} />
        </MapContainer>
        {(() => {
          const present = Object.keys(PORTAL_STATUS).filter((st) => allPortalAreas(data.settings).some((o) => o.status === st));
          if (!present.length) return null;
          return (
            <div className="absolute top-3 left-3 z-[1000] rounded-2xl bg-white shadow-lg px-3 py-2 flex flex-col gap-1 text-[12px] font-bold text-slate-800">
              {present.map((st) => (
                <span key={st} className="flex items-center gap-2">
                  <span className="w-3.5 h-3.5 rounded-sm border-2" style={{ background: `${PORTAL_STATUS[st].color}cc`, borderColor: PORTAL_STATUS[st].stroke }} />
                  {PORTAL_STATUS[st].label}
                </span>
              ))}
            </div>
          );
        })()}
        <div className="absolute top-3 right-3 z-[1000] flex rounded-full bg-white shadow-lg p-1" role="group" aria-label="Fond de carte">
          {Object.entries(BASE_LAYERS).map(([id, { label }]) => (
            <button
              key={id}
              type="button"
              onClick={() => setBaseLayer(id)}
              aria-pressed={baseLayer === id}
              className={`h-8 px-3.5 rounded-full text-[12.5px] font-bold ${baseLayer === id ? 'text-white' : 'text-slate-700'}`}
              style={baseLayer === id ? { background: GREEN } : undefined}
            >
              {label}
            </button>
          ))}
        </div>

        {band && (
          <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] inset-x-3 z-[1000] flex justify-center">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-3.5 flex items-center gap-3">
              <span className="w-3 h-10 rounded-full bg-[#e9f542] border-2 border-[#c9d21f] flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="font-extrabold uppercase text-[14px] text-slate-950">
                  {band.label} · {band.range}
                </div>
                <div className="text-[12.5px] text-slate-600">
                  {focus.format ? (
                    <>
                      Lot {focus.format.label} : <strong className="text-slate-950">{focus.price ? formatUsd(focus.price) : 'Sur demande'}</strong>
                    </>
                  ) : (
                    'Zone en jaune sur la carte'
                  )}
                </div>
              </div>
              <button type="button" onClick={onFocusAll} className="h-9 px-3 rounded-lg border border-slate-300 text-[12px] font-semibold text-slate-800 flex-shrink-0">
                Toute la concession
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ClickToEstimate({ onPick }) {
  useMapEvents({ click: (e) => onPick([e.latlng.lng, e.latlng.lat]) });
  return null;
}

function Chevron() {
  return (
    <span className="w-6 h-6 min-[375px]:w-7 min-[375px]:h-7 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: GREEN }}>
      <ChevronsRight className="w-4 h-4 text-white" strokeWidth={3} />
    </span>
  );
}

function Sheet({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Fermer" onClick={onClose} className="absolute inset-0 bg-slate-950/60 cursor-default" />
      <div className="relative w-full sm:max-w-lg max-h-[88dvh] bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center gap-2 px-4 h-12 border-b border-slate-100 flex-shrink-0">
          <h2 className="font-bold text-[15px] text-slate-900 truncate flex-1">{title}</h2>
          <button type="button" onClick={onClose} className="w-9 h-9 -mr-2 rounded-lg hover:bg-slate-100 flex items-center justify-center" aria-label="Fermer">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-4 space-y-4">{children}</div>
      </div>
    </div>
  );
}

function ContactButtons({ settings, text }) {
  const wa = waHref(settings.whatsapp, text);
  const phone = settings.phones[0];
  if (!wa && !phone) return null;
  return (
    <div className="flex gap-2">
      {wa && (
        <a href={wa} target="_blank" rel="noopener noreferrer" className="flex-1 h-11 rounded-xl text-white text-[14px] font-bold flex items-center justify-center gap-2" style={{ background: GREEN }}>
          <MessageCircle className="w-4 h-4" /> WhatsApp
        </a>
      )}
      {phone && (
        <a href={telHref(phone)} className="flex-1 h-11 rounded-xl bg-[#f5a50b] text-slate-950 text-[14px] font-bold flex items-center justify-center gap-2">
          <Phone className="w-4 h-4" /> Appeler
        </a>
      )}
    </div>
  );
}

/* ─────────────── Price sheet, as on the printed one ─────────────── */

function PriceGrid({ settings, onSelect }) {
  const bands = pricedBands(settings);
  const formats = settings.formats.filter((f) => bands.some((b) => f.prices[b.code]));
  return (
    <div className="relative">
    {settings.promo && (
      <div
        className="absolute -top-4 right-3 sm:-right-3 z-10 rotate-[8deg] rounded-lg px-4 py-1.5 text-white font-extrabold uppercase tracking-wider text-[14px] sm:text-[16px] shadow-[0_6px_16px_-4px_rgba(0,0,0,0.45)]"
        style={{ background: 'linear-gradient(90deg,#0b7a43,#18c46a)' }}
      >
        {settings.promoLabel}
      </div>
    )}
    <div className="bg-white rounded-2xl shadow-[0_20px_50px_-20px_rgba(0,0,0,0.45)] px-3.5 sm:px-6 pt-6 pb-5">
      <div className="grid grid-cols-[72px_1fr_auto] sm:grid-cols-[110px_1fr_auto] gap-x-2 sm:gap-x-4 mb-2.5 text-[12px] sm:text-[14px] font-extrabold uppercase" style={{ color: GREEN }}>
        <span className="text-center">Dimension</span>
        <span className="text-center">Distance</span>
        <span className="text-right pr-1">Prix</span>
      </div>

      {formats.length === 0 && <p className="text-center text-[14px] text-slate-500 py-6">Tarifs bientôt disponibles. Contactez-nous.</p>}

      <div className="space-y-3">
        {formats.map((f) => (
          <div key={f.id} className="flex border-2 border-slate-200 rounded-md overflow-hidden">
            <div className="w-[64px] min-[375px]:w-[72px] sm:w-[110px] flex-shrink-0 bg-[#c9c9c9] flex flex-col items-center justify-center px-1 py-3">
              <span className="text-white font-extrabold text-[22px] sm:text-[30px] leading-none text-center drop-shadow-[0_1px_1px_rgba(0,0,0,0.15)]">{f.label}</span>
              {f.areaM2 && f.label.toLowerCase().indexOf('ha') === -1 && (
                <span className="mt-1 text-[10.5px] font-semibold text-white/90">{nf.format(f.areaM2)} m²</span>
              )}
            </div>
            <ul className="flex-1 py-2.5 px-2 sm:px-4 space-y-2">
              {bands.map((b) => (
                <li key={b.code}>
                  <button
                    type="button"
                    onClick={() => onSelect({ band: b.code, format: f, price: f.prices[b.code] })}
                    aria-label={`Lot ${f.label}, ${b.label} (${b.range} de l’océan) : ${f.prices[b.code] ? formatUsd(f.prices[b.code]) : 'sur demande'}. Voir la zone sur la carte`}
                    className="w-full flex items-center gap-2 sm:gap-3 rounded-lg -mx-1 px-1 py-0.5 hover:bg-emerald-50 active:bg-emerald-100 transition-colors cursor-pointer"
                  >
                  <div className="flex-1 min-w-0 text-center leading-tight">
                    <div className="font-extrabold text-[12.5px] min-[375px]:text-[13.5px] sm:text-[17px] text-slate-950 uppercase">{b.range}</div>
                    <div className="text-[11px] sm:text-[12.5px] text-slate-700 uppercase">({b.label})</div>
                  </div>
                  <Chevron />
                  <div className="min-w-[74px] min-[375px]:min-w-[88px] sm:min-w-[130px] text-right font-extrabold text-[14px] min-[375px]:text-[15px] sm:text-[20px] text-slate-950 tabular-nums whitespace-nowrap">
                    {f.prices[b.code] ? formatUsd(f.prices[b.code]) : <span className="text-[12px] font-semibold text-slate-500">Sur demande</span>}
                  </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {settings.paymentNote && <p className="text-center text-[13.5px] sm:text-[15px] text-slate-800 mt-4">{settings.paymentNote}</p>}
      {formats.length > 0 && (
        <p className="text-center text-[12px] mt-1.5 font-semibold flex items-center justify-center gap-1.5" style={{ color: GREEN }}>
          <MapPin className="w-3.5 h-3.5" /> Touchez un prix pour voir la zone sur la carte
        </p>
      )}
    </div>
    </div>
  );
}

/* ─────────────── Sheets ─────────────── */

function EstimateSheet({ estimate, settings, onClose }) {
  const zoneName = estimate.zone?.properties?.name;
  const message = `Bonjour, je suis intéressé(e) par un terrain en ${estimate.band.label} (${estimate.band.range} de l'océan) dans la Concession d'Oliveira. Pouvez-vous me renseigner ?`;
  return (
    <Sheet title="Prix à cet endroit" onClose={onClose}>
      {!estimate.inConcession ? (
        <p className="rounded-xl bg-slate-100 text-slate-700 text-[14px] p-3.5">Cet endroit est en dehors de la concession. Touchez un point à l’intérieur du contour orange.</p>
      ) : (
        <>
          <div className="rounded-xl text-white p-4" style={{ background: `linear-gradient(135deg, ${GREEN}, #12a35a)` }}>
            <div className="text-[12px] font-semibold text-[#e9f542] uppercase">{estimate.band.label} · {estimate.band.range} de l’océan</div>
            <div className="text-[22px] font-extrabold leading-tight mt-0.5">
              {estimate.distanceMeters != null ? `À ${nf.format(estimate.distanceMeters)} m de l’océan` : 'Concession d’Oliveira'}
            </div>
            {zoneName && <div className="text-[12.5px] text-white/85 mt-1">{zoneName}</div>}
          </div>
          {estimate.area?.status === 'occupe' ? (
            <div className="rounded-xl bg-rose-50 border-2 border-rose-200 p-4">
              <div className="font-extrabold uppercase text-[16px] text-rose-700">Déjà occupé</div>
              <p className="text-[13px] text-rose-900 mt-1">
                Ce terrain{estimate.area.name && !['Zone occupée', 'Parcelle occupée'].includes(estimate.area.name) ? ` (${estimate.area.name})` : ''} n’est plus disponible. Contactez-nous : nous vous proposerons les terrains libres les plus proches.
              </p>
            </div>
          ) : estimate.area?.status === 'reserve' ? (
            <div className="rounded-xl bg-amber-50 border-2 border-amber-200 p-4">
              <div className="font-extrabold uppercase text-[16px] text-amber-700">Réservé</div>
              <p className="text-[13px] text-amber-900 mt-1">
                Ce terrain{estimate.area.name && estimate.area.name !== 'Zone réservée' ? ` (${estimate.area.name})` : ''} est réservé pour le moment. Contactez-nous pour savoir s’il se libère ou pour un terrain voisin.
              </p>
            </div>
          ) : (
          <div className="space-y-2">
            {estimate.area?.status === 'disponible' && (
              <div className="rounded-xl bg-emerald-50 border-2 border-emerald-200 px-3 py-2.5 flex items-center gap-2 text-emerald-800 font-extrabold uppercase text-[14px]">
                <span className="w-3 h-3 rounded-full bg-emerald-600" /> Terrain disponible
                {estimate.area.name && estimate.area.name !== 'Zone disponible' && <span className="normal-case font-semibold text-[12.5px] text-emerald-700">· {estimate.area.name}</span>}
              </div>
            )}
            {estimate.offers.map(({ format, price }) => (
              <div key={format.id} className="flex items-center gap-3 rounded-xl border-2 border-slate-200 px-3 py-2.5">
                <span className="w-16 h-11 rounded-md bg-[#c9c9c9] text-white font-extrabold text-[17px] flex items-center justify-center flex-shrink-0">{format.label}</span>
                <span className="flex-1 text-[12.5px] text-slate-600">{format.areaM2 ? `${nf.format(format.areaM2)} m²` : ''}</span>
                <Chevron />
                <span className="font-extrabold text-[18px] text-slate-950 tabular-nums">{price ? formatUsd(price) : <span className="text-[13px] font-semibold text-slate-500">Sur demande</span>}</span>
              </div>
            ))}
          </div>
          )}
          {estimate.inEasement && (
            <p className="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[12.5px] p-3">
              Les 100 premiers mètres depuis l’océan sont une servitude de l’État : renseignez-vous auprès de la Concession avant tout projet de construction.
            </p>
          )}
          {settings.paymentNote && <p className="text-center text-[13px] text-slate-700">{settings.paymentNote}</p>}
        </>
      )}
      <p className="text-[11.5px] text-slate-500 flex gap-1.5">
        <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" /> Prix indicatifs. Le prix définitif est confirmé par la Concession.
      </p>
      <ContactButtons settings={settings} text={message} />
    </Sheet>
  );
}

function PlaceSheet({ place, settings, onClose }) {
  const media = place.media || [];
  const [index, setIndex] = useState(0);
  const item = media[index];
  const go = (step) => setIndex((i) => (i + step + media.length) % media.length);
  return (
    <Sheet title={place.title} onClose={onClose}>
      {item ? (
        <div className="-mx-4 -mt-4 bg-black relative aspect-[4/3] max-h-[55dvh] flex items-center justify-center">
          {item.type === 'video' ? (
            <video key={item.path} src={mediaUrl(item.path)} className="w-full h-full object-contain" autoPlay muted loop playsInline controls />
          ) : (
            <img key={item.path} src={mediaUrl(item.path)} alt={place.title} className="w-full h-full object-contain" />
          )}
          {media.length > 1 && (
            <>
              <button type="button" onClick={() => go(-1)} aria-label="Précédent" className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/55 text-white flex items-center justify-center">
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button type="button" onClick={() => go(1)} aria-label="Suivant" className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/55 text-white flex items-center justify-center">
                <ChevronRight className="w-5 h-5" />
              </button>
              <div className="absolute bottom-2 inset-x-0 flex justify-center gap-1.5">
                {media.map((m, i) => (
                  <button key={m.path} type="button" onClick={() => setIndex(i)} aria-label={`Média ${i + 1}`} className={`w-2 h-2 rounded-full ${i === index ? 'bg-white' : 'bg-white/45'}`} />
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <p className="text-[13px] text-slate-500">Pas encore de photo pour ce lieu.</p>
      )}
      {place.description && <p className="text-[14px] text-slate-700 whitespace-pre-line">{place.description}</p>}
      <ContactButtons settings={settings} text={`Bonjour, je souhaite des informations sur « ${place.title} » dans la Concession d'Oliveira.`} />
    </Sheet>
  );
}

function PlaceCard({ place, onOpen }) {
  const cover = (place.media || []).find((m) => m.type === 'image') || place.media?.[0];
  const videos = (place.media || []).filter((m) => m.type === 'video').length;
  return (
    <button type="button" onClick={onOpen} className="w-[210px] flex-shrink-0 snap-start text-left rounded-2xl overflow-hidden bg-white shadow-[0_8px_24px_-12px_rgba(0,0,0,0.35)]">
      <div className="relative aspect-[4/3] bg-slate-200">
        {cover?.type === 'image' && <img src={mediaUrl(cover.path)} alt="" loading="lazy" className="w-full h-full object-cover" />}
        {cover?.type === 'video' && <video src={`${mediaUrl(cover.path)}#t=0.5`} muted playsInline preload="metadata" className="w-full h-full object-cover" />}
        {videos > 0 && (
          <span className="absolute bottom-2 left-2 rounded-full bg-black/65 text-white text-[11px] font-semibold px-2 py-0.5 flex items-center gap-1">
            <Play className="w-3 h-3" /> {videos} vidéo{videos > 1 ? 's' : ''}
          </span>
        )}
      </div>
      <div className="px-3 py-2.5 text-[13.5px] font-bold text-slate-900 line-clamp-2">{place.title}</div>
    </button>
  );
}

/* ─────────────── Background: drone views of the concession, in a loop ─────────────── */

// Light copies (820 px) for phones, full size for wide screens
const BACKGROUNDS = [1, 2, 3].map((n) => ({ src: `./portal-bg-${n}.webp`, srcSet: `./portal-bg-${n}-m.webp 820w, ./portal-bg-${n}.webp 1366w` }));
const SLIDE_MS = 7000;

function BackgroundSlideshow() {
  const [index, setIndex] = useState(0);
  // Images are added one at a time: the next one only starts loading once the first is shown
  const [mounted, setMounted] = useState(1);
  useEffect(() => {
    const t = setInterval(() => setIndex((i) => (i + 1) % BACKGROUNDS.length), SLIDE_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    setMounted((m) => Math.min(BACKGROUNDS.length, Math.max(m, index + 2)));
  }, [index]);
  return (
    <div className="fixed inset-0 z-0 overflow-hidden bg-[#07603a]" aria-hidden="true">
      {BACKGROUNDS.slice(0, mounted).map(({ src, srcSet }, i) => (
        <img
          key={src}
          src={src}
          srcSet={srcSet}
          sizes="(max-width: 640px) 270px, 100vw"
          alt=""
          decoding="async"
          className={`portal-bg-slide absolute inset-0 w-full h-full object-cover transition-opacity duration-[1500ms] ease-in-out ${i === index ? 'opacity-100 portal-bg-active' : 'opacity-0'}`}
        />
      ))}
      {/* Green at the top for the title, darker below so the white panels stand out */}
      <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(7,96,58,0.78) 0%, rgba(7,96,58,0.35) 30%, rgba(0,0,0,0.25) 60%, rgba(0,0,0,0.55) 100%)' }} />
      <style>{`
        .portal-bg-active { animation: portal-kenburns ${SLIDE_MS + 1500}ms ease-out both; }
        @keyframes portal-kenburns { from { transform: scale(1.12) translate3d(-1.5%, 0, 0); } to { transform: scale(1) translate3d(0, 0, 0); } }
        @media (prefers-reduced-motion: reduce) { .portal-bg-active { animation: none; } .portal-bg-slide { transition: none; } }
      `}</style>
    </div>
  );
}

/* ─────────────── Page ─────────────── */

export default function PortalPage() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [pickedPoint, setPickedPoint] = useState(null);
  const [place, setPlace] = useState(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [focus, setFocus] = useState(null); // { band, format, price } chosen in the grid

  // The phone's back button closes the full-screen map instead of leaving the portal
  const openMap = useCallback((nextFocus = null) => {
    setFocus(nextFocus);
    setMapOpen(true);
    window.history.pushState({ portalMap: true }, '');
  }, []);
  const closeMap = useCallback(() => window.history.back(), []);
  useEffect(() => {
    const onPop = () => setMapOpen(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // Welcome picture: kept at least SPLASH_MIN_MS so it can be seen, then fades out
  const [splash, setSplash] = useState('shown'); // 'shown' | 'leaving' | 'gone'
  const [minDelayDone, setMinDelayDone] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setMinDelayDone(true), SPLASH_MIN_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (splash === 'shown' && minDelayDone && (data || failed)) setSplash('leaving');
  }, [splash, minDelayDone, data, failed]);

  useEffect(() => {
    if (splash !== 'leaving') return undefined;
    const t = setTimeout(() => setSplash('gone'), 500);
    return () => clearTimeout(t);
  }, [splash]);

  const load = useCallback(() => {
    setFailed(null);
    fetchPortalData()
      .then(async (d) => {
        // Concession not readable yet: the official outline shipped with the app
        if (!d.concession) {
          const [{ DEFAULT_KML_DATA }, { parseKMLToGeoJSON, extractMainConcessionPolygon }] = await Promise.all([
            import('../data/defaultConcession'),
            import('../utils/kmlParser')
          ]);
          d.concession = extractMainConcessionPolygon(parseKMLToGeoJSON(DEFAULT_KML_DATA));
        }
        setData(d);
      })
      .catch((err) => setFailed(err.message));
  }, []);

  useEffect(() => {
    document.title = 'Nos tarifs | Concession Manuel Joaquim d’Oliveira, Muanda';
    load();
  }, [load]);

  const handlePick = useCallback(
    (lngLat) => {
      if (!data) return;
      setPickedPoint([lngLat[1], lngLat[0]]);
      setEstimate(estimateAt(lngLat, data));
    },
    [data]
  );

  const settings = data?.settings;

  return (
    <>
      {/* Outside the scrolling page: a fixed layer inside it would swallow the mouse wheel on the
          sides of a wide screen, where only the background shows */}
      <BackgroundSlideshow />
      <div className="fixed inset-0 z-10 overflow-y-auto overscroll-contain font-sans text-slate-900">
      {/* Banner */}
      <header className="relative z-10 text-white pt-[env(safe-area-inset-top)] [text-shadow:0_2px_12px_rgba(0,0,0,0.45)]">
        <div className="relative max-w-3xl mx-auto px-5 pt-8 pb-28 sm:pt-12 sm:pb-32 flex items-start gap-4">
          <div className="flex-1 min-w-0">
            <h1 className="font-extrabold uppercase tracking-tight leading-[0.95] text-[44px] sm:text-[72px]">{settings?.title || 'Nos tarifs'}</h1>
            <p className="font-bold text-[#e9f542] text-[22px] sm:text-[34px] leading-tight mt-2 max-w-md">{settings?.subtitle || 'Suivant la distance de l’Océan'}</p>
          </div>
          {settings?.logoPath && <img src={mediaUrl(settings.logoPath)} alt="Logo" className="w-20 h-20 sm:w-28 sm:h-28 object-contain flex-shrink-0" />}
        </div>
      </header>

      <main className="relative z-10 max-w-3xl mx-auto px-4 -mt-24 sm:-mt-28 pb-8 space-y-6">
        {!data && !failed && (
          <div role="status" className="bg-white rounded-2xl p-10 flex items-center justify-center gap-2 text-slate-600 text-[14px] shadow-lg">
            <Loader2 className="w-5 h-5 animate-spin" /> Chargement des tarifs…
          </div>
        )}
        {failed && (
          <div className="bg-white rounded-2xl p-6 text-center space-y-3 shadow-lg">
            <WifiOff className="w-8 h-8 mx-auto text-slate-400" />
            <p className="text-[14px] text-slate-700">{failed}</p>
            <button type="button" onClick={load} className="h-10 px-5 rounded-xl text-white text-[13px] font-bold" style={{ background: GREEN }}>
              Réessayer
            </button>
          </div>
        )}

        {data && (
          <>
            <PriceGrid settings={settings} onSelect={(f) => openMap(f)} />

            {settings.intro && <p className="text-center text-[15px] font-semibold text-white max-w-xl mx-auto [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">{settings.intro}</p>}

            {data.places.length > 0 && (
              <section className="bg-white/95 backdrop-blur-sm rounded-2xl p-4 sm:p-5 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.55)]">
                <h2 className="font-extrabold uppercase text-[20px] sm:text-[24px] tracking-tight" style={{ color: GREEN }}>Visitez les lieux</h2>
                <p className="text-[13.5px] text-slate-600 mb-3">Photos et vidéos prises sur place.</p>
                <div className="-mx-4 px-4 flex gap-3 overflow-x-auto snap-x snap-mandatory pb-2">
                  {data.places.map((p) => (
                    <PlaceCard key={p.id} place={p} onOpen={() => setPlace(p)} />
                  ))}
                </div>
              </section>
            )}

            <section className="bg-white/95 backdrop-blur-sm rounded-2xl p-4 sm:p-5 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.55)]">
              <h2 className="font-extrabold uppercase text-[20px] sm:text-[24px] tracking-tight" style={{ color: GREEN }}>Trouvez votre terrain</h2>
              <p className="text-[13.5px] text-slate-600 mb-3 flex gap-1.5">
                <Hand className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: GREEN }} />
                <span>
                  Ouvrez la carte puis touchez un endroit de la concession pour voir sa distance de l’océan et son prix. Les ronds{' '}
                  <MapPin className="inline w-3.5 h-3.5 -mt-0.5" /> montrent les lieux en images.
                </span>
              </p>
              <div className="relative h-[46vh] min-h-[280px] rounded-2xl overflow-hidden shadow-[0_8px_24px_-12px_rgba(0,0,0,0.4)] bg-slate-800">
                <MapContainer
                  center={DEFAULT_CENTER}
                  zoom={13}
                  className="w-full h-full z-0"
                  dragging={false}
                  touchZoom={false}
                  doubleClickZoom={false}
                  scrollWheelZoom={false}
                  boxZoom={false}
                  keyboard={false}
                  zoomControl={false}
                  attributionControl={false}
                >
                  <FitView concession={data.concession} />
                  <MapLayers data={data} pickedPoint={null} onPlace={null} />
                </MapContainer>
                <button
                  type="button"
                  onClick={() => openMap(null)}
                  aria-label="Ouvrir la carte en plein écran"
                  className="absolute inset-0 z-[500] flex items-end justify-center pb-4 bg-gradient-to-t from-black/40 via-transparent to-transparent cursor-pointer"
                >
                  <span className="h-11 px-5 rounded-full text-white text-[14px] font-bold flex items-center gap-2 shadow-lg" style={{ background: GREEN }}>
                    <Maximize2 className="w-4 h-4" /> Ouvrir la carte
                  </span>
                </button>
              </div>
            </section>
          </>
        )}
      </main>

      {/* Contacts, as on the price sheet */}
      {settings && (settings.phones.length > 0 || settings.address) && (
        <footer className="relative z-10 grid sm:grid-cols-2 pb-[env(safe-area-inset-bottom)]">
          {settings.phones.length > 0 && (
            <div className="bg-[#f5a50b] px-5 py-5 flex items-center gap-4">
              <span className="w-14 h-14 rounded-full border-[3px] border-white flex items-center justify-center flex-shrink-0">
                <Phone className="w-7 h-7 text-white" />
              </span>
              <div className="space-y-0.5">
                {settings.phones.map((p) => (
                  <a key={p} href={telHref(p)} className="block font-extrabold text-white text-[20px] sm:text-[22px] leading-tight tabular-nums">
                    {p}
                  </a>
                ))}
              </div>
            </div>
          )}
          <div className="px-5 py-5 flex flex-col justify-center gap-3" style={{ background: `linear-gradient(90deg, ${GREEN}, #0f6b4f)` }}>
            {settings.address && <p className="text-white text-[16px]">{settings.address}</p>}
            {waHref(settings.whatsapp, 'x') && (
              <a
                href={waHref(settings.whatsapp, 'Bonjour, je souhaite des informations sur les terrains de la Concession d’Oliveira à Muanda.')}
                target="_blank"
                rel="noopener noreferrer"
                className="self-start h-11 px-5 rounded-xl bg-white text-[14px] font-bold flex items-center gap-2"
                style={{ color: GREEN }}
              >
                <MessageCircle className="w-4 h-4" /> Écrire sur WhatsApp
              </a>
            )}
          </div>
        </footer>
      )}

      {splash !== 'gone' && <PortalSplash leaving={splash === 'leaving'} />}
      {mapOpen && data && (
        <MapOverlay
          data={data}
          focus={focus}
          onFocusAll={() => setFocus(null)}
          pickedPoint={pickedPoint}
          onPick={handlePick}
          onPlace={setPlace}
          onClose={closeMap}
          sheetOpen={!!estimate || !!place}
        />
      )}
      {estimate && <EstimateSheet estimate={estimate} settings={settings} onClose={() => setEstimate(null)} />}
      {place && <PlaceSheet place={place} settings={settings} onClose={() => setPlace(null)} />}
    </div>
    </>
  );
}
