-- ════════════════════════════════════════════════════════════════
-- Portail client public : concession, tarifs par zone, lieux en photos et vidéos
--
-- À exécuter dans Supabase : SQL Editor → New query → Run. Ré-exécutable.
-- À lancer après 20261029000000_concession_zones.sql.
--
-- Le portail s'ouvre sans compte (lien …/?portail). Il ne lit QUE ce que renvoie la fonction
-- portal_public_data() : le périmètre de la concession, les zones avec leur prix au m², les
-- coefficients des bandes littorales et les lieux publiés. Aucune parcelle, aucun propriétaire.
-- Seul l'admin modifie les tarifs, les lieux et les médias.
-- ════════════════════════════════════════════════════════════════

-- ─── 1. Prix de base au m² (USD) de chaque zone de la concession ───
alter table public.concession_zones add column if not exists price_m2 numeric;
alter table public.concession_zones drop constraint if exists concession_zones_price_m2_check;
alter table public.concession_zones add constraint concession_zones_price_m2_check
  check (price_m2 is null or (price_m2 >= 0 and price_m2 <= 100000));

-- ─── 2. Réglages du portail (une seule ligne) ───────────────────
-- data : { defaultPriceM2, bandCoefficients: { A, B, C, D }, intro, contactPhone, contactWhatsapp }
create table if not exists public.portal_settings (
  id integer primary key default 1 check (id = 1),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.portal_settings enable row level security;

drop policy if exists "portal_settings_admin" on public.portal_settings;
create policy "portal_settings_admin" on public.portal_settings
  for all to authenticated
  using (public.app_role() = 'admin')
  with check (public.app_role() = 'admin');

-- ─── 3. Lieux à visiter en images ───────────────────────────────
-- media : [{ path, type: 'image' | 'video', duration }] dans l'espace « portal-media »
create table if not exists public.portal_places (
  id text primary key,
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  media jsonb not null default '[]'::jsonb check (jsonb_typeof(media) = 'array' and jsonb_array_length(media) <= 20),
  published boolean not null default true,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.portal_places enable row level security;

drop policy if exists "portal_places_admin" on public.portal_places;
create policy "portal_places_admin" on public.portal_places
  for all to authenticated
  using (public.app_role() = 'admin')
  with check (public.app_role() = 'admin');

-- ─── 4. Photos et vidéos (10 s max, vérifié par l'app) ──────────
-- Espace public en lecture : ce sont des images de présentation, montrées à tous les visiteurs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('portal-media', 'portal-media', true, 31457280,
        array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "portal_media_insert" on storage.objects;
create policy "portal_media_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'portal-media' and public.app_role() = 'admin');

drop policy if exists "portal_media_delete" on storage.objects;
create policy "portal_media_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'portal-media' and public.app_role() = 'admin');

-- ─── 5. Lecture publique du portail ─────────────────────────────
create or replace function public.portal_public_data()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'concession', (
      select p.geometry::jsonb from public.parcels p where p.id = '__concession_boundary__' limit 1
    ),
    'zones', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', z.id, 'name', z.name, 'color', z.color, 'geometry', z.geometry, 'price_m2', z.price_m2
      ) order by z.created_at)
      from public.concession_zones z
      where not z.deleted
    ), '[]'::jsonb),
    'settings', coalesce((select s.data from public.portal_settings s where s.id = 1), '{}'::jsonb),
    'places', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pl.id, 'title', pl.title, 'description', pl.description,
        'lat', pl.lat, 'lng', pl.lng, 'media', pl.media
      ) order by pl.created_at)
      from public.portal_places pl
      where pl.published and not pl.deleted
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.portal_public_data() from public;
grant execute on function public.portal_public_data() to anon, authenticated;

-- Vérification : doit afficher les clés concession, zones, settings, places
select jsonb_object_keys(public.portal_public_data());
