import React from 'react';
import { Check, AlertTriangle } from 'lucide-react';

// Urban planning benchmarks for a lotissement: the 300 m² minimum is the law (arrêté n° 0022 of
// 20 February 2025); the others are the usual figures of approved lotissements (street platform of
// 8 m or more, a main avenue wider than the streets, at least 30 % of open space: roads, green spaces
// and public facilities).
export default function UrbanNorms({ stats, roadW, avenueW, lotM2 }) {
  if (!stats || !stats.lots) return null;
  const total = stats.lots * stats.lotAreaM2 + stats.roadAreaM2 + stats.leftoverM2;
  const openPct = total > 0 ? ((stats.roadAreaM2 + stats.leftoverM2) / total) * 100 : 0;
  const items = [
    [lotM2 >= 300, `Lots de 300 m² au moins (loi) : ${Math.round(lotM2)} m²`],
    [roadW >= 8, `Rues de 8 m au moins (chaussée 5 m + accotements) : ${roadW} m`],
    [stats.avenueAreaM2 > 0 && avenueW > roadW, stats.avenueAreaM2 > 0 ? `Avenue principale de ${avenueW} m, plus large que les rues` : 'Pas d’avenue principale : indiquez sa largeur (15 m conseillé)'],
    [openPct >= 30, `Espaces libres (voirie, espaces verts, équipements) : ${openPct.toFixed(0)} % — 30 % conseillé`]
  ];
  return (
    <div className="pt-1.5 mt-1 border-t border-emerald-200/70 space-y-1">
      <p className="text-[11.5px] font-semibold text-slate-700">Repères d’urbanisme</p>
      {items.map(([ok, text]) => (
        <p key={text} className={`flex gap-1.5 text-[11.5px] ${ok ? 'text-emerald-800' : 'text-amber-800'}`}>
          {ok ? <Check className="w-3.5 h-3.5 flex-shrink-0 mt-px" /> : <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-px" />}
          {text}
        </p>
      ))}
    </div>
  );
}
