import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig, getSupabaseInstance } from './supabaseClient';
import { compressImage } from './photoService';
import { mergeSettings } from '../utils/portalPricing';

// Client portal (see supabase/migrations/20261128000000_client_portal.sql).
// Visitors read everything through portal_public_data(), without an account.
// The admin writes the prices, the places and their media (public bucket "portal-media").

const BUCKET = 'portal-media';
export const MAX_VIDEO_SECONDS = 10;
export const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
export const MAX_MEDIA_PER_PLACE = 20;
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];

function friendlyError(error) {
  const msg = (error?.message || '').toLowerCase();
  if (msg.includes('portal_') || msg.includes('price_m2') || msg.includes('schema cache') || msg.includes('bucket not found') || msg.includes('does not exist')) {
    return 'Le portail client n’est pas encore configuré : lancez le script « client_portal » dans Supabase (SQL Editor).';
  }
  if (msg.includes('row-level security') || msg.includes('unauthorized') || error?.code === '42501') {
    return 'Seul l’administrateur peut modifier le portail client.';
  }
  if (msg.includes('fetch') || msg.includes('network') || msg.includes('load failed')) return 'Connexion Internet indisponible.';
  return error?.message || 'Opération impossible.';
}

function adminClient() {
  const client = getSupabaseInstance();
  if (!client) throw new Error('Service cloud indisponible.');
  return client;
}

// Visitor: a client without saved session, so the portal never reuses an admin sign-in of this browser
let publicClient = null;
function getPublicClient() {
  if (!publicClient) {
    const { url, key } = getSupabaseConfig();
    publicClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return publicClient;
}

export function mediaUrl(path) {
  const { url } = getSupabaseConfig();
  return `${url}/storage/v1/object/public/${BUCKET}/${String(path).split('/').map(encodeURIComponent).join('/')}`;
}

const zoneFeature = (z) => ({
  type: 'Feature',
  id: z.id,
  properties: { name: z.name, color: z.color, price_m2: z.price_m2 == null ? null : Number(z.price_m2) },
  geometry: z.geometry
});

/** Public data of the portal: { concession, zones, settings, places } */
export async function fetchPortalData() {
  const { data, error } = await getPublicClient().rpc('portal_public_data');
  if (error) throw new Error(friendlyError(error));
  const geom = data?.concession;
  return {
    concession: geom?.type === 'Polygon' ? { type: 'Feature', properties: {}, geometry: geom } : null,
    zones: (data?.zones || []).filter((z) => z.geometry?.type === 'Polygon').map(zoneFeature),
    settings: mergeSettings(data?.settings),
    places: (data?.places || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
  };
}

/* ─────────────── Admin ─────────────── */

/** Admin view: zone prices, settings and every place (unpublished included) */
export async function fetchPortalAdmin() {
  const client = adminClient();
  const [zones, settings, places] = await Promise.all([
    client.from('concession_zones').select('id, name, color, price_m2').eq('deleted', false).order('created_at'),
    client.from('portal_settings').select('data').eq('id', 1).maybeSingle(),
    client.from('portal_places').select('*').eq('deleted', false).order('created_at')
  ]);
  const failed = zones.error || settings.error || places.error;
  if (failed) throw new Error(friendlyError(failed));
  return {
    zones: zones.data.map((z) => ({ ...z, price_m2: z.price_m2 == null ? null : Number(z.price_m2) })),
    settings: mergeSettings(settings.data?.data),
    places: places.data
  };
}

export async function saveZonePrice(zoneId, priceM2) {
  const { error } = await adminClient()
    .from('concession_zones')
    .update({ price_m2: priceM2, updated_at: new Date().toISOString() })
    .eq('id', zoneId);
  if (error) throw new Error(friendlyError(error));
}

/** Saves part of the portal settings: the other keys (prices, occupied areas…) are kept */
export async function savePortalSettings(patch) {
  const client = adminClient();
  const current = await client.from('portal_settings').select('data').eq('id', 1).maybeSingle();
  if (current.error) throw new Error(friendlyError(current.error));
  const { error } = await client
    .from('portal_settings')
    .upsert({ id: 1, data: { ...(current.data?.data || {}), ...patch }, updated_at: new Date().toISOString() });
  if (error) throw new Error(friendlyError(error));
}

export async function savePlace(place) {
  const { error } = await adminClient()
    .from('portal_places')
    .upsert({
      id: place.id,
      title: place.title,
      description: place.description || '',
      lat: place.lat,
      lng: place.lng,
      media: place.media || [],
      published: place.published !== false,
      deleted: false,
      updated_at: new Date().toISOString()
    });
  if (error) throw new Error(friendlyError(error));
}

/** Hidden, not erased (deleted = true); its media files are removed */
export async function deletePlace(place) {
  const client = adminClient();
  const { error } = await client
    .from('portal_places')
    .update({ deleted: true, updated_at: new Date().toISOString() })
    .eq('id', place.id);
  if (error) throw new Error(friendlyError(error));
  const paths = (place.media || []).map((m) => m.path);
  if (paths.length) await client.storage.from(BUCKET).remove(paths);
}

export async function removeMediaFile(path) {
  const { error } = await adminClient().storage.from(BUCKET).remove([path]);
  if (error) throw new Error(friendlyError(error));
}

/** Duration in seconds of a video file, read by the browser */
export function readVideoDuration(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const done = (fn) => {
      URL.revokeObjectURL(url);
      fn();
    };
    video.onloadedmetadata = () => {
      // Some phones report Infinity until the end is reached
      if (video.duration === Infinity) {
        video.currentTime = 1e7;
        video.ontimeupdate = () => {
          video.ontimeupdate = null;
          done(() => resolve(video.duration));
        };
        return;
      }
      done(() => resolve(video.duration));
    };
    video.onerror = () => done(() => reject(new Error('Cette vidéo ne peut pas être lue. Utilisez une vidéo MP4.')));
    video.src = url;
  });
}

const isVideo = (file) => VIDEO_TYPES.includes(file.type) || /\.(mp4|webm|mov)$/i.test(file.name);

/** Checks a file before upload; returns { type, duration } or throws a readable error */
export async function checkMediaFile(file) {
  if (isVideo(file)) {
    if (file.size > MAX_VIDEO_BYTES) throw new Error(`« ${file.name} » : vidéo trop lourde (30 Mo maximum).`);
    const duration = await readVideoDuration(file);
    if (!Number.isFinite(duration)) throw new Error(`« ${file.name} » : durée illisible. Utilisez une vidéo MP4.`);
    if (duration > MAX_VIDEO_SECONDS + 0.5) {
      throw new Error(`« ${file.name} » dure ${Math.round(duration)} s : ${MAX_VIDEO_SECONDS} secondes maximum. Raccourcissez-la sur le téléphone puis réessayez.`);
    }
    return { type: 'video', duration: Math.round(duration * 10) / 10 };
  }
  if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(file.name)) return { type: 'image', duration: null };
  throw new Error(`« ${file.name} » : seules les photos et les vidéos sont acceptées.`);
}

/** Uploads one checked file; returns the media entry { path, type, duration } */
export async function uploadPortalMedia(placeId, file, checked, { keepPng = false } = {}) {
  const client = adminClient();
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let body = file;
  let contentType = file.type;
  let ext;
  if (checked.type === 'image' && keepPng && file.type === 'image/png' && file.size <= 2 * 1024 * 1024) {
    // A logo keeps its transparent background
    ext = 'png';
  } else if (checked.type === 'image') {
    body = await compressImage(file);
    contentType = 'image/jpeg';
    ext = 'jpg';
  } else {
    ext = (file.name.match(/\.(mp4|webm|mov)$/i)?.[1] || 'mp4').toLowerCase();
    contentType = file.type || (ext === 'mov' ? 'video/quicktime' : `video/${ext}`);
  }
  const path = `${placeId}/${stamp}.${ext}`;
  const { error } = await client.storage.from(BUCKET).upload(path, body, { contentType, upsert: false, cacheControl: '31536000' });
  if (error) throw new Error(friendlyError(error));
  return { path, type: checked.type, duration: checked.duration };
}

/** Drawn occupied areas, for the admin map; [] when unavailable */
export async function fetchPortalOccupied() {
  const client = getSupabaseInstance();
  if (!client) return [];
  const { data, error } = await client.from('portal_settings').select('data').eq('id', 1).maybeSingle();
  if (error) return [];
  return mergeSettings(data?.data).occupied;
}

const roundRing = (geometry) => ({
  type: 'Polygon',
  coordinates: geometry.coordinates.map((ring) => ring.map(([lng, lat]) => [Math.round(lng * 1e7) / 1e7, Math.round(lat * 1e7) / 1e7]))
});

/**
 * Keeps the portal's list of occupied parcels equal to the registry (parcels marked « Occupé »):
 * geometry only, never the owner or the lot number. Writes only when something changed.
 */
export async function syncOccupiedParcels(parcels) {
  const client = getSupabaseInstance();
  if (!client) return;
  const list = parcels
    .filter((p) => p?.properties?.status === 'occupe' && p.geometry?.type === 'Polygon')
    .map((p) => ({ id: String(p.id), geometry: roundRing(p.geometry) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const { data, error } = await client.from('portal_settings').select('data').eq('id', 1).maybeSingle();
  if (error) return;
  if (JSON.stringify(data?.data?.occupiedParcels || []) === JSON.stringify(list)) return;
  await savePortalSettings({ occupiedParcels: list });
}

export function portalLink() {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}?portail`;
}
