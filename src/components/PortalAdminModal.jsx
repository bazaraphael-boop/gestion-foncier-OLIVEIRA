import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Link2, Copy, Check, ExternalLink, Tag, Images, Plus, Trash2, Loader2, MapPin, Upload, Pencil, Eye, EyeOff, Play } from 'lucide-react';
import {
  fetchPortalAdmin,
  saveZonePrice,
  savePortalSettings,
  savePlace,
  deletePlace,
  removeMediaFile,
  checkMediaFile,
  uploadPortalMedia,
  mediaUrl,
  portalLink,
  MAX_VIDEO_SECONDS,
  MAX_MEDIA_PER_PLACE
} from '../services/portalService';
import { readPhotoMetadata, getDevicePosition } from '../services/photoService';
import { COASTAL_BANDS, formatUsd } from '../utils/portalPricing';
import { parseDecimal } from '../utils/geoUtils';

// Admin only: link of the public client portal, prices per zone, and places shown in photos and videos

const inputClass =
  'w-full h-9 px-3 bg-white border border-slate-300 rounded-lg text-[13px] text-slate-900 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';
const labelClass = 'block text-[12px] font-medium text-slate-600 mb-1';

const toNumberOrNull = (text) => {
  if (String(text ?? '').trim() === '') return null;
  const n = parseDecimal(text);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

const numText = (v) => (v == null ? '' : String(v).replace('.', ','));

function LinkTab() {
  const link = portalLink();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copiez le lien :', link);
    }
  };
  const share = () => navigator.share?.({ title: 'Concession d’Oliveira – Portail client', url: link }).catch(() => {});
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-slate-600">
        Envoyez ce lien à vos clients. Sans compte, ils voient la concession, les prix indicatifs par zone et les lieux en photos et
        vidéos. Ils ne voient ni les parcelles ni les propriétaires.
      </p>
      <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 h-10">
        <Link2 className="w-4 h-4 text-slate-400 flex-shrink-0" />
        <span className="font-mono text-[12.5px] text-slate-800 truncate flex-1">{link}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="h-9 px-3.5 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center gap-1.5">
          {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {copied ? 'Copié' : 'Copier le lien'}
        </button>
        {typeof navigator !== 'undefined' && navigator.share && (
          <button type="button" onClick={share} className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-[13px] font-semibold text-slate-800">
            Partager…
          </button>
        )}
        <a href={link} target="_blank" rel="noopener noreferrer" className="h-9 px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-[13px] font-semibold text-slate-800 flex items-center gap-1.5">
          <ExternalLink className="w-4 h-4" /> Voir comme un client
        </a>
      </div>
    </div>
  );
}

function PricesTab({ zones, settings, onSaved }) {
  const [prices, setPrices] = useState(() => Object.fromEntries(zones.map((z) => [z.id, numText(z.price_m2)])));
  const [form, setForm] = useState(() => ({
    defaultPriceM2: numText(settings.defaultPriceM2),
    coef: Object.fromEntries(COASTAL_BANDS.map((b) => [b.code, numText(settings.bandCoefficients[b.code])])),
    intro: settings.intro || '',
    contactPhone: settings.contactPhone || '',
    contactWhatsapp: settings.contactWhatsapp || ''
  }));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const save = async () => {
    setMessage(null);
    const zonePrices = zones.map((z) => [z, toNumberOrNull(prices[z.id])]);
    const defaultPrice = toNumberOrNull(form.defaultPriceM2);
    const coefs = Object.fromEntries(COASTAL_BANDS.map((b) => [b.code, toNumberOrNull(form.coef[b.code])]));
    if (zonePrices.some(([, p]) => Number.isNaN(p)) || Number.isNaN(defaultPrice)) {
      setMessage({ tone: 'error', text: 'Un prix n’est pas un nombre valide (ex. 12 ou 12,50).' });
      return;
    }
    if (Object.values(coefs).some((c) => c == null || Number.isNaN(c) || c <= 0)) {
      setMessage({ tone: 'error', text: 'Chaque coefficient doit être un nombre positif (ex. 1,2).' });
      return;
    }
    setBusy(true);
    try {
      await Promise.all(zonePrices.filter(([z, p]) => p !== z.price_m2).map(([z, p]) => saveZonePrice(z.id, p)));
      await savePortalSettings({
        defaultPriceM2: defaultPrice,
        bandCoefficients: coefs,
        intro: form.intro.trim().slice(0, 300),
        contactPhone: form.contactPhone.trim(),
        contactWhatsapp: form.contactWhatsapp.trim()
      });
      setMessage({ tone: 'ok', text: 'Tarifs enregistrés : le portail est à jour.' });
      onSaved();
    } catch (err) {
      setMessage({ tone: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Prix de base au m² (USD) par zone</h3>
        {zones.map((z) => (
          <div key={z.id} className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: z.color }} />
            <span className="flex-1 min-w-0 truncate text-[13px] text-slate-800">{z.name}</span>
            <input
              type="text"
              inputMode="decimal"
              value={prices[z.id]}
              onChange={(e) => setPrices((p) => ({ ...p, [z.id]: e.target.value }))}
              placeholder="sur demande"
              aria-label={`Prix au m² de ${z.name}`}
              className={`${inputClass} w-32 text-right`}
            />
          </div>
        ))}
        <div className="flex items-center gap-2.5">
          <span className="w-3 h-3 rounded-full flex-shrink-0 bg-slate-300" />
          <span className="flex-1 min-w-0 text-[13px] text-slate-800">Reste de la concession (hors zones)</span>
          <input
            type="text"
            inputMode="decimal"
            value={form.defaultPriceM2}
            onChange={(e) => setForm((f) => ({ ...f, defaultPriceM2: e.target.value }))}
            placeholder="sur demande"
            aria-label="Prix au m² hors zones"
            className={`${inputClass} w-32 text-right`}
          />
        </div>
        <p className="text-[11.5px] text-slate-500">Champ vide : le client voit « Prix sur demande ».</p>
      </section>

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Coefficient selon la distance de l’océan</h3>
        <p className="text-[11.5px] text-slate-500">Prix affiché = prix de la zone × coefficient. La bande 0-100 m n’est jamais vendable.</p>
        <div className="grid grid-cols-2 gap-2">
          {COASTAL_BANDS.map((b) => (
            <label key={b.code} className="block">
              <span className={labelClass}>
                {b.label} <span className="text-slate-400 font-normal">({b.range.replace(' de l’océan', '')})</span>
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={form.coef[b.code]}
                onChange={(e) => setForm((f) => ({ ...f, coef: { ...f.coef, [b.code]: e.target.value } }))}
                className={inputClass}
              />
            </label>
          ))}
        </div>
        {(() => {
          const z = zones.find((x) => toNumberOrNull(prices[x.id]) > 0);
          const c = toNumberOrNull(form.coef.A);
          if (!z || !(c > 0)) return null;
          const p = toNumberOrNull(prices[z.id]);
          return <p className="text-[11.5px] text-slate-500">Exemple : {z.name} en zone A = {formatUsd(p)} × {numText(c)} = {formatUsd(p * c)} / m².</p>;
        })()}
      </section>

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Contact affiché aux clients</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={labelClass}>WhatsApp</span>
            <input type="tel" value={form.contactWhatsapp} onChange={(e) => setForm((f) => ({ ...f, contactWhatsapp: e.target.value }))} placeholder="+243 …" className={inputClass} />
          </label>
          <label className="block">
            <span className={labelClass}>Téléphone</span>
            <input type="tel" value={form.contactPhone} onChange={(e) => setForm((f) => ({ ...f, contactPhone: e.target.value }))} placeholder="+243 …" className={inputClass} />
          </label>
        </div>
        <label className="block">
          <span className={labelClass}>Message d’accueil (facultatif)</span>
          <textarea
            value={form.intro}
            onChange={(e) => setForm((f) => ({ ...f, intro: e.target.value }))}
            maxLength={300}
            rows={2}
            placeholder="Terrains à vendre face à l’océan, à 10 min de Muanda."
            className={`${inputClass} h-auto py-2`}
          />
        </label>
      </section>

      {message && (
        <p className={`text-[12.5px] rounded-lg px-3 py-2 ${message.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{message.text}</p>
      )}
      <button type="button" onClick={save} disabled={busy} className="h-10 px-5 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center gap-2 disabled:opacity-60">
        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Enregistrer les tarifs
      </button>
    </div>
  );
}

const newPlaceId = () => `lieu_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

function PlaceEditor({ place, defaultPosition, onCancel, onSaved }) {
  const isNew = !place;
  const [draft] = useState(() => place || { id: newPlaceId(), title: '', description: '', media: [], published: true });
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description || '');
  const [position, setPosition] = useState(() =>
    place ? `${place.lat.toFixed(6)}, ${place.lng.toFixed(6)}` : defaultPosition ? `${defaultPosition[0].toFixed(6)}, ${defaultPosition[1].toFixed(6)}` : ''
  );
  const [positionSource, setPositionSource] = useState(place ? '' : 'centre de la concession');
  const [media, setMedia] = useState(draft.media || []);
  const [published, setPublished] = useState(draft.published !== false);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState([]);
  const uploadedHere = useRef([]);
  const fileInput = useRef(null);

  const parsePosition = () => {
    const parts = position.split(/[,;\s]+/).filter(Boolean);
    if (parts.length !== 2) return null;
    const [lat, lng] = parts.map((p) => Number(p));
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  };

  const useGps = async () => {
    setPositionSource('recherche GPS…');
    const pos = await getDevicePosition();
    if (pos) {
      setPosition(`${pos.lat.toFixed(6)}, ${pos.lng.toFixed(6)}`);
      setPositionSource(`GPS du téléphone${pos.accuracy ? ` (±${Math.round(pos.accuracy)} m)` : ''}`);
    } else setPositionSource('GPS indisponible');
  };

  const handleFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (fileInput.current) fileInput.current.value = '';
    if (!files.length) return;
    const room = MAX_MEDIA_PER_PLACE - media.length;
    const problems = [];
    if (files.length > room) problems.push(`${MAX_MEDIA_PER_PLACE} médias maximum par lieu : ${files.length - Math.max(room, 0)} fichier(s) ignoré(s).`);
    const accepted = files.slice(0, Math.max(room, 0));
    setUploading((n) => n + accepted.length);
    for (const file of accepted) {
      try {
        const checked = await checkMediaFile(file);
        // The first photo carrying a GPS position places a new lieu automatically
        if (checked.type === 'image' && positionSource === 'centre de la concession') {
          const { location } = await readPhotoMetadata(file);
          if (location) {
            setPosition(`${location.lat.toFixed(6)}, ${location.lng.toFixed(6)}`);
            setPositionSource('position enregistrée dans la photo');
          }
        }
        const entry = await uploadPortalMedia(draft.id, file, checked);
        uploadedHere.current.push(entry.path);
        setMedia((m) => [...m, entry]);
      } catch (err) {
        problems.push(err.message);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    setErrors(problems);
  };

  const removeMedia = async (item) => {
    setMedia((m) => m.filter((x) => x.path !== item.path));
    // A file of an already saved lieu is removed only when the lieu is saved
    if (uploadedHere.current.includes(item.path)) {
      uploadedHere.current = uploadedHere.current.filter((p) => p !== item.path);
      removeMediaFile(item.path).catch(() => {});
    }
  };

  const cancel = () => {
    if (uploadedHere.current.length) uploadedHere.current.forEach((p) => removeMediaFile(p).catch(() => {}));
    onCancel();
  };

  const save = async () => {
    const pos = parsePosition();
    const problems = [];
    if (!title.trim()) problems.push('Donnez un nom au lieu.');
    if (!pos) problems.push('Position invalide : écrivez « latitude, longitude », ex. -5.908395, 12.319512.');
    setErrors(problems);
    if (problems.length) return;
    setBusy(true);
    try {
      await savePlace({ ...draft, title: title.trim().slice(0, 120), description: description.trim().slice(0, 2000), lat: pos.lat, lng: pos.lng, media, published });
      const kept = new Set(media.map((m) => m.path));
      (place?.media || []).filter((m) => !kept.has(m.path)).forEach((m) => removeMediaFile(m.path).catch(() => {}));
      uploadedHere.current = [];
      onSaved();
    } catch (err) {
      setErrors([err.message]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <h3 className="text-[14px] font-semibold text-slate-900">{isNew ? 'Nouveau lieu' : `Modifier « ${place.title} »`}</h3>
      <label className="block">
        <span className={labelClass}>Nom du lieu</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Plage de la zone A, entrée de la concession…" className={inputClass} />
      </label>
      <label className="block">
        <span className={labelClass}>Description (facultatif)</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={3} className={`${inputClass} h-auto py-2`} />
      </label>
      <div>
        <span className={labelClass}>Position sur la carte (latitude, longitude)</span>
        <div className="flex gap-2">
          <input value={position} onChange={(e) => { setPosition(e.target.value); setPositionSource(''); }} placeholder="-5.908395, 12.319512" className={`${inputClass} font-mono flex-1 min-w-0`} />
          <button type="button" onClick={useGps} className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-[12.5px] font-semibold text-slate-800 flex items-center gap-1.5 flex-shrink-0">
            <MapPin className="w-4 h-4" /> Ma position
          </button>
        </div>
        <p className="text-[11.5px] text-slate-500 mt-1">
          {positionSource ? `Source : ${positionSource}. ` : ''}Astuce : une photo prise sur place avec la localisation activée place le lieu toute seule.
        </p>
      </div>

      <div>
        <span className={labelClass}>Photos et vidéos ({media.length}/{MAX_MEDIA_PER_PLACE}) · vidéos de {MAX_VIDEO_SECONDS} s maximum</span>
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
          {media.map((m) => (
            <div key={m.path} className="relative aspect-square rounded-lg overflow-hidden bg-slate-100 border border-slate-200">
              {m.type === 'image' ? (
                <img src={mediaUrl(m.path)} alt="" className="w-full h-full object-cover" />
              ) : (
                <>
                  <video src={`${mediaUrl(m.path)}#t=0.5`} muted playsInline preload="metadata" className="w-full h-full object-cover" />
                  <span className="absolute bottom-1 left-1 rounded bg-black/65 text-white text-[10px] px-1.5 py-0.5 flex items-center gap-1">
                    <Play className="w-2.5 h-2.5" /> {m.duration ? `${Math.round(m.duration)} s` : 'vidéo'}
                  </span>
                </>
              )}
              <button type="button" onClick={() => removeMedia(m)} aria-label="Retirer" className="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
          {Array.from({ length: uploading }).map((_, i) => (
            <div key={`up${i}`} className="aspect-square rounded-lg bg-slate-100 border border-dashed border-slate-300 flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
            </div>
          ))}
          {media.length < MAX_MEDIA_PER_PLACE && (
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className="aspect-square rounded-lg border-2 border-dashed border-slate-300 hover:border-brand-500 hover:bg-brand-50 text-slate-500 flex flex-col items-center justify-center gap-1 text-[11.5px] font-medium"
            >
              <Upload className="w-5 h-5" /> Ajouter
            </button>
          )}
        </div>
        <input ref={fileInput} type="file" accept="image/*,video/mp4,video/webm,video/quicktime" multiple hidden onChange={(e) => handleFiles(e.target.files)} />
      </div>

      <label className="flex items-center gap-2 text-[13px] text-slate-800">
        <input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} className="w-4 h-4" />
        Visible sur le portail client
      </label>

      {errors.map((e, i) => (
        <p key={i} className="text-[12.5px] rounded-lg px-3 py-2 bg-rose-50 text-rose-800">{e}</p>
      ))}

      <div className="flex gap-2 pt-1">
        <button type="button" onClick={cancel} className="h-10 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-[13px] font-semibold text-slate-800">
          Annuler
        </button>
        <button type="button" onClick={save} disabled={busy || uploading > 0} className="h-10 px-5 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center gap-2 disabled:opacity-60">
          {(busy || uploading > 0) && <Loader2 className="w-4 h-4 animate-spin" />} {uploading > 0 ? 'Envoi en cours…' : 'Enregistrer le lieu'}
        </button>
      </div>
    </div>
  );
}

function PlacesTab({ places, defaultPosition, onChanged }) {
  const [editing, setEditing] = useState(null); // place, or 'new'
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [error, setError] = useState('');

  if (editing) {
    return (
      <PlaceEditor
        place={editing === 'new' ? null : editing}
        defaultPosition={defaultPosition}
        onCancel={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          onChanged();
        }}
      />
    );
  }

  const remove = async (place) => {
    setError('');
    try {
      await deletePlace(place);
      setConfirmDelete(null);
      onChanged();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-slate-600">
        Chaque lieu apparaît sur la carte du portail. Le client le touche pour voir ses photos et ses vidéos courtes.
      </p>
      <button type="button" onClick={() => setEditing('new')} className="h-10 px-4 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center gap-2">
        <Plus className="w-4 h-4" /> Ajouter un lieu
      </button>
      {error && <p className="text-[12.5px] rounded-lg px-3 py-2 bg-rose-50 text-rose-800">{error}</p>}
      <div className="space-y-2">
        {places.length === 0 && <p className="text-[13px] text-slate-500">Aucun lieu pour l’instant.</p>}
        {places.map((p) => {
          const cover = (p.media || []).find((m) => m.type === 'image');
          return (
            <div key={p.id} className="flex items-center gap-3 rounded-lg border border-slate-200 p-2">
              <div className="w-14 h-14 rounded-md bg-slate-100 overflow-hidden flex-shrink-0">
                {cover && <img src={mediaUrl(cover.path)} alt="" className="w-full h-full object-cover" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[13.5px] font-medium text-slate-900 truncate">{p.title}</div>
                <div className="text-[11.5px] text-slate-500 flex items-center gap-1.5">
                  {p.published ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  {p.published ? 'Visible' : 'Masqué'} · {(p.media || []).filter((m) => m.type === 'image').length} photo(s),{' '}
                  {(p.media || []).filter((m) => m.type === 'video').length} vidéo(s)
                </div>
              </div>
              {confirmDelete === p.id ? (
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={() => remove(p)} className="h-8 px-2.5 rounded-md bg-rose-600 text-white text-[12px] font-semibold">Supprimer</button>
                  <button type="button" onClick={() => setConfirmDelete(null)} className="h-8 px-2.5 rounded-md border border-slate-300 text-[12px]">Non</button>
                </div>
              ) : (
                <div className="flex items-center">
                  <button type="button" onClick={() => setEditing(p)} aria-label={`Modifier ${p.title}`} className="w-9 h-9 rounded-md hover:bg-slate-100 flex items-center justify-center text-slate-600">
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(p.id)} aria-label={`Supprimer ${p.title}`} className="w-9 h-9 rounded-md hover:bg-rose-50 flex items-center justify-center text-slate-500 hover:text-rose-600">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const TABS = [
  { id: 'link', label: 'Lien', Icon: Link2 },
  { id: 'prices', label: 'Tarifs', Icon: Tag },
  { id: 'places', label: 'Lieux', Icon: Images }
];

export default function PortalAdminModal({ isOpen, onClose, defaultPosition }) {
  const [tab, setTab] = useState('link');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    fetchPortalAdmin()
      .then(setData)
      .catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[1400] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Portail client">
      <button type="button" aria-label="Fermer" onClick={onClose} className="absolute inset-0 bg-slate-950/60 cursor-default" />
      <div className="relative w-full sm:max-w-xl max-h-[92dvh] bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center gap-2 px-4 h-12 border-b border-slate-100 flex-shrink-0">
          <h2 className="font-semibold text-[15px] text-slate-900 flex-1">Portail client</h2>
          <button type="button" onClick={onClose} className="w-9 h-9 -mr-2 rounded-lg hover:bg-slate-100 flex items-center justify-center" aria-label="Fermer">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>
        <div className="flex gap-1 px-3 pt-2 flex-shrink-0" role="tablist">
          {TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold flex items-center gap-1.5 ${tab === id ? 'bg-brand-50 text-brand-800' : 'text-slate-500 hover:bg-slate-50'}`}
            >
              <Icon className="w-4 h-4" /> {label}
            </button>
          ))}
        </div>
        <div className="overflow-y-auto overscroll-contain p-4">
          {tab === 'link' && <LinkTab />}
          {tab !== 'link' && error && (
            <div className="space-y-2">
              <p className="text-[12.5px] rounded-lg px-3 py-2 bg-rose-50 text-rose-800">{error}</p>
              <button type="button" onClick={load} className="h-9 px-4 rounded-lg border border-slate-300 text-[13px] font-semibold">Réessayer</button>
            </div>
          )}
          {tab !== 'link' && !error && !data && (
            <div className="flex items-center gap-2 text-[13px] text-slate-500 py-6 justify-center">
              <Loader2 className="w-4 h-4 animate-spin" /> Chargement…
            </div>
          )}
          {tab === 'prices' && data && <PricesTab key={JSON.stringify(data.settings)} zones={data.zones} settings={data.settings} onSaved={load} />}
          {tab === 'places' && data && <PlacesTab places={data.places} defaultPosition={defaultPosition} onChanged={load} />}
        </div>
      </div>
    </div>
  );
}
