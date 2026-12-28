import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Link2, Copy, Check, ExternalLink, Tag, Images, Plus, Trash2, Loader2, MapPin, Upload, Pencil, Eye, EyeOff, Play, Ban, PenTool } from 'lucide-react';
import {
  fetchPortalAdmin,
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
import { PRICE_BANDS, PORTAL_STATUS } from '../utils/portalPricing';
import { parseDecimal, calculateArea, hasCrossingSides } from '../utils/geoUtils';
import { parseUtmList, utmToLatLng, lngLatToCadastreXY } from '../utils/utm';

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
        Envoyez ce lien à vos clients. Sans compte, ils voient la concession, la grille des prix selon la distance de l’océan et les lieux en photos et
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

const formatsToForm = (formats) =>
  formats.map((f) => ({
    id: f.id,
    label: f.label,
    areaM2: numText(f.areaM2),
    prices: Object.fromEntries(PRICE_BANDS.map((b) => [b.code, numText(f.prices[b.code])]))
  }));

function PricesTab({ settings, onSaved }) {
  const [form, setForm] = useState(() => ({
    logoPath: settings.logoPath || null,
    title: settings.title || '',
    subtitle: settings.subtitle || '',
    promo: !!settings.promo,
    promoLabel: settings.promoLabel || 'Promo',
    paymentNote: settings.paymentNote || '',
    formats: formatsToForm(settings.formats),
    phones: settings.phones.join('\n'),
    whatsapp: settings.whatsapp || '',
    address: settings.address || '',
    intro: settings.intro || ''
  }));
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const logoInput = useRef(null);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setFormat = (i, patch) => setForm((f) => ({ ...f, formats: f.formats.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  const uploadLogo = async (file) => {
    if (logoInput.current) logoInput.current.value = '';
    if (!file) return;
    setLogoBusy(true);
    setMessage(null);
    try {
      const checked = await checkMediaFile(file);
      if (checked.type !== 'image') throw new Error('Le logo doit être une image.');
      const entry = await uploadPortalMedia('marque', file, checked, { keepPng: true });
      set('logoPath', entry.path);
    } catch (err) {
      setMessage({ tone: 'error', text: err.message });
    } finally {
      setLogoBusy(false);
    }
  };

  const save = async () => {
    setMessage(null);
    const formats = [];
    for (const f of form.formats) {
      if (!f.label.trim()) continue;
      const area = toNumberOrNull(f.areaM2);
      const prices = Object.fromEntries(PRICE_BANDS.map((b) => [b.code, toNumberOrNull(f.prices[b.code])]));
      if (Number.isNaN(area) || Object.values(prices).some((p) => Number.isNaN(p))) {
        setMessage({ tone: 'error', text: `« ${f.label} » : un prix ou une surface n’est pas un nombre (ex. 50000).` });
        return;
      }
      formats.push({ id: f.id, label: f.label.trim().slice(0, 20), areaM2: area, prices });
    }
    setBusy(true);
    try {
      if (settings.logoPath && settings.logoPath !== form.logoPath) removeMediaFile(settings.logoPath).catch(() => {});
      await savePortalSettings({
        logoPath: form.logoPath,
        title: form.title.trim().slice(0, 40),
        subtitle: form.subtitle.trim().slice(0, 80),
        promo: form.promo,
        promoLabel: form.promoLabel.trim().slice(0, 16) || 'Promo',
        paymentNote: form.paymentNote.trim().slice(0, 160),
        formats,
        phones: form.phones.split(/\n+/).map((p) => p.trim()).filter(Boolean).slice(0, 4),
        whatsapp: form.whatsapp.trim(),
        address: form.address.trim().slice(0, 120),
        intro: form.intro.trim().slice(0, 300)
      });
      setMessage({ tone: 'ok', text: 'Enregistré : le portail est à jour.' });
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
        <h3 className="text-[13px] font-semibold text-slate-800">Grille des prix (USD)</h3>
        <p className="text-[11.5px] text-slate-500">
          Un prix par format de lot et par distance de l’océan, comme sur votre affiche. Case vide : « Sur demande ». Une ligne de distance
          sans aucun prix n’est pas affichée.
        </p>
        {form.formats.map((f, i) => (
          <div key={f.id} className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex items-end gap-2">
              <label className="block flex-1 min-w-0">
                <span className={labelClass}>Format</span>
                <input value={f.label} onChange={(e) => setFormat(i, { label: e.target.value })} placeholder="20/30, 1 ha…" className={inputClass} />
              </label>
              <label className="block w-28">
                <span className={labelClass}>Surface (m²)</span>
                <input inputMode="decimal" value={f.areaM2} onChange={(e) => setFormat(i, { areaM2: e.target.value })} placeholder="600" className={`${inputClass} text-right`} />
              </label>
              <button
                type="button"
                onClick={() => set('formats', form.formats.filter((_, j) => j !== i))}
                aria-label={`Retirer le format ${f.label}`}
                className="w-9 h-9 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center flex-shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PRICE_BANDS.map((b) => (
                <label key={b.code} className="block">
                  <span className={labelClass}>
                    {b.label} <span className="text-slate-400 font-normal">({b.range})</span>
                  </span>
                  <input
                    inputMode="decimal"
                    value={f.prices[b.code]}
                    onChange={(e) => setFormat(i, { prices: { ...f.prices, [b.code]: e.target.value } })}
                    placeholder="sur demande"
                    className={`${inputClass} text-right`}
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={() => set('formats', [...form.formats, { id: `f${Date.now()}`, label: '', areaM2: '', prices: { A: '', B: '', C: '', D: '' } }])}
          className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-[13px] font-semibold text-slate-800 flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" /> Ajouter un format de lot
        </button>
      </section>

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Affiche</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={labelClass}>Titre</span>
            <input value={form.title} onChange={(e) => set('title', e.target.value)} className={inputClass} />
          </label>
          <label className="block">
            <span className={labelClass}>Sous-titre</span>
            <input value={form.subtitle} onChange={(e) => set('subtitle', e.target.value)} className={inputClass} />
          </label>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-[13px] text-slate-800">
            <input type="checkbox" checked={form.promo} onChange={(e) => set('promo', e.target.checked)} className="w-4 h-4" />
            Bandeau
          </label>
          <input value={form.promoLabel} onChange={(e) => set('promoLabel', e.target.value)} disabled={!form.promo} aria-label="Texte du bandeau" className={`${inputClass} w-36 disabled:opacity-50`} />
        </div>
        <label className="block">
          <span className={labelClass}>Phrase sous la grille</span>
          <input value={form.paymentNote} onChange={(e) => set('paymentNote', e.target.value)} className={inputClass} />
        </label>
        <div className="flex items-end gap-3">
          <span className="flex-1 min-w-0 text-[12px] text-slate-600">Logo en haut à droite (facultatif)</span>
          <div className="w-14 h-14 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden flex-shrink-0">
            {form.logoPath ? <img src={mediaUrl(form.logoPath)} alt="Logo" className="w-full h-full object-contain" /> : <span className="text-[10px] text-slate-400">logo</span>}
          </div>
          <button type="button" onClick={() => logoInput.current?.click()} disabled={logoBusy} className="h-9 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-[12.5px] font-semibold text-slate-800 flex items-center gap-1.5 flex-shrink-0 disabled:opacity-60">
            {logoBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} Logo
          </button>
          {form.logoPath && (
            <button type="button" onClick={() => set('logoPath', null)} aria-label="Retirer le logo" className="w-9 h-9 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center flex-shrink-0">
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => uploadLogo(e.target.files?.[0])} />
        </div>
        <label className="block">
          <span className={labelClass}>Message sous la grille (facultatif)</span>
          <textarea value={form.intro} onChange={(e) => set('intro', e.target.value)} maxLength={300} rows={2} className={`${inputClass} h-auto py-2`} />
        </label>
      </section>

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Contacts</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={labelClass}>Téléphones (un par ligne)</span>
            <textarea value={form.phones} onChange={(e) => set('phones', e.target.value)} rows={2} className={`${inputClass} h-auto py-2`} />
          </label>
          <div className="space-y-2">
            <label className="block">
              <span className={labelClass}>WhatsApp</span>
              <input type="tel" value={form.whatsapp} onChange={(e) => set('whatsapp', e.target.value)} placeholder="+243 …" className={inputClass} />
            </label>
            <label className="block">
              <span className={labelClass}>Adresse</span>
              <input value={form.address} onChange={(e) => set('address', e.target.value)} className={inputClass} />
            </label>
          </div>
        </div>
      </section>

      {message && (
        <p className={`text-[12.5px] rounded-lg px-3 py-2 ${message.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{message.text}</p>
      )}
      <button type="button" onClick={save} disabled={busy || logoBusy} className="h-10 px-5 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center gap-2 disabled:opacity-60">
        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Enregistrer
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

  const changeStatus = (id, st) => save(occupied.map((o) => (o.id === id ? { ...o, status: st } : o)));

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

/* ─────────────── Occupied areas (shown in red on the portal) ─────────────── */

const newOccupiedId = () => `occ_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const closeRing = (ring) => {
  const [f, l] = [ring[0], ring[ring.length - 1]];
  return f[0] === l[0] && f[1] === l[1] ? ring : [...ring, f];
};

// Corners of a zone as the Cadastre X,Y list (to the metre), to correct them by hand
const zoneToUtmText = (geometry) =>
  geometry.coordinates[0]
    .slice(0, -1)
    .map((pt) => {
      const { xStr, yStr } = lngLatToCadastreXY(pt);
      return `${xStr},${yStr}`;
    })
    .join(': ');

function OccupiedTab({ occupied, draftPoints, editingZoneId, onStartDrawing, onChanged, onDraftUsed }) {
  // Zone being modified (null: a new zone). A trace made on the map for it comes back as draftPoints.
  const editingStart = editingZoneId ? occupied.find((o) => o.id === editingZoneId) : null;
  const [editingId, setEditingId] = useState(editingStart?.id || null);
  const [utmTouched, setUtmTouched] = useState(false);
  const [status, setStatus] = useState(editingStart?.status || 'occupe');
  const [name, setName] = useState(editingStart?.name || 'Zone occupée');
  const defaultName = { occupe: 'Zone occupée', reserve: 'Zone réservée', disponible: 'Zone disponible' };
  const pickStatus = (st) => {
    // The suggested name follows the status while the admin has not typed his own
    if (Object.values(defaultName).includes(name)) setName(defaultName[st]);
    setStatus(st);
  };
  const [utmText, setUtmText] = useState(editingStart && !draftPoints?.length ? zoneToUtmText(editingStart.geometry) : '');
  const editing = editingId ? occupied.find((o) => o.id === editingId) : null;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);

  // Ring as [lng, lat]: the trace made on the map, else the pasted Cadastre X,Y list
  const draft = useMemo(() => {
    if (draftPoints?.length) return { ring: draftPoints.map(([lat, lng]) => [lng, lat]), source: 'trace', errors: [] };
    // Zone being modified, outline untouched: its exact corners (the X,Y text is rounded to the metre)
    if (editing && !utmTouched) return { ring: editing.geometry.coordinates[0].slice(0, -1), source: 'current', errors: [] };
    const { points, errors } = parseUtmList(utmText);
    return {
      ring: points.map((p) => {
        const { lat, lng } = utmToLatLng(p.easting, p.northing);
        return [lng, lat];
      }),
      source: 'utm',
      errors
    };
  }, [draftPoints, utmText, editing, utmTouched]);

  const check = useMemo(() => {
    if (draft.ring.length < 3) return { ok: false };
    if (hasCrossingSides(draft.ring)) return { ok: false, text: 'Des côtés se croisent : les points ne sont pas dans l’ordre.' };
    const geometry = { type: 'Polygon', coordinates: [closeRing(draft.ring)] };
    return { ok: true, geometry, area: calculateArea(geometry) };
  }, [draft]);

  const save = async (items) => {
    setBusy(true);
    setMessage(null);
    try {
      await savePortalSettings({ occupied: items });
      onChanged();
      return true;
    } catch (err) {
      setMessage({ tone: 'error', text: err.message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (o) => {
    setEditingId(o.id);
    setName(o.name || '');
    setStatus(PORTAL_STATUS[o.status] ? o.status : 'occupe');
    setUtmText(zoneToUtmText(o.geometry));
    setUtmTouched(false);
    setMessage(null);
  };
  const resetForm = () => {
    setEditingId(null);
    setName('Zone occupée');
    setStatus('occupe');
    setUtmText('');
    setUtmTouched(false);
  };

  const saveEdit = async () => {
    if (!check.ok || !editing) return;
    const ok = await save(
      occupied.map((o) => (o.id === editing.id ? { ...o, name: name.trim().slice(0, 60) || defaultName[status], status, geometry: check.geometry } : o))
    );
    if (ok) {
      setMessage({ tone: 'ok', text: `Zone « ${name.trim() || defaultName[status]} » modifiée.` });
      resetForm();
      if (draftPoints?.length) onDraftUsed?.();
    }
  };

  const addDraft = async () => {
    if (editing) {
      saveEdit();
      return;
    }
    if (!check.ok) return;
    const ok = await save([...occupied, { id: newOccupiedId(), name: name.trim().slice(0, 60) || defaultName[status], status, geometry: check.geometry }]);
    if (ok) {
      setUtmText('');
      if (draftPoints?.length) onDraftUsed?.();
      setMessage({ tone: 'ok', text: `Zone ajoutée : elle apparaît en ${status === 'disponible' ? 'vert' : status === 'reserve' ? 'bleu ciel' : 'rouge'} sur le portail.` });
    }
  };

  const remove = async (id) => {
    const ok = await save(occupied.filter((o) => o.id !== id));
    if (ok) setConfirmDelete(null);
  };

  return (
    <div className="space-y-5">
      <p className="text-[13px] text-slate-600">
        Ces zones ne servent qu’au portail client. En vert, « Disponible » : le client voit les prix. En bleu ciel, « Réservé » et en rouge,
        « Déjà occupé » : il voit que le terrain n’est pas libre. Seul le contour est publié : ni propriétaire, ni numéro de lot.
      </p>

      <section className={`space-y-2 rounded-lg border p-3 ${editing ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-200'}`}>
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-[13px] font-semibold text-slate-800">{editing ? `Modifier « ${editing.name} »` : 'Nouvelle zone'}</h3>
          {editing && (
            <button type="button" onClick={resetForm} className="h-8 px-2.5 rounded-md border border-slate-300 text-[12px] font-semibold text-slate-700">
              Annuler
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Statut affiché au client">
          {Object.entries(PORTAL_STATUS).map(([st, meta]) => (
            <button
              key={st}
              type="button"
              role="radio"
              aria-checked={status === st}
              onClick={() => pickStatus(st)}
              className={`h-10 rounded-lg border-2 text-[12.5px] font-bold flex items-center justify-center gap-1.5 ${status === st ? 'text-white' : 'bg-white text-slate-700 border-slate-200'}`}
              style={status === st ? { background: meta.color, borderColor: meta.color } : undefined}
            >
              {meta.label === 'Déjà occupé' ? 'Occupé' : meta.label}
            </button>
          ))}
        </div>
        <label className="block">
          <span className={labelClass}>Nom (affiché au client)</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Lotissement vendu, Phase 2…" className={inputClass} />
        </label>
        {draft.source === 'trace' ? (
          <p className="text-[12.5px] text-slate-700">{editing ? 'Nouveau contour' : 'Tracé'} sur la carte : {draft.ring.length} points.</p>
        ) : (
          <>
            <button type="button" onClick={() => onStartDrawing(editing?.id || null)} className="h-9 px-3.5 rounded-lg bg-brand-700 hover:bg-brand-800 text-white text-[13px] font-semibold flex items-center gap-1.5">
              <PenTool className="w-4 h-4" /> {editing ? 'Retracer le contour sur la carte' : 'Tracer sur la carte'}
            </button>
            <label className="block">
              <span className={labelClass}>{editing ? 'ou corriger les coordonnées X,Y des coins' : 'ou coller les coordonnées X,Y du Cadastre'}</span>
              <textarea
                value={utmText}
                onChange={(e) => {
                  setUtmText(e.target.value);
                  setUtmTouched(true);
                }}
                rows={editing ? 3 : 2}
                placeholder="0203417,9346432: 0203434,9346394: 0203453,9346417"
                className={`${inputClass} h-auto py-2 font-mono`}
              />
            </label>
            {draft.errors.map((e, i) => (
              <p key={i} className="text-[11.5px] text-rose-700">• {e}</p>
            ))}
          </>
        )}
        {check.text && <p className="text-[12px] text-rose-700">{check.text}</p>}
        {check.ok && <p className="text-[12px] text-emerald-800">Surface : {check.area.formattedHa} ({check.area.formattedSqM})</p>}
        <button type="button" onClick={addDraft} disabled={!check.ok || busy} className="h-9 px-4 rounded-lg text-white text-[13px] font-semibold flex items-center gap-1.5 disabled:opacity-40" style={{ background: PORTAL_STATUS[status].color }}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} {editing ? 'Enregistrer les modifications' : `Ajouter la zone « ${PORTAL_STATUS[status].label} »`}
        </button>
      </section>

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Parcelles du registre</h3>
        <p className="text-[12.5px] text-slate-600">
          Les parcelles des clients ne sont jamais montrées sur le portail. Pour signaler un secteur vendu, tracez une zone « Occupé » qui
          l’englobe.
        </p>
      </section>

      {message && (
        <p className={`text-[12.5px] rounded-lg px-3 py-2 ${message.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{message.text}</p>
      )}

      <section className="space-y-2">
        <h3 className="text-[13px] font-semibold text-slate-800">Zones publiées sur le portail ({occupied.length})</h3>
        {occupied.length === 0 && <p className="text-[12.5px] text-slate-500">Aucune pour l’instant.</p>}
        {occupied.map((o) => (
          <div key={o.id} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
            <span className="w-3 h-3 rounded-sm flex-shrink-0" style={{ background: PORTAL_STATUS[o.status || 'occupe']?.color || '#dc2626' }} />
            <div className="flex-1 min-w-0">
              <div className="text-[13px] font-medium text-slate-900 truncate">{o.name}</div>
              <div className="text-[11.5px] text-slate-500">{calculateArea(o.geometry).formattedHa}{o.sourceId ? ' · depuis le registre' : ''}</div>
            </div>
            <select
              value={PORTAL_STATUS[o.status] ? o.status : 'occupe'}
              onChange={(e) => changeStatus(o.id, e.target.value)}
              disabled={busy}
              aria-label={`Statut de ${o.name}`}
              className="h-8 px-1.5 rounded-md border border-slate-300 bg-white text-[12px] text-slate-800"
            >
              {Object.entries(PORTAL_STATUS).map(([st, meta]) => (
                <option key={st} value={st}>
                  {meta.label === 'Déjà occupé' ? 'Occupé' : meta.label}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => startEdit(o)} aria-label={`Modifier ${o.name}`} title="Modifier le nom, le statut ou le contour" className="w-9 h-9 rounded-md hover:bg-slate-100 flex items-center justify-center text-slate-600 flex-shrink-0">
              <Pencil className="w-4 h-4" />
            </button>
            {confirmDelete === o.id ? (
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => remove(o.id)} disabled={busy} className="h-8 px-2.5 rounded-md bg-rose-600 text-white text-[12px] font-semibold">Retirer</button>
                <button type="button" onClick={() => setConfirmDelete(null)} className="h-8 px-2.5 rounded-md border border-slate-300 text-[12px]">Non</button>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(o.id)} aria-label={`Retirer ${o.name}`} className="w-9 h-9 rounded-md hover:bg-rose-50 flex items-center justify-center text-slate-500 hover:text-rose-600">
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

const TABS = [
  { id: 'link', label: 'Lien', Icon: Link2 },
  { id: 'prices', label: 'Tarifs et affiche', Icon: Tag },
  { id: 'places', label: 'Lieux', Icon: Images },
  { id: 'occupied', label: 'Zones du portail', Icon: Ban }
];

export default function PortalAdminModal({ isOpen, onClose, defaultPosition, initialTab = 'link', occupiedDraftPoints, editingZoneId = null, onStartOccupiedDrawing, onOccupiedDraftUsed }) {
  const [tab, setTab] = useState(initialTab);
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
        <div className="flex gap-1 px-3 pt-2 flex-shrink-0 overflow-x-auto" role="tablist">
          {TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold flex items-center gap-1.5 whitespace-nowrap flex-shrink-0 ${tab === id ? 'bg-brand-50 text-brand-800' : 'text-slate-500 hover:bg-slate-50'}`}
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
          {tab === 'prices' && data && <PricesTab key={JSON.stringify(data.settings)} settings={data.settings} onSaved={load} />}
          {tab === 'places' && data && <PlacesTab places={data.places} defaultPosition={defaultPosition} onChanged={load} />}
          {tab === 'occupied' && data && (
            <OccupiedTab
              key={occupiedDraftPoints ? 'trace' : 'form'}
              occupied={data.settings.occupied.filter((o) => !o.sourceId)}
              draftPoints={occupiedDraftPoints}
              editingZoneId={editingZoneId}
              onDraftUsed={onOccupiedDraftUsed}
              onStartDrawing={onStartOccupiedDrawing}
              onChanged={load}
            />
          )}
        </div>
      </div>
    </div>
  );
}
