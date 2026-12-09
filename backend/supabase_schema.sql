-- GeoVision AI — Analysis History Table Schema for Supabase
-- Paste and run this in: Supabase Dashboard -> SQL Editor -> New Query

create table if not exists public.analysis_history (
  id text primary key,
  created_at timestamptz not null default now(),
  image_name text not null,
  image_size text,
  image_preview text,
  location_name text not null,
  landmark text,
  city text,
  state text,
  country text,
  region text,
  formatted_address text,
  latitude double precision,
  longitude double precision,
  altitude double precision,
  within_india boolean default false,
  verified boolean default false,
  source_type text default 'AI_ESTIMATE',
  confidence_score double precision,
  detection_method text,
  visual_clues jsonb not null default '[]'::jsonb,
  alternative_matches jsonb not null default '[]'::jsonb
);

create index if not exists idx_analysis_history_created_at
  on public.analysis_history (created_at desc);

-- Keep Row Level Security enabled; the Flask backend reads/writes securely using SUPABASE_SECRET_KEY
alter table public.analysis_history enable row level security;
