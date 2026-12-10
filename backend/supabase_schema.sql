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
Modify the device location permission feature in my existing AI Powered Image Geolocation website according to these exact requirements.

**MAIN GOAL: AUTOMATIC MOBILE/TABLET LOCATION PERMISSION WITH NO EXTRA UI**

1. Detect whether the visitor is using a mobile phone or tablet.
2. Only on mobile phones and tablets, automatically request browser location permission when the website first loads.
3. Before requesting permission, show the browser's native location permission prompt. Do not create a custom permission popup.
4. If permission is granted, retrieve the current device latitude and longitude using navigator.geolocation.getCurrentPosition.
5. Keep the coordinates in temporary application memory only. Do not save them in Supabase, localStorage or sessionStorage.
6. Use the coordinates only as optional context for narrowing down image-location search results.
7. Never replace the uploaded photograph's identified location with the user's current device location.
8. If permission is denied, do not ask repeatedly. Continue the website normally.
9. If location is unavailable, times out, or the browser does not support geolocation, continue without device location.
10. Do not automatically request permission again on every page navigation or React component re-render.
11. On desktop and laptop devices, never request location permission.

**STRICT UI REQUIREMENTS:**
- Do not add a "Use My Current Location" button.
- Do not add a location settings card.
- Do not add a permanent location banner, status section, or extra controls.
- Do not display device coordinates on the website.
- Do not create custom permission dialogs.
- Keep the existing website design clean and unchanged.

**TECHNICAL REQUIREMENTS:**
- Use the browser Geolocation API.
- Check secure context requirements (HTTPS or localhost).
- Handle permission granted, denied, unavailable and timeout states.
- Avoid repeated permission prompts.
- Keep device coordinates in React application memory only.
- Do not send coordinates to Supabase or any external API without explicit user consent.
- Ensure the feature does not block image uploads, Gemini analysis, maps or other website functionality.

**IMPORTANT:**
Mobile/tablet device detection must not rely only on screen width. Use appropriate device detection and account for touch-enabled tablets. Do not request permission on desktop merely because it has a narrow browser window.

Preserve all existing Gemini Vision AI, Google Maps, Places, Geocoding, Routes and Supabase integrations.

Do not introduce paid APIs or require billing.

First inspect the existing code and show me the implementation plan and files to be changed. Wait for my approval before editing anything.Modify the device location permission feature in my existing AI Powered Image Geolocation website according to these exact requirements.

**MAIN GOAL: AUTOMATIC MOBILE/TABLET LOCATION PERMISSION WITH NO EXTRA UI**

1. Detect whether the visitor is using a mobile phone or tablet.
2. Only on mobile phones and tablets, automatically request browser location permission when the website first loads.
3. Before requesting permission, show the browser's native location permission prompt. Do not create a custom permission popup.
4. If permission is granted, retrieve the current device latitude and longitude using navigator.geolocation.getCurrentPosition.
5. Keep the coordinates in temporary application memory only. Do not save them in Supabase, localStorage or sessionStorage.
6. Use the coordinates only as optional context for narrowing down image-location search results.
7. Never replace the uploaded photograph's identified location with the user's current device location.
8. If permission is denied, do not ask repeatedly. Continue the website normally.
9. If location is unavailable, times out, or the browser does not support geolocation, continue without device location.
10. Do not automatically request permission again on every page navigation or React component re-render.
11. On desktop and laptop devices, never request location permission.

**STRICT UI REQUIREMENTS:**
- Do not add a "Use My Current Location" button.
- Do not add a location settings card.
- Do not add a permanent location banner, status section, or extra controls.
- Do not display device coordinates on the website.
- Do not create custom permission dialogs.
- Keep the existing website design clean and unchanged.

**TECHNICAL REQUIREMENTS:**
- Use the browser Geolocation API.
- Check secure context requirements (HTTPS or localhost).
- Handle permission granted, denied, unavailable and timeout states.
- Avoid repeated permission prompts.
- Keep device coordinates in React application memory only.
- Do not send coordinates to Supabase or any external API without explicit user consent.
- Ensure the feature does not block image uploads, Gemini analysis, maps or other website functionality.

**IMPORTANT:**
Mobile/tablet device detection must not rely only on screen width. Use appropriate device detection and account for touch-enabled tablets. Do not request permission on desktop merely because it has a narrow browser window.

Preserve all existing Gemini Vision AI, Google Maps, Places, Geocoding, Routes and Supabase integrations.

Do not introduce paid APIs or require billing.

First inspect the existing code and show me the implementation plan and files to be changed. Wait for my approval before editing anything.Modify the device location permission feature in my existing AI Powered Image Geolocation website according to these exact requirements.

**MAIN GOAL: AUTOMATIC MOBILE/TABLET LOCATION PERMISSION WITH NO EXTRA UI**

1. Detect whether the visitor is using a mobile phone or tablet.
2. Only on mobile phones and tablets, automatically request browser location permission when the website first loads.
3. Before requesting permission, show the browser's native location permission prompt. Do not create a custom permission popup.
4. If permission is granted, retrieve the current device latitude and longitude using navigator.geolocation.getCurrentPosition.
5. Keep the coordinates in temporary application memory only. Do not save them in Supabase, localStorage or sessionStorage.
6. Use the coordinates only as optional context for narrowing down image-location search results.
7. Never replace the uploaded photograph's identified location with the user's current device location.
8. If permission is denied, do not ask repeatedly. Continue the website normally.
9. If location is unavailable, times out, or the browser does not support geolocation, continue without device location.
10. Do not automatically request permission again on every page navigation or React component re-render.
11. On desktop and laptop devices, never request location permission.

**STRICT UI REQUIREMENTS:**
- Do not add a "Use My Current Location" button.
- Do not add a location settings card.
- Do not add a permanent location banner, status section, or extra controls.
- Do not display device coordinates on the website.
- Do not create custom permission dialogs.
- Keep the existing website design clean and unchanged.

**TECHNICAL REQUIREMENTS:**
- Use the browser Geolocation API.
- Check secure context requirements (HTTPS or localhost).
- Handle permission granted, denied, unavailable and timeout states.
- Avoid repeated permission prompts.
- Keep device coordinates in React application memory only.
- Do not send coordinates to Supabase or any external API without explicit user consent.
- Ensure the feature does not block image uploads, Gemini analysis, maps or other website functionality.

**IMPORTANT:**
Mobile/tablet device detection must not rely only on screen width. Use appropriate device detection and account for touch-enabled tablets. Do not request permission on desktop merely because it has a narrow browser window.

Preserve all existing Gemini Vision AI, Google Maps, Places, Geocoding, Routes and Supabase integrations.

Do not introduce paid APIs or require billing.

First inspect the existing code and show me the implementation plan and files to be changed. Wait for my approval before editing anything.Modify the device location permission feature in my existing AI Powered Image Geolocation website according to these exact requirements.

**MAIN GOAL: AUTOMATIC MOBILE/TABLET LOCATION PERMISSION WITH NO EXTRA UI**

1. Detect whether the visitor is using a mobile phone or tablet.
2. Only on mobile phones and tablets, automatically request browser location permission when the website first loads.
3. Before requesting permission, show the browser's native location permission prompt. Do not create a custom permission popup.
4. If permission is granted, retrieve the current device latitude and longitude using navigator.geolocation.getCurrentPosition.
5. Keep the coordinates in temporary application memory only. Do not save them in Supabase, localStorage or sessionStorage.
6. Use the coordinates only as optional context for narrowing down image-location search results.
7. Never replace the uploaded photograph's identified location with the user's current device location.
8. If permission is denied, do not ask repeatedly. Continue the website normally.
9. If location is unavailable, times out, or the browser does not support geolocation, continue without device location.
10. Do not automatically request permission again on every page navigation or React component re-render.
11. On desktop and laptop devices, never request location permission.

**STRICT UI REQUIREMENTS:**
- Do not add a "Use My Current Location" button.
- Do not add a location settings card.
- Do not add a permanent location banner, status section, or extra controls.
- Do not display device coordinates on the website.
- Do not create custom permission dialogs.
- Keep the existing website design clean and unchanged.

**TECHNICAL REQUIREMENTS:**
- Use the browser Geolocation API.
- Check secure context requirements (HTTPS or localhost).
- Handle permission granted, denied, unavailable and timeout states.
- Avoid repeated permission prompts.
- Keep device coordinates in React application memory only.
- Do not send coordinates to Supabase or any external API without explicit user consent.
- Ensure the feature does not block image uploads, Gemini analysis, maps or other website functionality.

**IMPORTANT:**
Mobile/tablet device detection must not rely only on screen width. Use appropriate device detection and account for touch-enabled tablets. Do not request permission on desktop merely because it has a narrow browser window.

Preserve all existing Gemini Vision AI, Google Maps, Places, Geocoding, Routes and Supabase integrations.

Do not introduce paid APIs or require billing.

First inspect the existing code and show me the implementation plan and files to be changed. Wait for my approval before editing anything.Modify the device location permission feature in my existing AI Powered Image Geolocation website according to these exact requirements.

**MAIN GOAL: AUTOMATIC MOBILE/TABLET LOCATION PERMISSION WITH NO EXTRA UI**

1. Detect whether the visitor is using a mobile phone or tablet.
2. Only on mobile phones and tablets, automatically request browser location permission when the website first loads.
3. Before requesting permission, show the browser's native location permission prompt. Do not create a custom permission popup.
4. If permission is granted, retrieve the current device latitude and longitude using navigator.geolocation.getCurrentPosition.
5. Keep the coordinates in temporary application memory only. Do not save them in Supabase, localStorage or sessionStorage.
6. Use the coordinates only as optional context for narrowing down image-location search results.
7. Never replace the uploaded photograph's identified location with the user's current device location.
8. If permission is denied, do not ask repeatedly. Continue the website normally.
9. If location is unavailable, times out, or the browser does not support geolocation, continue without device location.
10. Do not automatically request permission again on every page navigation or React component re-render.
11. On desktop and laptop devices, never request location permission.

**STRICT UI REQUIREMENTS:**
- Do not add a "Use My Current Location" button.
- Do not add a location settings card.
- Do not add a permanent location banner, status section, or extra controls.
- Do not display device coordinates on the website.
- Do not create custom permission dialogs.
- Keep the existing website design clean and unchanged.

**TECHNICAL REQUIREMENTS:**
- Use the browser Geolocation API.
- Check secure context requirements (HTTPS or localhost).
- Handle permission granted, denied, unavailable and timeout states.
- Avoid repeated permission prompts.
- Keep device coordinates in React application memory only.
- Do not send coordinates to Supabase or any external API without explicit user consent.
- Ensure the feature does not block image uploads, Gemini analysis, maps or other website functionality.

**IMPORTANT:**
Mobile/tablet device detection must not rely only on screen width. Use appropriate device detection and account for touch-enabled tablets. Do not request permission on desktop merely because it has a narrow browser window.

Preserve all existing Gemini Vision AI, Google Maps, Places, Geocoding, Routes and Supabase integrations.

Do not introduce paid APIs or require billing.

First inspect the existing code and show me the implementation plan and files to be changed. Wait for my approval before editing anything.Modify the device location permission feature in my existing AI Powered Image Geolocation website according to these exact requirements.

**MAIN GOAL: AUTOMATIC MOBILE/TABLET LOCATION PERMISSION WITH NO EXTRA UI**

1. Detect whether the visitor is using a mobile phone or tablet.
2. Only on mobile phones and tablets, automatically request browser location permission when the website first loads.
3. Before requesting permission, show the browser's native location permission prompt. Do not create a custom permission popup.
4. If permission is granted, retrieve the current device latitude and longitude using navigator.geolocation.getCurrentPosition.
5. Keep the coordinates in temporary application memory only. Do not save them in Supabase, localStorage or sessionStorage.
6. Use the coordinates only as optional context for narrowing down image-location search results.
7. Never replace the uploaded photograph's identified location with the user's current device location.
8. If permission is denied, do not ask repeatedly. Continue the website normally.
9. If location is unavailable, times out, or the browser does not support geolocation, continue without device location.
10. Do not automatically request permission again on every page navigation or React component re-render.
11. On desktop and laptop devices, never request location permission.

**STRICT UI REQUIREMENTS:**
- Do not add a "Use My Current Location" button.
- Do not add a location settings card.
- Do not add a permanent location banner, status section, or extra controls.
- Do not display device coordinates on the website.
- Do not create custom permission dialogs.
- Keep the existing website design clean and unchanged.

**TECHNICAL REQUIREMENTS:**
- Use the browser Geolocation API.
- Check secure context requirements (HTTPS or localhost).
- Handle permission granted, denied, unavailable and timeout states.
- Avoid repeated permission prompts.
- Keep device coordinates in React application memory only.
- Do not send coordinates to Supabase or any external API without explicit user consent.
- Ensure the feature does not block image uploads, Gemini analysis, maps or other website functionality.

**IMPORTANT:**
Mobile/tablet device detection must not rely only on screen width. Use appropriate device detection and account for touch-enabled tablets. Do not request permission on desktop merely because it has a narrow browser window.

Preserve all existing Gemini Vision AI, Google Maps, Places, Geocoding, Routes and Supabase integrations.

Do not introduce paid APIs or require billing.

First inspect the existing code and show me the implementation plan and files to be changed. Wait for my approval before editing anything.
-- Keep Row Level Security enabled; the Flask backend reads/writes securely using SUPABASE_SECRET_KEY
alter table public.analysis_history enable row level security;
