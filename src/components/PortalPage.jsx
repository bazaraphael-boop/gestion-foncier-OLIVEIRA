import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, Polygon, Tooltip, Marker, CircleMarker, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as turf from '@turf/turf';
import { Loader2, WifiOff, X, Tag, Images, MapPin, Phone, MessageCircle, ChevronLeft, ChevronRight, Info, Hand } from 'lucide-react';
import { COASTAL_ZONES } from '../utils/coastalZones';
import { fetchPortalData, mediaUrl } from '../services/portalService';
import { COASTAL_BANDS, LOT_PRESETS, estimateAt, formatUsd } from '../utils/portalPricing';
import { parseKMLToGeoJSON, extractMainConcessionPolygon } from '../utils/kmlParser';

// Public client portal (…/?portail), without an account: the concession on satellite imagery,
// the indicative price per zone, and places to visit in photos and short videos.

const DEFAULT_CENTER = [-5.9, 12.33];
const toLatLng = (ring) => ring.map(([lng, lat]) => [lat, lng]);
const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

const placeIcon = (count) =>
  L.divIcon({
    className: '',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    html: `<div style="width:36px;height:36px;border-radius:9999px;background:#0f2540;border:2.5px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;color:#fff;cursor:pointer">
      <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>
      ${count > 1 ? `<span style="position:absolute;top:-4px;right:-4px;min-width:17px;height:17px;padding:0 4px;border-radius:9999px;background:#f59e0b;color:#0f172a;font:700 10px/17px system-ui;text-align:center">${count}</span>` : ''}
    </div>`
  });

function FitConcession({ concession }) {
  const map = useMap();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !concession) return;
    done.current = true;
    const [minX, minY, maxX, maxY] = turf.bbox(concession);
    map.fitBounds([[minY, minX], [maxY, maxX]], { padding: [16, 16] });
  }, [concession, map]);
  return null;
}

function ClickToEstimate({ onPick }) {
  useMapEvents({ click: (e) => onPick([e.latlng.lng, e.latlng.lat]) });
  return null;
}

function contactLinks(settings, text) {
  const wa = String(settings.contactWhatsapp || '').replace(/[^\d]/g, '');
  const tel = String(settings.contactPhone || '').replace(/[^\d+]/g, '');
  return {
    whatsapp: wa ? `https://wa.me/${wa}?text=${encodeURIComponent(text)}` : null,
    phone: tel ? `tel:${tel}` : null
  };
}

function ContactButtons({ settings, text }) {
  const { whatsapp, phone } = contactLinks(settings, text);
  if (!whatsapp && !phone) return null;
  return (
    <div className="flex gap-2">
      {whatsapp && (
        <a href={whatsapp} target="_blank" rel="noopener noreferrer" className="flex-1 h-10 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold flex items-center justify-center gap-2">
          <MessageCircle className="w-4 h-4" /> WhatsApp
        </a>
      )}
      {phone && (
        <a href={phone} className="flex-1 h-10 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center justify-center gap-2">
          <Phone className="w-4 h-4" /> Appeler
        </a>
      )}
    </div>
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
          <h2 className="font-semibold text-[15px] text-slate-900 truncate flex-1">{title}</h2>
          <button type="button" onClick={onClose} className="w-9 h-9 -mr-2 rounded-lg hover:bg-slate-100 flex items-center justify-center" aria-label="Fermer">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-4 space-y-4">{children}</div>
      </div>
    </div>
  );
}

function EstimateSheet({ estimate, settings, onClose }) {
  const [customM2, setCustomM2] = useState('');
  const custom = Number(String(customM2).replace(/\s/g, '').replace(',', '.'));
  const zoneName = estimate.zone?.properties?.name || 'Hors zone délimitée';
  const message = `Bonjour, je suis intéressé(e) par un terrain dans la Concession d'Oliveira (${zoneName}, ${estimate.band.name}). Pouvez-vous me renseigner ?`;

  return (
    <Sheet title="Estimation à cet endroit" onClose={onClose}>
      <dl className="grid grid-cols-2 gap-2 text-[13px]">
        <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
          <dt className="text-[11px] text-slate-500">Zone</dt>
          <dd className="font-semibold text-slate-900 flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: estimate.zone?.properties?.color || '#94a3b8' }} />
            {zoneName}
          </dd>
        </div>
        <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
          <dt className="text-[11px] text-slate-500">Distance de l’océan</dt>
          <dd className="font-semibold text-slate-900 flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: estimate.band.color }} />
            {estimate.distanceMeters != null ? `${nf.format(estimate.distanceMeters)} m` : '—'}
          </dd>
        </div>
      </dl>

      {!estimate.inConcession ? (
        <p className="rounded-lg bg-slate-100 text-slate-700 text-[13px] p-3">Cet endroit est en dehors de la concession.</p>
      ) : !estimate.forSale ? (
        <p className="rounded-lg bg-rose-50 border border-rose-200 text-rose-900 text-[13px] p-3">
          Bande des 100 m de l’océan : domaine public de l’État, non vendable et non constructible.
        </p>
      ) : estimate.priceM2 == null ? (
        <p className="rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[13px] p-3">Prix sur demande pour cet endroit.</p>
      ) : (
        <>
          <div className="rounded-xl bg-brand-900 text-white p-4">
            <div className="text-[12px] text-brand-200">Prix indicatif</div>
            <div className="text-2xl font-bold tabular-nums">{formatUsd(estimate.priceM2)} <span className="text-[14px] font-medium text-brand-200">/ m²</span></div>
            <div className="text-[11.5px] text-brand-200 mt-1">
              {estimate.band.name}
              {estimate.coefficient !== 1 && ` · prix de la zone ${formatUsd(estimate.basePrice)} × ${String(estimate.coefficient).replace('.', ',')}`}
            </div>
          </div>
          <table className="w-full text-[13px]">
            <tbody>
              {LOT_PRESETS.map((lot) => (
                <tr key={lot.m2} className="border-b border-slate-100">
                  <td className="py-2 text-slate-600">Lot {lot.label} <span className="text-slate-400">({nf.format(lot.m2)} m²)</span></td>
                  <td className="py-2 text-right font-semibold tabular-nums text-slate-900">{formatUsd(lot.m2 * estimate.priceM2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <label className="block text-[12px] text-slate-600">
            Autre surface (m²)
            <div className="mt-1 flex items-center gap-2">
              <input
                type="text"
                inputMode="decimal"
                value={customM2}
                onChange={(e) => setCustomM2(e.target.value)}
                placeholder="ex. 800"
                className="flex-1 min-w-0 h-10 px-3 border border-slate-300 rounded-lg text-[14px] focus:outline-none focus:border-brand-500"
              />
              <span className="min-w-[110px] text-right font-semibold tabular-nums text-slate-900">
                {custom > 0 ? formatUsd(custom * estimate.priceM2) : '—'}
              </span>
            </div>
          </label>
        </>
      )}

      <p className="text-[11.5px] text-slate-500 flex gap-1.5">
        <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
        Estimation indicative et non contractuelle. Le prix définitif est confirmé par la Concession.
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
                  <button
                    key={m.path}
                    type="button"
                    onClick={() => setIndex(i)}
                    aria-label={`Média ${i + 1}`}
                    className={`w-2 h-2 rounded-full ${i === index ? 'bg-white' : 'bg-white/45'}`}
                  />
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

function PricesSheet({ data, onClose }) {
  const { zones, settings } = data;
  const priced = zones.filter((z) => z.properties.price_m2 > 0);
  return (
    <Sheet title="Tarifs par zone" onClose={onClose}>
      <p className="text-[13px] text-slate-600">
        Prix indicatifs au m², en dollars US. Touchez la carte pour obtenir l’estimation exacte d’un endroit.
      </p>
      <div className="space-y-1.5">
        {priced.map((z) => (
          <div key={z.id} className="flex items-center gap-2.5 rounded-lg border border-slate-200 px-3 py-2.5">
            <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: z.properties.color }} />
            <span className="flex-1 text-[13.5px] font-medium text-slate-900">{z.properties.name}</span>
            <span className="font-semibold tabular-nums text-slate-900">{formatUsd(z.properties.price_m2)} / m²</span>
          </div>
        ))}
        {settings.defaultPriceM2 > 0 && (
          <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 px-3 py-2.5">
            <span className="w-3 h-3 rounded-full flex-shrink-0 bg-slate-300" />
            <span className="flex-1 text-[13.5px] font-medium text-slate-900">Reste de la concession</span>
            <span className="font-semibold tabular-nums text-slate-900">{formatUsd(settings.defaultPriceM2)} / m²</span>
          </div>
        )}
        {!priced.length && !(settings.defaultPriceM2 > 0) && <p className="text-[13px] text-slate-500">Les tarifs seront bientôt publiés. Contactez la Concession.</p>}
      </div>

      <div>
        <h3 className="text-[13px] font-semibold text-slate-800 mb-1.5">Selon la distance de l’océan</h3>
        <table className="w-full text-[13px]">
          <tbody>
            <tr className="border-b border-slate-100">
              <td className="py-2 text-slate-600">0 à 100 m</td>
              <td className="py-2 text-right text-rose-700 font-medium">Non vendable (domaine public)</td>
            </tr>
            {COASTAL_BANDS.map((b) => (
              <tr key={b.code} className="border-b border-slate-100">
                <td className="py-2 text-slate-600">{b.label} <span className="text-slate-400">({b.range})</span></td>
                <td className="py-2 text-right font-semibold tabular-nums text-slate-900">
                  × {String(settings.bandCoefficients[b.code] ?? 1).replace('.', ',')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ContactButtons settings={settings} text="Bonjour, je souhaite des informations sur les terrains de la Concession d'Oliveira." />
    </Sheet>
  );
}

function PlacesSheet({ places, onPick, onClose }) {
  return (
    <Sheet title="Lieux à découvrir" onClose={onClose}>
      {places.length === 0 && <p className="text-[13px] text-slate-500">Les photos des lieux arrivent bientôt.</p>}
      <div className="grid grid-cols-2 gap-2.5">
        {places.map((p) => {
          const cover = (p.media || []).find((m) => m.type === 'image') || p.media?.[0];
          return (
            <button key={p.id} type="button" onClick={() => onPick(p)} className="text-left rounded-xl overflow-hidden border border-slate-200 bg-white">
              <div className="aspect-[4/3] bg-slate-100">
                {cover?.type === 'image' && <img src={mediaUrl(cover.path)} alt="" loading="lazy" className="w-full h-full object-cover" />}
                {cover?.type === 'video' && <video src={`${mediaUrl(cover.path)}#t=0.5`} muted playsInline preload="metadata" className="w-full h-full object-cover" />}
              </div>
              <div className="p-2 text-[12.5px] font-medium text-slate-900 line-clamp-2">{p.title}</div>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

export default function PortalPage() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [pickedPoint, setPickedPoint] = useState(null);
  const [place, setPlace] = useState(null);
  const [panel, setPanel] = useState(null); // 'prices' | 'places'
  const [hintVisible, setHintVisible] = useState(true);

  const load = useCallback(() => {
    setFailed(null);
    fetchPortalData()
      .then(async (d) => {
        // Concession not readable yet (script not run): the official outline shipped with the app
        if (!d.concession) {
          const { DEFAULT_KML_DATA } = await import('../data/defaultConcession');
          d.concession = extractMainConcessionPolygon(parseKMLToGeoJSON(DEFAULT_KML_DATA));
        }
        setData(d);
      })
      .catch((err) => setFailed(err.message));
  }, []);

  useEffect(() => {
    document.title = 'Portail client | Concession Manuel Joaquim d’Oliveira';
    load();
  }, [load]);

  const handlePick = useCallback(
    (lngLat) => {
      if (!data) return;
      setHintVisible(false);
      setPickedPoint([lngLat[1], lngLat[0]]);
      setEstimate(estimateAt(lngLat, data));
    },
    [data]
  );

  const zoneLabels = useMemo(
    () =>
      (data?.zones || []).map((z) => ({
        ...z,
        label: z.properties.price_m2 > 0 ? `${z.properties.name} · ${formatUsd(z.properties.price_m2)}/m²` : z.properties.name
      })),
    [data]
  );

  return (
    <div className="fixed inset-0 flex flex-col bg-slate-900 font-sans text-slate-900 select-none">
      <header className="bg-brand-900 text-white pt-[env(safe-area-inset-top)] flex-shrink-0">
        <div className="h-14 px-4 flex items-center gap-3">
          <img src="./favicon.svg" alt="" className="w-8 h-8 rounded-lg bg-white/10 p-1" />
          <div className="min-w-0">
            <h1 className="font-semibold text-[14px] leading-tight truncate">Concession Manuel Joaquim d’Oliveira</h1>
            <p className="text-[11.5px] text-brand-200 leading-tight truncate">Portail client · Muanda, Kongo Central</p>
          </div>
        </div>
      </header>

      <main className="flex-1 relative min-h-0">
        {!data && !failed && (
          <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-slate-300 text-[14px]">
            <Loader2 className="w-5 h-5 animate-spin" /> Chargement de la concession…
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-sm w-full bg-white rounded-xl p-5 text-center space-y-3">
              <WifiOff className="w-8 h-8 mx-auto text-slate-400" />
              <p className="text-[14px] text-slate-700">{failed}</p>
              <button type="button" onClick={load} className="h-10 px-5 rounded-lg bg-brand-700 text-white text-[13px] font-semibold">
                Réessayer
              </button>
            </div>
          </div>
        )}

        {data && (
          <MapContainer center={DEFAULT_CENTER} zoom={13} maxZoom={19} minZoom={8} className="w-full h-full z-0" attributionControl>
            <TileLayer
              attribution="Imagerie © Esri"
              url="https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              maxNativeZoom={18}
              maxZoom={19}
            />
            <FitConcession concession={data.concession} />
            <ClickToEstimate onPick={handlePick} />

            {COASTAL_ZONES.map((band) => (
              <Polygon
                key={band.id}
                positions={band.coordinates}
                interactive={false}
                pathOptions={{ color: band.strokeColor, weight: 1, fillColor: band.color, fillOpacity: band.fillOpacity * 0.5 }}
              />
            ))}

            {data.concession && (
              <Polygon
                positions={toLatLng(data.concession.geometry.coordinates[0])}
                interactive={false}
                pathOptions={{ color: '#f97316', weight: 3, dashArray: '10, 7', fill: false }}
              />
            )}

            {zoneLabels.map((z) => (
              <Polygon
                key={z.id}
                positions={toLatLng(z.geometry.coordinates[0])}
                interactive={false}
                pathOptions={{ color: z.properties.color, weight: 2.5, fillColor: z.properties.color, fillOpacity: 0.12 }}
              >
                <Tooltip permanent direction="center" className="zone-name-label" opacity={0.95}>
                  {z.label}
                </Tooltip>
              </Polygon>
            ))}

            {pickedPoint && <CircleMarker center={pickedPoint} radius={8} pathOptions={{ color: '#fff', weight: 3, fillColor: '#f59e0b', fillOpacity: 1 }} />}

            {data.places.map((p) => (
              <Marker
                key={p.id}
                position={[p.lat, p.lng]}
                icon={placeIcon((p.media || []).length)}
                title={p.title}
                eventHandlers={{
                  click: () => {
                    setHintVisible(false);
                    setPlace(p);
                  }
                }}
              />
            ))}
          </MapContainer>
        )}

        {data && hintVisible && (
          <div className="absolute top-3 inset-x-3 z-[1000] flex justify-center pointer-events-none">
            <div className="max-w-md bg-white/95 rounded-xl shadow-lg px-3.5 py-2.5 text-[12.5px] text-slate-700 flex gap-2">
              <Hand className="w-4 h-4 text-brand-600 flex-shrink-0 mt-0.5" />
              <span>
                {data.settings.intro ? `${data.settings.intro} ` : ''}
                Touchez un endroit de la carte pour voir son prix indicatif, ou un rond <MapPin className="inline w-3.5 h-3.5 -mt-0.5" /> pour voir le lieu en images.
              </span>
            </div>
          </div>
        )}
      </main>

      {data && (
        <nav className="flex-shrink-0 bg-white border-t border-slate-200 grid grid-cols-2 gap-2 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <button type="button" onClick={() => setPanel('prices')} className="h-11 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-[13.5px] font-semibold flex items-center justify-center gap-2">
            <Tag className="w-4 h-4" /> Tarifs par zone
          </button>
          <button type="button" onClick={() => setPanel('places')} className="h-11 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-900 text-[13.5px] font-semibold flex items-center justify-center gap-2">
            <Images className="w-4 h-4" /> Lieux en images ({data.places.length})
          </button>
        </nav>
      )}

      {estimate && <EstimateSheet estimate={estimate} settings={data.settings} onClose={() => setEstimate(null)} />}
      {place && <PlaceSheet place={place} settings={data.settings} onClose={() => setPlace(null)} />}
      {panel === 'prices' && <PricesSheet data={data} onClose={() => setPanel(null)} />}
      {panel === 'places' && (
        <PlacesSheet
          places={data.places}
          onClose={() => setPanel(null)}
          onPick={(p) => {
            setPanel(null);
            setPlace(p);
          }}
        />
      )}
    </div>
  );
}
