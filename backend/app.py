#!/usr/bin/env python3
"""
GeoVision AI — Flask Geolocation & Computer Vision Inference Backend
Provides REST API endpoints for:
1. Real-world location identification via Vision AI (Google Gemini Vision API)
2. Hardware camera EXIF GPS extraction & validation (WGS-84 datum)
3. Reverse geocoding via Google Maps API and OpenStreetMap Nominatim
"""

import os
import sys
import io
import re
import math
import json
import base64
import socket
import threading
import urllib.request
import urllib.parse
import urllib.error
from datetime import datetime, timezone
from flask import Flask, request, jsonify, make_response
from flask_cors import CORS

try:
    import requests as _requests
except ImportError:
    _requests = None

_THREAD_LOCAL_HTTP = threading.local()

def _get_http_session():
    if _requests is None:
        return None
    sess = getattr(_THREAD_LOCAL_HTTP, "session", None)
    if sess is None:
        sess = _requests.Session()
        _THREAD_LOCAL_HTTP.session = sess
    return sess

def _reset_http_session():
    if _requests is None:
        return
    old_sess = getattr(_THREAD_LOCAL_HTTP, "session", None)
    if old_sess is not None:
        try:
            old_sess.close()
        except Exception:
            pass
    _THREAD_LOCAL_HTTP.session = None

def _redact_api_keys(text):
    """Strip query-string API keys from URLs before logging or returning error text."""
    return re.sub(r'([?&]key=)[^&\s\'")\]]+', r'\1[REDACTED]', str(text or ''))

def _is_dns_error(exc):
    """Return True when an exception indicates DNS resolution failure."""
    if isinstance(exc, socket.gaierror):
        return True
    msg = str(exc or '').lower()
    return any(tok in msg for tok in (
        'nameresolutionerror',
        'getaddrinfo failed',
        'errno 11001',
        'errno -2',
        'errno -3',
        'name or service not known',
        'temporary failure in name resolution',
    ))

def _is_host_unreachable_error(exc):
    """Return True when retrying sibling models on the same host cannot help."""
    if _is_dns_error(exc):
        return True
    msg = str(exc or '').lower()
    return any(tok in msg for tok in (
        'network is unreachable',
        'failed to establish a new connection',
        'connection refused',
    ))

def _http_get_text(url, headers=None, timeout=4.0):
    """Fetch URL body via pooled keep-alive requests session with urllib fallback."""
    hdrs = dict(headers or {})
    http_sess = _get_http_session()
    if http_sess is not None:
        try:
            resp = http_sess.get(url, headers=hdrs, timeout=timeout)
            return resp.status_code, resp.text
        except Exception:
            _reset_http_session()
            raise
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read().decode('utf-8')

# Pillow for image processing and EXIF parsing
try:
    from PIL import Image, ExifTags, UnidentifiedImageError
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

PORT = int(os.environ.get('PORT', 5000))
MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024  # 15 MB
ALLOWED_EXTENSIONS = {'jpg', 'jpeg', 'png', 'webp'}
ALLOWED_MIME_TYPES = {'image/jpeg', 'image/jpg', 'image/png', 'image/webp'}

def load_env_file():
    """Load key-value pairs from backend/.env or .env if present"""
    env_paths = [
        os.path.join(os.path.dirname(__file__), '.env'),
        os.path.join(os.path.dirname(__file__), '..', '.env')
    ]
    for p in env_paths:
        if os.path.isfile(p):
            try:
                with open(p, 'r', encoding='utf-8') as f:
                    for line in f:
                        line = line.strip()
                        if line and not line.startswith('#') and '=' in line:
                            k, v = line.split('=', 1)
                            k = k.strip()
                            v = v.strip().strip('"').strip("'")
                            if k and k not in os.environ:
                                os.environ[k] = v
            except Exception as e:
                sys.stderr.write(f"Notice: Failed to parse {p}: {e}\n")

load_env_file()

def _env_location_hint():
    """Return environment configuration location suitable for local or Vercel runtime."""
    return "Vercel Project Settings -> Environment Variables" if os.environ.get('VERCEL') else "backend/.env"

def get_vision_api_key(req=None):
    """Retrieve Gemini Vision API key from GEMINI_API_KEY env var or optional session header fallback."""
    env_key = os.environ.get('GEMINI_API_KEY', '').strip()
    if env_key:
        return env_key
    if req is not None:
        hdr_key = (req.headers.get('X-Gemini-Api-Key') or '').strip()
        if hdr_key:
            return hdr_key
    return ''

def get_google_maps_api_key():
    """Retrieve Google Maps Geocoding API Key from environment."""
    return os.environ.get('GOOGLE_MAPS_API_KEY', '').strip()

def get_google_places_api_key():
    """Retrieve Google Places API Key from environment (falls back to GOOGLE_MAPS_API_KEY)."""
    return (
        os.environ.get('GOOGLE_PLACES_API_KEY') or
        os.environ.get('GOOGLE_MAPS_API_KEY') or
        ''
    ).strip()

def get_google_routes_api_key():
    """Retrieve Google Routes API Key strictly from GOOGLE_ROUTES_API_KEY environment variable."""
    return os.environ.get('GOOGLE_ROUTES_API_KEY', '').strip()

def get_supabase_config():
    """Retrieve Supabase URL and secret server key from environment."""
    url = os.environ.get('SUPABASE_URL', '').strip().rstrip('/')
    if url.endswith('/rest/v1'):
        url = url[:-len('/rest/v1')]
    secret_key = (
        os.environ.get('SUPABASE_SECRET_KEY') or
        os.environ.get('SUPABASE_SERVICE_ROLE_KEY') or
        ''
    ).strip()
    return url, secret_key

def _supabase_request(path, method='GET', body=None, extra_headers=None, timeout_sec=12, retry_on_timeout=None):
    """Execute an authenticated REST request against Supabase PostgREST."""
    base_url, secret_key = get_supabase_config()
    if not base_url or not secret_key:
        return None, 503, f"Supabase is not configured in {_env_location_hint()}."

    target_url = f"{base_url}/rest/v1/{path.lstrip('/')}"
    headers = {
        "apikey": secret_key,
        "Authorization": f"Bearer {secret_key}",
        "Accept": "application/json",
        "Content-Type": "application/json"
    }
    if extra_headers:
        headers.update(extra_headers)

    data_bytes = json.dumps(body).encode('utf-8') if body is not None else None
    should_retry = (method.upper() == 'GET') if retry_on_timeout is None else bool(retry_on_timeout)
    max_attempts = 2 if should_retry else 1
    for attempt in range(max_attempts):
        req = urllib.request.Request(target_url, data=data_bytes, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=float(timeout_sec or 12)) as resp:
                raw = resp.read().decode('utf-8')
                parsed = json.loads(raw) if raw.strip() else None
                return parsed, resp.status, None
        except urllib.error.HTTPError as he:
            err_raw = he.read().decode('utf-8', errors='ignore')
            sys.stderr.write(f"Supabase HTTP error ({he.code}): {err_raw[:240]}\n")
            return None, he.code, err_raw
        except Exception as e:
            sys.stderr.write(f"Supabase request exception (attempt {attempt + 1}/{max_attempts}): {e}\n")
            if attempt + 1 < max_attempts:
                _time.sleep(0.5)
                continue
            return None, 502, str(e)

def _history_item_to_supabase_row(item):
    """Convert frontend history payload into analysis_history table row."""
    coords = item.get('coordinates') or {}
    lat = coords.get('latitude')
    lon = coords.get('longitude')
    alt = coords.get('altitude')
    return {
        "id": str(item.get('id') or f"geo_{int(datetime.now(timezone.utc).timestamp() * 1000)}"),
        "created_at": item.get('timestamp') or datetime.now(timezone.utc).isoformat(),
        "image_name": str(item.get('imageName') or 'Uploaded Photo'),
        "image_size": str(item.get('imageSize') or ''),
        "image_preview": item.get('imagePreview') or None,
        "location_name": str(item.get('locationName') or 'Identified Location'),
        "landmark": str(item.get('landmark') or ''),
        "city": str(item.get('city') or ''),
        "state": str(item.get('state') or ''),
        "country": str(item.get('country') or ''),
        "region": str(item.get('region') or ''),
        "formatted_address": str(item.get('formattedAddress') or ''),
        "latitude": float(lat) if lat is not None else None,
        "longitude": float(lon) if lon is not None else None,
        "altitude": float(alt) if alt is not None else None,
        "within_india": bool(item.get('withinIndia', False)),
        "verified": bool(item.get('verified', False)),
        "source_type": str(item.get('sourceType') or ('EXIF_GPS' if item.get('verified') else 'AI_ESTIMATE')),
        "confidence_score": float(item['confidenceScore']) if item.get('confidenceScore') is not None else None,
        "detection_method": str(item.get('detectionMethod') or ''),
        "visual_clues": item.get('visualClues') or [],
        "alternative_matches": item.get('alternativeMatches') or []
    }

def _supabase_row_to_history_item(row):
    """Convert Supabase analysis_history row into frontend-ready history item."""
    lat = row.get('latitude')
    lon = row.get('longitude')
    alt = row.get('altitude')
    coords = (
        {"latitude": round(float(lat), 6), "longitude": round(float(lon), 6), "altitude": float(alt) if alt is not None else None}
        if lat is not None and lon is not None
        else None
    )
    within_india = bool(row.get('within_india', False))
    verified = bool(row.get('verified', False))
    det_method = str(row.get('detection_method') or '')
    det_lower = det_method.lower()
    has_google_place = 'google places' in det_lower or 'google maps geocod' in det_lower or 'places & geocoding' in det_lower
    validation_provider = ''
    if verified:
        validation_provider = 'WGS-84 Hardware EXIF Sensor'
    elif 'google places & geocoding' in det_lower:
        validation_provider = 'Google Places & Geocoding API'
    elif 'google places js' in det_lower:
        validation_provider = 'Google Places JS API'
    elif 'google places' in det_lower:
        validation_provider = 'Google Places API'
    elif 'google maps geocoder js' in det_lower:
        validation_provider = 'Google Maps Geocoder JS'
    elif 'google maps geocoding' in det_lower:
        validation_provider = 'Google Maps Geocoding API'
    elif 'nominatim' in det_lower or 'openstreetmap' in det_lower:
        validation_provider = 'OpenStreetMap Nominatim'

    verification_status = (
        'VERIFIED_HARDWARE_GPS' if verified
        else ('AI_ESTIMATE_VALIDATED_PLACE' if has_google_place else 'AI_ESTIMATE_OSM_MATCH')
    )
    raw_conf = row.get('confidence_score')
    safe_conf = (
        None if raw_conf is None
        else (float(raw_conf) if verified else min(float(raw_conf), 94.0 if has_google_place else 76.0))
    )
    return {
        "success": True,
        "id": row.get('id'),
        "timestamp": row.get('created_at'),
        "imageName": row.get('image_name') or 'Analyzed Image',
        "imageSize": row.get('image_size') or '',
        "imagePreview": row.get('image_preview') or None,
        "locationName": row.get('location_name') or 'Identified Location',
        "landmark": row.get('landmark') or '',
        "city": row.get('city') or '',
        "state": row.get('state') or '',
        "country": row.get('country') or '',
        "region": row.get('region') or '',
        "formattedAddress": row.get('formatted_address') or '',
        "coordinates": coords,
        "withinIndia": within_india,
        "geographicClassification": "Within India Geographic Bounds" if within_india else "Outside India Geographic Bounds",
        "verified": verified,
        "isEstimate": not verified,
        "placeValidated": bool(verified or has_google_place),
        "placeVerifiedByGoogle": bool(has_google_place),
        "validationProvider": validation_provider,
        "verificationStatus": verification_status,
        "sourceType": row.get('source_type') or ('EXIF_GPS' if verified else 'AI_ESTIMATE'),
        "confidenceScore": safe_conf,
        "detectionMethod": det_method,
        "cityFilter": '',
        "visualClues": row.get('visual_clues') or [],
        "alternativeMatches": row.get('alternative_matches') or []
    }

def _parse_lat_lng(point):
    """Validate and parse a {latitude, longitude} coordinate object."""
    if not isinstance(point, dict):
        return None
    raw_lat = point.get('latitude', point.get('lat'))
    raw_lon = point.get('longitude', point.get('lng', point.get('lon')))
    if raw_lat is None or raw_lon is None:
        return None
    try:
        lat = float(raw_lat)
        lon = float(raw_lon)
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None
    return {"latitude": lat, "longitude": lon}

def _format_distance(meters):
    """Format distance in meters to a readable metric string."""
    if meters is None:
        return "0 m"
    if meters < 1000:
        return f"{int(round(meters))} m"
    km = meters / 1000.0
    if km < 10:
        return f"{km:.2f} km"
    if km < 100:
        return f"{km:.1f} km"
    return f"{int(round(km)):,} km"

def _format_duration(seconds):
    """Format duration in seconds to a readable string (e.g., '1 hr 24 min')."""
    if seconds is None or seconds < 0:
        return "0 min"
    total_mins = int(round(seconds / 60.0))
    if total_mins < 1:
        return "< 1 min"
    hours = total_mins // 60
    mins = total_mins % 60
    days = hours // 24
    rem_hours = hours % 24
    if days > 0:
        return f"{days}d {rem_hours} hr" if rem_hours else f"{days}d"
    if hours > 0:
        return f"{hours} hr {mins} min" if mins else f"{hours} hr"
    return f"{mins} min"

def compute_osrm_route_fallback(origin, destination, mode='DRIVE'):
    """
    Fallback route calculation using OpenStreetMap OSRM servers when Google Routes API
    is not yet enabled or key has console restrictions. Returns Google-compatible encoded polyline.
    """
    profile_map = {
        'DRIVE': ('routed-car', 'driving'),
        'TWO_WHEELER': ('routed-car', 'driving'),
        'WALK': ('routed-foot', 'foot'),
        'BICYCLE': ('routed-bike', 'bike'),
        'TRANSIT': ('routed-car', 'driving')
    }
    srv, prof = profile_map.get(mode, ('routed-car', 'driving'))
    coords_path = f"{origin['longitude']},{origin['latitude']};{destination['longitude']},{destination['latitude']}"
    candidate_urls = [
        f"https://routing.openstreetmap.de/{srv}/route/v1/{prof}/{coords_path}?overview=full&geometries=polyline",
        f"https://router.project-osrm.org/route/v1/{prof}/{coords_path}?overview=full&geometries=polyline"
    ]

    for target_url in candidate_urls:
        try:
            req = urllib.request.Request(
                target_url,
                headers={'User-Agent': 'GeoVision-AI-Backend/3.3'}
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode('utf-8'))
                    routes = data.get('routes') or []
                    if data.get('code') == 'Ok' and routes:
                        rt = routes[0]
                        dist_m = int(round(float(rt.get('distance', 0))))
                        dur_s = int(round(float(rt.get('duration', 0))))
                        poly = rt.get('geometry') or ''
                        if poly:
                            return {
                                "success": True,
                                "travelMode": mode,
                                "origin": origin,
                                "destination": destination,
                                "distanceMeters": dist_m,
                                "distanceText": _format_distance(dist_m),
                                "durationSeconds": dur_s,
                                "durationText": _format_duration(dur_s),
                                "encodedPolyline": poly,
                                "provider": "OSRM Road Engine (Google Routes Fallback)"
                            }, 200
        except Exception as e:
            sys.stderr.write(f"OSRM fallback notice ({srv}): {e}\n")

    return {
        "success": False,
        "error": "ROUTE_NOT_FOUND",
        "message": "No drivable or walkable route could be calculated between these coordinates."
    }, 404

def compute_google_route(origin, destination, travel_mode='DRIVE'):
    """
    Calculate a route between origin and destination strictly using Google Routes API
    computeRoutes endpoint (https://routes.googleapis.com/directions/v2:computeRoutes).
    Uses GOOGLE_ROUTES_API_KEY from backend/.env via X-Goog-Api-Key header.
    Returns distance, duration, route metadata, and encoded polyline.
    """
    allowed_modes = {'DRIVE', 'WALK', 'BICYCLE', 'TWO_WHEELER'}
    mode = str(travel_mode or 'DRIVE').upper().strip()
    if mode not in allowed_modes:
        return {
            "success": False,
            "error": "UNSUPPORTED_ROUTE_REQUEST",
            "message": f"Unsupported travelMode '{travel_mode}'. Supported modes: DRIVE, TWO_WHEELER, WALK, BICYCLE."
        }, 400

    api_key = get_google_routes_api_key()
    if not api_key:
        return {
            "success": False,
            "error": "MISSING_ROUTES_API_KEY",
            "message": f"GOOGLE_ROUTES_API_KEY is not configured in {_env_location_hint()}."
        }, 503

    url = "https://routes.googleapis.com/directions/v2:computeRoutes"
    body = {
        "origin": {
            "location": {
                "latLng": {
                    "latitude": origin["latitude"],
                    "longitude": origin["longitude"]
                }
            }
        },
        "destination": {
            "location": {
                "latLng": {
                    "latitude": destination["latitude"],
                    "longitude": destination["longitude"]
                }
            }
        },
        "travelMode": mode,
        "computeAlternativeRoutes": False,
        "units": "METRIC"
    }
    if mode in ('DRIVE', 'TWO_WHEELER'):
        body["routingPreference"] = "TRAFFIC_AWARE"

    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description,routes.routeLabels"
    }

    try:
        req_data = json.dumps(body).encode('utf-8')
        req = urllib.request.Request(url, data=req_data, headers=headers, method='POST')
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode('utf-8'))
            routes = data.get('routes') or []
            if not routes:
                return {
                    "success": False,
                    "error": "ROUTE_NOT_FOUND",
                    "message": "No route could be found between these coordinates for the selected travel mode."
                }, 404

            route = routes[0]
            distance_meters = int(route.get('distanceMeters', 0))
            duration_raw = str(route.get('duration', '0s')).rstrip('s')
            try:
                duration_seconds = int(round(float(duration_raw)))
            except ValueError:
                duration_seconds = 0
            encoded_polyline = route.get('polyline', {}).get('encodedPolyline', '')
            description = str(route.get('description', '')).strip()
            route_labels = route.get('routeLabels') or []

            if not encoded_polyline:
                return {
                    "success": False,
                    "error": "EMPTY_POLYLINE",
                    "message": "Google Routes API returned a route without polyline geometry."
                }, 502

            return {
                "success": True,
                "travelMode": mode,
                "origin": origin,
                "destination": destination,
                "distanceMeters": distance_meters,
                "distanceText": _format_distance(distance_meters),
                "durationSeconds": duration_seconds,
                "durationText": _format_duration(duration_seconds),
                "encodedPolyline": encoded_polyline,
                "description": description,
                "routeLabels": route_labels,
                "provider": "Google Routes API"
            }, 200
    except urllib.error.HTTPError as he:
        err_body = he.read().decode('utf-8', errors='ignore')
        err_msg = f"Google Routes API returned HTTP {he.code}."
        err_reason = ''
        err_status_text = ''
        try:
            err_json = json.loads(err_body)
            google_err = err_json.get('error', {})
            if google_err.get('message'):
                err_msg = google_err['message']
            err_status_text = str(google_err.get('status', ''))
            for detail in google_err.get('details', []):
                if isinstance(detail, dict) and detail.get('reason'):
                    err_reason = str(detail['reason'])
                    break
        except Exception:
            pass

        sys.stderr.write(f"Google Routes API error ({he.code}): {err_msg}\n")

        if he.code == 429 or err_status_text == 'RESOURCE_EXHAUSTED':
            return {
                "success": False,
                "error": "ROUTES_QUOTA_EXCEEDED",
                "message": f"Google Routes API quota limit exceeded: {err_msg}"
            }, 429
        if err_reason == 'API_KEY_INVALID' or 'API key not valid' in err_msg or he.code == 401:
            return {
                "success": False,
                "error": "INVALID_ROUTES_API_KEY",
                "message": f"The GOOGLE_ROUTES_API_KEY is invalid or expired: {err_msg}"
            }, 401
        if he.code == 403 or err_status_text == 'PERMISSION_DENIED':
            return {
                "success": False,
                "error": "ROUTES_PERMISSION_DENIED",
                "message": f"Google Routes API permission denied: {err_msg}"
            }, 403
        if he.code == 400:
            return {
                "success": False,
                "error": "UNSUPPORTED_ROUTE_REQUEST",
                "message": f"Unsupported route request parameters: {err_msg}"
            }, 400
        return {
            "success": False,
            "error": "ROUTES_API_ERROR",
            "message": err_msg
        }, 502
    except TimeoutError:
        sys.stderr.write("Google Routes API request timed out.\n")
        return {
            "success": False,
            "error": "ROUTES_TIMEOUT",
            "message": "Google Routes API request timed out. Please try again."
        }, 504
    except Exception as e:
        sys.stderr.write(f"Google Routes request exception: {e}\n")
        if 'timed out' in str(e).lower():
            return {
                "success": False,
                "error": "ROUTES_TIMEOUT",
                "message": "Google Routes API request timed out. Please try again."
            }, 504
        return {
            "success": False,
            "error": "ROUTES_REQUEST_FAILED",
            "message": f"Failed to reach Google Routes API: {str(e)}"
        }, 502

INDIA_GEO_BOUNDS = {
    "lat_min": 6.4,
    "lat_max": 37.6,
    "lon_min": 68.0,
    "lon_max": 97.5
}

_NON_INDIAN_COUNTRIES = {
    'pakistan', 'nepal', 'bhutan', 'bangladesh', 'sri lanka', 'myanmar', 'burma',
    'china', 'tibet', 'afghanistan', 'maldives', 'united states', 'united kingdom',
    'france', 'germany', 'japan', 'australia', 'canada', 'italy', 'spain', 'singapore',
    'thailand', 'malaysia', 'indonesia', 'uae', 'united arab emirates', 'saudi arabia',
    'oman', 'qatar', 'kuwait', 'russia', 'south korea', 'vietnam', 'taiwan', 'iran'
}

def is_within_india_bounds(lat, lon):
    """Validate whether decimal WGS-84 coordinates fall within India's geographic bounds."""
    if lat is None or lon is None:
        return False
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        return False
    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        return False
    return (
        INDIA_GEO_BOUNDS["lat_min"] <= lat_f <= INDIA_GEO_BOUNDS["lat_max"]
        and INDIA_GEO_BOUNDS["lon_min"] <= lon_f <= INDIA_GEO_BOUNDS["lon_max"]
    )

def is_explicit_foreign_country(country=''):
    """Return True when country metadata explicitly identifies a country outside India."""
    c_norm = _normalize_text(country)
    if not c_norm:
        return False
    return c_norm not in ('india', 'in', 'bharat', 'republic of india')

def is_indian_location(lat, lon, country='', formatted_address='', require_country_when_known=True):
    """
    Validate both India WGS-84 bounds AND country/address metadata so neighboring
    countries inside the rectangular bounding box (Nepal, Bhutan, Bangladesh, Sri Lanka,
    Pakistan, Myanmar, China) are never misclassified as Indian locations.
    """
    if not is_within_india_bounds(lat, lon):
        return False
    c_norm = _normalize_text(country)
    addr_norm = _normalize_text(formatted_address)
    if c_norm:
        return c_norm in ('india', 'in', 'bharat', 'republic of india')
    if addr_norm:
        for bad_c in _NON_INDIAN_COUNTRIES:
            if re.search(rf'\b{re.escape(bad_c)}\b', addr_norm):
                return False
        if re.search(r'\bindia\b', addr_norm):
            return True
    return not require_country_when_known

def _rational_to_float(value):
    """Convert EXIF IFDRational, (num, den) tuple, or numeric scalar to float safely."""
    if value is None:
        return None
    try:
        if isinstance(value, (tuple, list)):
            if len(value) != 2:
                return None
            num, den = float(value[0]), float(value[1])
            if den == 0.0:
                return None
            res = num / den
        else:
            res = float(value)
        return res if math.isfinite(res) else None
    except (TypeError, ValueError, ZeroDivisionError):
        return None

def _normalize_ref(ref, default=''):
    """Normalize EXIF directional reference tags from bytes or string."""
    if ref is None:
        return default
    if isinstance(ref, bytes):
        ref = ref.decode('ascii', errors='ignore')
    return str(ref).replace('\x00', '').strip().upper() or default

def _is_below_sea_level(alt_ref):
    """Return True if EXIF GPSAltitudeRef indicates below sea level (1 or b'\\x01')."""
    if alt_ref is None:
        return False
    if isinstance(alt_ref, bytes):
        return len(alt_ref) > 0 and alt_ref[0] == 1
    try:
        return int(alt_ref) == 1
    except (TypeError, ValueError):
        return str(alt_ref).strip() == '1'

def extract_exif_gps_with_status(pil_image):
    """
    Extract verified WGS-84 GPS coordinates directly from image EXIF metadata
    using Pillow's EXIF IFD parser with legacy _getexif() fallback.
    Returns (gps_dict_or_None, status_code, detail_message).
    """
    if not HAS_PIL or pil_image is None:
        return None, "EXIF_UNAVAILABLE", "Pillow EXIF parser is unavailable."

    try:
        gps_info = {}

        # 1. Modern Pillow getexif + get_ifd(GPSInfo)
        if hasattr(pil_image, 'getexif'):
            exif = pil_image.getexif()
            if exif:
                try:
                    gps_ifd = exif.get_ifd(ExifTags.IFD.GPSInfo)
                    if gps_ifd:
                        for k, v in gps_ifd.items():
                            name = ExifTags.GPSTAGS.get(k, k)
                            gps_info[name] = v
                except Exception as ifd_err:
                    sys.stderr.write(f"EXIF GPS IFD read notice: {ifd_err}\n")

        # 2. Legacy _getexif() fallback (common for older JPEG parsers)
        if not gps_info and hasattr(pil_image, '_getexif'):
            try:
                legacy_exif = pil_image._getexif()
                if legacy_exif:
                    for k, v in legacy_exif.items():
                        if ExifTags.TAGS.get(k) == 'GPSInfo' and isinstance(v, dict):
                            for sub_k, sub_v in v.items():
                                name = ExifTags.GPSTAGS.get(sub_k, sub_k)
                                gps_info[name] = sub_v
            except Exception as legacy_err:
                sys.stderr.write(f"Legacy EXIF read notice: {legacy_err}\n")

        if not gps_info:
            return None, "NO_EXIF_GPS", "No EXIF GPS metadata found in image."

        if 'GPSLatitude' not in gps_info or 'GPSLongitude' not in gps_info:
            return None, "INCOMPLETE_EXIF_GPS", "EXIF GPS block is missing latitude or longitude tags."

        raw_lat_dms = gps_info['GPSLatitude']
        raw_lon_dms = gps_info['GPSLongitude']
        if not isinstance(raw_lat_dms, (tuple, list)) or len(raw_lat_dms) != 3:
            return None, "MALFORMED_EXIF_GPS", "Malformed EXIF GPSLatitude DMS tuple."
        if not isinstance(raw_lon_dms, (tuple, list)) or len(raw_lon_dms) != 3:
            return None, "MALFORMED_EXIF_GPS", "Malformed EXIF GPSLongitude DMS tuple."

        lat_d = _rational_to_float(raw_lat_dms[0])
        lat_m = _rational_to_float(raw_lat_dms[1])
        lat_s = _rational_to_float(raw_lat_dms[2])
        lon_d = _rational_to_float(raw_lon_dms[0])
        lon_m = _rational_to_float(raw_lon_dms[1])
        lon_s = _rational_to_float(raw_lon_dms[2])

        if None in (lat_d, lat_m, lat_s, lon_d, lon_m, lon_s):
            return None, "MALFORMED_EXIF_GPS", "EXIF GPS DMS coordinates contain invalid or zero-denominator values."

        lat = lat_d + (lat_m / 60.0) + (lat_s / 3600.0)
        lon = lon_d + (lon_m / 60.0) + (lon_s / 3600.0)

        lat_ref = _normalize_ref(gps_info.get('GPSLatitudeRef'), 'N')
        lon_ref = _normalize_ref(gps_info.get('GPSLongitudeRef'), 'E')
        if lat_ref == 'S':
            lat = -abs(lat)
        elif lat_ref == 'N':
            lat = abs(lat)
        else:
            return None, "MALFORMED_EXIF_GPS", f"Invalid EXIF GPSLatitudeRef '{lat_ref}'."

        if lon_ref == 'W':
            lon = -abs(lon)
        elif lon_ref == 'E':
            lon = abs(lon)
        else:
            return None, "MALFORMED_EXIF_GPS", f"Invalid EXIF GPSLongitudeRef '{lon_ref}'."

        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            return None, "OUT_OF_RANGE_EXIF_GPS", "Extracted EXIF GPS coordinates are outside valid WGS-84 range."

        # Extract altitude only when GPSAltitude tag is present
        alt = None
        if 'GPSAltitude' in gps_info and gps_info['GPSAltitude'] is not None:
            parsed_alt = _rational_to_float(gps_info['GPSAltitude'])
            if parsed_alt is not None:
                if _is_below_sea_level(gps_info.get('GPSAltitudeRef')):
                    parsed_alt = -abs(parsed_alt)
                alt = round(parsed_alt, 1)

        return {
            "latitude": round(lat, 6),
            "longitude": round(lon, 6),
            "altitude": alt
        }, "GPS_EXTRACTED", "Verified WGS-84 GPS coordinates extracted from EXIF metadata."
    except Exception as e:
        sys.stderr.write(f"EXIF parsing error: {e}\n")
        return None, "EXIF_PARSE_ERROR", f"Failed to parse EXIF metadata: {str(e)}"

def extract_exif_gps(pil_image):
    """Backward-compatible wrapper returning extracted EXIF GPS dict or None."""
    gps, _, _ = extract_exif_gps_with_status(pil_image)
    return gps

def reverse_geocode_google(lat, lon, api_key):
    """Reverse geocode using Google Maps Geocoding API if key is configured and not cooldown-blocked."""
    if not _is_configured_key(api_key, min_len=20) or _time.time() < _GOOGLE_PROVIDER_BLOCKED_UNTIL.get("geocoding", 0.0):
        return None
    try:
        url = f"https://maps.googleapis.com/maps/api/geocode/json?latlng={lat},{lon}&key={api_key}"
        req = urllib.request.Request(url, headers={'User-Agent': 'GeoVision-AI-Backend/3.1'})
        with urllib.request.urlopen(req, timeout=6) as response:
            if response.status == 200:
                data = json.loads(response.read().decode('utf-8'))
                status = data.get('status')
                if status == 'OK' and data.get('results'):
                    _GOOGLE_PROVIDER_LAST_ERROR["geocoding"] = ""
                    res = data['results'][0]
                    formatted_address = res.get('formatted_address', '')
                    city, state, country = '', '', ''
                    for comp in res.get('address_components', []):
                        types = comp.get('types', [])
                        if 'locality' in types:
                            city = comp.get('long_name', '')
                        elif 'administrative_area_level_1' in types:
                            state = comp.get('long_name', '')
                        elif 'country' in types:
                            country = comp.get('long_name', '')

                    place_name = ''
                    for comp in res.get('address_components', []):
                        types = comp.get('types', [])
                        if any(t in types for t in ['point_of_interest', 'establishment', 'premise', 'landmark']):
                            place_name = comp.get('long_name', '')
                            break
                    if not place_name:
                        place_name = city or 'Coordinate Lookup'

                    region_str = ", ".join(filter(None, [city, state, country]))
                    return {
                        "location_name": place_name,
                        "city": city,
                        "state": state,
                        "country": country,
                        "address": formatted_address,
                        "region": region_str,
                        "provider": "Google Maps Geocoding API"
                    }
                if status == 'REQUEST_DENIED':
                    err_txt = str(data.get('error_message', '') or '')[:180]
                    sys.stderr.write(f"Google reverse geocoding notice ({status}): {err_txt}\n")
                    _GOOGLE_PROVIDER_BLOCKED_UNTIL["geocoding"] = _time.time() + 300
                    _GOOGLE_PROVIDER_LAST_ERROR["geocoding"] = f"REQUEST_DENIED: {err_txt or 'Remove HTTP referrer restriction on server GOOGLE_MAPS_API_KEY in Google Cloud Console.'}"
    except Exception as e:
        sys.stderr.write(f"Google reverse geocode error: {_redact_api_keys(e)}\n")
    return None

def reverse_geocode_nominatim(lat, lon):
    """Reverse geocode using OpenStreetMap Nominatim with standard browser headers"""
    try:
        url = f"https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat={lat}&lon={lon}"
        headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 GeoVision/3.1',
            'Referer': 'https://nominatim.openstreetmap.org/'
        }
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=6) as response:
            if response.status == 200:
                data = json.loads(response.read().decode('utf-8'))
                address = data.get('address', {})
                city = address.get('city') or address.get('town') or address.get('village') or address.get('municipality') or address.get('county') or ''
                state = address.get('state') or address.get('region') or ''
                country = address.get('country') or ''
                primary = data.get('name') or address.get('tourism') or address.get('historic') or address.get('amenity') or address.get('road') or city or 'Identified Location'
                region_str = ", ".join(filter(None, [city, state, country]))
                return {
                    "location_name": primary,
                    "city": city,
                    "state": state,
                    "country": country,
                    "address": data.get('display_name', ''),
                    "region": region_str,
                    "provider": "OpenStreetMap Nominatim"
                }
    except Exception as e:
        sys.stderr.write(f"Nominatim reverse geocode error: {e}\n")
    return None

def reverse_geocode(lat, lon):
    """Dual-provider reverse geocoding: Google Maps Geocoding (if configured) with OpenStreetMap Nominatim fallback"""
    maps_key = get_google_maps_api_key()
    if maps_key:
        g_res = reverse_geocode_google(lat, lon, maps_key)
        if g_res:
            return g_res

    osm_res = reverse_geocode_nominatim(lat, lon)
    if osm_res:
        return osm_res

    return None

def _parse_google_address_components(components):
    """Extract city, state, country from Google Geocoding or Places addressComponents."""
    city, state, country = '', '', ''
    for comp in components or []:
        types = comp.get('types', [])
        long_name = comp.get('longText') or comp.get('long_name') or ''
        if not long_name:
            continue
        if ('locality' in types or 'administrative_area_level_2' in types) and not city:
            if 'locality' in types:
                city = long_name
            elif not city:
                city = long_name
        elif 'administrative_area_level_1' in types and not state:
            state = long_name
        elif 'country' in types and not country:
            country = long_name
    return city, state, country

GENERIC_PLACE_WORDS = {
    'the', 'a', 'an', 'of', 'in', 'at', 'on', 'and', 'for', 'to', 'near', 'opp', 'opposite',
    'road', 'street', 'st', 'rd', 'avenue', 'ave', 'lane', 'nagar', 'layout', 'cross', 'main',
    'marg', 'circle', 'chowk', 'gate', 'bus', 'stand', 'branch', 'hall', 'bhavan', 'kendra',
    'city', 'town', 'village', 'district', 'taluk', 'state', 'india', 'mall', 'center', 'centre',
    'complex', 'building', 'college', 'school', 'university', 'institute', 'engineering',
    'temple', 'mandir', 'masjid', 'church', 'math', 'mutt', 'matha', 'fort', 'palace',
    'hospital', 'hotel', 'restaurant', 'cafe', 'store', 'shop', 'mart', 'station',
    'junction', 'bridge', 'park', 'garden', 'market', 'tower', 'plaza', 'sri', 'shri', 'new', 'old',
    'high', 'primary', 'secondary', 'higher', 'public', 'convent', 'english', 'medium', 'em',
    'rcm', 'memorial', 'govt', 'government', 'international'
}

NON_POI_GEO_TYPES = {
    'locality', 'administrative', 'administrative_area_level_1', 'administrative_area_level_2',
    'sublocality', 'sublocality_level_1', 'neighborhood', 'route', 'highway', 'residential',
    'unclassified', 'tertiary', 'secondary', 'primary', 'street_address', 'postal_code', 'political',
    'place', 'town', 'city', 'village', 'hamlet', 'municipality', 'county', 'state_district', 'district'
}

POI_GEO_TYPES = {
    'point_of_interest', 'establishment', 'premise', 'university', 'mall', 'shopping_mall',
    'tourist_attraction', 'temple', 'hindu_temple', 'place_of_worship', 'church', 'mosque',
    'synagogue', 'gurudwara', 'college', 'school', 'secondary_school', 'primary_school',
    'museum', 'monument', 'amenity', 'tourism', 'historic', 'building', 'store',
    'supermarket', 'grocery_store', 'department_store', 'convenience_store', 'clothing_store',
    'electronics_store', 'home_goods_store', 'hardware_store', 'bakery', 'pharmacy',
    'shop', 'hospital', 'doctor', 'bank', 'post_office', 'local_government_office',
    'courthouse', 'city_hall', 'office', 'corporate_office', 'lodging', 'hotel',
    'restaurant', 'cafe', 'train_station', 'bus_station', 'transit_station', 'park'
}

_STREET_OR_AREA_TARGET_RE = re.compile(
    r'\b(road|street|rd|st|lane|avenue|ave|nagar|colony|layout|cross|main|marg|'
    r'circle|chowk|naka|bazaar|bazar|village|gram|grama|pura|halli|wadi|palli|'
    r'pet|pettah|taluk|highway|nh\s*\d+|sh\s*\d+|flyover|bridge|beach|lake|hills?|falls)\b',
    flags=re.IGNORECASE
)

_PIN_CODE_RE = re.compile(r'\b[1-8]\d{5}\b')

def _normalize_text(text):
    return re.sub(r'[^a-z0-9\s]+', ' ', str(text or '').lower()).strip()

def _compact_text(text):
    return re.sub(r'[^a-z0-9]+', '', str(text or '').lower())

def _distinctive_tokens(text):
    return [t for t in _normalize_text(text).split() if t and t not in GENERIC_PLACE_WORDS]

def _normalize_indian_stem(token):
    """Normalize common Indian English transliteration differences (e.g. Siddheshwara/Siddeshwar)."""
    t = str(token or '').lower().strip()
    if len(t) <= 4:
        return t
    for a, b in (
        ('sh', 's'), ('ee', 'i'), ('oo', 'u'), ('aa', 'a'),
        ('th', 't'), ('dh', 'd'), ('bh', 'b'), ('ph', 'f'),
        ('kh', 'k'), ('gh', 'g')
    ):
        t = t.replace(a, b)
    if len(t) >= 6:
        t = re.sub(r'([a-z])\1+', r'\1', t)
    if len(t) >= 7 and t.endswith('am'):
        t = t[:-2]
    elif len(t) >= 6 and t.endswith('a'):
        t = t[:-1]
    return t

def _tokens_match_indian(cand_token, primary_tokens):
    if cand_token in primary_tokens:
        return True
    stem = _normalize_indian_stem(cand_token)
    if len(stem) >= 5:
        for pt in primary_tokens:
            if _normalize_indian_stem(pt) == stem:
                return True
    return False

def _generate_place_name_variants(name):
    """Generate clean punctuation/spelling alternates for Indian shops, temples, maths, and saints."""
    base = str(name or '').strip()
    if not base:
        return []
    variants = [base]
    if '-' in base or '.' in base:
        no_punct = re.sub(r'[-.]+', ' ', base)
        no_punct = re.sub(r'\s+', ' ', no_punct).strip()
        if no_punct and no_punct.lower() not in {v.lower() for v in variants}:
            variants.append(no_punct)
        merged_hyphen = re.sub(r'\s*-\s*', '', base).strip()
        if merged_hyphen and merged_hyphen.lower() not in {v.lower() for v in variants}:
            variants.append(merged_hyphen)
    if re.search(r'\bmatha?\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bmatha?\b', 'Mutt', base, flags=re.IGNORECASE))
    elif re.search(r'\bmutt\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bmutt\b', 'Math', base, flags=re.IGNORECASE))
    if re.search(r'\bst\.?\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bst\.?\b', 'Saint', base, flags=re.IGNORECASE))
    if re.search(r'\bm\.?\s*g\.?\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bm\.?\s*g\.?\b', 'Mahatma Gandhi', base, flags=re.IGNORECASE))
    elif re.search(r'\bmahatma\s+gandhi\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bmahatma\s+gandhi\b', 'MG', base, flags=re.IGNORECASE))
    if re.search(r'\bshri\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bshri\b', 'Sri', base, flags=re.IGNORECASE))
    elif re.search(r'\bsri\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'\bsri\b', 'Shri', base, flags=re.IGNORECASE))
    stripped_honorific = re.sub(r'^(?:shri|sri|shree|ancient|historical)\s+', '', base, flags=re.IGNORECASE).strip()
    if stripped_honorific and len(stripped_honorific.split()) >= 2:
        variants.append(stripped_honorific)
    if re.search(r'eshwara\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'eshwara\b', 'eshwar', base, flags=re.IGNORECASE))
        if stripped_honorific:
            variants.append(re.sub(r'eshwara\b', 'eshwar', stripped_honorific, flags=re.IGNORECASE))
    elif re.search(r'eshwar\b', base, flags=re.IGNORECASE):
        variants.append(re.sub(r'eshwar\b', 'eshwara', base, flags=re.IGNORECASE))
    deduped = []
    seen = set()
    for v in variants:
        k = v.lower().strip()
        if k and k not in seen:
            seen.add(k)
            deduped.append(v)
    return deduped[:6]

import time as _time
_GOOGLE_PROVIDER_BLOCKED_UNTIL = {"places": 0.0, "places_fallback": 0.0, "geocoding": 0.0}
_GOOGLE_PROVIDER_LAST_ERROR = {"places": "", "geocoding": ""}

def _is_configured_key(val, min_len=12):
    """Check that an API key or secret is configured and not an example placeholder."""
    s = str(val or '').strip()
    if len(s) < min_len:
        return False
    low = s.lower()
    placeholders = ('your_', 'replace_', 'placeholder', 'changeme', 'example', '<your', 'xxxx')
    return not any(p in low for p in placeholders)

def _get_google_places_candidate_keys():
    """Return non-blocked Google Places API (New) keys in priority order."""
    now_ts = _time.time()
    places_key = get_google_places_api_key()
    routes_key = get_google_routes_api_key()
    candidate_keys = []
    if _is_configured_key(places_key, min_len=20) and now_ts >= _GOOGLE_PROVIDER_BLOCKED_UNTIL.get("places", 0.0):
        candidate_keys.append(("places", places_key, False))
    if (
        _is_configured_key(routes_key, min_len=20)
        and routes_key != places_key
        and now_ts >= _GOOGLE_PROVIDER_BLOCKED_UNTIL.get("places_fallback", 0.0)
    ):
        candidate_keys.append(("places_fallback", routes_key, True))
    return candidate_keys

_PLACES_NEW_FIELD_MASK = (
    "places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,"
    "places.location,places.addressComponents,places.types,places.primaryTypeDisplayName,"
    "places.editorialSummary,places.rating,places.userRatingCount,places.googleMapsUri,"
    "places.websiteUri,places.nationalPhoneNumber,places.regularOpeningHours.weekdayDescriptions,"
    "places.businessStatus,places.viewport"
)

def _call_google_places_new(endpoint_url, body_payload, timeout_sec=4):
    """Execute a Google Places API (New) POST request across non-blocked keys and parse Indian results."""
    candidate_keys = _get_google_places_candidate_keys()
    if not candidate_keys:
        return []

    headers = {
        "Content-Type": "application/json",
        "X-Goog-FieldMask": _PLACES_NEW_FIELD_MASK
    }
    encoded_body = json.dumps(body_payload).encode('utf-8')
    for slot_name, active_key, is_fallback in candidate_keys:
        try:
            req_headers = dict(headers, **{"X-Goog-Api-Key": active_key})
            http_sess = _get_http_session()
            if http_sess is not None:
                resp = http_sess.post(endpoint_url, data=encoded_body, headers=req_headers, timeout=timeout_sec)
                status_code = resp.status_code
                raw_text = resp.text
                if status_code >= 400:
                    raise urllib.error.HTTPError(endpoint_url, status_code, raw_text, resp.headers, io.BytesIO(raw_text.encode('utf-8')))
            else:
                req = urllib.request.Request(endpoint_url, data=encoded_body, headers=req_headers, method="POST")
                with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                    status_code = resp.status
                    raw_text = resp.read().decode('utf-8')

            if status_code == 200:
                _GOOGLE_PROVIDER_LAST_ERROR["places"] = (
                    "active via GOOGLE_ROUTES_API_KEY fallback (primary GOOGLE_PLACES_API_KEY returned HTTP 403)"
                    if is_fallback
                    else ""
                )
                data = json.loads(raw_text)
                out = []
                for p in (data.get("places") or []):
                    loc = p.get("location") or {}
                    lat = loc.get("latitude")
                    lon = loc.get("longitude")
                    if lat is None or lon is None:
                        continue
                    city, state, country = _parse_google_address_components(p.get("addressComponents"))
                    fmt_addr = p.get("formattedAddress", "")
                    if not is_indian_location(lat, lon, country, fmt_addr):
                        continue
                    display_name = (p.get("displayName") or {}).get("text", "")
                    primary_type_label = (p.get("primaryTypeDisplayName") or {}).get("text", "")
                    editorial_summary = (p.get("editorialSummary") or {}).get("text", "")
                    opening_hours = (p.get("regularOpeningHours") or {}).get("weekdayDescriptions") or []
                    google_place_details = {
                        "place_id": p.get("id") or "",
                        "display_name": display_name,
                        "category": primary_type_label,
                        "editorial_summary": editorial_summary,
                        "short_address": p.get("shortFormattedAddress") or "",
                        "formatted_address": fmt_addr,
                        "rating": p.get("rating"),
                        "user_rating_count": p.get("userRatingCount"),
                        "google_maps_uri": p.get("googleMapsUri") or "",
                        "website_uri": p.get("websiteUri") or "",
                        "phone": p.get("nationalPhoneNumber") or "",
                        "business_status": p.get("businessStatus") or "",
                        "opening_hours": opening_hours,
                        "types": p.get("types") or []
                    }
                    vp = p.get("viewport") or {}
                    vp_low = vp.get("low") or {}
                    vp_high = vp.get("high") or {}
                    vp_bounds = None
                    if (
                        vp_low.get("latitude") is not None
                        and vp_low.get("longitude") is not None
                        and vp_high.get("latitude") is not None
                        and vp_high.get("longitude") is not None
                    ):
                        try:
                            vp_bounds = {
                                "south": float(vp_low["latitude"]),
                                "west": float(vp_low["longitude"]),
                                "north": float(vp_high["latitude"]),
                                "east": float(vp_high["longitude"])
                            }
                        except (TypeError, ValueError):
                            vp_bounds = None
                    out.append({
                        "validated": True,
                        "latitude": round(float(lat), 6),
                        "longitude": round(float(lon), 6),
                        "place_name": display_name,
                        "formatted_address": fmt_addr,
                        "city": city,
                        "state": state,
                        "country": country or "India",
                        "types": p.get("types") or [],
                        "bounds": vp_bounds,
                        "google_place_details": google_place_details,
                        "provider": "Google Places API"
                    })
                return out
        except urllib.error.HTTPError as he:
            err_body = he.read().decode('utf-8', errors='ignore')
            sys.stderr.write(f"Google Places API validation notice ({he.code}, {slot_name}): {err_body[:180]}\n")
            if he.code in (401, 403):
                _GOOGLE_PROVIDER_BLOCKED_UNTIL[slot_name] = _time.time() + 3600
                if not is_fallback:
                    _GOOGLE_PROVIDER_LAST_ERROR["places"] = (
                        f"HTTP {he.code} PERMISSION_DENIED: Remove HTTP referrer restriction on server GOOGLE_PLACES_API_KEY in Google Cloud Console and enable Places API (New)."
                    )
                continue
            if he.code == 429:
                is_daily = ('per day' in err_body.lower() or 'perday' in err_body.lower())
                _GOOGLE_PROVIDER_BLOCKED_UNTIL[slot_name] = _time.time() + (600 if is_daily else 60)
                _GOOGLE_PROVIDER_LAST_ERROR["places"] = (
                    f"HTTP 429 QUOTA_EXCEEDED: Google Places API (New) {'daily ' if is_daily else ''}quota exceeded."
                )
                continue
        except Exception as e:
            sys.stderr.write(f"Google Places validation error ({slot_name}): {e}\n")
    return []

def _validate_with_google_places_list(query_text, max_results=5, location_bounds=None):
    """
    Validate candidate places within India using Google Places API (New) text search.
    Uses GOOGLE_PLACES_API_KEY first, and cleanly falls back to GOOGLE_ROUTES_API_KEY
    for Places (New) only when the primary key fails authorization (401/403).
    """
    if not query_text:
        return []
    body_payload = {"textQuery": query_text, "maxResultCount": max_results, "regionCode": "IN"}
    if isinstance(location_bounds, dict):
        s = location_bounds.get("south")
        w = location_bounds.get("west")
        n = location_bounds.get("north")
        e = location_bounds.get("east")
        if all(v is not None for v in (s, w, n, e)) and s < n and w < e:
            lat_span = n - s
            lon_span = e - w
            rect_obj = {
                "rectangle": {
                    "low": {"latitude": float(s), "longitude": float(w)},
                    "high": {"latitude": float(n), "longitude": float(e)}
                }
            }
            if lat_span <= 7.5 and lon_span <= 7.5:
                body_payload["locationRestriction"] = rect_obj
            elif lat_span <= 15.0 and lon_span <= 15.0:
                body_payload["locationBias"] = rect_obj
    return _call_google_places_new("https://places.googleapis.com/v1/places:searchText", body_payload, timeout_sec=6)

def _search_nearby_google_places(lat, lon, max_results=10, radius_meters=4000):
    """Fetch nearby places inside India using Google Places API (New) searchNearby."""
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        return []
    if not is_within_india_bounds(lat_f, lon_f):
        return []
    body_payload = {
        "maxResultCount": min(max(int(max_results), 1), 20),
        "regionCode": "IN",
        "locationRestriction": {
            "circle": {
                "center": {"latitude": lat_f, "longitude": lon_f},
                "radius": float(radius_meters)
            }
        }
    }
    return _call_google_places_new("https://places.googleapis.com/v1/places:searchNearby", body_payload, timeout_sec=6)

def validate_with_google_places(query_text):
    """Validate a single candidate place using Google Places API (New) text search."""
    matches = _validate_with_google_places_list(query_text, max_results=1)
    return matches[0] if matches else None

def _forward_geocode_google_list(query_text, max_results=5, location_bounds=None):
    """Validate and geocode candidate places within India using Google Maps Geocoding API."""
    maps_key = get_google_maps_api_key()
    if not _is_configured_key(maps_key, min_len=20) or not query_text or _time.time() < _GOOGLE_PROVIDER_BLOCKED_UNTIL["geocoding"]:
        return []
    try:
        encoded_q = urllib.parse.quote(query_text)
        bounds_param = ""
        if isinstance(location_bounds, dict):
            s = location_bounds.get("south")
            w = location_bounds.get("west")
            n = location_bounds.get("north")
            e = location_bounds.get("east")
            if all(v is not None for v in (s, w, n, e)):
                bounds_param = f"&bounds={urllib.parse.quote(f'{s},{w}|{n},{e}')}"
        url = f"https://maps.googleapis.com/maps/api/geocode/json?address={encoded_q}&region=in&components=country%3AIN{bounds_param}&key={maps_key}"
        resp_status, raw_body = _http_get_text(url, headers={'User-Agent': 'GeoVision-AI-Backend/3.1'}, timeout=3.5)
        if resp_status == 200:
            if True:
                data = json.loads(raw_body)
                status = data.get('status')
                if status == 'OK' and data.get('results'):
                    _GOOGLE_PROVIDER_LAST_ERROR["geocoding"] = ""
                    out = []
                    for res in data['results'][:max_results]:
                        geom = res.get('geometry') or {}
                        loc = geom.get('location') or {}
                        lat = loc.get('lat')
                        lon = loc.get('lng')
                        if lat is None or lon is None:
                            continue
                        city, state, country = _parse_google_address_components(res.get('address_components'))
                        fmt_addr = res.get('formatted_address', '')
                        if not is_indian_location(lat, lon, country, fmt_addr):
                            continue
                        bbox_obj = geom.get('bounds') or geom.get('viewport') or {}
                        sw = bbox_obj.get('southwest') or {}
                        ne = bbox_obj.get('northeast') or {}
                        bounds = None
                        if sw.get('lat') is not None and sw.get('lng') is not None and ne.get('lat') is not None and ne.get('lng') is not None:
                            bounds = {
                                "south": float(sw['lat']),
                                "west": float(sw['lng']),
                                "north": float(ne['lat']),
                                "east": float(ne['lng'])
                            }
                        addr_comps = res.get('address_components') or []
                        primary_name = addr_comps[0].get('long_name', '') if addr_comps else ''
                        out.append({
                            "validated": True,
                            "latitude": round(float(lat), 6),
                            "longitude": round(float(lon), 6),
                            "place_name": primary_name,
                            "formatted_address": fmt_addr,
                            "city": city,
                            "state": state,
                            "country": country or "India",
                            "types": res.get('types') or [],
                            "bounds": bounds,
                            "provider": "Google Maps Geocoding API"
                        })
                    return out
                if status not in ('OK', 'ZERO_RESULTS'):
                    err_txt = str(data.get('error_message', '') or '')[:180]
                    sys.stderr.write(f"Google Geocoding notice ({status}): {err_txt}\n")
                    if status == 'REQUEST_DENIED':
                        _GOOGLE_PROVIDER_BLOCKED_UNTIL["geocoding"] = _time.time() + 3600
                        _GOOGLE_PROVIDER_LAST_ERROR["geocoding"] = f"REQUEST_DENIED: {err_txt or 'Remove HTTP referrer restriction on server GOOGLE_MAPS_API_KEY in Google Cloud Console.'}"
    except Exception as e:
        sys.stderr.write(f"Google forward geocode error: {_redact_api_keys(e)}\n")
    return []

def forward_geocode_google(query_text):
    """Validate and geocode a single candidate place using Google Maps Geocoding API."""
    matches = _forward_geocode_google_list(query_text, max_results=1)
    return matches[0] if matches else None

_NOMINATIM_LOCK = threading.Lock()
_NOMINATIM_LAST_TS = [0.0]
_NOMINATIM_COOLDOWN_UNTIL = [0.0]
_NOMINATIM_CACHE = {}

_THREAD_LOCAL_GEO = threading.local()

def _get_geo_call_timeout(default_sec=5.0, reserve_sec=0.5):
    dl = getattr(_THREAD_LOCAL_GEO, "deadline_ts", None)
    if dl is None:
        return float(default_sec)
    rem = dl - _time.monotonic() - reserve_sec
    return min(float(default_sec), max(1.8, rem))

def _forward_geocode_nominatim_list(query_text, max_results=5, location_bounds=None, strict_bounded=False):
    """Fallback forward geocoding via OpenStreetMap Nominatim strictly within India (1 req/sec policy compliant)."""
    if not query_text or _time.time() < _NOMINATIM_COOLDOWN_UNTIL[0]:
        return []
    b_key = None
    viewbox_param = ""
    if isinstance(location_bounds, dict):
        s = location_bounds.get("south")
        w = location_bounds.get("west")
        n = location_bounds.get("north")
        e = location_bounds.get("east")
        if all(v is not None for v in (s, w, n, e)):
            b_key = (round(float(s), 4), round(float(w), 4), round(float(n), 4), round(float(e), 4))
            viewbox_param = f"&viewbox={w},{n},{e},{s}"
            if strict_bounded:
                viewbox_param += "&bounded=1"
    cache_key = (query_text.strip().lower(), b_key, bool(strict_bounded), int(max_results))
    if cache_key in _NOMINATIM_CACHE:
        return list(_NOMINATIM_CACHE[cache_key])

    encoded_q = urllib.parse.quote(query_text)
    url = f"https://nominatim.openstreetmap.org/search?q={encoded_q}&countrycodes=in&format=jsonv2&addressdetails=1&limit={max_results}{viewbox_param}"
    headers = {
        'User-Agent': 'GeoLocateAI-Research/3.3 (+http://localhost:5173)',
        'Accept-Language': 'en'
    }
    try:
        with _NOMINATIM_LOCK:
            now_mono = _time.monotonic()
            wait_s = 1.05 - (now_mono - _NOMINATIM_LAST_TS[0])
            if wait_s > 0:
                _time.sleep(wait_s)
            _NOMINATIM_LAST_TS[0] = _time.monotonic()
            resp_status, raw_body = _http_get_text(url, headers=headers, timeout=_get_geo_call_timeout(5.0, 0.8))
        if resp_status == 200:
            results = json.loads(raw_body)
            out = []
            if isinstance(results, list):
                for r0 in results:
                    lat = r0.get('lat')
                    lon = r0.get('lon')
                    if lat is None or lon is None:
                        continue
                    addr = r0.get('address') or {}
                    country = addr.get('country') or ''
                    display_addr = r0.get('display_name', '')
                    if not is_indian_location(lat, lon, country, display_addr):
                        continue
                    raw_bb = r0.get('boundingbox')
                    bounds = None
                    if isinstance(raw_bb, (list, tuple)) and len(raw_bb) == 4:
                        try:
                            bounds = {
                                "south": float(raw_bb[0]),
                                "north": float(raw_bb[1]),
                                "west": float(raw_bb[2]),
                                "east": float(raw_bb[3])
                            }
                        except (TypeError, ValueError):
                            bounds = None
                    city = addr.get('city') or addr.get('town') or addr.get('village') or addr.get('state_district') or ''
                    state = addr.get('state') or addr.get('region') or ''
                    r_type = r0.get('type') or r0.get('category') or ''
                    out.append({
                        "validated": True,
                        "latitude": round(float(lat), 6),
                        "longitude": round(float(lon), 6),
                        "place_name": r0.get('name') or '',
                        "formatted_address": display_addr,
                        "city": city,
                        "state": state,
                        "country": country or "India",
                        "osm_address": addr,
                        "types": [t for t in [r0.get('category'), r_type] if t],
                        "bounds": bounds,
                        "provider": "OpenStreetMap Nominatim"
                    })
            _NOMINATIM_CACHE[cache_key] = list(out)
            return out
    except Exception as e:
        if 'timed out' in str(e).lower():
            _NOMINATIM_COOLDOWN_UNTIL[0] = _time.time() + 1.5
        sys.stderr.write(f"Nominatim forward geocode notice: {e}\n")
    return []

_ARCGIS_TYPE_MAP = {
    "temple": "hindu_temple",
    "church": "church",
    "mosque": "mosque",
    "synagogue": "synagogue",
    "gurudwara": "gurudwara",
    "shrine": "place_of_worship",
    "school": "school",
    "college": "university",
    "university": "university",
    "shopping center": "shopping_mall",
    "mall": "shopping_mall",
    "grocery": "grocery_store",
    "supermarket": "supermarket",
    "store": "store",
    "shop": "store",
    "hospital": "hospital",
    "hotel": "lodging",
    "restaurant": "restaurant",
    "cafe": "cafe",
    "monument": "monument",
    "tourist attraction": "tourist_attraction",
    "museum": "museum",
    "park": "park",
    "historical monument": "historic",
    "landmark": "tourist_attraction",
    "train station": "train_station",
    "bus station": "bus_station",
    "government office": "local_government_office",
    "bank": "bank",
}

def _forward_geocode_arcgis_list(query_text, max_results=5, location_bounds=None):
    """Fast POI fallback via ArcGIS World Geocoder strictly inside India when Places REST & Nominatim miss."""
    if not query_text:
        return []
    try:
        params = {
            "SingleLine": query_text,
            "countryCode": "IND",
            "outFields": "PlaceName,Place_addr,City,Subregion,Region,Country,Type,Addr_type",
            "maxLocations": max_results,
            "f": "pjson"
        }
        if isinstance(location_bounds, dict):
            s = location_bounds.get("south")
            w = location_bounds.get("west")
            n = location_bounds.get("north")
            e = location_bounds.get("east")
            if all(v is not None for v in (s, w, n, e)):
                params["searchExtent"] = f"{w},{s},{e},{n}"
        url = f"https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?{urllib.parse.urlencode(params)}"
        resp_status, raw_body = _http_get_text(url, timeout=_get_geo_call_timeout(5.0, 0.4))
        if resp_status == 200:
            data = json.loads(raw_body)
            out = []
            for cand in (data.get("candidates") or [])[:max_results]:
                loc = cand.get("location") or {}
                lat = loc.get("y")
                lon = loc.get("x")
                if lat is None or lon is None:
                    continue
                attrs = cand.get("attributes") or {}
                addr_type = str(attrs.get("Addr_type") or "").strip()
                raw_type = str(attrs.get("Type") or "").strip().lower()
                if addr_type in ("Locality", "Postal", "PostalExt", "Country"):
                    continue
                place_name = str(attrs.get("PlaceName") or cand.get("address") or "").strip()
                fmt_addr = str(attrs.get("Place_addr") or cand.get("address") or "").strip()
                city = str(attrs.get("City") or attrs.get("Subregion") or "").strip()
                subregion = str(attrs.get("Subregion") or "").strip()
                if subregion and subregion.lower() not in fmt_addr.lower():
                    fmt_addr = f"{fmt_addr}, {subregion}" if fmt_addr else subregion
                state = str(attrs.get("Region") or "").strip()
                if state and state.lower() not in fmt_addr.lower():
                    fmt_addr = f"{fmt_addr}, {state}" if fmt_addr else state
                country_code = str(attrs.get("Country") or "").strip()
                country = "India" if country_code in ("", "IND", "IN", "India") else country_code
                if not is_indian_location(lat, lon, country, fmt_addr):
                    continue
                mapped_type = _ARCGIS_TYPE_MAP.get(raw_type, raw_type.replace(" ", "_"))
                is_arcgis_admin_or_place = (
                    addr_type in ("StreetName", "StreetInt", "Subregion", "Region", "Admin", "Zone")
                    or mapped_type in NON_POI_GEO_TYPES
                    or raw_type in ("populated place", "city", "town", "village", "hamlet", "neighborhood", "district", "subdistrict", "municipality", "county", "state")
                )
                if is_arcgis_admin_or_place:
                    types = [t for t in (mapped_type, addr_type.lower() if addr_type else "") if t]
                else:
                    types = [t for t in ("point_of_interest", mapped_type) if t]
                city_norm_arc = city.lower()
                subreg_norm_arc = subregion.lower()
                display_city = subregion if (subregion and subreg_norm_arc != city_norm_arc and len(city) > 14) else (city or subregion)
                out.append({
                    "validated": True,
                    "latitude": round(float(lat), 6),
                    "longitude": round(float(lon), 6),
                    "place_name": place_name,
                    "formatted_address": fmt_addr,
                    "city": display_city or subregion,
                    "state": state,
                    "country": country,
                    "osm_address": {"city": city, "suburb": city if display_city != city else "", "state_district": subregion},
                    "types": types,
                    "bounds": None,
                    "provider": "ArcGIS World Geocoding"
                })
            return out
    except Exception as e:
        sys.stderr.write(f"ArcGIS forward geocode notice: {e}\n")
    return []

def forward_geocode_nominatim(query_text):
    """Fallback single forward geocode via OpenStreetMap Nominatim."""
    matches = _forward_geocode_nominatim_list(query_text, max_results=1)
    return matches[0] if matches else None

def _region_alignment_ok(expected_state, expected_country, actual_state, actual_country):
    """Verify geocoded country/state does not conflict with an explicit AI identification."""
    exp_c = (expected_country or '').strip().lower()
    act_c = (actual_country or '').strip().lower()
    if exp_c and act_c and exp_c not in act_c and act_c not in exp_c:
        return False
    exp_s = (expected_state or '').strip().lower()
    act_s = (actual_state or '').strip().lower()
    if exp_s and act_s and exp_s not in act_s and act_s not in exp_s:
        return False
    return True

def _score_candidate_match(geocoded, candidate, visible_text=None, city_explicitly_visible=False):
    """
    Compare a geocoded place against the candidate and extracted visual clues.
    Prevents treating unrelated geocoder results (e.g., matching 'Forum Fiza Mall' for 'U-Mall') as verified proof.
    Returns (score: float, reason: str). Score == 0 means rejected mismatch.
    """
    if not geocoded or not candidate:
        return 0.0, "Missing candidate or geocoding data."

    cand_name = str(candidate.get('landmark') or candidate.get('name') or candidate.get('location_name') or '').strip()
    cand_city = str(candidate.get('city') or '').strip()
    cand_state = str(candidate.get('state') or '').strip()
    cand_country = str(candidate.get('country') or '').strip()

    act_name = str(geocoded.get('place_name') or '').strip()
    act_addr = str(geocoded.get('formatted_address') or '').strip()
    act_city = str(geocoded.get('city') or '').strip()
    act_state = str(geocoded.get('state') or '').strip()
    act_country = str(geocoded.get('country') or '').strip()
    act_types = {str(t).lower() for t in (geocoded.get('types') or [])}

    if not _region_alignment_ok(cand_state, cand_country, act_state, act_country):
        return 0.0, f"Region mismatch ('{act_state}, {act_country}' != '{cand_state}, {cand_country}')."

    # If the city name was literally readable on signage/text in the image, enforce city consistency
    if city_explicitly_visible and cand_city and act_city:
        cand_city_vars = _city_variants(cand_city) or [_normalize_text(cand_city)]
        act_hay = _normalize_text(f"{act_city} {act_addr}")
        if not any(v and v in act_hay for v in cand_city_vars):
            return 0.0, f"City printed in image ('{cand_city}') conflicts with geocoded city ('{act_city}')."

    first_seg = act_addr.split(',')[0].strip() if act_addr else ''
    primary_norm = _normalize_text(f"{act_name} {first_seg}")
    primary_compact = _compact_text(f"{act_name} {first_seg}")
    primary_tokens = set(primary_norm.split())

    haystack_norm = f"{_normalize_text(act_name)} {_normalize_text(act_addr)}"
    haystack_compact = _compact_text(f"{act_name} {act_addr}")

    city_norm = _normalize_text(cand_city)
    name_norm = _normalize_text(cand_name)
    has_specific_place = bool(name_norm and name_norm != city_norm)

    score = 0.0
    match_reasons = []

    if has_specific_place:
        name_compact = _compact_text(cand_name)
        distinctive = [t for t in _distinctive_tokens(cand_name) if len(t) >= 2]
        primary_phrase_hit = len(name_compact) >= 3 and name_compact in primary_compact

        landmark_type = str(candidate.get('landmark_type') or '').lower().strip()
        is_area_or_street_subject = (
            landmark_type in {'street_road', 'village_locality', 'house_residential', 'nature_landscape'}
            or bool(_STREET_OR_AREA_TARGET_RE.search(cand_name))
        )

        # Reject commercial shop/hotel/mall/office POIs located on a street when searching specifically for the street/road itself
        street_commercial_noise = {
            'store', 'supermarket', 'grocery_store', 'clothing_store', 'bakery', 'pharmacy',
            'cafe', 'restaurant', 'shopping_mall', 'mall', 'department_store',
            'hotel', 'lodging', 'resort_hotel', 'extended_stay_hotel', 'guest_house',
            'bank', 'atm', 'hospital', 'office', 'corporate_office'
        }
        has_street_route_type = bool(act_types & {'route', 'street_address', 'sublocality', 'sublocality_level_1', 'neighborhood', 'locality', 'highway', 'residential'})
        if landmark_type == 'street_road' and (act_types & street_commercial_noise) and not bool(act_types & {'route', 'street_address', 'highway', 'residential'}):
            return 0.0, f"Geocoder returned business/hotel '{act_name}' rather than street '{cand_name}'."

        cand_variants = _generate_place_name_variants(cand_name) or [cand_name]
        best_var_match = None
        for var_name in cand_variants:
            v_compact = _compact_text(var_name)
            v_distinct = [t for t in _distinctive_tokens(var_name) if len(t) >= 2]
            if len(v_compact) >= 3 and v_compact in primary_compact:
                best_var_match = (var_name, v_compact, v_distinct, True)
                break
        if best_var_match:
            _, name_compact, distinctive, primary_phrase_hit = best_var_match
        else:
            # Also allow transliterated/alias variants (e.g. MG Road <-> Mahatma Gandhi Road) in token matching
            for var_name in cand_variants[1:]:
                v_distinct = [t for t in _distinctive_tokens(var_name) if len(t) >= 2]
                if v_distinct and all(_tokens_match_indian(t, primary_tokens) for t in v_distinct):
                    distinctive = v_distinct
                    break

        # Reject bare roads/administrative centers when looking for a specific shop, temple, or school,
        # while allowing streets, localities, villages, and residential areas when that IS the subject.
        is_non_poi = bool(act_types & NON_POI_GEO_TYPES) and not bool(act_types & POI_GEO_TYPES)
        if is_non_poi and not is_area_or_street_subject:
            return 0.0, f"Geocoder returned road/area ('{act_name or act_city}') rather than landmark '{cand_name}'."

        prov_str = str(geocoded.get('provider', ''))
        is_google_prov = 'Google' in prov_str
        min_ratio = 0.5 if is_google_prov else 0.67

        city_token_pool = set(_city_variants(cand_city)) | set(_city_variants(act_city))
        for ct in (cand_city, act_city):
            city_token_pool.update(_normalize_text(ct).split())
        non_city_distinctive = [t for t in distinctive if t not in city_token_pool]
        if not is_area_or_street_subject and distinctive and not non_city_distinctive:
            # Candidate name's only distinctive tokens are city/area words (e.g., "Gadag Mart", "Hubli Mall")
            # Reject bare city/town nodes and require either full phrase match or venue/generic keyword overlap.
            cand_non_city_words = [w for w in _normalize_text(cand_name).split() if len(w) >= 3 and w not in city_token_pool]
            has_venue_word_hit = any(w in primary_tokens for w in cand_non_city_words)
            if not primary_phrase_hit and not (has_venue_word_hit and bool(act_types & POI_GEO_TYPES)):
                return 0.0, f"Geocoded place '{act_name or first_seg}' matched only city name '{cand_city or act_city}' rather than specific venue '{cand_name}'."

        if primary_phrase_hit:
            score += 48.0
            if len(name_compact) <= 6:
                act_name_words = set(_distinctive_tokens(act_name or first_seg))
                cand_words_set = set(_distinctive_tokens(cand_name))
                extra_unrelated = [w for w in act_name_words if len(w) >= 3 and w not in cand_words_set]
                if len(extra_unrelated) >= 2:
                    score -= 10.0
            match_reasons.append(f"Primary name match '{act_name or first_seg}'")
        elif distinctive:
            # Match distinctive tokens (transliteration-aware) specifically against the geocoded place name
            matched_primary = [t for t in distinctive if _tokens_match_indian(t, primary_tokens)]
            ratio = len(matched_primary) / len(distinctive)
            if not matched_primary or (len(distinctive) > 1 and ratio < min_ratio):
                return 0.0, f"Geocoded place '{act_name or first_seg}' did not sufficiently match landmark name '{cand_name}'."
            score += 42.0 * ratio
            match_reasons.append(f"Place name match ({', '.join(matched_primary)})")
        else:
            if name_norm not in primary_norm:
                return 0.0, f"Place phrase '{cand_name}' missing in geocoded place '{act_name or first_seg}'."
            has_city_match = bool(cand_city and act_city and (_normalize_text(cand_city) in _normalize_text(act_addr) or _normalize_text(act_city) in _normalize_text(cand_city)))
            has_clue_hit = any(
                len(_compact_text(c)) >= 4 and _compact_text(c) in haystack_compact
                for c in (visible_text or [])
            )
            if not is_google_prov and not (has_city_match and (has_clue_hit or is_area_or_street_subject)):
                return 0.0, f"Generic place name '{cand_name}' requires Google Places verification or stronger clue corroboration."
            if cand_city and act_city and not has_city_match:
                return 0.0, f"Generic landmark '{cand_name}' matched wrong city '{act_city}'."
            score += 36.0
            match_reasons.append(f"Phrase match '{cand_name}'")
    else:
        return 0.0, "Candidate lacks a specific landmark or venue name to verify."

    # Compare visual landmark category vs geocoded place types across all Indian place classes
    landmark_type = str(candidate.get('landmark_type') or '').lower().strip()
    if landmark_type and act_types:
        if landmark_type in {'temple_math', 'temple_worship'} and bool(act_types & {'temple', 'hindu_temple', 'church', 'mosque', 'synagogue', 'gurudwara', 'place_of_worship', 'amenity', 'historic'}):
            score += 6.0
        elif landmark_type in {'mall_commercial', 'shop_business'} and bool(act_types & {'mall', 'shopping_mall', 'store', 'supermarket', 'grocery_store', 'department_store', 'convenience_store', 'clothing_store', 'electronics_store', 'bakery', 'pharmacy', 'shop'}):
            score += 6.0
        elif landmark_type == 'college_school' and bool(act_types & {'college', 'school', 'university', 'secondary_school', 'primary_school'}):
            score += 6.0
        elif landmark_type in {'office_civic', 'hospital_hotel'} and bool(act_types & {'hospital', 'doctor', 'bank', 'post_office', 'local_government_office', 'courthouse', 'city_hall', 'office', 'corporate_office', 'lodging', 'hotel', 'restaurant', 'cafe', 'amenity'}):
            score += 6.0
        elif landmark_type in {'street_road', 'village_locality', 'house_residential'} and bool(act_types & {'route', 'street_address', 'premise', 'sublocality', 'sublocality_level_1', 'neighborhood', 'village', 'hamlet', 'residential', 'highway', 'locality'}):
            score += 8.0 if (landmark_type == 'street_road' and bool(act_types & {'route', 'street_address', 'highway', 'residential'})) else 6.0
        elif landmark_type in {'monument_fort', 'monument_tourist', 'nature_landscape'} and bool(act_types & {'monument', 'tourist_attraction', 'historic', 'tourism', 'museum', 'natural_feature', 'park'}):
            score += 6.0

    # Street/locality and Indian 6-digit PIN code corroboration when extracted from visual clues
    cand_pin = str(candidate.get('pin_code') or '').strip()
    if cand_pin and _PIN_CODE_RE.fullmatch(cand_pin) and cand_pin in act_addr:
        score += 10.0
        match_reasons.append(f"PIN code {cand_pin} matched address")
    cand_street = str(candidate.get('street_or_locality') or '').strip()
    if cand_street and len(_compact_text(cand_street)) >= 4 and _compact_text(cand_street) in haystack_compact:
        score += 6.0
        match_reasons.append(f"Street/locality '{cand_street}' corroborated")

    # Visual text clues bonus (checking literal permanent signage against geocoded name/address)
    if visible_text:
        matched_clues = 0
        for clue in visible_text:
            clue_compact = _compact_text(clue)
            if len(clue_compact) >= 4 and clue_compact in haystack_compact:
                matched_clues += 1
        if matched_clues > 0:
            score += min(matched_clues * 8.0, 16.0)
            match_reasons.append(f"{matched_clues} visible clue(s) matched address")

    # City/state/country corroboration (never claim "confirmed" for unverified providers)
    cand_city_vars = _city_variants(cand_city) if cand_city else []
    subreg_val = str((geocoded.get('osm_address') or {}).get('state_district') or '').strip()
    act_city_hay = _normalize_text(f"{act_city} {subreg_val} {act_addr}")
    if cand_city and any(v and re.search(rf'\b{re.escape(v)}\b', act_city_hay) for v in cand_city_vars):
        score += 14.0
        match_reasons.append(f"Locality matched ({act_city or cand_city})")
    elif cand_city and _normalize_text(cand_city) in {'hubli', 'hubballi'} and re.search(r'\bdharwad\b', act_city_hay):
        score += 10.0
        match_reasons.append(f"Hubli-Dharwad urban region matched ({act_city or subreg_val})")
    elif cand_city and act_city:
        score += 4.0
        match_reasons.append(f"Geocoded locality '{act_city}'")

    if cand_state and act_state:
        score += 8.0
    if cand_country and act_country:
        score += 6.0

    # Provider weight: Google Places/Geocoding higher trust than OSM Nominatim
    prov = geocoded.get('provider', '')
    if 'Google' in prov:
        score += 12.0
        match_reasons.append(f"Geographically verified via {prov}")
    else:
        score += 4.0
        match_reasons.append(f"Coordinate lookup via {prov} (unverified by Google Places)")

    return round(min(score, 98.0), 1), "; ".join(match_reasons)

CITY_SPELLING_EQUIV = [
    {'gadag', 'gadag betageri', 'gadag-betageri'},
    {'annigeri', 'annegiri'},
    {'hubli', 'hubballi', 'hubli dharwad', 'hubballi dharwad', 'hubli-dharwad', 'hubballi-dharwad'},
    {'panaji', 'panjim'},
    {'margao', 'madgaon'},
    {'lucknow', 'lakhnau'},
    {'bengaluru', 'bangalore'},
    {'mangaluru', 'mangalore'},
    {'mysuru', 'mysore'},
    {'belagavi', 'belgaum'},
    {'kalaburagi', 'gulbarga'},
    {'shivamogga', 'shimoga'},
    {'tumakuru', 'tumkur'},
    {'ballari', 'bellary'},
    {'vijayapura', 'bijapur'},
    {'mumbai', 'bombay'},
    {'kolkata', 'calcutta'},
    {'chennai', 'madras'},
    {'prayagraj', 'allahabad'},
    {'varanasi', 'benares'},
    {'gurugram', 'gurgaon'},
    {'kochi', 'cochin'},
    {'thiruvananthapuram', 'trivandrum'},
    {'puducherry', 'pondicherry'},
    {'vadodara', 'baroda'}
]

_AREA_BOUNDARY_CACHE = {}

def _haversine_km(lat1, lon1, lat2, lon2):
    """Compute great-circle distance in kilometers between two WGS-84 points."""
    r = 6371.0
    p1 = math.radians(float(lat1))
    p2 = math.radians(float(lat2))
    dp = math.radians(float(lat2) - float(lat1))
    dl = math.radians(float(lon2) - float(lon1))
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * (math.sin(dl / 2.0) ** 2)
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))

def _city_variants(city_text):
    raw = str(city_text or '').strip()
    if not raw:
        return []
    primary = raw.split(',')[0].strip()
    stripped = re.sub(r'\b(city|town|district|taluk|tehsil|municipality|municipal|corporation|urban|rural|subdivision)\b', ' ', primary, flags=re.IGNORECASE).strip()
    seeds = {_normalize_text(raw), _normalize_text(primary), _normalize_text(stripped)}
    variants = {s for s in seeds if s}
    for group in CITY_SPELLING_EQUIV:
        for base in list(variants):
            if base in group or any(g in base.split() for g in group):
                variants.update(group)
    return sorted(variants, key=len, reverse=True)

def _city_matches_result(city_filter, geo_result, area_boundary=None):
    """Verify whether a geocoded result's locality/address matches the user-specified area."""
    if not city_filter or not geo_result:
        return True
    variants = set(_city_variants(city_filter))
    if area_boundary and area_boundary.get("locality_names"):
        variants.update(area_boundary["locality_names"])
    variants = [v for v in variants if v]
    osm_addr = geo_result.get("osm_address") or {}
    osm_vals = " ".join(str(osm_addr.get(k) or '') for k in ('city', 'town', 'village', 'municipality', 'county', 'state_district', 'suburb'))
    hay = _normalize_text(f"{geo_result.get('city', '')} {geo_result.get('state', '')} {osm_vals} {geo_result.get('formatted_address', '')}")
    if not hay:
        return False
    return any(re.search(rf'\b{re.escape(v)}\b', hay) for v in variants)

def resolve_area_boundary(area_query):
    """
    Dynamically resolve the geographic coordinates, bounding box, and state/country metadata
    for any Indian state, UT, district, city, town, or village via Google Geocoding API
    (with Nominatim fallback). Rejects areas outside India.
    Never returns an area center as a photo's location; used strictly for boundary enforcement.
    """
    raw = str(area_query or '').strip()
    if not raw:
        return None
    cache_key = raw.lower()
    if cache_key in _AREA_BOUNDARY_CACHE:
        return _AREA_BOUNDARY_CACHE[cache_key]

    query_with_india = raw if re.search(r'\bindia\b', raw, re.IGNORECASE) else f"{raw}, India"
    results = _forward_geocode_google_list(query_with_india, max_results=5)
    if not results:
        results = _validate_with_google_places_list(query_with_india, max_results=5)
    if not results:
        results = _forward_geocode_nominatim_list(query_with_india, max_results=5)
    if not results:
        return None

    variants = set(_city_variants(raw))
    wants_district = bool(re.search(r'\b(district|taluk|tehsil|county|mandal)\b', raw, re.IGNORECASE))
    area_types = {
        'locality', 'administrative_area_level_1', 'administrative_area_level_2', 'administrative_area_level_3',
        'sublocality', 'postal_town', 'boundary', 'administrative', 'city', 'town', 'village', 'hamlet',
        'district', 'state', 'municipality', 'county', 'state_district', 'suburb', 'political'
    }
    non_area_road_types = {'route', 'street_address', 'premise', 'road', 'highway'}
    district_types = {'administrative_area_level_2', 'district', 'county', 'state_district', 'administrative'}
    settlement_types = {'locality', 'city', 'town', 'village', 'hamlet', 'postal_town', 'municipality'}

    scored = []
    for r in results:
        if not is_indian_location(r.get('latitude'), r.get('longitude'), r.get('country') or '', r.get('formatted_address') or ''):
            continue
        r_types = {str(t).lower() for t in (r.get('types') or [])}
        # Skip whole-country/continent or street-level roads when resolving sub-national area boundaries
        if ('country' in r_types or 'continent' in r_types) and not (r_types & area_types):
            continue
        if _normalize_text(r.get('place_name') or '') == 'india':
            continue
        if (r_types & non_area_road_types) and not (r_types & settlement_types) and not (r_types & district_types):
            continue
        score = 0.0
        if r.get('bounds'):
            score += 30.0
        if r_types & area_types:
            score += 25.0
        else:
            score -= 15.0
        if wants_district and (r_types & district_types):
            score += 14.0
        elif not wants_district and (r_types & settlement_types):
            score += 10.0
        elif 'administrative_area_level_1' in r_types or 'state' in r_types:
            score += 6.0

        pname_norm = _normalize_text(r.get('place_name') or r.get('city') or r.get('state') or '')
        if pname_norm in variants or any(v in pname_norm for v in variants):
            score += 22.0
        b = r.get('bounds')
        if b:
            span = max(abs(b['north'] - b['south']), abs(b['east'] - b['west']))
            if 0.03 <= span <= 8.0:
                score += 8.0
        scored.append((score, r))

    if not scored:
        return None
    scored.sort(key=lambda item: item[0], reverse=True)
    best = scored[0][1]

    c_lat = float(best['latitude'])
    c_lon = float(best['longitude'])
    if not is_indian_location(c_lat, c_lon, best.get('country') or '', best.get('formatted_address') or ''):
        return None

    raw_bounds = best.get('bounds')
    if raw_bounds:
        south = min(float(raw_bounds['south']), float(raw_bounds['north']))
        north = max(float(raw_bounds['south']), float(raw_bounds['north']))
        west = min(float(raw_bounds['west']), float(raw_bounds['east']))
        east = max(float(raw_bounds['west']), float(raw_bounds['east']))
    else:
        south, north = c_lat - 0.06, c_lat + 0.06
        west, east = c_lon - 0.06, c_lon + 0.06

    raw_lat_span = north - south
    raw_lon_span = east - west
    # OSM town nodes often ship tiny +/-0.02 deg boxes around centroid; expand to a realistic town radius while keeping real polygons intact
    is_point_box = (raw_lat_span < 0.08 and raw_lon_span < 0.08)
    eff_south = max(INDIA_GEO_BOUNDS["lat_min"], min(south, c_lat - 0.075) if is_point_box else south - 0.005)
    eff_north = min(INDIA_GEO_BOUNDS["lat_max"], max(north, c_lat + 0.075) if is_point_box else north + 0.005)
    eff_west = max(INDIA_GEO_BOUNDS["lon_min"], min(west, c_lon - 0.075) if is_point_box else west - 0.005)
    eff_east = min(INDIA_GEO_BOUNDS["lon_max"], max(east, c_lon + 0.075) if is_point_box else east + 0.005)

    locality_names = set(variants)
    for k in (best.get('place_name'), best.get('city'), best.get('state')):
        nk = _normalize_text(k)
        if nk and len(nk) >= 3:
            locality_names.add(nk)

    boundary_obj = {
        "query": raw,
        "center_lat": c_lat,
        "center_lon": c_lon,
        "bounds": {"south": eff_south, "north": eff_north, "west": eff_west, "east": eff_east},
        "raw_bounds": {"south": south, "north": north, "west": west, "east": east},
        "is_point_box": is_point_box,
        "state": best.get('state') or '',
        "country": best.get('country') or 'India',
        "locality_names": sorted(locality_names),
        "provider": best.get('provider') or 'Geocoding'
    }
    _AREA_BOUNDARY_CACHE[cache_key] = boundary_obj
    return boundary_obj

def _is_coordinate_in_area(lat, lon, area_boundary, geo_result=None, area_name='', check_poi_center=True):
    """Confirm coordinates fall inside the resolved area boundary and do not merely represent the city center."""
    if not area_boundary:
        return False, f"Geographical bounds could not be resolved for '{area_name}'."
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        return False, "Candidate is missing valid latitude/longitude coordinates."

    b = area_boundary["bounds"]
    in_box = (b["south"] <= lat_f <= b["north"]) and (b["west"] <= lon_f <= b["east"])
    if not in_box:
        return False, f"Coordinates ({lat_f:.4f}, {lon_f:.4f}) lie outside '{area_name}' boundary."

    c_lat = area_boundary["center_lat"]
    c_lon = area_boundary["center_lon"]
    if area_boundary.get("is_point_box") and _haversine_km(lat_f, lon_f, c_lat, c_lon) > 15.0:
        return False, f"Coordinates ({lat_f:.4f}, {lon_f:.4f}) exceed '{area_name}' boundary radius."

    if geo_result:
        if not _region_alignment_ok(area_boundary.get("state"), area_boundary.get("country"), geo_result.get("state"), geo_result.get("country")):
            return False, f"State/country mismatch with selected area '{area_name}'."
        if not _city_matches_result(area_name, geo_result, area_boundary=area_boundary):
            return False, f"Address '{geo_result.get('formatted_address', '')[:80]}' lies outside '{area_name}'."
        if check_poi_center:
            pname_norm = _normalize_text(geo_result.get("place_name") or '')
            area_tokens = set(_city_variants(area_name))
            if area_boundary.get("locality_names"):
                area_tokens.update(area_boundary["locality_names"])
            if pname_norm and pname_norm in area_tokens:
                return False, f"Rejected city-center coordinate '{geo_result.get('place_name')}' for '{area_name}'."
            if _haversine_km(lat_f, lon_f, c_lat, c_lon) < 0.06 and not _distinctive_tokens(geo_result.get("place_name") or ''):
                return False, f"Rejected generic coordinate near '{area_name}' center."

    return True, ""

def verify_and_rank_candidates(candidates, visible_text=None, city_explicitly_visible=False, city_filter='', deadline_ts=None, max_queries=6):
    """
    Evaluate multiple AI candidate places + regional queries across
    Google Places API, Google Maps Geocoding API, and OpenStreetMap Nominatim.
    When city_filter is set, resolves the area's boundary dynamically and strictly restricts
    all queries, coordinate verification, and returned results inside that boundary.
    """
    area_boundary = None
    if city_filter:
        area_boundary = resolve_area_boundary(city_filter)
        if not area_boundary:
            return None, [f"Could not resolve geographical boundaries for '{city_filter}'."], [], []

    best = None
    rejected_notes = []
    verified_pool = []
    seen_coords = set()
    query_cache = {}
    search_bounds = area_boundary["bounds"] if area_boundary else None

    def _rem_sec():
        return (deadline_ts - _time.monotonic()) if deadline_ts is not None else 20.0

    nom_timed_out_here = [False]

    def fetch_for_query(q, strict_bounded=False):
        cache_k = (q, strict_bounded)
        if cache_k in query_cache:
            return query_cache[cache_k]
        if deadline_ts is not None and _rem_sec() <= 1.2:
            return []
        results = []
        g_places = _validate_with_google_places_list(q, max_results=5, location_bounds=search_bounds if strict_bounded else None)
        if g_places:
            results.extend(g_places)
        if not results and _rem_sec() > 1.5:
            g_geo = _forward_geocode_google_list(q, max_results=5, location_bounds=search_bounds if strict_bounded else None)
            if g_geo:
                results.extend(g_geo)
        if not results and not nom_timed_out_here[0] and _rem_sec() > 2.2:
            before_cd = _NOMINATIM_COOLDOWN_UNTIL[0]
            _THREAD_LOCAL_GEO.deadline_ts = deadline_ts
            try:
                nom_res = _forward_geocode_nominatim_list(
                    q,
                    max_results=5,
                    location_bounds=search_bounds if strict_bounded else None,
                    strict_bounded=strict_bounded
                )
            finally:
                _THREAD_LOCAL_GEO.deadline_ts = None
            if not nom_res and _NOMINATIM_COOLDOWN_UNTIL[0] > before_cd:
                nom_timed_out_here[0] = True
            if nom_res:
                results.extend(nom_res)
        if not results and _rem_sec() > 1.8:
            _THREAD_LOCAL_GEO.deadline_ts = deadline_ts
            try:
                arc_res = _forward_geocode_arcgis_list(
                    q,
                    max_results=5,
                    location_bounds=search_bounds if strict_bounded else None
                )
            finally:
                _THREAD_LOCAL_GEO.deadline_ts = None
            if arc_res:
                results.extend(arc_res)
        query_cache[cache_k] = results
        return results

    seen_queries = set()
    live_query_count = 0
    max_live_queries = max(2, int(max_queries or 6))
    strong_auto_found = False

    # Build per-candidate query lists first, then interleave round-robin so top candidates
    # across multiple cities (e.g., Gadag, Hubli, Annigeri, Goa, Uttar Pradesh) are all tested.
    candidate_queues = []
    for cand in candidates:
        cand_name = str(cand.get('landmark') or cand.get('name') or cand.get('location_name') or '').strip()
        cand_city = str(cand.get('city') or '').strip()
        cand_state = str(cand.get('state') or '').strip()
        cand_country = str(cand.get('country') or '').strip()
        cand_street = str(cand.get('street_or_locality') or '').strip()
        cand_pin = str(cand.get('pin_code') or '').strip()
        extra_queries = [str(sq).strip() for sq in (cand.get('search_queries') or []) if str(sq).strip()]
        if not cand_name:
            continue
        if not city_filter and is_explicit_foreign_country(cand_country):
            rejected_notes.append(f"Rejected non-Indian candidate '{cand_name}' ({cand_country}).")
            continue

        name_variants = _generate_place_name_variants(cand_name)
        cand_alt_title = str(cand.get('name') or '').split(',')[0].strip()
        if cand_alt_title and cand_alt_title.lower() not in {v.lower() for v in name_variants}:
            name_variants = [cand_alt_title] + name_variants
        has_distinctive_cand = bool([t for t in _distinctive_tokens(cand_name) if len(t) >= 2]) or len(_compact_text(cand_name)) >= 6

        queries = []
        if city_filter:
            area_primary = city_filter.split(',')[0].strip()
            area_state = (area_boundary or {}).get('state', '')
            area_country = (area_boundary or {}).get('country') or 'India'
            for nv in name_variants:
                queries.append((f"{nv}, {area_primary}, India", nv, True, True))
                if cand_street and cand_street.lower() not in nv.lower():
                    queries.append((", ".join([p for p in [nv, cand_street, area_primary, area_country] if p]), nv, True, True))
                if area_state and area_state.lower() != area_primary.lower():
                    queries.append((", ".join([p for p in [nv, area_primary, area_state, area_country] if p]), nv, True, True))
                city_toks = set(_city_variants(area_primary)) | set(_city_variants(cand_city))
                core_tokens = [t for t in _distinctive_tokens(nv) if len(t) >= 5 and t not in city_toks]
                if core_tokens and nv == cand_name:
                    queries.append((f"{core_tokens[0]}, {area_primary}, India", nv, True, True))
        else:
            target_country = cand_country if not is_explicit_foreign_country(cand_country) and cand_country else "India"
            # Put concise "<variant>, <city>, India" queries first across variants so both Google Places and Nominatim hit fast
            for nv in name_variants:
                if cand_city:
                    queries.append((f"{nv}, {cand_city}, India", nv, True, False))
                elif cand_state:
                    queries.append((f"{nv}, {cand_state}, {target_country}", nv, False, False))
            for nv in name_variants[:2]:
                if cand_street and cand_street.lower() not in nv.lower():
                    queries.append((", ".join([p for p in [nv, cand_street, cand_city, cand_state, target_country] if p]), nv, True, False))
                specific_parts = [p for p in [nv, cand_city, cand_state, target_country] if p]
                queries.append((", ".join(specific_parts), nv, True, False))
                if cand_pin and cand_city and _PIN_CODE_RE.fullmatch(cand_pin):
                    queries.append((f"{nv}, {cand_city}, {cand_pin}, India", nv, True, False))
                if not city_explicitly_visible and cand_state:
                    queries.append((f"{nv}, {cand_state}, {target_country}", nv, False, False))
                if not city_explicitly_visible and not cand_state and has_distinctive_cand:
                    queries.append((f"{nv}, India", nv, False, False))

        # Include map/geocoder-clean AI search queries bounded to India / city_filter (skip visual adjectives)
        visual_noise_words = {'architecture', 'yellow building', 'white building', 'red building', 'facade', 'photo', 'color', 'gate photo'}
        for sq in extra_queries[:2]:
            sq_low = sq.lower()
            if any(nw in sq_low for nw in visual_noise_words):
                continue
            if city_filter:
                sq_india = sq if area_boundary and area_boundary['query'].split(',')[0].strip().lower() in sq.lower() else f"{sq}, {city_filter.split(',')[0].strip()}, India"
                queries.append((sq_india, name_variants[0], True, True))
            else:
                sq_india = sq if re.search(r'\bindia\b', sq, flags=re.IGNORECASE) else f"{sq}, India"
                queries.append((sq_india, name_variants[0], False, False))

        if queries:
            candidate_queues.append((cand, cand_name, cand_city, cand_state, cand_country, queries))

    interleaved_tasks = []
    max_q_len = max((len(q_info[5]) for q_info in candidate_queues), default=0)
    for qi in range(max_q_len):
        for cand_info in candidate_queues:
            if qi < len(cand_info[5]):
                q, q_label_nv, was_city_specific, strict_in_city = cand_info[5][qi]
                interleaved_tasks.append((cand_info[0], cand_info[1], cand_info[2], cand_info[3], cand_info[4], q, q_label_nv, was_city_specific, strict_in_city))

    for cand, cand_name, cand_city, cand_state, cand_country, q, q_label_nv, was_city_specific, strict_in_city in interleaved_tasks:
        if True:
            if not q or q.lower() in seen_queries:
                continue
            if live_query_count >= max_live_queries or strong_auto_found or (deadline_ts and _time.monotonic() >= deadline_ts):
                break
            seen_queries.add(q.lower())
            live_query_count += 1

            geo_results = fetch_for_query(q, strict_bounded=bool(city_filter))
            for geo in geo_results:
                # Strictly enforce India bounds and Indian country metadata on every candidate result
                if not is_indian_location(geo.get("latitude"), geo.get("longitude"), geo.get("country") or '', geo.get("formatted_address") or ''):
                    rejected_notes.append(f"{q}: Coordinates ({geo.get('latitude')}, {geo.get('longitude')}) fall outside India.")
                    continue

                if city_filter:
                    in_bounds, bounds_reason = _is_coordinate_in_area(
                        geo.get("latitude"),
                        geo.get("longitude"),
                        area_boundary,
                        geo_result=geo,
                        area_name=city_filter,
                        check_poi_center=True
                    )
                    if not in_bounds:
                        if bounds_reason:
                            rejected_notes.append(f"{q}: {bounds_reason}")
                        continue

                eval_cand = dict(cand)
                if strict_in_city and city_filter:
                    # Keep literal signage city only if it was visibly printed in the image; otherwise scope region to selected area
                    vis_compact = " ".join(_compact_text(vt) for vt in (visible_text or []))
                    printed_diff_city = (
                        city_explicitly_visible
                        and cand_city
                        and _compact_text(cand_city) in vis_compact
                        and not _city_matches_result(city_filter, {'city': cand_city, 'formatted_address': cand_city}, area_boundary=area_boundary)
                    )
                    if printed_diff_city:
                        rejected_notes.append(f"Visible signage explicitly specifies '{cand_city}', outside selected area '{city_filter}'.")
                        continue
                    is_state_filter = bool(
                        area_boundary
                        and area_boundary.get('state')
                        and _normalize_text(area_boundary['state']) in set(_city_variants(city_filter))
                    )
                    if not is_state_filter:
                        eval_cand['city'] = city_filter.split(',')[0].strip()
                    if area_boundary and area_boundary.get('state'):
                        eval_cand['state'] = area_boundary['state']
                    if area_boundary and area_boundary.get('country'):
                        eval_cand['country'] = area_boundary['country']

                match_score, reason = _score_candidate_match(
                    geo,
                    eval_cand,
                    visible_text=visible_text,
                    city_explicitly_visible=city_explicitly_visible
                )
                if match_score == 0.0 and q_label_nv and q_label_nv != cand_name:
                    alt_eval_cand = dict(eval_cand, landmark=q_label_nv, name=q_label_nv)
                    match_score, reason = _score_candidate_match(
                        geo,
                        alt_eval_cand,
                        visible_text=visible_text,
                        city_explicitly_visible=city_explicitly_visible
                    )
                google_verified = 'Google' in geo.get('provider', '')
                min_accept_score = 60.0 if google_verified else 66.0
                if match_score >= min_accept_score:
                    cand_conf = float(cand.get('confidence') or 75.0)
                    google_verified = 'Google' in geo.get('provider', '')
                    combined = match_score + (0.25 * min(cand_conf, 95.0)) + (4.0 if was_city_specific else 0.0)
                    if city_filter:
                        combined += 25.0

                    place_title = geo.get("place_name") or cand_name
                    dedup_key = (round(geo["latitude"], 4), round(geo["longitude"], 4), place_title.lower())
                    if dedup_key in seen_coords:
                        continue
                    seen_coords.add(dedup_key)

                    google_verified = 'Google' in geo.get('provider', '')
                    calibrated_cand_conf = round(
                        min(max(0.55 * cand_conf + (0.40 if google_verified else 0.30) * match_score, 58.0), 93.0 if google_verified else 76.0),
                        1
                    )
                    candidate_entry = {
                        "validated": True,
                        "latitude": geo["latitude"],
                        "longitude": geo["longitude"],
                        "place_name": place_title,
                        "formatted_address": geo.get("formatted_address", ""),
                        "city": geo.get("city") or cand_city,
                        "state": geo.get("state") or cand_state,
                        "country": geo.get("country") or cand_country,
                        "provider": geo.get("provider", "Geocoding Validation"),
                        "match_precision": "exact_place",
                        "google_verified": google_verified,
                        "in_target_city": True,
                        "outside_city_filter": False,
                        "evidence_score": match_score,
                        "confidence": calibrated_cand_conf,
                        "combined_rank": combined,
                        "match_reason": reason,
                        "google_place_details": geo.get("google_place_details"),
                        "candidate": eval_cand
                    }
                    verified_pool.append(candidate_entry)
                    if (google_verified or match_score >= 78.0) and match_score >= 76.0 and was_city_specific and (live_query_count >= min(2, len(candidate_queues)) or len(verified_pool) >= 2):
                        strong_auto_found = True
                elif reason:
                    rejected_notes.append(f"{q}: {reason}")

    if city_filter:
        in_city_candidates = sorted(verified_pool, key=lambda x: x["combined_rank"], reverse=True)
        outside_city_candidates = []
        best = in_city_candidates[0] if in_city_candidates else None
    else:
        verified_pool.sort(key=lambda x: x["combined_rank"], reverse=True)
        in_city_candidates = verified_pool
        outside_city_candidates = []
        best = verified_pool[0] if verified_pool else None

        # If city was NOT explicitly printed in image and top 2 verified matches in genuinely different
        # distant cities (>=15 km apart) tie closely in score, treat as ambiguous instead of picking arbitrarily.
        if best and not city_explicitly_visible and len(verified_pool) > 1:
            second = verified_pool[1]
            c1 = _normalize_text(best.get("city"))
            c2 = _normalize_text(second.get("city"))
            same_urban_area = False
            if c1 and c2:
                if c1 == c2 or c1 in c2 or c2 in c1:
                    same_urban_area = True
                elif any((c1 in grp and c2 in grp) for grp in CITY_SPELLING_EQUIV):
                    same_urban_area = True
            if not same_urban_area:
                dist_km = _haversine_km(best["latitude"], best["longitude"], second["latitude"], second["longitude"])
                if dist_km < 15.0:
                    same_urban_area = True
            if c1 and c2 and not same_urban_area and (best["combined_rank"] - second["combined_rank"]) < 3.5:
                if not (best.get("google_verified") and float(best.get("evidence_score") or 0.0) >= 68.0):
                    rejected_notes.insert(
                        0,
                        f"Ambiguous close matches across cities ('{best.get('place_name')}, {best.get('city')}' vs '{second.get('place_name')}, {second.get('city')}')."
                    )
                    best = None

    # Enrich winning Google Places result with reverse geocoding address only when address/city is missing
    if best and best.get("provider") == "Google Places API" and (not best.get("formatted_address") or not best.get("city")):
        geo_rev = reverse_geocode(best["latitude"], best["longitude"])
        if geo_rev:
            best["formatted_address"] = geo_rev.get("address") or best["formatted_address"]
            best["city"] = best["city"] or geo_rev.get("city", "")
            best["state"] = best["state"] or geo_rev.get("state", "")
            best["country"] = best["country"] or geo_rev.get("country", "")
            if geo_rev.get("provider") == "Google Maps Geocoding API":
                best["provider"] = "Google Places & Geocoding API"

    return best, rejected_notes[:5], in_city_candidates[:5], outside_city_candidates[:3]

def validate_candidate_place(location_name='', landmark='', city='', state='', country='', city_filter=''):
    """
    Validate a single candidate place using verify_and_rank_candidates
    so strict name and visual-evidence matching also applies to /api/validate-place.
    """
    cand = {
        "name": location_name or landmark,
        "landmark": landmark or location_name,
        "city": city,
        "state": state,
        "country": country,
        "confidence": 75
    }
    best, _, _, _ = verify_and_rank_candidates(
        [cand],
        visible_text=[landmark or location_name],
        city_explicitly_visible=False,
        city_filter=city_filter,
        deadline_ts=_time.monotonic() + 12.0,
        max_queries=4
    )
    return best

def _prepare_ai_image_bytes(pil_image, raw_bytes, mime_type):
    """
    Downscale large camera photos cleanly before Gemini Vision upload so readable
    signage stays sharp while preventing multi-megabyte socket write timeouts.
    """
    if not HAS_PIL or not pil_image:
        return raw_bytes, mime_type
    try:
        max_dim = max(pil_image.width, pil_image.height)
        if len(raw_bytes) <= 120 * 1024 and max_dim <= 1024:
            return raw_bytes, mime_type
        img_copy = pil_image.copy()
        if max_dim > 1024:
            img_copy.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
        if img_copy.mode not in ('RGB', 'L'):
            img_copy = img_copy.convert('RGB')
        compressed = b''
        for q_val in (82, 74):
            out_buf = io.BytesIO()
            img_copy.save(out_buf, format='JPEG', quality=q_val, optimize=True)
            compressed = out_buf.getvalue()
            if len(compressed) <= 130 * 1024:
                break
        if compressed and len(compressed) < len(raw_bytes):
            return compressed, 'image/jpeg'
    except Exception as e:
        sys.stderr.write(f"Image resize notice: {e}\n")
    return raw_bytes, mime_type

_GEMINI_MODEL_COOLDOWN = {}
_GEMINI_MODELS_CACHE = {"ts": 0.0, "key_tail": "", "models": []}
_GEMINI_PREFERRED_ORDER = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.1-flash-lite-preview",
    "gemini-flash-lite-latest",
    "gemini-3.5-flash",
    "gemini-3-flash-preview",
    "gemini-flash-latest"
]
_GEMINI_EXCLUDED_SUBSTRINGS = (
    "tts", "transcribe", "embedding", "imagen", "veo", "aqa",
    "robotics", "computer-use", "deep-research", "nano-banana",
    "omni", "-image", "gemini-2.5-", "lyria", "gemini-4-",
    "gemini-helium", "gemma", "antigravity"
)

def _is_gemini_auth_error(http_code, err_body):
    low = str(err_body or "").lower()
    if http_code == 401:
        return True
    if http_code == 400 and ("api_key_invalid" in low or "api key not valid" in low):
        return True
    if http_code == 403 and any(tok in low for tok in ("api_key_invalid", "api key not valid", "api_key_service_blocked", "permission_denied", "invalid authentication")):
        return True
    return False

def _discover_available_gemini_models(api_key):
    """
    Dynamically query active generateContent Gemini models available to this API key,
    cached for 10 minutes and ordered with fast Flash-Lite vision models first.
    Falls back cleanly to curated Flash-Lite models if model listing times out.
    """
    now_ts = _time.time()
    key_tail = api_key[-8:] if api_key else ""
    if (
        _GEMINI_MODELS_CACHE["models"]
        and _GEMINI_MODELS_CACHE["key_tail"] == key_tail
        and (now_ts - _GEMINI_MODELS_CACHE["ts"]) < 600.0
    ):
        return list(_GEMINI_MODELS_CACHE["models"]), None

    preferred = list(_GEMINI_PREFERRED_ORDER)
    custom_model = os.environ.get('GEMINI_MODEL', '').strip()
    if custom_model:
        preferred = [custom_model] + [m for m in preferred if m != custom_model]

    discovered = []
    try:
        list_req = urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/models",
            headers={'X-Goog-Api-Key': api_key},
            method='GET'
        )
        with urllib.request.urlopen(list_req, timeout=2.2) as resp:
            list_data = json.loads(resp.read().decode('utf-8'))
        for m in (list_data.get("models") or []):
            methods = m.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            m_name = str(m.get("name") or "").replace("models/", "").strip()
            low_name = m_name.lower()
            if not m_name or any(sub in low_name for sub in _GEMINI_EXCLUDED_SUBSTRINGS):
                continue
            if "flash" not in low_name and "pro" not in low_name:
                continue
            discovered.append(m_name)
    except urllib.error.HTTPError as he:
        err_body = he.read().decode('utf-8', errors='ignore')
        if _is_gemini_auth_error(he.code, err_body):
            return [], "The configured GEMINI_API_KEY in backend/.env is invalid or unauthorized."
        sys.stderr.write(f"Gemini model listing notice: HTTP {he.code}\n")
    except Exception as e:
        sys.stderr.write(f"Gemini model listing fallback: {_redact_api_keys(e)}\n")

    if discovered:
        rank_map = {m: idx for idx, m in enumerate(preferred)}
        ordered = [m for m in preferred if m in discovered]
        if len(ordered) < 3:
            for m in discovered:
                if m not in rank_map and "flash" in m.lower() and not any(x in m.lower() for x in ("lite-preview", "pro")):
                    ordered.append(m)
        final_models = ordered or preferred
    else:
        final_models = preferred

    _GEMINI_MODELS_CACHE.update({"ts": now_ts, "key_tail": key_tail, "models": final_models})
    return list(final_models), None

def _build_no_match_payload(error_code="NO_CITY_MATCH", city_filter="", candidates=None, visible_text=None, city_explicit=False, model_used="", source_type="AI_ESTIMATE", ai_visual_clues=None, ai_reasoning="", alternative_matches=None):
    """
    Consistent, strict no-match payload used across both automatic and city-filtered analysis:
    never leaks unverified locations, addresses, coordinates, guesses, or fabricated confidence scores.
    """
    return {
        "success": False,
        "status": "uncertain",
        "error": error_code,
        "message": "No reliable match found within the selected area.",
        "location_name": "",
        "landmark": "",
        "city": "",
        "state": "",
        "country": "",
        "address": "",
        "region": "",
        "latitude": None,
        "longitude": None,
        "confidence": None,
        "verified": False,
        "is_estimate": True,
        "match_precision": "unverified",
        "place_validated": False,
        "place_verified_by_google": False,
        "city_filter": city_filter or "",
        "city_candidates": [],
        "source_type": source_type,
        "verification_status": "AI_UNCERTAIN",
        "result_reason": "",
        "ai_reasoning": ai_reasoning if candidates else "",
        "ai_visual_clues": ai_visual_clues if candidates else [],
        "verification_facts": [],
        "visible_text": visible_text if candidates else [],
        "city_explicitly_visible": bool(city_explicit) if candidates else False,
        "candidates": candidates or [],
        "verification_notes": [],
        "model_used": model_used,
        "visual_evidence": ai_visual_clues if candidates else [],
        "visual_clues": ai_visual_clues if candidates else [],
        "alternative_matches": alternative_matches if candidates else []
    }

def call_gemini_vision(image_bytes, mime_type, api_key, city_filter='', deadline_ts=None):
    """
    Analyzes uploaded image using Google Gemini Vision API.
    Dynamically selects active vision models available to the configured API key.
    Supports optional city_filter as a search constraint (never treated as proof).
    Never invents exact GPS coordinates; returns structured candidates for
    independent Google Places & Geocoding validation.
    """
    if not _is_configured_key(api_key, min_len=20):
        return {
            "success": False,
            "status": "uncertain",
            "error": "INVALID_API_KEY",
            "city_filter": city_filter,
            "message": "GEMINI_API_KEY in backend/.env is missing or appears to be a placeholder.",
            "requires_key": True
        }

    available_models, auth_err = _discover_available_gemini_models(api_key)
    if auth_err:
        return {
            "success": False,
            "status": "uncertain",
            "error": "INVALID_API_KEY",
            "city_filter": city_filter,
            "message": auth_err,
            "requires_key": True
        }

    now_ts = _time.time()
    ready_models = []
    soft_cooled = []
    for m in available_models:
        cd = _GEMINI_MODEL_COOLDOWN.get(m)
        if isinstance(cd, dict):
            until_ts = float(cd.get("until") or 0.0)
            is_hard = bool(cd.get("hard"))
        else:
            until_ts = float(cd or 0.0)
            is_hard = False
        if now_ts >= until_ts:
            ready_models.append(m)
        elif not is_hard:
            soft_cooled.append(m)
    models = (ready_models + soft_cooled) or list(available_models)

    b64_image = base64.b64encode(image_bytes).decode('utf-8')

    city_constraint_note = ""
    if city_filter:
        city_constraint_note = (
            f"\nUSER GEOGRAPHICAL AREA FILTER: The user restricted the search to \"{city_filter}\" (city, town, or district).\n"
            f"- Treat \"{city_filter}\" strictly as a search filter boundary, NEVER as proof or city-center coordinates.\n"
            f"- Examine signage, building names, shops, temples, schools, roads, and landscape clues in the pixels.\n"
            f"- List 3-5 candidate venues STRICTLY INSIDE \"{city_filter}\" that genuinely match those visual clues.\n"
            f"- NEVER include places located outside \"{city_filter}\" in any field or in alternative_matches.\n"
            f"- If the photograph clearly depicts another city/location outside \"{city_filter}\" or no recognizable match exists inside \"{city_filter}\", set status=\"uncertain\", identified=false, and alternative_matches=[].\n"
        )

    prompt = (
        "You are an expert geographical intelligence, OCR, and OSINT computer vision system specialized STRICTLY in INDIA, covering ALL 28 Indian States and ALL 8 Union Territories — metropolitan cities, tier-2/3 towns, villages, districts, local shops/supermarkets, schools/colleges, offices, temples/churches/mosques, houses, streets/roads, highways, and landmarks.\n\n"
        f"{city_constraint_note}"
        "FIRST CHECK — IS THIS A RECOGNIZABLE LOCATION INSIDE INDIA?\n"
        "If the photograph is solid-colored, blank, abstract, blurry, purely generic indoor with zero signage/distinct surroundings, clearly shows a place OUTSIDE INDIA, or lacks recognizable Indian clues, "
        "return status=\"uncertain\", identified=false, country=\"\", confidence<=25, and empty location fields. NEVER invent landmarks or suggest places outside India.\n\n"
        "COMPREHENSIVE VISUAL + OCR ANALYSIS FOR ALL INDIAN PLACES (FAMOUS & ORDINARY):\n"
        "- Extract EVERY readable piece of permanent text (OCR): shop/supermarket/mart boards, business logos, school/college/office names, hospital/hotel signs, temple/church/mosque boards, street/road signs, milestones (NH/SH numbers), 6-digit Indian PIN codes (e.g., 582101), STD phone prefixes, and vehicle RTO state/district codes (e.g., KA-26, MH-12, TN-09).\n"
        "- Examine non-text visual clues carefully when signage is absent or partial: temple/church architectural styles (Dravidian, Chalukya, Hoysala, Nagara, Maratha, colonial, Kerala vernacular), civic infrastructure, road surfaces, rural village clusters, terrain/vegetation, hill/coastal cues, and local scripts (Devanagari, Kannada, Tamil, Telugu, Malayalam, Bengali, Gujarati, Gurmukhi, Odia, Assamese, Urdu, English).\n"
        "- Combine business/building names WITH street/locality, PIN code, or district clues into clean search queries.\n\n"
        "STRICT RULES:\n"
        "1. PERMANENT SIGNAGE vs WATERMARKS: Record permanent physical signage, shop boards, street/locality signs, PIN codes, and RTO/phone clues in visible_text. Treat social-media handles/photo watermarks only as weak hints.\n"
        "2. HONEST CITY & PLACE CERTAINTY: Set city_explicitly_visible=true ONLY if the city/town/village name is printed in the photo OR the landmark is nationally unmistakable. Otherwise set city_explicitly_visible=false and provide 3-5 realistic Indian candidates.\n"
        "3. EVERYDAY PLACES WELCOMED, GENERIC ROOMS REJECTED: Recognize local shops/businesses/streets/villages when visual or OCR clues clearly exist; only reject blurry/blank/generic walls with no identifying features.\n"
        "4. PAN-INDIA COVERAGE ACROSS ALL STATES, UTs, TOWNS & VILLAGES: Recognize places across Karnataka (including Gadag, Gadag-Betageri, Hubli/Hubballi, Annigeri, Dharwad, Mysuru, Bengaluru), Goa (Panaji, Old Goa, Margao, Mapusa, beaches/churches/forts), Uttar Pradesh (Agra, Lucknow, Varanasi, Ayodhya, Mathura, Prayagraj), and every Indian state/UT — read Kannada, Devanagari/Hindi, Konkani, Marathi, and English signage accurately and do NOT default to Bengaluru, Delhi, or Mumbai.\n"
        "5. INDIA-ONLY & NO INVENTED COORDINATES: Every candidate MUST have country=\"India\", and ALWAYS set latitude=null and longitude=null.\n\n"
        "Respond with a STRICT JSON object only (no markdown fences):\n"
        "If uncertain, outside India, or unidentifiable:\n"
        "{\n"
        '  "status": "uncertain",\n'
        '  "identified": false,\n'
        '  "city_explicitly_visible": false,\n'
        '  "landmark_type": "other",\n'
        '  "visible_text": [],\n'
        '  "street_or_locality": "",\n'
        '  "pin_code": "",\n'
        '  "search_queries": [],\n'
        '  "location_name": "Uncertain Location",\n'
        '  "landmark": "",\n'
        '  "city": "",\n'
        '  "state": "",\n'
        '  "country": "",\n'
        '  "latitude": null,\n'
        '  "longitude": null,\n'
        '  "confidence": 20,\n'
        '  "uncertainty_reason": "Clear explanation of why an Indian location cannot be reliably determined.",\n'
        '  "visual_evidence": ["Specific observation of what is visible and why it lacks Indian geographic proof"],\n'
        '  "alternative_matches": []\n'
        "}\n\n"
        "Or if a real-world place IN INDIA IS identifiable from visual/OCR evidence:\n"
        "{\n"
        '  "status": "identified",\n'
        '  "identified": true,\n'
        '  "city_explicitly_visible": false,\n'
        '  "landmark_type": "shop_business | college_school | temple_worship | office_civic | hospital_hotel | house_residential | street_road | village_locality | monument_tourist | nature_landscape | other",\n'
        '  "visible_text": ["Exact readable text on permanent signage, shop boards, milestones, or boards"],\n'
        '  "street_or_locality": "Road, street, layout, nagar, or village name if visible/known else empty",\n'
        '  "pin_code": "6-digit Indian PIN code if visible on signage else empty",\n'
        '  "search_queries": ["Exact Place Name, Street, City, India", "Official Place Name, City, India (map queries ONLY, no color/architecture descriptors)"],\n'
        '  "location_name": "Full place, shop, street, building, or landmark name",\n'
        '  "landmark": "Specific shop/business/college/temple/street/village name",\n'
        '  "city": "Most likely city, town, or village in India",\n'
        '  "state": "Indian State or Union Territory name",\n'
        '  "country": "India",\n'
        '  "latitude": null,\n'
        '  "longitude": null,\n'
        '  "confidence": 75,\n'
        '  "reasoning": "Concise explanation combining OCR text, surroundings, architecture, and any uncertainty.",\n'
        '  "visual_evidence": ["Concrete clue visible directly in the image"],\n'
        '  "uncertainty_reason": "",\n'
        '  "alternative_matches": [\n'
        '    {"name": "Candidate 1", "landmark": "Place/Shop/Street", "landmark_type": "other", "city": "City/Town A", "state": "State/UT", "country": "India", "confidence": 70, "reason": "Why plausible"},\n'
        '    {"name": "Candidate 2", "landmark": "Place/Shop/Street", "landmark_type": "other", "city": "City/Town B", "state": "State/UT", "country": "India", "confidence": 60, "reason": "Why also plausible"}\n'
        '  ]\n'
        "}"
    )

    payload = {
        "contents": [
            {
                "parts": [
                    {
                        "inline_data": {
                            "mime_type": mime_type or "image/jpeg",
                            "data": b64_image
                        }
                    },
                    {
                        "text": prompt
                    }
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.1,
            "response_mime_type": "application/json"
        }
    }

    attempt_errors = []
    saw_rate_limit = False
    gemini_start_ts = _time.monotonic()
    max_gemini_budget_sec = 30.0
    max_gemini_attempts = 5
    attempts_done = 0
    for model in models:
        elapsed_gemini = _time.monotonic() - gemini_start_ts
        remaining_budget = max_gemini_budget_sec - elapsed_gemini
        if deadline_ts is not None:
            remaining_budget = min(remaining_budget, (deadline_ts - 9.0) - _time.monotonic())
        if attempts_done >= max_gemini_attempts or remaining_budget <= 2.5:
            break
        attempts_done += 1
        req_timeout = min(9.5, max(4.5, remaining_budget))
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        req_headers = {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': api_key,
            'Connection': 'close'
        }
        try:
            req_data = json.dumps(payload).encode('utf-8')
            req = urllib.request.Request(
                url,
                data=req_data,
                headers=req_headers,
                method='POST'
            )
            with urllib.request.urlopen(req, timeout=req_timeout) as resp:
                resp_status = resp.status
                raw_body = resp.read().decode('utf-8')

            if resp_status == 200:
                if True:
                    parsed_resp = json.loads(raw_body)
                    candidates = parsed_resp.get('candidates', [])
                    if not candidates:
                        attempt_errors.append(f"{model}: empty response candidates")
                        continue
                    content_parts = candidates[0].get('content', {}).get('parts', [])
                    if not content_parts:
                        attempt_errors.append(f"{model}: missing response parts")
                        continue
                    text_response = content_parts[0].get('text', '').strip()
                    text_response = re.sub(r'^```(?:json)?\s*', '', text_response, flags=re.IGNORECASE)
                    text_response = re.sub(r'\s*```$', '', text_response)
                    try:
                        model_json = json.loads(text_response)
                    except json.JSONDecodeError as je:
                        attempt_errors.append(f"{model}: malformed JSON ({je})")
                        continue
                    if candidates:
                        if content_parts:

                            raw_status = str(model_json.get('status', '')).lower().strip()
                            is_identified = bool(model_json.get('identified', True)) and raw_status != 'uncertain'
                            raw_confidence = float(model_json.get('confidence', 0.0 if not is_identified else 78.0))
                            # AI visual guesses must never claim 100% confidence (reserved for verified sensor GPS)
                            confidence = round(min(max(raw_confidence, 0.0), 95.0), 1)
                            city = str(model_json.get('city', '')).strip()
                            state = str(model_json.get('state', '')).strip()
                            country = str(model_json.get('country', '')).strip()
                            landmark = str(model_json.get('landmark', '')).strip()
                            loc_name = str(model_json.get('location_name', landmark or 'Identified Place')).strip()
                            visible_text = [str(v).strip() for v in (model_json.get('visible_text') or []) if str(v).strip()]
                            city_explicit = bool(model_json.get('city_explicitly_visible', False))
                            landmark_type = str(model_json.get('landmark_type') or 'other').strip()
                            street_or_locality = str(model_json.get('street_or_locality') or '').strip()
                            pin_code = str(model_json.get('pin_code') or '').strip()
                            search_queries = [str(sq).strip() for sq in (model_json.get('search_queries') or []) if str(sq).strip()]
                            evidence = model_json.get('visual_evidence') or []
                            alternatives = model_json.get('alternative_matches') or []
                            reasoning = str(model_json.get('reasoning') or '').strip()
                            uncertainty_reason = str(model_json.get('uncertainty_reason') or model_json.get('message') or '').strip()

                            # Build ordered multi-candidate verification list (primary + alternatives)
                            primary_candidate = {
                                "name": loc_name,
                                "landmark": landmark or loc_name,
                                "landmark_type": landmark_type,
                                "street_or_locality": street_or_locality,
                                "pin_code": pin_code,
                                "search_queries": search_queries,
                                "city": city,
                                "state": state,
                                "country": country,
                                "confidence": confidence,
                                "reason": reasoning
                            }
                            candidate_pool = [primary_candidate]
                            for alt in alternatives:
                                if isinstance(alt, dict) and (alt.get('landmark') or alt.get('name')):
                                    candidate_pool.append(alt)

                            # Filter out placeholder names and foreign candidates (India-only service)
                            indian_cands = []
                            saw_foreign_cand = False
                            for c in candidate_pool:
                                cname = str(c.get('landmark') or c.get('name') or '').strip()
                                if not cname or _normalize_text(cname) in {'uncertain location', 'unknown'}:
                                    continue
                                if not city_filter and is_explicit_foreign_country(c.get('country') or ''):
                                    saw_foreign_cand = True
                                    continue
                                indian_cands.append(c)

                            candidate_pool = indian_cands
                            is_low_conf_uncertain = (not is_identified or confidence < 52 or (not loc_name and not city and not state))
                            if not candidate_pool:
                                return _build_no_match_payload(
                                    error_code="OUTSIDE_INDIA_NOT_SUPPORTED" if saw_foreign_cand else ("NO_CITY_MATCH" if city_filter else "LOCATION_UNCERTAIN"),
                                    city_filter=city_filter,
                                    candidates=[],
                                    model_used=model
                                )

                            # Verify ALL candidates across both geographical boundary & visual evidence checks
                            verify_deadline = deadline_ts if deadline_ts is not None else (_time.monotonic() + 18.0)
                            validated, verification_notes, in_city_matches, outside_city_matches = verify_and_rank_candidates(
                                candidate_pool,
                                visible_text=visible_text,
                                city_explicitly_visible=city_explicit,
                                city_filter=city_filter,
                                deadline_ts=verify_deadline
                            )

                            formatted_city_candidates = [
                                {
                                    "name": c["place_name"],
                                    "landmark": c["place_name"],
                                    "address": c["formatted_address"],
                                    "city": c["city"],
                                    "state": c["state"],
                                    "country": c["country"],
                                    "latitude": c["latitude"],
                                    "longitude": c["longitude"],
                                    "confidence": c["confidence"],
                                    "evidence": c["match_reason"],
                                    "provider": c["provider"],
                                    "verified": False,
                                    "googleVerified": bool(c.get("google_verified")),
                                    "googlePlaceDetails": c.get("google_place_details"),
                                    "inTargetCity": True
                                }
                                for c in in_city_matches
                            ]

                            if validated:
                                lat = validated["latitude"]
                                lon = validated["longitude"]
                                matched_cand = validated.get("candidate") or primary_candidate
                                resolved_place = validated.get("place_name") or matched_cand.get("landmark") or loc_name
                                final_city = validated.get("city") or matched_cand.get("city") or city
                                final_state = validated.get("state") or matched_cand.get("state") or state
                                final_country = validated.get("country") or matched_cand.get("country") or country or "India"
                                region = ", ".join(filter(None, [final_city, final_state, final_country])) or resolved_place
                                address = validated.get("formatted_address") or f"{resolved_place}, {region}"

                                within_india = is_indian_location(lat, lon, final_country, address)
                                if not within_india:
                                    return _build_no_match_payload(
                                        error_code="OUTSIDE_INDIA_NOT_SUPPORTED",
                                        city_filter=city_filter,
                                        candidates=[],
                                        visible_text=[],
                                        city_explicit=False,
                                        model_used=model
                                    )

                                google_verified = bool(validated.get("google_verified"))
                                provider_name = validated.get("provider", "Geocoding Validation")
                                ev_score = float(validated.get("evidence_score", 60.0))
                                cand_conf = float(matched_cand.get("confidence") or confidence)

                                if google_verified:
                                    calibrated_conf = round(min(max(0.55 * cand_conf + 0.40 * ev_score, 65.0), 93.0), 1)
                                    verification_status = "AI_ESTIMATE_VALIDATED_PLACE"
                                else:
                                    calibrated_conf = round(min(max(0.45 * cand_conf + 0.30 * ev_score, 52.0), 76.0), 1)
                                    verification_status = "AI_ESTIMATE_OSM_MATCH"

                                ai_visual_clues = [str(c).strip() for c in (evidence or []) if str(c).strip()]
                                if reasoning and reasoning not in ai_visual_clues:
                                    ai_visual_clues.append(f"AI Visual Assessment: {reasoning}")

                                verification_facts = [
                                    f"Provider: {provider_name}" + (" (Geographically Verified)" if google_verified else " (Coordinate Lookup — Unverified by Google Places)"),
                                    f"Boundary Check: Passed within {final_city or city_filter or 'India'} ({lat:.5f}, {lon:.5f})",
                                    f"Evidence Match: {validated.get('match_reason')}"
                                ]
                                reason_summary = f"{validated.get('match_reason')}."

                                display_name = resolved_place if (not final_city or final_city.lower() in resolved_place.lower()) else f"{resolved_place}, {final_city}"
                                indian_alternatives = [
                                    alt for alt in alternatives
                                    if isinstance(alt, dict) and not is_explicit_foreign_country(alt.get('country') or '')
                                ]
                                final_alternatives = [] if city_filter else indian_alternatives

                                return {
                                    "success": True,
                                    "status": "identified",
                                    "location_name": display_name,
                                    "landmark": resolved_place,
                                    "city": final_city,
                                    "state": final_state,
                                    "country": final_country,
                                    "address": address,
                                    "region": region,
                                    "latitude": lat,
                                    "longitude": lon,
                                    "altitude": None,
                                    "within_india": within_india,
                                    "confidence": calibrated_conf,
                                    "verified": False,
                                    "is_estimate": True,
                                    "match_precision": "exact_place",
                                    "place_validated": google_verified,
                                    "place_verified_by_google": google_verified,
                                    "validation_provider": provider_name,
                                    "source_type": "AI_ESTIMATE",
                                    "verification_status": verification_status,
                                    "result_reason": reason_summary,
                                    "ai_reasoning": reasoning,
                                    "ai_visual_clues": ai_visual_clues,
                                    "verification_facts": verification_facts,
                                    "city_filter": city_filter,
                                    "city_candidates": formatted_city_candidates if city_filter else [],
                                    "visible_text": visible_text,
                                    "city_explicitly_visible": city_explicit,
                                    "candidates": candidate_pool,
                                    "verification_notes": verification_notes,
                                    "google_place_details": validated.get("google_place_details"),
                                    "method": f"Gemini Vision AI + {provider_name}",
                                    "model_used": model,
                                    "visual_evidence": ai_visual_clues,
                                    "visual_clues": ai_visual_clues,
                                    "alternative_matches": final_alternatives
                                }

                            # No candidate passed both boundary validation and visual-evidence verification
                            no_match_clues = [str(c).strip() for c in (evidence or []) if str(c).strip()]
                            return _build_no_match_payload(
                                error_code="NO_CITY_MATCH" if city_filter else "INSUFFICIENT_VERIFICATION",
                                city_filter=city_filter,
                                candidates=candidate_pool,
                                visible_text=visible_text,
                                city_explicit=city_explicit,
                                model_used=model,
                                ai_visual_clues=no_match_clues,
                                ai_reasoning=reasoning,
                                alternative_matches=[]
                            )
        except urllib.error.HTTPError as he:
            err_body = he.read().decode('utf-8', errors='ignore')
            sys.stderr.write(f"Gemini API error ({model}): HTTP {he.code}: {_redact_api_keys(err_body[:240])}\n")
            if _is_gemini_auth_error(he.code, err_body):
                return {
                    "success": False,
                    "status": "uncertain",
                    "error": "INVALID_API_KEY",
                    "city_filter": city_filter,
                    "message": "The configured GEMINI_API_KEY in backend/.env is invalid or unauthorized.",
                    "requires_key": True
                }
            if he.code == 404:
                _GEMINI_MODEL_COOLDOWN[model] = {"until": _time.time() + 600, "hard": True}
                attempt_errors.append(f"{model}: HTTP 404")
                continue
            if he.code == 429:
                is_daily_limit = ('perday' in err_body.lower() or 'free_tier_requests' in err_body.lower())
                _GEMINI_MODEL_COOLDOWN[model] = {"until": _time.time() + (3600 if is_daily_limit else 25), "hard": is_daily_limit}
                saw_rate_limit = True
                attempt_errors.append(f"{model}: HTTP 429 ({'daily quota' if is_daily_limit else 'rate limit'})")
                continue
            if he.code in (500, 502, 503, 504):
                _GEMINI_MODEL_COOLDOWN[model] = {"until": _time.time() + 20, "hard": False}
            attempt_errors.append(f"{model}: HTTP {he.code}")
        except Exception as e:
            _reset_http_session()
            safe_err = _redact_api_keys(e)
            sys.stderr.write(f"Inference error ({model}): {safe_err}\n")
            if _is_host_unreachable_error(e):
                if _is_dns_error(e):
                    net_msg = (
                        "Unable to reach Google Gemini Vision API because DNS resolution failed for "
                        "generativelanguage.googleapis.com. Check your internet connection, DNS, or "
                        "VPN/firewall settings and try again."
                    )
                else:
                    net_msg = (
                        "Unable to connect to Google Gemini Vision API (generativelanguage.googleapis.com). "
                        "Check your internet connection or firewall/proxy settings and try again."
                    )
                return {
                    "success": False,
                    "status": "uncertain",
                    "error": "NETWORK_ERROR",
                    "city_filter": city_filter,
                    "message": net_msg
                }
            if 'timed out' in safe_err.lower():
                _GEMINI_MODEL_COOLDOWN[model] = {"until": _time.time() + 25, "hard": False}
                attempt_errors.append(f"{model}: Request timed out")
            else:
                attempt_errors.append(f"{model}: {safe_err}")

    if saw_rate_limit and attempt_errors and all('HTTP 429' in e for e in attempt_errors):
        return {
            "success": False,
            "status": "uncertain",
            "error": "RATE_LIMIT_EXCEEDED",
            "city_filter": city_filter,
            "message": "Gemini API quota limit reached across available models. Please wait and try again."
        }

    summary = "; ".join(attempt_errors[:3]) if attempt_errors else "No response returned from available Gemini models."
    return {
        "success": False,
        "status": "uncertain",
        "error": "INFERENCE_ERROR",
        "city_filter": city_filter,
        "message": f"Vision AI inference failed: {summary}"
    }


# Initialize Flask Application
app = Flask(__name__)

# Configure Cross-Origin Resource Sharing (CORS)
CORS(
    app,
    resources={r"/api/*": {"origins": "*"}},
    methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Gemini-Api-Key"]
)

@app.errorhandler(413)
def request_entity_too_large(error):
    return jsonify({
        "success": False,
        "error": "FILE_TOO_LARGE",
        "message": "Uploaded file exceeds the maximum limit of 15 MB."
    }), 413

@app.errorhandler(404)
def not_found(error):
    return jsonify({
        "success": False,
        "error": "ENDPOINT_NOT_FOUND",
        "message": "The requested API endpoint was not found."
    }), 404

@app.errorhandler(500)
def internal_error(error):
    return jsonify({
        "success": False,
        "error": "INTERNAL_SERVER_ERROR",
        "message": "An unexpected error occurred on the backend server."
    }), 500

@app.route('/api/config', methods=['GET'])
def public_client_config():
    """Return only public browser-side map keys (never expose server-only secrets)."""
    maps_js_key = os.environ.get('VITE_GOOGLE_MAPS_API_KEY', '').strip()
    places_js_key = (
        os.environ.get('VITE_GOOGLE_PLACES_API_KEY', '').strip() or maps_js_key
    )
    return jsonify({
        "google_maps_js_api_key": maps_js_key,
        "google_places_js_api_key": places_js_key
    }), 200

@app.route('/api/health', methods=['GET'])
def health_check():
    """Health check endpoint to inspect server status and API key configuration"""
    vision_key = get_vision_api_key(request)
    maps_key = get_google_maps_api_key()
    places_key = get_google_places_api_key()
    routes_key = get_google_routes_api_key()
    sb_url, sb_secret = get_supabase_config()
    has_vision_key = _is_configured_key(vision_key, min_len=20)
    has_maps_key = _is_configured_key(maps_key, min_len=20)
    has_places_key = _is_configured_key(places_key, min_len=20)
    has_routes_key = _is_configured_key(routes_key, min_len=20)
    has_supabase = bool(sb_url and _is_configured_key(sb_secret, min_len=15))

    return jsonify({
        "status": "online",
        "service": "GeoVision AI Flask Backend",
        "version": "3.3.0",
        "vision_api_configured": has_vision_key,
        "google_maps_configured": has_maps_key,
        "places_api_configured": has_places_key,
        "routes_api_configured": has_routes_key,
        "supabase_configured": has_supabase,
        "provider_diagnostics": {
            "gemini_models_discovered": len(_GEMINI_MODELS_CACHE.get("models") or []),
            "places_rest": _GOOGLE_PROVIDER_LAST_ERROR.get("places") or ("configured" if has_places_key else "missing"),
            "geocoding_rest": _GOOGLE_PROVIDER_LAST_ERROR.get("geocoding") or ("configured" if has_maps_key else "missing")
        },
        "supported_providers": [
            "Google Gemini Vision API",
            "Hardware EXIF WGS-84 Sensor",
            "Google Places API",
            "Google Maps Geocoding API",
            "Google Routes API",
            "OpenStreetMap Nominatim",
            "Supabase PostgreSQL"
        ],
        "timestamp": datetime.now(timezone.utc).isoformat()
    }), 200

@app.route('/api/analyze', methods=['POST'])
def analyze_image():
    """
    Main image geolocation analysis endpoint.
    1. Validates multipart/form-data upload (type and size)
    2. Validates image decode with Pillow
    3. Checks for genuine hardware camera EXIF GPS metadata
    4. If no GPS, runs multimodal Vision AI analysis via Google Gemini
    5. Returns structured JSON result with verification status and evidence
    """
    # Optional city constraint sent by "Search within a specific city" UI
    city_filter = str(request.form.get('city') or request.form.get('city_filter') or '').strip()

    # 1. Inspect image upload in multipart/form-data
    file = request.files.get('image') or request.files.get('file')
    if not file or not file.filename:
        return jsonify({
            "success": False,
            "error": "NO_FILE_UPLOADED",
            "message": "No image file provided in multipart/form-data payload. Please upload an image under field 'image'."
        }), 400

    filename = file.filename
    ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    if ext not in ALLOWED_EXTENSIONS:
        return jsonify({
            "success": False,
            "error": "INVALID_FILE_TYPE",
            "message": f"Unsupported file type (extension '.{ext}'). Allowed formats are JPG, JPEG, PNG, and WEBP."
        }), 400

    # 2. Read file bytes and check size
    file_bytes = file.read()
    if not file_bytes or len(file_bytes) == 0:
        return jsonify({
            "success": False,
            "error": "EMPTY_FILE",
            "message": "The uploaded file is empty (0 bytes)."
        }), 400

    if len(file_bytes) > MAX_FILE_SIZE_BYTES:
        return jsonify({
            "success": False,
            "error": "FILE_TOO_LARGE",
            "message": f"File size ({len(file_bytes) / (1024 * 1024):.1f} MB) exceeds maximum limit of 15 MB."
        }), 413

    # 3. Validate image integrity using Pillow
    pil_image = None
    if HAS_PIL:
        try:
            pil_image = Image.open(io.BytesIO(file_bytes))
            pil_image.verify()
            # Re-open after verify
            pil_image = Image.open(io.BytesIO(file_bytes))
        except Exception as e:
            return jsonify({
                "success": False,
                "error": "CORRUPT_IMAGE",
                "message": f"Uploaded file is corrupted or not a valid image: {str(e)}"
            }), 400

    mime_type = "image/jpeg"
    if pil_image and hasattr(pil_image, 'format') and pil_image.format:
        fmt = pil_image.format.lower()
        if fmt == 'png':
            mime_type = 'image/png'
        elif fmt == 'webp':
            mime_type = 'image/webp'
    elif ext in ['png', 'webp']:
        mime_type = f"image/{ext}"

    # 4. Check for genuine hardware EXIF GPS metadata in image
    gps, exif_status, exif_message = extract_exif_gps_with_status(pil_image)
    if gps and gps.get('latitude') is not None and gps.get('longitude') is not None:
        lat = gps['latitude']
        lon = gps['longitude']
        alt = gps.get('altitude')  # None when GPSAltitude tag is absent
        geo = reverse_geocode(lat, lon)

        if geo:
            location_name = geo.get('location_name') or "Verified Indian Location (EXIF GPS)"
            city = geo.get('city', '')
            state = geo.get('state', '')
            country = geo.get('country', '')
            region = geo.get('region', '') or f"{lat:.5f}, {lon:.5f}"
            address = geo.get('address', '') or f"{lat:.6f}, {lon:.6f}"
        else:
            location_name = "Verified Indian Location (EXIF GPS)"
            city = ''
            state = ''
            country = 'India' if is_within_india_bounds(lat, lon) else ''
            region = f"India ({lat:.5f}, {lon:.5f})"
            address = f"{lat:.6f}, {lon:.6f}"

        within_india = is_indian_location(lat, lon, country, address, require_country_when_known=bool(geo))
        if not within_india:
            no_match = _build_no_match_payload(
                error_code="OUTSIDE_INDIA_NOT_SUPPORTED",
                city_filter=city_filter,
                source_type="EXIF_GPS"
            )
            no_match["within_india"] = False
            no_match["exif_status"] = exif_status
            no_match["exif_message"] = exif_message
            no_match["verification_notes"] = ["Image EXIF GPS coordinates fall outside India."]
            return jsonify(no_match), 422

        country = country or 'India'
        geo_classification = 'Within India Geographic Bounds'

        evidence = [
            "Camera Optical Sensor Geotag Verified",
            f"Latitude Datum: {lat:.6f}°",
            f"Longitude Datum: {lon:.6f}°",
            "India Bounds Check: Within India"
        ]
        if alt is not None:
            evidence.append(f"Altitude Datum: {alt:.1f} m")

        if city_filter:
            exif_boundary = resolve_area_boundary(city_filter)
            in_area, area_reason = _is_coordinate_in_area(
                lat,
                lon,
                exif_boundary,
                geo_result={"city": city, "state": state, "country": country, "formatted_address": address},
                area_name=city_filter,
                check_poi_center=False
            )
            if not in_area:
                no_match = _build_no_match_payload(
                    error_code="NO_CITY_MATCH",
                    city_filter=city_filter,
                    source_type="EXIF_GPS"
                )
                no_match["within_india"] = True
                no_match["exif_status"] = exif_status
                no_match["exif_message"] = exif_message
                return jsonify(no_match), 422

        exif_google_details = None
        if location_name and not location_name.startswith("Verified Indian Location"):
            near_places = _validate_with_google_places_list(
                ", ".join(filter(None, [location_name, city, state, "India"])),
                max_results=1
            )
            if near_places and _haversine_km(lat, lon, near_places[0]["latitude"], near_places[0]["longitude"]) <= 2.0:
                exif_google_details = near_places[0].get("google_place_details")
        if not exif_google_details:
            near_places = _search_nearby_google_places(lat, lon, max_results=1, radius_meters=500)
            if near_places:
                exif_google_details = near_places[0].get("google_place_details")

        verification_facts = [
            "Provider: Hardware Camera EXIF GPS (WGS-84)",
            f"Coordinates: {lat:.6f}°, {lon:.6f}°" + (f" ({alt:.1f} m ASL)" if alt is not None else ""),
            "Boundary Verification: Within India Geographic Bounds"
            + (f"; inside selected area '{city_filter}'" if city_filter else "")
        ]
        ai_visual_clues = [
            item for item in evidence if not item.startswith("Camera Optical Sensor")
        ]

        return jsonify({
            "success": True,
            "status": "identified",
            "location_name": location_name,
            "landmark": location_name,
            "city": city,
            "state": state,
            "country": country,
            "address": address,
            "region": region,
            "latitude": lat,
            "longitude": lon,
            "altitude": alt,
            "within_india": within_india,
            "india_bounds": INDIA_GEO_BOUNDS,
            "geographic_classification": geo_classification,
            "exif_status": exif_status,
            "exif_message": exif_message,
            "confidence": 99.8,
            "verified": True,
            "is_estimate": False,
            "match_precision": "hardware_exif_gps",
            "place_validated": True,
            "place_verified_by_google": bool(exif_google_details or (geo and 'Google' in geo.get('provider', ''))),
            "google_place_details": exif_google_details,
            "validation_provider": "WGS-84 Hardware EXIF Sensor",
            "source_type": "EXIF_GPS",
            "verification_status": "VERIFIED_HARDWARE_GPS",
            "city_filter": city_filter,
            "city_candidates": [],
            "result_reason": "Coordinates extracted directly from camera EXIF GPS metadata.",
            "ai_visual_clues": ai_visual_clues,
            "verification_facts": verification_facts,
            "method": "Direct Hardware Sensor GPS Extraction (EXIF WGS-84)",
            "visual_evidence": evidence,
            "visual_clues": evidence,
            "alternative_matches": [],
            "metadata": {
                "filename": filename,
                "filesize": len(file_bytes),
                "width": pil_image.width if pil_image else None,
                "height": pil_image.height if pil_image else None,
                "format": pil_image.format if pil_image else ext.upper()
            }
        }), 200

    # 5. EXIF GPS absent or invalid -> Pass image directly to AI geolocation stage (never invent coordinates)
    api_key = get_vision_api_key(request)
    if not api_key:
        return jsonify({
            "success": False,
            "error": "MISSING_VISION_API_KEY",
            "message": f"{exif_message} Vision AI geolocation requires GEMINI_API_KEY to be configured in {_env_location_hint()}.",
            "requires_key": True,
            "exif_status": exif_status,
            "exif_message": exif_message
        }), 503

    analysis_deadline = _time.monotonic() + 41.0
    ai_bytes, ai_mime = _prepare_ai_image_bytes(pil_image, file_bytes, mime_type)
    ai_result = call_gemini_vision(ai_bytes, ai_mime, api_key, city_filter=city_filter, deadline_ts=analysis_deadline)
    ai_result["exif_status"] = exif_status
    ai_result["exif_message"] = exif_message

    if ai_result.get('success'):
        ai_within_india = is_indian_location(
            ai_result.get('latitude'),
            ai_result.get('longitude'),
            ai_result.get('country', ''),
            ai_result.get('address', '')
        )
        if not ai_within_india:
            no_match = _build_no_match_payload(
                error_code="OUTSIDE_INDIA_NOT_SUPPORTED",
                city_filter=city_filter,
                source_type="AI_ESTIMATE"
            )
            no_match["exif_status"] = exif_status
            no_match["exif_message"] = exif_message
            return jsonify(no_match), 422
        ai_result["within_india"] = True
        ai_result["india_bounds"] = INDIA_GEO_BOUNDS
        ai_result["geographic_classification"] = "Within India Geographic Bounds"

        if pil_image:
            ai_result["metadata"] = {
                "filename": filename,
                "filesize": len(file_bytes),
                "width": pil_image.width,
                "height": pil_image.height,
                "format": pil_image.format
            }

    status_code = 200
    if not ai_result.get('success'):
        if ai_result.get('error') in ['LOCATION_NOT_FOUND', 'LOCATION_UNCERTAIN', 'COORDINATES_UNVERIFIED', 'INSUFFICIENT_VERIFICATION', 'NO_CITY_MATCH', 'BOUNDS_VALIDATION_MISMATCH', 'OUTSIDE_INDIA_NOT_SUPPORTED']:
            status_code = 422
        elif ai_result.get('error') in ['INVALID_API_KEY', 'MISSING_VISION_API_KEY']:
            status_code = 401 if ai_result.get('error') == 'INVALID_API_KEY' else 503
        elif ai_result.get('error') == 'NETWORK_ERROR':
            status_code = 503
        elif ai_result.get('error') == 'RATE_LIMIT_EXCEEDED':
            status_code = 429
        else:
            status_code = 502

    return jsonify(ai_result), status_code

@app.route('/api/validate-place', methods=['POST'])
def validate_place_endpoint():
    """
    Validate an alternative candidate place using Google Places & Geocoding APIs
    and return independent coordinates without inventing coords.
    """
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({
            "success": False,
            "error": "INVALID_JSON_BODY",
            "message": "Request body must be valid JSON containing place/city/state/country."
        }), 400

    name = str(payload.get('name') or payload.get('location_name') or '').strip()
    landmark = str(payload.get('landmark') or name).strip()
    city = str(payload.get('city') or '').strip()
    state = str(payload.get('state') or '').strip()
    country = str(payload.get('country') or '').strip()

    city_filter = str(payload.get('city_filter') or '').strip()

    if not any([name, landmark, city, state]):
        return jsonify({
            "success": False,
            "error": "MISSING_PLACE_QUERY",
            "message": "Provide a landmark, place name, city, or state to validate."
        }), 400

    if not city_filter and is_explicit_foreign_country(country):
        return jsonify({
            "success": False,
            "error": "OUTSIDE_INDIA_NOT_SUPPORTED",
            "message": "Only locations within India are supported."
        }), 422

    validated = validate_candidate_place(
        location_name=name or landmark,
        landmark=landmark,
        city=city,
        state=state,
        country="India" if not country or is_explicit_foreign_country(country) else country,
        city_filter=city_filter
    )
    if not validated:
        return jsonify({
            "success": False,
            "error": "PLACE_NOT_VALIDATED",
            "message": "Candidate location could not be verified within India via Google Places/Geocoding."
        }), 404

    lat = validated['latitude']
    lon = validated['longitude']
    final_city = validated.get('city') or city
    final_state = validated.get('state') or state
    final_country = validated.get('country') or country or 'India'
    fmt_addr = validated.get('formatted_address') or ''
    within_india = is_indian_location(lat, lon, final_country, fmt_addr)
    if not within_india:
        return jsonify({
            "success": False,
            "error": "OUTSIDE_INDIA_NOT_SUPPORTED",
            "message": "Only locations within India are supported."
        }), 422
    resolved_place = validated.get('place_name') or landmark or name or 'Validated Candidate'
    display_name = resolved_place if (not final_city or final_city.lower() in resolved_place.lower()) else f"{resolved_place}, {final_city}"
    region = ", ".join(filter(None, [final_city, final_state, final_country])) or resolved_place

    google_verified = bool(validated.get('google_verified'))
    return jsonify({
        "success": True,
        "status": "identified",
        "location_name": display_name,
        "landmark": resolved_place,
        "city": final_city,
        "state": final_state,
        "country": final_country,
        "address": fmt_addr or region,
        "region": region,
        "latitude": lat,
        "longitude": lon,
        "altitude": None,
        "within_india": True,
        "geographic_classification": "Within India Geographic Bounds",
        "confidence": round(min(float(validated.get('confidence') or payload.get('confidence') or 72.0), 90.0 if google_verified else 76.0), 1),
        "verified": False,
        "is_estimate": True,
        "match_precision": validated.get('match_precision', 'exact_place'),
        "place_validated": google_verified,
        "place_verified_by_google": google_verified,
        "validation_provider": validated.get('provider', 'Geocoding'),
        "google_place_details": validated.get('google_place_details'),
        "source_type": "AI_ESTIMATE",
        "verification_status": "AI_ESTIMATE_VALIDATED_PLACE" if google_verified else "AI_ESTIMATE_OSM_MATCH",
        "result_reason": validated.get('match_reason') or f"Lookup via {validated.get('provider', 'Geocoding')}.",
        "method": f"Candidate Lookup via {validated.get('provider', 'Geocoding')}"
    }), 200

@app.route('/api/routes', methods=['POST'])
def compute_route_endpoint():
    """
    Calculate a route between origin and destination lat/lng coordinates
    using Google Routes API computeRoutes.
    """
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({
            "success": False,
            "error": "INVALID_JSON_BODY",
            "message": "Request body must be valid JSON containing 'origin' and 'destination' coordinates."
        }), 400

    origin = _parse_lat_lng(payload.get('origin'))
    destination = _parse_lat_lng(payload.get('destination'))
    if not origin or not destination:
        return jsonify({
            "success": False,
            "error": "INVALID_COORDINATES",
            "message": "Valid 'origin' and 'destination' objects with latitude (-90..90) and longitude (-180..180) are required."
        }), 400

    if abs(origin['latitude'] - destination['latitude']) < 1e-6 and abs(origin['longitude'] - destination['longitude']) < 1e-6:
        return jsonify({
            "success": False,
            "error": "IDENTICAL_COORDINATES",
            "message": "Origin and destination coordinates are identical. Pick a different starting point."
        }), 400

    travel_mode = payload.get('travelMode', 'DRIVE')
    result, status_code = compute_google_route(origin, destination, travel_mode)
    return jsonify(result), status_code

@app.route('/api/history', methods=['GET'])
def get_history_endpoint():
    """Fetch recent geolocation analyses from Supabase analysis_history table."""
    data, status, err = _supabase_request(
        'analysis_history?select=*&order=created_at.desc&limit=10',
        method='GET',
        timeout_sec=9,
        retry_on_timeout=False
    )
    if err is not None and 'timed out' in str(err).lower():
        data, status, err = _supabase_request(
            'analysis_history?select=id,created_at,image_name,image_size,location_name,landmark,city,state,country,region,formatted_address,latitude,longitude,altitude,within_india,verified,source_type,confidence_score,detection_method,visual_clues,alternative_matches&order=created_at.desc&limit=15',
            method='GET',
            timeout_sec=10,
            retry_on_timeout=True
        )
    if err is not None:
        return jsonify({
            "success": False,
            "error": "SUPABASE_FETCH_ERROR",
            "message": f"Failed to load history from Supabase: {err}"
        }), status if status >= 400 else 502

    items = [_supabase_row_to_history_item(row) for row in (data or [])]
    return jsonify({"success": True, "history": items}), 200

@app.route('/api/history', methods=['POST'])
def save_history_endpoint():
    """Save or update an analysis record in Supabase analysis_history table."""
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({
            "success": False,
            "error": "INVALID_JSON_BODY",
            "message": "Request body must be valid JSON analysis item."
        }), 400

    row = _history_item_to_supabase_row(payload)
    data, status, err = _supabase_request(
        'analysis_history?on_conflict=id',
        method='POST',
        body=row,
        extra_headers={"Prefer": "resolution=merge-duplicates,return=representation"}
    )
    if err is not None:
        return jsonify({
            "success": False,
            "error": "SUPABASE_SAVE_ERROR",
            "message": f"Failed to save history to Supabase: {err}"
        }), status if status >= 400 else 502

    saved_row = data[0] if isinstance(data, list) and data else row
    return jsonify({"success": True, "item": _supabase_row_to_history_item(saved_row)}), 201

@app.route('/api/history/<item_id>', methods=['DELETE'])
def delete_history_item_endpoint(item_id):
    """Delete a specific analysis history item from Supabase."""
    safe_id = urllib.parse.quote(item_id, safe='')
    _, status, err = _supabase_request(f'analysis_history?id=eq.{safe_id}', method='DELETE')
    if err is not None:
        return jsonify({
            "success": False,
            "error": "SUPABASE_DELETE_ERROR",
            "message": f"Failed to delete history item from Supabase: {err}"
        }), status if status >= 400 else 502
    return jsonify({"success": True, "deletedId": item_id}), 200

@app.route('/api/history', methods=['DELETE'])
def clear_history_endpoint():
    """Clear all saved analysis history records from Supabase."""
    _, status, err = _supabase_request('analysis_history?id=neq.__none__', method='DELETE')
    if err is not None:
        return jsonify({
            "success": False,
            "error": "SUPABASE_CLEAR_ERROR",
            "message": f"Failed to clear Supabase history: {err}"
        }), status if status >= 400 else 502
    return jsonify({"success": True}), 200

_LOCATION_CONTENTS_CACHE = {}

@app.route('/api/location-contents', methods=['POST'])
def location_contents_endpoint():
    """
    Fetch rich Google Places (New) location contents for any Indian city, town, or state
    (e.g., Gadag, Hubli, Annigeri, Goa, Uttar Pradesh) using server-side Google API keys.
    """
    payload = request.get_json(silent=True) or {}
    area_query = str(payload.get('areaQuery') or payload.get('area') or '').strip()
    search_query = str(payload.get('searchQuery') or payload.get('query') or '').strip()
    category = str(payload.get('category') or 'all').strip().lower()
    raw_lat = payload.get('latitude')
    raw_lng = payload.get('longitude')

    lat_f = None
    lng_f = None
    if raw_lat is not None and raw_lng is not None:
        try:
            cand_lat = float(raw_lat)
            cand_lng = float(raw_lng)
            if is_within_india_bounds(cand_lat, cand_lng):
                lat_f, lng_f = cand_lat, cand_lng
        except (TypeError, ValueError):
            pass

    if not area_query and lat_f is None:
        return jsonify({
            "success": False,
            "areaOverview": None,
            "places": [],
            "error": "Enter an Indian city, town, or state to load Google location contents."
        }), 400

    cache_key = (
        area_query.lower(),
        search_query.lower(),
        category,
        round(lat_f, 3) if lat_f is not None else None,
        round(lng_f, 3) if lng_f is not None else None
    )
    cached_entry = _LOCATION_CONTENTS_CACHE.get(cache_key)
    if cached_entry and (_time.time() - cached_entry["ts"]) < 300.0:
        return jsonify(cached_entry["payload"]), 200

    area_overview = None
    bounds_bias = None
    is_state_area = False
    if area_query:
        area_q = area_query if re.search(r'\bindia\b', area_query, re.IGNORECASE) else f"{area_query}, India"
        ov_items = _validate_with_google_places_list(area_q, max_results=1)
        if ov_items:
            ov = ov_items[0]
            area_overview = {
                "placeName": ov.get("place_name"),
                "formattedAddress": ov.get("formatted_address"),
                "latitude": ov.get("latitude"),
                "longitude": ov.get("longitude"),
                "city": ov.get("city"),
                "state": ov.get("state"),
                "country": ov.get("country"),
                "provider": ov.get("provider"),
                "googlePlaceDetails": ov.get("google_place_details")
            }
            ov_types = {str(t).lower() for t in (ov.get("types") or [])}
            is_state_area = (
                "administrative_area_level_1" in ov_types
                or (ov.get("state") and _normalize_text(ov.get("state")) == _normalize_text(area_query.split(",")[0]))
            )
            if not is_state_area:
                bounds_bias = {
                    "south": max(INDIA_GEO_BOUNDS["lat_min"], ov["latitude"] - 0.15),
                    "north": min(INDIA_GEO_BOUNDS["lat_max"], ov["latitude"] + 0.15),
                    "west": max(INDIA_GEO_BOUNDS["lon_min"], ov["longitude"] - 0.15),
                    "east": min(INDIA_GEO_BOUNDS["lon_max"], ov["longitude"] + 0.15)
                }

    if not bounds_bias and lat_f is not None and lng_f is not None:
        bounds_bias = {
            "south": max(INDIA_GEO_BOUNDS["lat_min"], lat_f - 0.12),
            "north": min(INDIA_GEO_BOUNDS["lat_max"], lat_f + 0.12),
            "west": max(INDIA_GEO_BOUNDS["lon_min"], lng_f - 0.12),
            "east": min(INDIA_GEO_BOUNDS["lon_max"], lng_f + 0.12)
        }

    category_queries = {
        "all": f"popular landmarks temples markets and attractions in {area_query}, India" if area_query else "",
        "landmarks": f"temples historical landmarks monuments and tourist spots in {area_query}, India" if area_query else "",
        "markets": f"supermarkets shopping markets restaurants and commercial places in {area_query}, India" if area_query else "",
        "civic": f"railway station bus stand schools colleges hospitals and offices in {area_query}, India" if area_query else ""
    }

    text_places = []
    if search_query:
        primary_area = area_query.split(',')[0].strip() if area_query else ''
        if primary_area and primary_area.lower() not in search_query.lower():
            scoped_q = f"{search_query}, {area_query}, India"
        else:
            scoped_q = search_query if re.search(r'\bindia\b', search_query, re.IGNORECASE) else f"{search_query}, India"
        text_places = _validate_with_google_places_list(scoped_q, max_results=10, location_bounds=bounds_bias)
    elif category != "nearby" and category_queries.get(category):
        text_places = _validate_with_google_places_list(category_queries[category], max_results=10, location_bounds=bounds_bias)

    nearby_places = []
    if lat_f is not None and lng_f is not None and (category in ("nearby", "all") or not area_query):
        nearby_places = _search_nearby_google_places(lat_f, lng_f, max_results=10, radius_meters=4000)
    elif not search_query and not is_state_area and area_overview and len(text_places) < 4:
        nearby_places = _search_nearby_google_places(
            area_overview["latitude"],
            area_overview["longitude"],
            max_results=10,
            radius_meters=5000
        )

    merged = []
    seen_ids = set()
    for item in [*text_places, *nearby_places]:
        details = item.get("google_place_details") or {}
        id_key = details.get("place_id") or f"{item['latitude']:.4f}_{item['longitude']:.4f}_{_normalize_text(item.get('place_name'))}"
        if id_key in seen_ids:
            continue
        seen_ids.add(id_key)
        merged.append({
            "placeName": item.get("place_name"),
            "formattedAddress": item.get("formatted_address"),
            "latitude": item.get("latitude"),
            "longitude": item.get("longitude"),
            "city": item.get("city"),
            "state": item.get("state"),
            "country": item.get("country"),
            "provider": item.get("provider"),
            "googlePlaceDetails": {
                "placeId": details.get("place_id", ""),
                "displayName": details.get("display_name", ""),
                "category": details.get("category", ""),
                "editorialSummary": details.get("editorial_summary", ""),
                "shortAddress": details.get("short_address", ""),
                "formattedAddress": details.get("formatted_address", ""),
                "rating": details.get("rating"),
                "userRatingCount": details.get("user_rating_count"),
                "googleMapsUri": details.get("google_maps_uri", ""),
                "websiteUri": details.get("website_uri", ""),
                "phone": details.get("phone", ""),
                "businessStatus": details.get("business_status", ""),
                "openingHours": details.get("opening_hours", []),
                "types": details.get("types", [])
            }
        })

    if not merged and not area_overview and _GOOGLE_PROVIDER_LAST_ERROR.get("places"):
        return jsonify({
            "success": False,
            "areaOverview": None,
            "places": [],
            "error": _GOOGLE_PROVIDER_LAST_ERROR.get("places")
        }), 502

    result_payload = {
        "success": bool(merged or area_overview),
        "areaOverview": area_overview,
        "places": merged[:12],
        "provider": "Google Places (New) API"
    }
    if result_payload["success"]:
        _LOCATION_CONTENTS_CACHE[cache_key] = {"ts": _time.time(), "payload": result_payload}

    return jsonify(result_payload), 200

def run():
    print(f"\n=======================================================")
    print(f" GeoVision AI Flask Geolocation Backend Running on port {PORT}")
    print(f" Providers: Google Gemini Vision AI, WGS-84 EXIF, Google Places/Geocoding/Routes, Supabase")
    print(f" Health Check: http://localhost:{PORT}/api/health")
    print(f" Analyze Route: http://localhost:{PORT}/api/analyze")
    print(f" Compute Route: http://localhost:{PORT}/api/routes")
    print(f" History Sync: http://localhost:{PORT}/api/history")
    print(f"=======================================================\n")
    def _warm_models_once():
        k = get_vision_api_key()
        if _is_configured_key(k, min_len=20):
            _discover_available_gemini_models(k)
    threading.Thread(target=_warm_models_once, daemon=True).start()
    app.run(host='0.0.0.0', port=PORT, debug=False)

if __name__ == '__main__':
    run()
