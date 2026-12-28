import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, Polygon, Circle, CircleMarker, Marker, Tooltip, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as turf from '@turf/turf';
import { X, Search, ChevronLeft, Navigation2, Compass, Crosshair, Check, Volume2, VolumeX, Share2, Target, Loader2 } from 'lucide-react';
import { getParcelBornes, gridDistance, calculateArea } from '../utils/geoUtils';
import { lngLatToCadastreXY } from '../utils/utm';

// Field guidance to the bornes of a parcel: the surveyor types a lot number or a name, picks the
// parcel, then walks towards B1, B2… with a live arrow, the remaining distance and a map that zooms
// in as he gets closer. A phone GPS is accurate to a few metres: the uncertainty is always shown,
// and a still "précision" mode averages the fixes to reduce it.

const ARRIVAL_M = 1; // "borne reached" when closer than this and than the GPS uncertainty
const THRESHOLDS = [20, 10, 5, 2, 1]; // vibration steps on the way
const LIVE_WINDOW_MS = 3000;
const PRECISION_MAX_SAMPLES = 90;

const normalize = (t) =>
  String(t || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s/_-]+/g, '');

const label = (i) => `B${i + 1}`;

// Where to turn the location back on once it was refused (the browser no longer asks by itself)
function locationHelp() {
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const browser = /CriOS/.test(ua) ? 'Chrome' : /EdgiOS|EdgA/.test(ua) ? 'Edge' : /FxiOS/.test(ua) ? 'Firefox' : ios ? 'Safari' : 'Chrome';
  if (ios) {
    return [
      'Ouvrez Réglages → Confidentialité et sécurité → Service de localisation : activez-le.',
      `Dans la même liste, touchez « ${browser === 'Safari' ? 'Sites web Safari' : browser} » et choisissez « Lorsque l’app est active ».`,
      ...(browser === 'Safari' ? ['Revenez ici, touchez « aA » dans la barre d’adresse → Réglages du site web → Position → Autoriser.'] : []),
      'Revenez ici et touchez « Réessayer ».'
    ];
  }
  return [
    'Touchez le cadenas (ou ⓘ) à gauche de l’adresse du site → Autorisations → Position → Autoriser.',
    'Vérifiez que la localisation du téléphone est activée (volet du haut → Localisation).',
    'Touchez « Réessayer ».'
  ];
}

function formatDistance(m) {
  if (m == null || !Number.isFinite(m)) return '—';
  if (m >= 1000) return `${(m / 1000).toFixed(2).replace('.', ',')} km`;
  if (m >= 10) return `${Math.round(m)} m`;
  if (m >= 1) return `${m.toFixed(1).replace('.', ',')} m`;
  return `${Math.round(m * 100)} cm`;
}

// Weighted mean of fixes (weight 1/accuracy²); its uncertainty shrinks as fixes add up
function combine(samples) {
  if (!samples.length) return null;
  let w = 0;
  let lat = 0;
  let lng = 0;
  samples.forEach((s) => {
    const k = 1 / Math.max(s.acc, 0.5) ** 2;
    w += k;
    lat += s.lat * k;
    lng += s.lng * k;
  });
  const best = Math.min(...samples.map((s) => s.acc));
  return { lat: lat / w, lng: lng / w, acc: Math.max(best / Math.sqrt(samples.length), Math.min(best, 0.8)), n: samples.length };
}

function vibrate(pattern) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Vibration unavailable
  }
}

let audioCtx = null;
function beep(freq = 880, ms = 120) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = freq;
    g.gain.value = 0.15;
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + ms / 1000);
  } catch {
    // Sound unavailable
  }
}

const borneIcon = (text, state) =>
  L.divIcon({
    className: '',
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    html: `<div style="width:30px;height:30px;border-radius:9999px;display:flex;align-items:center;justify-content:center;font:800 11px/1 system-ui;color:#fff;border:2.5px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5);background:${
      state === 'target' ? '#dc2626' : state === 'done' ? '#16a34a' : '#475569'
    }">${state === 'done' ? '✓' : text}</div>`
  });

/** Keeps the user and the target borne in view; zooms in as the distance shrinks */
function FollowView({ user, target, distance }) {
  const map = useMap();
  const last = useRef(0);
  useEffect(() => {
    if (!target) return;
    const now = Date.now();
    if (now - last.current < 1200) return;
    last.current = now;
    if (!user) {
      map.setView([target[1], target[0]], 19, { animate: true });
      return;
    }
    const pad = distance < 3 ? 2.5 : distance < 15 ? 1.2 : 0.4;
    const bounds = L.latLngBounds([user.lat, user.lng], [target[1], target[0]]).pad(pad);
    map.fitBounds(bounds, { maxZoom: 22, animate: true, padding: [30, 30] });
  }, [user, target, distance, map]);
  return null;
}

const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Offer to install the tool as its own app « Bornes » (home-screen icon, opens straight here) */
function InstallCard() {
  const [hidden, setHidden] = useState(() => {
    if (isInstalled()) return true;
    try {
      return localStorage.getItem('geocadastre_bornes_install_hidden') === '1';
    } catch {
      return false;
    }
  });
  const [showSteps, setShowSteps] = useState(false);
  if (hidden) return null;
  const hide = () => {
    setHidden(true);
    try {
      localStorage.setItem('geocadastre_bornes_install_hidden', '1');
    } catch {
      // Storage unavailable
    }
  };
  const install = async () => {
    // The tool must be on its own address (…/?bornes) to be installed as the « Bornes » app
    if (!new URLSearchParams(window.location.search).has('bornes')) {
      window.location.href = './?bornes';
      return;
    }
    const prompt = window.__installPrompt;
    if (prompt) {
      prompt.prompt();
      const choice = await prompt.userChoice.catch(() => null);
      window.__installPrompt = null;
      if (choice?.outcome === 'accepted') hide();
      return;
    }
    setShowSteps(true);
  };
  const ios = isIOS();
  return (
    <div className="mx-4 mb-3 rounded-xl bg-emerald-600/15 border border-emerald-500/40 p-3.5">
      <div className="flex items-start gap-3">
        <img src="./bornes-192x192.png" alt="" className="w-11 h-11 rounded-xl flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="font-bold text-[14px]">Installer l’app « Bornes »</div>
          <div className="text-[12.5px] text-slate-300">Une icône sur l’écran d’accueil, qui s’ouvre directement ici, en plein écran, même sans réseau.</div>
        </div>
        <button type="button" onClick={hide} aria-label="Ne plus proposer" className="w-8 h-8 -mr-1 -mt-1 rounded-full hover:bg-white/10 flex items-center justify-center flex-shrink-0">
          <X className="w-4 h-4 text-slate-400" />
        </button>
      </div>
      {showSteps ? (
        <ol className="list-decimal pl-5 mt-2.5 space-y-1 text-[12.5px] text-slate-200">
          {ios ? (
            <>
              <li>Ouvrez cette page dans Safari.</li>
              <li>Touchez le bouton Partager (carré avec une flèche vers le haut).</li>
              <li>Choisissez « Sur l’écran d’accueil », puis « Ajouter ».</li>
              <li>Ouvrez l’app « Bornes » depuis l’écran d’accueil et autorisez la position.</li>
            </>
          ) : (
            <>
              <li>Touchez le menu ⋮ du navigateur.</li>
              <li>Choisissez « Installer l’application » ou « Ajouter à l’écran d’accueil ».</li>
              <li>Ouvrez l’app « Bornes » depuis l’écran d’accueil.</li>
            </>
          )}
        </ol>
      ) : (
        <button type="button" onClick={install} className="mt-2.5 w-full h-10 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[13.5px] font-bold">
          Installer
        </button>
      )}
    </div>
  );
}

function ParcelSearch({ parcels, onPick, onClose }) {
  const [q, setQ] = useState('');
  const results = useMemo(() => {
    const n = normalize(q);
    const list = parcels.filter((p) => p?.geometry?.type === 'Polygon' && getParcelBornes(p).length >= 3);
    const matched = n
      ? list.filter((p) => [p.properties?.lotNumber, p.properties?.occupantName, p.id].some((v) => normalize(v).includes(n)))
      : list;
    return matched.slice(0, 40);
  }, [q, parcels]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-4 h-14 border-b border-white/10 flex-shrink-0">
        <Target className="w-5 h-5 text-emerald-400" />
        <h1 className="flex-1 font-bold text-[16px]">Retrouver les bornes</h1>
        <button type="button" onClick={onClose} aria-label="Fermer" className="w-10 h-10 -mr-2 rounded-full hover:bg-white/10 flex items-center justify-center">
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="p-4 flex-shrink-0">
        <label className="relative block">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Numéro de lot ou nom (ex. RMB/385, Rolly)"
            className="w-full h-12 pl-11 pr-3 rounded-xl bg-white/10 border border-white/15 text-[15px] text-white placeholder:text-slate-400 focus:outline-none focus:border-emerald-400"
          />
        </label>
      </div>
      <InstallCard />
      <ul className="flex-1 overflow-y-auto px-4 pb-6 space-y-2">
        {results.length === 0 && <li className="text-slate-400 text-[14px] text-center py-8">Aucune parcelle trouvée.</li>}
        {results.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)} className="w-full text-left rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-3 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-bold text-[15px] truncate">{p.properties?.lotNumber || p.id}</div>
                <div className="text-[12.5px] text-slate-400 truncate">
                  {p.properties?.occupantName || 'Sans occupant'} · {calculateArea(p).formattedHa} · {getParcelBornes(p).length} bornes
                </div>
              </div>
              <Navigation2 className="w-5 h-5 text-emerald-400 rotate-90" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Guidance({ parcel, onBack, onClose }) {
  const bornes = useMemo(() => getParcelBornes(parcel), [parcel]);
  const [target, setTarget] = useState(0);
  const [samples, setSamples] = useState([]); // recent fixes { lat, lng, acc, t }
  const [precision, setPrecision] = useState(null); // samples collected while standing still
  const [gpsError, setGpsError] = useState('');
  const [heading, setHeading] = useState(null);
  const [compassState, setCompassState] = useState('off'); // off | on | denied
  const [sound, setSound] = useState(true);
  const [reached, setReached] = useState({}); // index -> { gap, acc, lat, lng, at }
  const passed = useRef(new Set());
  const compassOn = useRef(false);
  const ring = parcel.geometry.coordinates[0].map(([lng, lat]) => [lat, lng]);

  // Location permission: started at once when already granted, else on a tap (browsers, Safari above
  // all, ask more reliably after a tap). 'denied' shows where to turn it back on.
  const [gpsState, setGpsState] = useState('checking'); // checking | ask | on | denied
  const [gpsRun, setGpsRun] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!navigator.permissions?.query) {
      setGpsState('ask');
      return undefined;
    }
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((st) => !cancelled && setGpsState(st.state === 'granted' ? 'on' : st.state === 'denied' ? 'denied' : 'ask'))
      .catch(() => !cancelled && setGpsState('ask'));
    return () => {
      cancelled = true;
    };
  }, []);
  const startGps = () => {
    setGpsError('');
    setGpsState('on');
    setGpsRun((n) => n + 1);
  };

  // Live GPS, highest accuracy, no cached position
  useEffect(() => {
    if (gpsState !== 'on') return undefined;
    if (!navigator.geolocation) {
      setGpsError('Ce téléphone ne donne pas sa position.');
      return undefined;
    }
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        setGpsError('');
        const fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy || 10, t: Date.now() };
        setSamples((prev) => [...prev.filter((s) => fix.t - s.t < LIVE_WINDOW_MS), fix]);
        setPrecision((prev) => (prev ? [...prev, fix].slice(-PRECISION_MAX_SAMPLES) : prev));
        if (pos.coords.heading != null && Number.isFinite(pos.coords.heading) && (pos.coords.speed || 0) > 0.6) {
          if (!compassOn.current) setHeading(pos.coords.heading); // direction of walk while no compass
        }
      },
      (err) => {
        if (err.code === 1) setGpsState('denied');
        else setGpsError('Signal GPS faible : allez à découvert.');
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [gpsState, gpsRun]);

  // Screen stays on during the walk
  useEffect(() => {
    let lock = null;
    navigator.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => {});
    return () => lock?.release?.().catch(() => {});
  }, []);

  // Compass (iOS asks for permission on a tap)
  const onOrientation = useCallback((e) => {
    const h = e.webkitCompassHeading != null ? e.webkitCompassHeading : e.absolute && e.alpha != null ? 360 - e.alpha : null;
    if (h != null && Number.isFinite(h)) setHeading(h);
  }, []);
  const enableCompass = async () => {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') {
          setCompassState('denied');
          return;
        }
      }
      window.addEventListener('deviceorientationabsolute', onOrientation, true);
      window.addEventListener('deviceorientation', onOrientation, true);
      compassOn.current = true;
      setCompassState('on');
    } catch {
      setCompassState('denied');
    }
  };
  useEffect(
    () => () => {
      window.removeEventListener('deviceorientationabsolute', onOrientation, true);
      window.removeEventListener('deviceorientation', onOrientation, true);
    },
    [onOrientation]
  );

  // While walking: the latest fix, smoothed only with the fixes of the last seconds that lie close to
  // it (older ones would drag the position behind). Standing still in « Précision »: every fix.
  const user = useMemo(() => {
    if (precision && precision.length) return combine(precision);
    const latest = samples[samples.length - 1];
    if (!latest) return null;
    const near = samples.filter((s) => gridDistance([s.lng, s.lat], [latest.lng, latest.lat]) <= Math.max(latest.acc, 2));
    return combine(near);
  }, [precision, samples]);
  const borne = bornes[target];
  const distance = user && borne ? gridDistance([user.lng, user.lat], borne) : null;
  const bearing = user && borne ? (turf.bearing(turf.point([user.lng, user.lat]), turf.point(borne)) + 360) % 360 : null;
  const arrow = bearing == null ? 0 : heading == null ? bearing : bearing - heading;
  const inMargin = distance != null && user && distance <= Math.max(ARRIVAL_M, user.acc);
  const arrived = distance != null && user && distance <= ARRIVAL_M && user.acc <= 3;

  // Vibrations and beeps as the distance shrinks, once per step
  useEffect(() => {
    if (distance == null) return;
    THRESHOLDS.forEach((th) => {
      const key = `${target}:${th}`;
      if (distance <= th && !passed.current.has(key)) {
        passed.current.add(key);
        vibrate(th <= 1 ? [80, 60, 80, 60, 200] : th <= 5 ? [60, 50, 60] : 50);
        if (sound) beep(th <= 1 ? 1320 : th <= 5 ? 1040 : 880, th <= 1 ? 300 : 120);
      }
    });
  }, [distance, target, sound]);

  const validate = () => {
    if (!user || distance == null) return;
    setReached((r) => ({ ...r, [target]: { gap: distance, acc: user.acc, lat: user.lat, lng: user.lng, at: new Date().toISOString() } }));
    vibrate([120, 80, 120]);
    if (sound) beep(1568, 250);
    setPrecision(null);
    const next = bornes.findIndex((_, i) => i !== target && !reached[i]);
    if (next !== -1) setTarget(next);
  };

  const exportReport = async () => {
    const lot = parcel.properties?.lotNumber || parcel.id;
    const lines = [`Contrôle des bornes – ${lot}`, ''];
    bornes.forEach((b, i) => {
      const { xStr, yStr } = lngLatToCadastreXY(b);
      const r = reached[i];
      lines.push(
        `${label(i)} (X ${xStr}, Y ${yStr}) : ${r ? `retrouvée, écart ${formatDistance(r.gap)} (GPS ± ${formatDistance(r.acc)}) le ${new Date(r.at).toLocaleString('fr-FR')}` : 'non contrôlée'}`
      );
    });
    const text = lines.join('\n');
    try {
      if (navigator.share) await navigator.share({ title: `Bornes ${lot}`, text });
      else await navigator.clipboard.writeText(text);
    } catch {
      // Share cancelled
    }
  };

  const cad = borne ? lngLatToCadastreXY(borne) : null;
  const doneCount = Object.keys(reached).length;

  return (
    <div className="flex flex-col h-full">
      {/* Header: lot and borne selector */}
      <div className="flex-shrink-0 border-b border-white/10">
        <div className="flex items-center gap-1 px-2 h-14">
          <button type="button" onClick={onBack} aria-label="Changer de parcelle" className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center">
            <ChevronLeft className="w-6 h-6" />
          </button>
          <div className="flex-1 min-w-0">
            <div className="font-bold text-[15px] truncate">{parcel.properties?.lotNumber || parcel.id}</div>
            <div className="text-[11.5px] text-slate-400">
              {doneCount}/{bornes.length} bornes retrouvées
            </div>
          </div>
          <button type="button" onClick={() => setSound((v) => !v)} aria-label={sound ? 'Couper le son' : 'Activer le son'} className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center">
            {sound ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5 text-slate-400" />}
          </button>
          {doneCount > 0 && (
            <button type="button" onClick={exportReport} aria-label="Partager le contrôle" className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center">
              <Share2 className="w-5 h-5" />
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Fermer" className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="flex gap-1.5 px-3 pb-2.5 overflow-x-auto">
          {bornes.map((_, i) => (
            <button
              key={i}
              type="button"
              onClick={() => {
                setTarget(i);
                setPrecision(null);
              }}
              className={`h-9 min-w-[48px] px-3 rounded-full text-[13px] font-extrabold flex-shrink-0 flex items-center justify-center gap-1 ${
                i === target ? 'bg-red-600 text-white' : reached[i] ? 'bg-emerald-600/90 text-white' : 'bg-white/10 text-slate-200'
              }`}
            >
              {reached[i] && i !== target && <Check className="w-3.5 h-3.5" />}
              {label(i)}
            </button>
          ))}
        </div>
      </div>

      {/* Map: zooms in as the borne gets closer */}
      <div className="relative flex-1 min-h-0">
        <MapContainer center={[borne[1], borne[0]]} zoom={18} maxZoom={22} zoomControl={false} attributionControl={false} className="w-full h-full z-0 bg-slate-900">
          <TileLayer url="https://{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}&scale=2" subdomains={['mt0', 'mt1', 'mt2', 'mt3']} maxNativeZoom={20} maxZoom={22} />
          <FollowView user={user} target={borne} distance={distance ?? 999} />
          <Polygon positions={ring} interactive={false} pathOptions={{ color: '#fbbf24', weight: 2.5, fill: false, dashArray: '6 5' }} />
          {bornes.map((b, i) => (
            <Marker key={i} position={[b[1], b[0]]} icon={borneIcon(label(i), i === target ? 'target' : reached[i] ? 'done' : 'other')} eventHandlers={{ click: () => setTarget(i) }} />
          ))}
          {/* Circle of 1 m around the target: the arrival zone */}
          <Circle center={[borne[1], borne[0]]} radius={ARRIVAL_M} interactive={false} pathOptions={{ color: '#ef4444', weight: 1.5, fillColor: '#ef4444', fillOpacity: 0.15 }} />
          {user && (
            <>
              <Circle center={[user.lat, user.lng]} radius={user.acc} interactive={false} pathOptions={{ color: '#38bdf8', weight: 1, fillColor: '#38bdf8', fillOpacity: 0.15 }} />
              <CircleMarker center={[user.lat, user.lng]} radius={8} interactive={false} pathOptions={{ color: '#fff', weight: 3, fillColor: '#0ea5e9', fillOpacity: 1 }}>
                <Tooltip permanent direction="top" offset={[0, -8]} className="zone-name-label">
                  Vous
                </Tooltip>
              </CircleMarker>
            </>
          )}
        </MapContainer>

        {gpsError && (
          <div className="absolute top-3 inset-x-3 z-[1000] rounded-xl bg-amber-500 text-slate-950 text-[13px] font-semibold px-3 py-2">{gpsError}</div>
        )}
        {(gpsState === 'ask' || gpsState === 'denied') && (
          <div className="absolute inset-0 z-[1100] bg-slate-950/85 flex items-center justify-center p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white text-slate-900 p-5 space-y-3 shadow-2xl">
              <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
                <Crosshair className="w-6 h-6" />
              </div>
              {gpsState === 'ask' ? (
                <>
                  <h2 className="font-extrabold text-[17px]">Activer votre position</h2>
                  <p className="text-[13.5px] text-slate-600">
                    Pour vous guider jusqu’aux bornes, l’application a besoin de la position GPS du téléphone. Touchez le bouton, puis « Autoriser ».
                  </p>
                  <button type="button" onClick={startGps} className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[15px] font-bold">
                    Activer ma position
                  </button>
                </>
              ) : (
                <>
                  <h2 className="font-extrabold text-[17px]">La position est bloquée</h2>
                  <p className="text-[13px] text-slate-600">Le téléphone a refusé la position pour ce site et ne la redemandera pas tout seul :</p>
                  <ol className="list-decimal pl-5 space-y-1.5 text-[13px] text-slate-800">
                    {locationHelp().map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  <button type="button" onClick={startGps} className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[15px] font-bold">
                    Réessayer
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        {!user && !gpsError && gpsState === 'on' && (
          <div className="absolute top-3 inset-x-3 z-[1000] rounded-xl bg-slate-900/90 text-white text-[13px] px-3 py-2 flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Recherche du signal GPS…
          </div>
        )}
        {compassState !== 'on' && (
          <button
            type="button"
            onClick={enableCompass}
            className="absolute bottom-3 left-3 z-[1000] h-10 px-3.5 rounded-full bg-white text-slate-900 text-[12.5px] font-bold shadow-lg flex items-center gap-1.5"
          >
            <Compass className="w-4 h-4" /> {compassState === 'denied' ? 'Boussole refusée' : 'Activer la boussole'}
          </button>
        )}
      </div>

      {/* Guidance panel */}
      <div className={`flex-shrink-0 px-4 pt-3 pb-[max(0.9rem,env(safe-area-inset-bottom))] transition-colors ${arrived ? 'bg-emerald-700' : inMargin ? 'bg-amber-600' : 'bg-slate-900'}`}>
        <div className="flex items-center gap-4">
          <div className="relative w-24 h-24 flex-shrink-0 rounded-full bg-white/10 border-2 border-white/20 flex items-center justify-center">
            <span className="absolute top-1 text-[10px] font-bold text-white/60">{heading == null ? 'N' : ''}</span>
            {bearing != null && !arrived ? (
              <Navigation2 className="w-14 h-14 text-white drop-shadow transition-transform duration-300 ease-out" style={{ transform: `rotate(${arrow}deg)` }} fill="currentColor" />
            ) : arrived ? (
              <Check className="w-14 h-14 text-white" strokeWidth={3} />
            ) : (
              <Crosshair className="w-10 h-10 text-white/50" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[12px] font-bold uppercase tracking-wide text-white/70">
              {arrived ? `${label(target)} atteinte` : inMargin ? `${label(target)} toute proche` : `Vers ${label(target)}`}
            </div>
            <div className="text-[44px] leading-none font-extrabold tabular-nums">{formatDistance(distance)}</div>
            <div className="text-[12px] text-white/75 mt-1">
              GPS ± {user ? formatDistance(user.acc) : '—'}
              {precision ? ` · moyenne de ${precision.length} mesures` : ''}
              {heading == null && bearing != null ? ' · flèche : nord en haut' : ''}
            </div>
          </div>
        </div>

        {inMargin && !arrived && user && user.acc > ARRIVAL_M && (
          <p className="text-[12px] text-white/90 mt-2">
            Vous êtes dans la marge du GPS (± {formatDistance(user.acc)}). Restez immobile avec « Précision » pour affiner, puis cherchez la borne au sol.
          </p>
        )}

        <div className="flex gap-2 mt-3">
          <button
            type="button"
            onClick={() => setPrecision((p) => (p ? null : []))}
            className={`flex-1 h-11 rounded-xl text-[13.5px] font-bold flex items-center justify-center gap-1.5 ${precision ? 'bg-sky-500 text-white' : 'bg-white/10 text-white'}`}
          >
            <Crosshair className="w-4 h-4" /> {precision ? 'Arrêter la précision' : 'Précision (immobile)'}
          </button>
          <button type="button" onClick={validate} disabled={!user} className="flex-1 h-11 rounded-xl bg-white text-slate-950 text-[13.5px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-40">
            <Check className="w-4 h-4" /> Borne trouvée ici
          </button>
        </div>
        {cad && (
          <div className="text-[11px] text-white/55 mt-2 font-mono tabular-nums text-center">
            {label(target)} · {borne[1].toFixed(7)}, {borne[0].toFixed(7)} · X {cad.xStr} Y {cad.yStr}
          </div>
        )}
      </div>
    </div>
  );
}

export default function BorneFinder({ parcels, initialQuery = '', initialParcel = null, onClose }) {
  const [parcel, setParcel] = useState(() => {
    if (initialParcel) return initialParcel;
    const n = normalize(initialQuery);
    if (!n) return null;
    const exact = parcels.filter((p) => normalize(p.properties?.lotNumber) === n || normalize(p.id) === n);
    return exact.length === 1 ? exact[0] : null;
  });

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[1600] bg-slate-950 text-white font-sans pt-[env(safe-area-inset-top)]" role="dialog" aria-modal="true" aria-label="Retrouver les bornes">
      {parcel ? <Guidance key={parcel.id} parcel={parcel} onBack={() => setParcel(null)} onClose={onClose} /> : <ParcelSearch parcels={parcels} onPick={setParcel} onClose={onClose} />}
    </div>
  );
}
