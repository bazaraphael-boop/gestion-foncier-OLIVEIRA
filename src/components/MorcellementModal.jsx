import React, { useMemo, useState } from 'react';
import { X, Scissors, Info } from 'lucide-react';
import { splitParcel, MIN_LOT_M2 } from '../utils/splitParcel';
import { latLngToUtm } from '../utils/utm';
import { formatArea, gridArea } from '../utils/geoUtils';
import { autoSubdivide } from '../utils/autoSubdivide';
import UrbanNorms from './UrbanNorms';

// Usual lot sizes in the concession (width × length, metres)
const DIM_PRESETS = [
  [20, 30],
  [20, 20],
  [15, 20],
  [25, 40],
  [30, 30]
];

// Admin: morcellement of a parcel of 1 ha or more into lots of a given area (1 ha, 2 ha…) or into a
// number of equal lots. Preview of the cut, then the parcel is replaced by its lots.

const COLORS = ['#22c55e', '#0ea5e9', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6', '#eab308', '#6366f1'];
const nf2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** SVG plan of the parcel and its lots (north up) */
function Preview({ parcel, pieces, roads = null, avenues = null, greens = [] }) {
  const project = ([lng, lat]) => {
    const { easting, northing } = latLngToUtm(lat, lng);
    return [easting, northing];
  };
  const rings = (pieces.length ? pieces.map((p) => p.geometry.coordinates[0]) : [parcel.geometry.coordinates[0]]).map((r) => r.map(project));
  const outline = parcel.geometry.coordinates[0].map(project);
  const roadRings = roads
    ? (roads.geometry.type === 'Polygon' ? [roads.geometry.coordinates] : roads.geometry.coordinates).map((poly) => poly[0].map(project))
    : [];
  const avenueRings = avenues
    ? (avenues.geometry.type === 'Polygon' ? [avenues.geometry.coordinates] : avenues.geometry.coordinates).map((poly) => poly[0].map(project))
    : [];
  const all = [...rings.flat(), ...outline];
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 320;
  const H = 220;
  const k = Math.min((W - 20) / (maxX - minX || 1), (H - 20) / (maxY - minY || 1));
  const ox = (W - (maxX - minX) * k) / 2;
  const oy = (H - (maxY - minY) * k) / 2;
  const sx = (x) => ox + (x - minX) * k;
  const sy = (y) => H - (oy + (y - minY) * k);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto rounded-lg bg-slate-50 border border-slate-200" role="img" aria-label="Aperçu du morcellement">
      <polygon points={outline.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} fill="#f1f5f9" stroke="#0f172a" strokeWidth="1.2" strokeDasharray="4 3" />
      {roadRings.map((r, i) => (
        <polygon key={`road${i}`} points={r.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} fill="#94a3b8" fillOpacity={0.8} stroke="none" />
      ))}
      {greens.map((g, i) => (
        <polygon key={`g${i}`} points={g.map(project).map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} fill="#15803d" fillOpacity={0.75} stroke="#14532d" strokeWidth="0.8" />
      ))}
      {avenueRings.map((r, i) => (
        <polygon key={`av${i}`} points={r.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} fill="#475569" fillOpacity={0.9} stroke="none" />
      ))}
      {rings.map((r, i) => {
        const cx = r.reduce((a, p) => a + p[0], 0) / r.length;
        const cy = r.reduce((a, p) => a + p[1], 0) / r.length;
        return (
          <g key={i}>
            <polygon
              points={r.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')}
              fill={pieces.length ? COLORS[i % COLORS.length] : '#cbd5e1'}
              fillOpacity={0.45}
              stroke="#0f172a"
              strokeWidth="1.2"
            />
            {pieces.length > 0 && pieces.length <= 60 && (
              <text x={sx(cx)} y={sy(cy)} textAnchor="middle" dominantBaseline="middle" fontSize="12" fontWeight="800" fill="#0f172a">
                {i + 1}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export default function MorcellementModal({ parcel, onClose, onConfirm }) {
  const [mode, setMode] = useState('size');
  // Starting size: 1 ha when the parcel holds at least two of them, else half of it
  const [lotHa, setLotHa] = useState(() => {
    const ha = (parcel ? splitParcel(parcel, { mode: 'count', count: 2 }).areaM2 : 0) / 10000;
    return ha >= 2 ? '1' : String(Math.max(0.03, Math.floor((ha / 2) * 100) / 100)).replace('.', ',');
  });
  const [count, setCount] = useState('2');
  const [remainder, setRemainder] = useState('merge');
  const [direction, setDirection] = useState('across');
  // « Par dimensions »: lots of width × length with access roads (same rules as the automatic lotissement)
  const [dimW, setDimW] = useState('20');
  const [dimL, setDimL] = useState('30');
  const [roadW, setRoadW] = useState('8');
  const [avenueW, setAvenueW] = useState('15');
  const [reserveGreen, setReserveGreen] = useState(true);
  const [edgeAccess, setEdgeAccess] = useState(false);
  const [keepParent, setKeepParent] = useState(true);
  const lot = parcel.properties?.lotNumber || parcel.id;

  const result = useMemo(() => {
    if (mode !== 'dims') {
      return splitParcel(parcel, { mode, lotHa: Number(String(lotHa).replace(',', '.')), count: Number(count), remainder, direction });
    }
    const areaM2 = gridArea(parcel);
    const w = Number(String(dimW).replace(',', '.'));
    const l = Number(String(dimL).replace(',', '.'));
    if (!(w > 0 && l > 0)) return { pieces: [], areaM2, error: 'Indiquez la largeur et la longueur des lots.' };
    if (w * l < MIN_LOT_M2) return { pieces: [], areaM2, error: `Un lot de ${w} × ${l} m fait moins de ${MIN_LOT_M2} m² : la loi l’interdit (arrêté n° 0022 du 20 février 2025).` };
    const ring = parcel.geometry.coordinates[0].slice(0, -1).map(([lng, lat]) => [lat, lng]);
    const sub = autoSubdivide(ring, {
      lotW: w,
      lotL: l,
      roadW: Number(String(roadW).replace(',', '.')) || 0,
      avenueW: Number(String(avenueW).replace(',', '.')) || 0,
      perBlock: 10,
      edgeAccess,
      openPct: reserveGreen ? 30 : 0
    });
    if (!sub || !sub.lots.length) return { pieces: [], areaM2, error: `Aucun lot de ${w} × ${l} m ne tient dans la parcelle avec ses voies d’accès.` };
    return {
      areaM2,
      roads: sub.roads,
      avenues: sub.avenues,
      greens: sub.greens,
      stats: sub.stats,
      pieces: sub.lots.map((r) => ({ geometry: { type: 'Polygon', coordinates: [r] }, areaM2: w * l }))
    };
  }, [parcel, mode, lotHa, count, remainder, direction, dimW, dimL, roadW, avenueW, reserveGreen, edgeAccess]);
  const total = formatArea(result.areaM2);
  const rest = mode === 'size' ? result.areaM2 - Math.floor(result.areaM2 / (Number(String(lotHa).replace(',', '.')) * 10000 || 1)) * Number(String(lotHa).replace(',', '.')) * 10000 : 0;

  const tab = (id, label) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === id}
      onClick={() => setMode(id)}
      className={`flex-1 h-9 rounded-lg text-[13px] font-semibold ${mode === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 z-[1500] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={`Morceler ${lot}`}>
      <button type="button" aria-label="Fermer" onClick={onClose} className="absolute inset-0 bg-slate-950/60 cursor-default" />
      <div className="relative w-full sm:max-w-md max-h-[92dvh] bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center gap-2 px-4 h-12 border-b border-slate-100 flex-shrink-0">
          <Scissors className="w-4 h-4 text-brand-600" />
          <h2 className="font-semibold text-[15px] text-slate-900 flex-1 truncate">Morceler {lot}</h2>
          <span className="text-[12.5px] text-slate-500 tabular-nums">{total.ha}</span>
          <button type="button" onClick={onClose} className="w-9 h-9 -mr-2 rounded-lg hover:bg-slate-100 flex items-center justify-center" aria-label="Fermer">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>

        <div className="overflow-y-auto overscroll-contain p-4 space-y-4">
          <div className="flex gap-1 p-1 rounded-xl bg-slate-100" role="tablist">
            {tab('size', 'Par superficie')}
            {tab('count', 'En lots égaux')}
            {tab('dims', 'Par dimensions')}
          </div>

          {mode === 'dims' ? (
            <div className="space-y-2.5">
              <div className="flex gap-1.5 flex-wrap">
                {DIM_PRESETS.map(([w, l]) => {
                  const on = Number(dimW) === w && Number(dimL) === l;
                  return (
                    <button
                      key={`${w}x${l}`}
                      type="button"
                      onClick={() => {
                        setDimW(String(w));
                        setDimL(String(l));
                      }}
                      className={`h-8 px-3 rounded-full text-[12.5px] font-semibold border ${on ? 'bg-brand-700 text-white border-brand-700' : 'bg-white text-slate-700 border-slate-300'}`}
                    >
                      {w} × {l}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[
                  ['Largeur', dimW, setDimW],
                  ['Longueur', dimL, setDimL],
                  ['Rues', roadW, setRoadW],
                  ['Avenue', avenueW, setAvenueW]
                ].map(([label, value, set]) => (
                  <label key={label} className="block">
                    <span className="block text-[11.5px] font-medium text-slate-600 mb-1">{label}</span>
                    <span className="flex items-center h-10 border border-slate-300 rounded-lg focus-within:border-brand-500">
                      <input inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} className="flex-1 min-w-0 h-full px-2.5 bg-transparent text-[14px] tabular-nums focus:outline-none" />
                      <span className="pr-2.5 text-[12.5px] text-slate-500">m</span>
                    </span>
                  </label>
                ))}
              </div>
              <label className="flex items-start gap-2 text-[12.5px] text-slate-700">
                <input type="checkbox" checked={reserveGreen} onChange={(e) => setReserveGreen(e.target.checked)} className="w-4 h-4 mt-0.5" />
                Réserver un espace vert au centre pour avoir 30 % d’espaces libres (voirie, verdure, équipements)
              </label>
              <label className="flex items-start gap-2 text-[12.5px] text-slate-700">
                <input type="checkbox" checked={edgeAccess} onChange={(e) => setEdgeAccess(e.target.checked)} className="w-4 h-4 mt-0.5" />
                Les bords de la parcelle longent déjà une route : les lots du bord peuvent donner dessus
              </label>
              <label className="flex items-start gap-2 text-[12.5px] text-slate-700">
                <input type="checkbox" checked={keepParent} onChange={(e) => setKeepParent(e.target.checked)} className="w-4 h-4 mt-0.5" />
                Garder {lot} comme contour d’ensemble (voies et reste) ; sinon elle est retirée du registre
              </label>
              {result.stats && (
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-[12.5px] text-slate-700 space-y-0.5">
                  {result.stats.avenueAreaM2 > 0 && (
                    <div className="flex justify-between"><span>Avenue</span><span className="tabular-nums">{formatArea(result.stats.avenueAreaM2).m2}</span></div>
                  )}
                  <div className="flex justify-between"><span>Rues</span><span className="tabular-nums">{formatArea(result.stats.streetAreaM2).m2}</span></div>
                  <div className="flex justify-between"><span>Espaces verts et équipements (reste)</span><span className="tabular-nums">{formatArea(result.stats.leftoverM2).m2}</span></div>
                  <UrbanNorms
                    stats={result.stats}
                    roadW={Number(String(roadW).replace(',', '.')) || 0}
                    avenueW={Number(String(avenueW).replace(',', '.')) || 0}
                    lotM2={Number(String(dimW).replace(',', '.')) * Number(String(dimL).replace(',', '.'))}
                  />
                </div>
              )}
            </div>
          ) : mode === 'size' ? (
            <div className="space-y-2">
              <label className="block">
                <span className="block text-[12px] font-medium text-slate-600 mb-1">Superficie de chaque lot (en hectares : 0,5 = 5 000 m²)</span>
                <span className="flex items-center h-10 border border-slate-300 rounded-lg focus-within:border-brand-500">
                  <input
                    inputMode="decimal"
                    value={lotHa}
                    onChange={(e) => setLotHa(e.target.value)}
                    className="flex-1 min-w-0 h-full px-3 bg-transparent text-[14px] tabular-nums focus:outline-none"
                  />
                  <span className="pr-3 text-[13px] text-slate-500">ha</span>
                </span>
              </label>
              <div className="flex gap-1.5 flex-wrap">
                {/* Sizes that give at least two lots in this parcel: under 1 ha too */}
                {['0,05', '0,1', '0,25', '0,5', '1', '2', '3', '5']
                  .filter((v) => Number(v.replace(',', '.')) * 2 * 10000 <= result.areaM2 + 1)
                  .map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setLotHa(v)}
                      className={`h-8 px-3 rounded-full text-[12.5px] font-semibold border ${String(lotHa) === v ? 'bg-brand-700 text-white border-brand-700' : 'bg-white text-slate-700 border-slate-300'}`}
                    >
                      {Number(v.replace(',', '.')) < 1 ? `${(Number(v.replace(',', '.')) * 10000).toLocaleString('fr-FR')} m²` : `${v} ha`}
                    </button>
                  ))}
              </div>
              {rest >= 1 && (
                <fieldset className="space-y-1.5">
                  <legend className="text-[12px] font-medium text-slate-600 mb-1">Reste de {formatArea(rest).ha}</legend>
                  <label className="flex items-center gap-2 text-[13px] text-slate-800">
                    <input type="radio" checked={remainder === 'merge'} onChange={() => setRemainder('merge')} /> L’ajouter au dernier lot
                  </label>
                  <label className="flex items-center gap-2 text-[13px] text-slate-800">
                    <input type="radio" checked={remainder === 'separate'} onChange={() => setRemainder('separate')} /> En faire un lot à part
                  </label>
                </fieldset>
              )}
            </div>
          ) : (
            <label className="block">
              <span className="block text-[12px] font-medium text-slate-600 mb-1">Nombre de lots de même surface</span>
              <input
                type="number"
                min={2}
                max={50}
                value={count}
                onChange={(e) => setCount(e.target.value)}
                className="w-full h-10 px-3 border border-slate-300 rounded-lg text-[14px] tabular-nums focus:outline-none focus:border-brand-500"
              />
            </label>
          )}

          {mode !== 'dims' && (
          <fieldset>
            <legend className="text-[12px] font-medium text-slate-600 mb-1.5">Sens des coupes</legend>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                ['across', 'Travers du grand côté'],
                ['along', 'Le long du grand côté']
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDirection(id)}
                  className={`h-9 rounded-lg text-[12.5px] font-semibold border ${direction === id ? 'bg-brand-700 text-white border-brand-700' : 'bg-white text-slate-700 border-slate-300'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          )}

          <Preview parcel={parcel} pieces={result.pieces} roads={result.roads || null} avenues={result.avenues || null} greens={result.greens || []} />

          {result.error ? (
            <p className="text-[12.5px] rounded-lg px-3 py-2 bg-rose-50 text-rose-800">{result.error}</p>
          ) : result.pieces.length > 12 ? (
            <p className="text-[13px] text-slate-800">
              <strong>{result.pieces.length} lots</strong> de {nf2.format(result.pieces[0].areaM2 / 10000)} ha ({formatArea(result.pieces[0].areaM2).m2}), numérotés {lot}-1 à {lot}-{result.pieces.length}.
            </p>
          ) : (
            <ul className="space-y-1">
              {result.pieces.map((p, i) => (
                <li key={i} className="flex items-center gap-2 text-[13px]">
                  <span className="w-3 h-3 rounded-sm" style={{ background: COLORS[i % COLORS.length] }} />
                  <span className="flex-1 font-medium text-slate-900">
                    {lot}-{i + 1}
                  </span>
                  <span className="tabular-nums text-slate-700">{nf2.format(p.areaM2 / 10000)} ha</span>
                </li>
              ))}
            </ul>
          )}

          <p className="text-[11.5px] text-slate-500 flex gap-1.5">
            <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
            Le morcellement doit être approuvé par l’autorité compétente (loi foncière, art. 183) ; aucun lot ne peut faire moins de {MIN_LOT_M2} m². Les lots gardent l’occupant et le statut de {lot}.
          </p>
        </div>

        <div className="px-4 py-3 border-t border-slate-100 flex gap-2 flex-shrink-0">
          <button type="button" onClick={onClose} className="h-10 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-[13px] font-semibold text-slate-800">
            Annuler
          </button>
          <button
            type="button"
            disabled={!!result.error || !result.pieces.length}
            onClick={() => onConfirm(result.pieces, { keepParent: mode === 'dims' && keepParent })}
            className="flex-1 h-10 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            <Scissors className="w-4 h-4" /> Morceler en {result.pieces.length || '…'} lots
          </button>
        </div>
      </div>
    </div>
  );
}
