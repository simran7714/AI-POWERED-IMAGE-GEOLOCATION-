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
import urllib.request
import urllib.parse
import urllib.error
from datetime import datetime, timezone
from flask import Flask, request, jsonify, make_response
from flask_cors import CORS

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

def get_vision_api_key(req=None):
    """Retrieve Gemini Vision API key strictly from GEMINI_API_KEY environment variable."""
    return os.environ.get('GEMINI_API_KEY', '').strip()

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

def _supabase_request(path, method='GET', body=None, extra_headers=None):
    """Execute an authenticated REST request against Supabase PostgREST."""
    base_url, secret_key = get_supabase_config()
    if not base_url or not secret_key:
        return None, 503, "Supabase is not configured on backend (.env)."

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
    req = urllib.request.Request(target_url, data=data_bytes, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode('utf-8')
            parsed = json.loads(raw) if raw.strip() else None
            return parsed, resp.status, None
    except urllib.error.HTTPError as he:
        err_raw = he.read().decode('utf-8', errors='ignore')
        sys.stderr.write(f"Supabase HTTP error ({he.code}): {err_raw[:240]}\n")
        return None, he.code, err_raw
    except Exception as e:
        sys.stderr.write(f"Supabase request exception: {e}\n")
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
        {"latitude": float(lat), "longitude": float(lon), "altitude": float(alt) if alt is not None else None}
        if lat is not None and lon is not None
        else None
    )
    within_india = bool(row.get('within_india', False))
    verified = bool(row.get('verified', False))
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
        "sourceType": row.get('source_type') or ('EXIF_GPS' if verified else 'AI_ESTIMATE'),
        "confidenceScore": (
            min(float(row.get('confidence_score')), 95.0)
            if (not verified and row.get('confidence_score') is not None)
            else (row.get('confidence_score') if row.get('confidence_score') is not None else 75)
        ),
        "detectionMethod": row.get('detection_method') or '',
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
            "message": "GOOGLE_ROUTES_API_KEY is not configured in backend/.env."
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
    """Reverse geocode using Google Maps Geocoding API if key is configured"""
    try:
        url = f"https://maps.googleapis.com/maps/api/geocode/json?latlng={lat},{lon}&key={api_key}"
        req = urllib.request.Request(url, headers={'User-Agent': 'GeoVision-AI-Backend/3.1'})
        with urllib.request.urlopen(req, timeout=6) as response:
            if response.status == 200:
                data = json.loads(response.read().decode('utf-8'))
                if data.get('status') == 'OK' and data.get('results'):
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
                        place_name = city or 'Verified Coordinate Location'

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
    except Exception as e:
        sys.stderr.write(f"Google reverse geocode error: {e}\n")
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

def validate_with_google_places(query_text):
    """Validate a candidate place using Google Places API (New) text search."""
    places_key = get_google_places_api_key()
    if not places_key or not query_text:
        return None
    try:
        req = urllib.request.Request(
            "https://places.googleapis.com/v1/places:searchText",
            data=json.dumps({"textQuery": query_text, "maxResultCount": 1}).encode('utf-8'),
            headers={
                "Content-Type": "application/json",
                "X-Goog-Api-Key": places_key,
                "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.location,places.addressComponents"
            },
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode('utf-8'))
                places = data.get("places") or []
                if places:
                    p = places[0]
                    loc = p.get("location") or {}
                    lat = loc.get("latitude")
                    lon = loc.get("longitude")
                    if lat is not None and lon is not None:
                        city, state, country = _parse_google_address_components(p.get("addressComponents"))
                        display_name = (p.get("displayName") or {}).get("text", "")
                        return {
                            "validated": True,
                            "latitude": round(float(lat), 6),
                            "longitude": round(float(lon), 6),
                            "place_name": display_name,
                            "formatted_address": p.get("formattedAddress", ""),
                            "city": city,
                            "state": state,
                            "country": country,
                            "provider": "Google Places API"
                        }
    except urllib.error.HTTPError as he:
        err_body = he.read().decode('utf-8', errors='ignore')
        sys.stderr.write(f"Google Places API validation notice ({he.code}): {err_body[:180]}\n")
    except Exception as e:
        sys.stderr.write(f"Google Places validation error: {e}\n")
    return None

def forward_geocode_google(query_text):
    """Validate and geocode a candidate place name using Google Maps Geocoding API."""
    maps_key = get_google_maps_api_key()
    if not maps_key or not query_text:
        return None
    try:
        encoded_q = urllib.parse.quote(query_text)
        url = f"https://maps.googleapis.com/maps/api/geocode/json?address={encoded_q}&key={maps_key}"
        req = urllib.request.Request(url, headers={'User-Agent': 'GeoVision-AI-Backend/3.1'})
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode('utf-8'))
                if data.get('status') == 'OK' and data.get('results'):
                    res = data['results'][0]
                    loc = (res.get('geometry') or {}).get('location') or {}
                    lat = loc.get('lat')
                    lon = loc.get('lng')
                    if lat is not None and lon is not None:
                        city, state, country = _parse_google_address_components(res.get('address_components'))
                        return {
                            "validated": True,
                            "latitude": round(float(lat), 6),
                            "longitude": round(float(lon), 6),
                            "place_name": "",
                            "formatted_address": res.get('formatted_address', ''),
                            "city": city,
                            "state": state,
                            "country": country,
                            "provider": "Google Maps Geocoding API"
                        }
    except Exception as e:
        sys.stderr.write(f"Google forward geocode error: {e}\n")
    return None

def forward_geocode_nominatim(query_text):
    """Fallback forward geocoding via OpenStreetMap Nominatim when Google APIs are unavailable/restricted."""
    if not query_text:
        return None
    try:
        encoded_q = urllib.parse.quote(query_text)
        url = f"https://nominatim.openstreetmap.org/search?q={encoded_q}&format=jsonv2&addressdetails=1&limit=1"
        headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept-Language': 'en',
            'Referer': 'https://www.openstreetmap.org/'
        }
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status == 200:
                results = json.loads(resp.read().decode('utf-8'))
                if isinstance(results, list) and results:
                    r0 = results[0]
                    lat = r0.get('lat')
                    lon = r0.get('lon')
                    if lat is not None and lon is not None:
                        addr = r0.get('address') or {}
                        city = addr.get('city') or addr.get('town') or addr.get('village') or addr.get('state_district') or ''
                        state = addr.get('state') or addr.get('region') or ''
                        country = addr.get('country') or ''
                        return {
                            "validated": True,
                            "latitude": round(float(lat), 6),
                            "longitude": round(float(lon), 6),
                            "place_name": r0.get('name') or '',
                            "formatted_address": r0.get('display_name', ''),
                            "city": city,
                            "state": state,
                            "country": country,
                            "provider": "OpenStreetMap Nominatim"
                        }
    except Exception as e:
        sys.stderr.write(f"Nominatim forward geocode notice: {e}\n")
    return None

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

def validate_candidate_place(location_name='', landmark='', city='', state='', country=''):
    """
    Independently validate an AI-identified candidate place using:
    1. Google Places API (New) to verify landmark & retrieve coordinates
    2. Google Geocoding API to retrieve address details / validate coordinates
    3. OpenStreetMap Nominatim fallback if Google keys have console restrictions
    Distinguishes exact place verification from city-level fallback and never invents coordinates.
    """
    primary_parts = []
    for part in [landmark or location_name, city, state, country]:
        p = str(part or '').strip()
        if p and p.lower() not in [x.lower() for x in primary_parts]:
            primary_parts.append(p)

    city_clean = str(city or '').strip().lower()
    place_clean = str(landmark or location_name or '').strip().lower()
    has_specific_place = bool(place_clean and place_clean != city_clean)

    query_plan = []
    if primary_parts:
        query_plan.append((", ".join(primary_parts), "exact_place" if has_specific_place else "city_fallback"))

    fallback_parts = [p for p in [city, state, country] if p and str(p).strip()]
    fallback_query = ", ".join(fallback_parts)
    if fallback_parts and all(q != fallback_query for q, _ in query_plan):
        query_plan.append((fallback_query, "city_fallback"))

    for q, match_precision in query_plan:
        # 1. Try Google Places API first
        places_res = validate_with_google_places(q)
        if places_res:
            geo_rev = reverse_geocode(places_res["latitude"], places_res["longitude"])
            if geo_rev:
                places_res["formatted_address"] = geo_rev.get("address") or places_res["formatted_address"]
                places_res["city"] = places_res["city"] or geo_rev.get("city", "")
                places_res["state"] = places_res["state"] or geo_rev.get("state", "")
                places_res["country"] = places_res["country"] or geo_rev.get("country", "")
                if geo_rev.get("provider") == "Google Maps Geocoding API":
                    places_res["provider"] = "Google Places & Geocoding API"
            if _region_alignment_ok(state, country, places_res.get("state"), places_res.get("country")):
                places_res["match_precision"] = match_precision
                places_res["google_verified"] = (match_precision == "exact_place")
                return places_res

        # 2. Try Google Maps Forward Geocoding API
        geo_res = forward_geocode_google(q)
        if geo_res and _region_alignment_ok(state, country, geo_res.get("state"), geo_res.get("country")):
            geo_res["match_precision"] = match_precision
            geo_res["google_verified"] = (match_precision == "exact_place")
            return geo_res

        # 3. Fallback to OpenStreetMap Nominatim forward search
        osm_res = forward_geocode_nominatim(q)
        if osm_res and _region_alignment_ok(state, country, osm_res.get("state"), osm_res.get("country")):
            osm_res["match_precision"] = match_precision
            osm_res["google_verified"] = False
            return osm_res

    return None

def call_gemini_vision(image_bytes, mime_type, api_key):
    """
    Analyzes uploaded image using Google Gemini Vision API.
    Prioritizes India (all 28 states and 8 union territories) without forcing India
    when evidence indicates another country.
    Never invents exact GPS coordinates; returns structured candidate data for
    independent Google Places & Geocoding validation.
    """
    models = [
        "gemini-3.1-flash-lite-preview",
        "gemini-flash-latest",
        "gemini-3-flash-preview"
    ]
    custom_model = os.environ.get('GEMINI_MODEL', '').strip()
    if custom_model:
        models = [custom_model] + [m for m in models if m != custom_model]

    b64_image = base64.b64encode(image_bytes).decode('utf-8')

    prompt = (
        "You are an expert geographical intelligence and OSINT computer vision system covering ALL 28 Indian States and 8 Union Territories, plus landmarks worldwide.\n\n"
        "FIRST CHECK — CAN A REAL-WORLD PLACE BE IDENTIFIED?\n"
        "If the photograph is solid-colored, blank, abstract, blurry, generic indoor without distinct signage/landmarks, or lacks recognizable geographical clues, "
        "YOU MUST return status=\"uncertain\", identified=false, confidence<=25, and empty location fields. NEVER guess or hallucinate a landmark when no geographical features are visible in the pixels.\n\n"
        "IF GEOGRAPHICAL FEATURES ARE VISIBLE, examine:\n"
        "- Landmarks, temples, forts, palaces, bridges, memorials, buildings\n"
        "- Architectural styles (Indo-Islamic, Dravidian, Nagara, Rajput, colonial, vernacular hill/coastal)\n"
        "- Terrain & vegetation (Himalayas, Western Ghats, Thar Desert, backwaters, tea gardens, islands)\n"
        "- Signage, vehicle plates, road markings, and scripts (Devanagari, Tamil, Telugu, Kannada, Malayalam, Bengali, Gujarati, Gurmukhi, Odia, Assamese, Urdu, English, etc.)\n\n"
        "STRICT RULES:\n"
        "1. PAN-INDIA COVERAGE: Consider all 28 Indian States and 8 Union Territories equally (never restrict guesses to Bengaluru, Delhi, or Mumbai).\n"
        "2. INDIA PRIORITY WITHOUT FORCING: Prioritize India for ambiguous clues compatible with India, but DO NOT force India if evidence points to another country.\n"
        "3. NEVER INVENT COORDINATES: Always set latitude and longitude to null.\n"
        "4. ALTERNATIVES: Include 2-4 plausible candidate places in alternative_matches if there is any ambiguity.\n\n"
        "Respond with a STRICT JSON object only (no markdown fences):\n"
        "If uncertain or unidentifiable:\n"
        "{\n"
        '  "status": "uncertain",\n'
        '  "identified": false,\n'
        '  "location_name": "Uncertain Location",\n'
        '  "landmark": "",\n'
        '  "city": "",\n'
        '  "state": "",\n'
        '  "country": "",\n'
        '  "latitude": null,\n'
        '  "longitude": null,\n'
        '  "confidence": 15,\n'
        '  "uncertainty_reason": "Clear explanation of why the location cannot be reliably determined.",\n'
        '  "visual_evidence": ["Specific observation of what is visible and why it lacks geographic clues"],\n'
        '  "alternative_matches": []\n'
        "}\n\n"
        "Or if a real-world place IS genuinely identifiable from visible evidence:\n"
        "{\n"
        '  "status": "identified",\n'
        '  "identified": true,\n'
        '  "location_name": "Full place or landmark name",\n'
        '  "landmark": "Specific landmark or structure name",\n'
        '  "city": "City, town, or village name",\n'
        '  "state": "State or Union Territory / province name",\n'
        '  "country": "Country name",\n'
        '  "latitude": null,\n'
        '  "longitude": null,\n'
        '  "confidence": 85,\n'
        '  "reasoning": "Concise explanation of why these visual clues identify this place and how certain it is.",\n'
        '  "visual_evidence": ["Concrete clue visible directly in the image"],\n'
        '  "uncertainty_reason": "",\n'
        '  "alternative_matches": [\n'
        '    {"name": "Candidate name", "landmark": "Landmark", "city": "City", "state": "State/UT", "country": "Country", "confidence": 65, "reason": "Why plausible"}\n'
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

    last_error = None
    for model in models:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
        try:
            req_data = json.dumps(payload).encode('utf-8')
            req = urllib.request.Request(
                url,
                data=req_data,
                headers={'Content-Type': 'application/json'},
                method='POST'
            )
            with urllib.request.urlopen(req, timeout=18) as resp:
                if resp.status == 200:
                    raw_body = resp.read().decode('utf-8')
                    parsed_resp = json.loads(raw_body)
                    candidates = parsed_resp.get('candidates', [])
                    if candidates:
                        content_parts = candidates[0].get('content', {}).get('parts', [])
                        if content_parts:
                            text_response = content_parts[0].get('text', '').strip()
                            text_response = re.sub(r'^```(?:json)?\s*', '', text_response, flags=re.IGNORECASE)
                            text_response = re.sub(r'\s*```$', '', text_response)
                            model_json = json.loads(text_response)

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
                            evidence = model_json.get('visual_evidence') or []
                            alternatives = model_json.get('alternative_matches') or []
                            reasoning = str(model_json.get('reasoning') or '').strip()
                            uncertainty_reason = str(model_json.get('uncertainty_reason') or model_json.get('message') or '').strip()

                            # Return explicit uncertain result when AI cannot reliably identify place
                            if not is_identified or confidence < 55 or (not loc_name and not city and not state):
                                return {
                                    "success": False,
                                    "status": "uncertain",
                                    "error": "LOCATION_UNCERTAIN",
                                    "message": uncertainty_reason or "Location could not be reliably determined from visual clues alone.",
                                    "location_name": loc_name or "Uncertain Location",
                                    "landmark": landmark,
                                    "city": city,
                                    "state": state,
                                    "country": country,
                                    "latitude": None,
                                    "longitude": None,
                                    "confidence": min(confidence, 54.0),
                                    "verified": False,
                                    "is_estimate": True,
                                    "match_precision": "unverified",
                                    "result_reason": uncertainty_reason or "Visual clues are insufficient to reliably determine an exact location.",
                                    "source_type": "AI_ESTIMATE",
                                    "verification_status": "AI_UNCERTAIN",
                                    "visual_evidence": evidence,
                                    "visual_clues": evidence,
                                    "alternative_matches": alternatives
                                }

                            # Independently validate candidate place via Google Places & Geocoding APIs
                            validated = validate_candidate_place(
                                location_name=loc_name,
                                landmark=landmark,
                                city=city,
                                state=state,
                                country=country
                            )

                            if validated:
                                lat = validated["latitude"]
                                lon = validated["longitude"]
                                final_city = city or validated.get("city", "")
                                final_state = state or validated.get("state", "")
                                final_country = country or validated.get("country", "")
                                region = ", ".join(filter(None, [final_city, final_state, final_country])) or loc_name
                                address = validated.get("formatted_address") or f"{loc_name}, {region}"

                                # Reject mismatch if AI claimed India but validated coords are outside India bounds
                                within_india = is_within_india_bounds(lat, lon)
                                if final_country.lower() == 'india' and not within_india:
                                    return {
                                        "success": False,
                                        "status": "uncertain",
                                        "error": "BOUNDS_VALIDATION_MISMATCH",
                                        "message": "Candidate matched coordinates outside India's geographic bounds; returning uncertain result instead of a false location.",
                                        "location_name": loc_name,
                                        "landmark": landmark,
                                        "city": final_city,
                                        "state": final_state,
                                        "country": final_country,
                                        "latitude": None,
                                        "longitude": None,
                                        "confidence": min(confidence, 45.0),
                                        "verified": False,
                                        "source_type": "AI_ESTIMATE",
                                        "verification_status": "AI_UNCERTAIN",
                                        "visual_evidence": evidence,
                                        "visual_clues": evidence,
                                        "alternative_matches": alternatives
                                    }

                                match_precision = validated.get("match_precision", "exact_place")
                                google_verified = bool(validated.get("google_verified"))
                                provider_name = validated.get("provider", "Geocoding Validation")

                                if match_precision == "city_fallback":
                                    capped_conf = min(confidence, 65.0)
                                    place_validated = False
                                    verification_status = "UNVERIFIED_CITY_ESTIMATE"
                                    reason_summary = reasoning or (
                                        f"Estimate only: visual clues suggest '{loc_name}', but exact landmark coordinates could not be confirmed; showing city-level coordinates for {region}."
                                    )
                                elif not google_verified:
                                    capped_conf = min(confidence, 85.0)
                                    place_validated = True
                                    verification_status = "AI_ESTIMATE_OSM_MATCH"
                                    reason_summary = reasoning or (
                                        f"Estimated from visual clues and matched via {provider_name} (unverified by Google Places/EXIF GPS)."
                                    )
                                else:
                                    capped_conf = min(confidence, 95.0)
                                    place_validated = True
                                    verification_status = "AI_ESTIMATE_VALIDATED_PLACE"
                                    reason_summary = reasoning or (
                                        f"Identified from visual clues and validated via {provider_name}."
                                    )

                                return {
                                    "success": True,
                                    "status": "uncertain" if capped_conf < 55 else "identified",
                                    "location_name": loc_name,
                                    "landmark": landmark or validated.get("place_name") or loc_name,
                                    "city": final_city,
                                    "state": final_state,
                                    "country": final_country,
                                    "address": address,
                                    "region": region,
                                    "latitude": lat,
                                    "longitude": lon,
                                    "altitude": None,
                                    "within_india": within_india,
                                    "confidence": round(capped_conf, 1),
                                    "verified": False,
                                    "is_estimate": True,
                                    "match_precision": match_precision,
                                    "place_validated": place_validated,
                                    "validation_provider": provider_name,
                                    "source_type": "AI_ESTIMATE",
                                    "verification_status": verification_status,
                                    "result_reason": reason_summary,
                                    "method": f"Gemini Vision AI + {provider_name}",
                                    "model_used": model,
                                    "visual_evidence": evidence,
                                    "visual_clues": evidence,
                                    "alternative_matches": alternatives
                                }

                            # Candidate identified by AI could not be independently supported with coordinates
                            region = ", ".join(filter(None, [city, state, country])) or loc_name
                            return {
                                "success": False,
                                "status": "uncertain",
                                "error": "COORDINATES_UNVERIFIED",
                                "message": f"AI identified '{loc_name}' ({region}), but independent Google Places/Geocoding validation could not confirm exact coordinates.",
                                "location_name": loc_name,
                                "landmark": landmark,
                                "city": city,
                                "state": state,
                                "country": country,
                                "region": region,
                                "latitude": None,
                                "longitude": None,
                                "confidence": min(confidence, 60.0),
                                "verified": False,
                                "is_estimate": True,
                                "match_precision": "unverified",
                                "place_validated": False,
                                "source_type": "AI_ESTIMATE",
                                "verification_status": "AI_UNCERTAIN",
                                "result_reason": reasoning or f"AI identified '{loc_name}' ({region}), but independent validation could not confirm exact coordinates.",
                                "model_used": model,
                                "visual_evidence": evidence,
                                "visual_clues": evidence,
                                "alternative_matches": alternatives
                            }
        except urllib.error.HTTPError as he:
            err_body = he.read().decode('utf-8', errors='ignore')
            last_error = f"HTTP {he.code}: {err_body}"
            sys.stderr.write(f"Gemini API error ({model}): {last_error}\n")
            if he.code == 400 and 'API_KEY_INVALID' in err_body:
                return {
                    "success": False,
                    "status": "uncertain",
                    "error": "INVALID_API_KEY",
                    "message": "The configured GEMINI_API_KEY in backend/.env is invalid.",
                    "requires_key": True
                }
            if he.code == 429:
                return {
                    "success": False,
                    "status": "uncertain",
                    "error": "RATE_LIMIT_EXCEEDED",
                    "message": "Gemini API rate limit exceeded. Please wait a moment and try again."
                }
        except Exception as e:
            last_error = str(e)
            sys.stderr.write(f"Inference error ({model}): {e}\n")

    return {
        "success": False,
        "status": "uncertain",
        "error": "INFERENCE_ERROR",
        "message": f"Vision AI inference failed across candidate models: {last_error}"
    }


# Initialize Flask Application
app = Flask(__name__)

# Configure Cross-Origin Resource Sharing (CORS)
CORS(app, resources={r"/api/*": {"origins": "*"}}, methods=["GET", "POST", "DELETE", "OPTIONS"])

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

@app.route('/api/health', methods=['GET'])
def health_check():
    """Health check endpoint to inspect server status and API key configuration"""
    vision_key = get_vision_api_key(request)
    maps_key = get_google_maps_api_key()
    places_key = get_google_places_api_key()
    routes_key = get_google_routes_api_key()
    sb_url, sb_secret = get_supabase_config()
    has_vision_key = bool(vision_key and len(vision_key) > 5)
    has_maps_key = bool(maps_key and len(maps_key) > 5)
    has_places_key = bool(places_key and len(places_key) > 5)
    has_routes_key = bool(routes_key and len(routes_key) > 5)
    has_supabase = bool(sb_url and sb_secret and len(sb_secret) > 10)

    return jsonify({
        "status": "online",
        "service": "GeoVision AI Flask Backend",
        "version": "3.3.0",
        "vision_api_configured": has_vision_key,
        "google_maps_configured": has_maps_key,
        "places_api_configured": has_places_key,
        "routes_api_configured": has_routes_key,
        "supabase_configured": has_supabase,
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
        within_india = is_within_india_bounds(lat, lon)
        geo = reverse_geocode(lat, lon)

        if geo:
            location_name = geo.get('location_name') or (
                "Verified Indian Location (EXIF GPS)" if within_india else "Verified International Location (EXIF GPS)"
            )
            city = geo.get('city', '')
            state = geo.get('state', '')
            country = geo.get('country', '')
            region = geo.get('region', '') or f"{lat:.5f}, {lon:.5f}"
            address = geo.get('address', '') or f"{lat:.6f}, {lon:.6f}"
        else:
            location_name = (
                "Verified Indian Location (EXIF GPS)"
                if within_india
                else "Verified Location (Outside India Bounds)"
            )
            city = ''
            state = ''
            country = 'India' if within_india else 'Outside India'
            region = f"India ({lat:.5f}, {lon:.5f})" if within_india else f"International ({lat:.5f}, {lon:.5f})"
            address = f"{lat:.6f}, {lon:.6f}"

        # Enforce India bounds guard before classifying as an Indian location
        if not within_india and country.strip().lower() == 'india':
            country = 'Outside India Geographic Bounds'
            geo_classification = 'Outside India Geographic Bounds'
        else:
            geo_classification = 'Within India Geographic Bounds' if within_india else 'Outside India Geographic Bounds'

        evidence = [
            "Camera Optical Sensor Geotag Verified",
            f"Latitude Datum: {lat:.6f}°",
            f"Longitude Datum: {lon:.6f}°",
            f"India Bounds Check: {'Within India' if within_india else 'Outside India'}"
        ]
        if alt is not None:
            evidence.append(f"Altitude Datum: {alt:.1f} m")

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
            "source_type": "EXIF_GPS",
            "verification_status": "VERIFIED_HARDWARE_GPS",
            "result_reason": "Coordinates were extracted directly from camera EXIF GPS metadata.",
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
            "message": f"{exif_message} Vision AI geolocation requires GEMINI_API_KEY to be configured in backend/.env.",
            "requires_key": True,
            "exif_status": exif_status,
            "exif_message": exif_message
        }), 503

    ai_result = call_gemini_vision(file_bytes, mime_type, api_key)
    ai_result["exif_status"] = exif_status
    ai_result["exif_message"] = exif_message

    if ai_result.get('success'):
        ai_within_india = is_within_india_bounds(ai_result.get('latitude'), ai_result.get('longitude'))
        ai_result["within_india"] = ai_within_india
        ai_result["india_bounds"] = INDIA_GEO_BOUNDS
        ai_result["geographic_classification"] = (
            "Within India Geographic Bounds" if ai_within_india else "Outside India Geographic Bounds"
        )
        if not ai_within_india and str(ai_result.get('country', '')).strip().lower() == 'india':
            ai_result["india_bounds_warning"] = "AI coordinates fall outside India's geographic bounds."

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
        if ai_result.get('error') in ['LOCATION_NOT_FOUND', 'LOCATION_UNCERTAIN', 'COORDINATES_UNVERIFIED', 'BOUNDS_VALIDATION_MISMATCH']:
            status_code = 422
        elif ai_result.get('error') in ['INVALID_API_KEY', 'MISSING_VISION_API_KEY']:
            status_code = 401 if ai_result.get('error') == 'INVALID_API_KEY' else 503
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

    if not any([name, landmark, city, state]):
        return jsonify({
            "success": False,
            "error": "MISSING_PLACE_QUERY",
            "message": "Provide a landmark, place name, city, or state to validate."
        }), 400

    validated = validate_candidate_place(
        location_name=name or landmark,
        landmark=landmark,
        city=city,
        state=state,
        country=country
    )
    if not validated:
        return jsonify({
            "success": False,
            "error": "PLACE_NOT_VALIDATED",
            "message": "Candidate location could not be verified with coordinates via Google Places/Geocoding."
        }), 404

    lat = validated['latitude']
    lon = validated['longitude']
    within_india = is_within_india_bounds(lat, lon)
    final_city = city or validated.get('city', '')
    final_state = state or validated.get('state', '')
    final_country = country or validated.get('country', '')
    region = ", ".join(filter(None, [final_city, final_state, final_country])) or name

    return jsonify({
        "success": True,
        "status": "identified",
        "location_name": name or validated.get('place_name') or 'Validated Candidate',
        "landmark": landmark or validated.get('place_name') or name,
        "city": final_city,
        "state": final_state,
        "country": final_country,
        "address": validated.get('formatted_address') or region,
        "region": region,
        "latitude": lat,
        "longitude": lon,
        "altitude": None,
        "within_india": within_india,
        "geographic_classification": "Within India Geographic Bounds" if within_india else "Outside India Geographic Bounds",
        "confidence": round(min(float(payload.get('confidence') or 72.0), 90.0), 1),
        "verified": False,
        "is_estimate": True,
        "match_precision": validated.get('match_precision', 'exact_place'),
        "place_validated": validated.get('match_precision') != 'city_fallback',
        "validation_provider": validated.get('provider', 'Google Places / Geocoding'),
        "source_type": "AI_ESTIMATE",
        "verification_status": "AI_ESTIMATE_VALIDATED_PLACE" if validated.get('google_verified') else "UNVERIFIED_CITY_ESTIMATE",
        "result_reason": f"Candidate validated via {validated.get('provider', 'Geocoding')}.",
        "method": f"Alternative Candidate Validated via {validated.get('provider', 'Geocoding')}"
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
    data, status, err = _supabase_request('analysis_history?select=*&order=created_at.desc&limit=25', method='GET')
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

def run():
    print(f"\n=======================================================")
    print(f" GeoVision AI Flask Geolocation Backend Running on port {PORT}")
    print(f" Providers: Google Gemini Vision AI, WGS-84 EXIF, Google Places/Geocoding/Routes, Supabase")
    print(f" Health Check: http://localhost:{PORT}/api/health")
    print(f" Analyze Route: http://localhost:{PORT}/api/analyze")
    print(f" Compute Route: http://localhost:{PORT}/api/routes")
    print(f" History Sync: http://localhost:{PORT}/api/history")
    print(f"=======================================================\n")
    app.run(host='0.0.0.0', port=PORT, debug=False)

if __name__ == '__main__':
    run()
