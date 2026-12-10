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

GENERIC_PLACE_WORDS = {
    'the', 'a', 'an', 'of', 'in', 'at', 'on', 'and', 'for', 'to', 'near', 'opp', 'opposite',
    'road', 'street', 'st', 'rd', 'avenue', 'ave', 'lane', 'nagar', 'layout', 'cross', 'main',
    'marg', 'circle', 'chowk', 'gate', 'bus', 'stand', 'branch', 'hall', 'bhavan', 'kendra',
    'city', 'town', 'village', 'district', 'taluk', 'state', 'india', 'mall', 'center', 'centre',
    'complex', 'building', 'college', 'school', 'university', 'institute', 'engineering',
    'temple', 'mandir', 'masjid', 'church', 'math', 'mutt', 'matha', 'fort', 'palace',
    'hospital', 'hotel', 'restaurant', 'cafe', 'store', 'shop', 'mart', 'station',
    'junction', 'bridge', 'park', 'garden', 'market', 'tower', 'plaza', 'sri', 'shri', 'new', 'old'
}

NON_POI_GEO_TYPES = {
    'locality', 'administrative', 'administrative_area_level_1', 'administrative_area_level_2',
    'sublocality', 'sublocality_level_1', 'neighborhood', 'route', 'highway', 'residential',
    'unclassified', 'tertiary', 'secondary', 'primary', 'street_address', 'postal_code', 'political'
}

POI_GEO_TYPES = {
    'point_of_interest', 'establishment', 'premise', 'university', 'mall', 'shopping_mall',
    'tourist_attraction', 'temple', 'hindu_temple', 'place_of_worship', 'college', 'school',
    'museum', 'monument', 'amenity', 'tourism', 'historic', 'building'
}

def _normalize_text(text):
    return re.sub(r'[^a-z0-9\s]+', ' ', str(text or '').lower()).strip()

def _compact_text(text):
    return re.sub(r'[^a-z0-9]+', '', str(text or '').lower())

def _distinctive_tokens(text):
    return [t for t in _normalize_text(text).split() if t and t not in GENERIC_PLACE_WORDS]

import time as _time
_GOOGLE_PROVIDER_BLOCKED_UNTIL = {"places": 0.0, "geocoding": 0.0}

def _validate_with_google_places_list(query_text, max_results=5, location_bounds=None):
    """Validate candidate places using Google Places API (New) text search."""
    places_key = get_google_places_api_key()
    if not places_key or not query_text or _time.time() < _GOOGLE_PROVIDER_BLOCKED_UNTIL["places"]:
        return []
    try:
        body_payload = {"textQuery": query_text, "maxResultCount": max_results}
        if isinstance(location_bounds, dict):
            s = location_bounds.get("south")
            w = location_bounds.get("west")
            n = location_bounds.get("north")
            e = location_bounds.get("east")
            if all(v is not None for v in (s, w, n, e)) and s < n and w < e and (n - s) <= 8.0 and (e - w) <= 8.0:
                body_payload["locationRestriction"] = {
                    "rectangle": {
                        "low": {"latitude": float(s), "longitude": float(w)},
                        "high": {"latitude": float(n), "longitude": float(e)}
                    }
                }
        req = urllib.request.Request(
            "https://places.googleapis.com/v1/places:searchText",
            data=json.dumps(body_payload).encode('utf-8'),
            headers={
                "Content-Type": "application/json",
                "X-Goog-Api-Key": places_key,
                "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.location,places.addressComponents,places.types"
            },
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=4) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode('utf-8'))
                out = []
                for p in (data.get("places") or []):
                    loc = p.get("location") or {}
                    lat = loc.get("latitude")
                    lon = loc.get("longitude")
                    if lat is None or lon is None:
                        continue
                    city, state, country = _parse_google_address_components(p.get("addressComponents"))
                    display_name = (p.get("displayName") or {}).get("text", "")
                    out.append({
                        "validated": True,
                        "latitude": round(float(lat), 6),
                        "longitude": round(float(lon), 6),
                        "place_name": display_name,
                        "formatted_address": p.get("formattedAddress", ""),
                        "city": city,
                        "state": state,
                        "country": country,
                        "types": p.get("types") or [],
                        "bounds": None,
                        "provider": "Google Places API"
                    })
                return out
    except urllib.error.HTTPError as he:
        err_body = he.read().decode('utf-8', errors='ignore')
        sys.stderr.write(f"Google Places API validation notice ({he.code}): {err_body[:180]}\n")
        if he.code in (401, 403):
            _GOOGLE_PROVIDER_BLOCKED_UNTIL["places"] = _time.time() + 300
    except Exception as e:
        sys.stderr.write(f"Google Places validation error: {e}\n")
    return []

def validate_with_google_places(query_text):
    """Validate a single candidate place using Google Places API (New) text search."""
    matches = _validate_with_google_places_list(query_text, max_results=1)
    return matches[0] if matches else None

def _forward_geocode_google_list(query_text, max_results=5, location_bounds=None):
    """Validate and geocode candidate places using Google Maps Geocoding API."""
    maps_key = get_google_maps_api_key()
    if not maps_key or not query_text or _time.time() < _GOOGLE_PROVIDER_BLOCKED_UNTIL["geocoding"]:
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
        url = f"https://maps.googleapis.com/maps/api/geocode/json?address={encoded_q}{bounds_param}&key={maps_key}"
        req = urllib.request.Request(url, headers={'User-Agent': 'GeoVision-AI-Backend/3.1'})
        with urllib.request.urlopen(req, timeout=4) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode('utf-8'))
                status = data.get('status')
                if status == 'OK' and data.get('results'):
                    out = []
                    for res in data['results'][:max_results]:
                        geom = res.get('geometry') or {}
                        loc = geom.get('location') or {}
                        lat = loc.get('lat')
                        lon = loc.get('lng')
                        if lat is None or lon is None:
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
                        city, state, country = _parse_google_address_components(res.get('address_components'))
                        addr_comps = res.get('address_components') or []
                        primary_name = addr_comps[0].get('long_name', '') if addr_comps else ''
                        out.append({
                            "validated": True,
                            "latitude": round(float(lat), 6),
                            "longitude": round(float(lon), 6),
                            "place_name": primary_name,
                            "formatted_address": res.get('formatted_address', ''),
                            "city": city,
                            "state": state,
                            "country": country,
                            "types": res.get('types') or [],
                            "bounds": bounds,
                            "provider": "Google Maps Geocoding API"
                        })
                    return out
                if status not in ('OK', 'ZERO_RESULTS'):
                    sys.stderr.write(f"Google Geocoding notice ({status}): {data.get('error_message', '')[:180]}\n")
                    if status == 'REQUEST_DENIED':
                        _GOOGLE_PROVIDER_BLOCKED_UNTIL["geocoding"] = _time.time() + 300
    except Exception as e:
        sys.stderr.write(f"Google forward geocode error: {e}\n")
    return []

def forward_geocode_google(query_text):
    """Validate and geocode a single candidate place using Google Maps Geocoding API."""
    matches = _forward_geocode_google_list(query_text, max_results=1)
    return matches[0] if matches else None

def _forward_geocode_nominatim_list(query_text, max_results=5, location_bounds=None, strict_bounded=False):
    """Fallback forward geocoding via OpenStreetMap Nominatim returning top candidate matches."""
    if not query_text:
        return []
    encoded_q = urllib.parse.quote(query_text)
    viewbox_param = ""
    if isinstance(location_bounds, dict):
        s = location_bounds.get("south")
        w = location_bounds.get("west")
        n = location_bounds.get("north")
        e = location_bounds.get("east")
        if all(v is not None for v in (s, w, n, e)):
            viewbox_param = f"&viewbox={w},{n},{e},{s}"
            if strict_bounded:
                viewbox_param += "&bounded=1"
    url = f"https://nominatim.openstreetmap.org/search?q={encoded_q}&format=jsonv2&addressdetails=1&limit={max_results}{viewbox_param}"
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'en',
        'Referer': 'https://www.openstreetmap.org/'
    }
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=8) as resp:
                if resp.status == 200:
                    results = json.loads(resp.read().decode('utf-8'))
                    out = []
                    if isinstance(results, list):
                        for r0 in results:
                            lat = r0.get('lat')
                            lon = r0.get('lon')
                            if lat is None or lon is None:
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
                            addr = r0.get('address') or {}
                            city = addr.get('city') or addr.get('town') or addr.get('village') or addr.get('state_district') or ''
                            state = addr.get('state') or addr.get('region') or ''
                            country = addr.get('country') or ''
                            r_type = r0.get('type') or r0.get('category') or ''
                            out.append({
                                "validated": True,
                                "latitude": round(float(lat), 6),
                                "longitude": round(float(lon), 6),
                                "place_name": r0.get('name') or '',
                                "formatted_address": r0.get('display_name', ''),
                                "city": city,
                                "state": state,
                                "country": country,
                                "osm_address": addr,
                                "types": [t for t in [r0.get('category'), r_type] if t],
                                "bounds": bounds,
                                "provider": "OpenStreetMap Nominatim"
                            })
                    return out
        except Exception as e:
            if attempt == 0 and 'timed out' in str(e).lower():
                continue
            sys.stderr.write(f"Nominatim forward geocode notice: {e}\n")
            break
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
        nc, ac = _normalize_text(cand_city), _normalize_text(act_city)
        if nc not in ac and ac not in nc and nc not in _normalize_text(act_addr):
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
        distinctive = _distinctive_tokens(cand_name)
        primary_phrase_hit = len(name_compact) >= 3 and name_compact in primary_compact

        # Reject roads, streets, postal codes, and generic administrative centers when looking for a specific venue/landmark
        is_non_poi = bool(act_types & NON_POI_GEO_TYPES) and not bool(act_types & POI_GEO_TYPES)
        if is_non_poi:
            return 0.0, f"Geocoder returned road/area ('{act_name or act_city}') rather than landmark '{cand_name}'."

        if primary_phrase_hit:
            score += 48.0
            match_reasons.append(f"Primary name match '{act_name or first_seg}'")
        elif distinctive:
            # Match distinctive tokens specifically against the geocoded place name (not outer street address)
            matched_primary = [t for t in distinctive if t in primary_tokens]
            ratio = len(matched_primary) / len(distinctive)
            if not matched_primary or (len(distinctive) > 1 and ratio < 0.5):
                return 0.0, f"Geocoded place '{act_name or first_seg}' did not match landmark name '{cand_name}'."
            score += 40.0 * ratio
            match_reasons.append(f"Place name match ({', '.join(matched_primary)})")
        else:
            if name_norm not in primary_norm:
                return 0.0, f"Place phrase '{cand_name}' missing in geocoded place '{act_name or first_seg}'."
            if cand_city and act_city and _normalize_text(cand_city) not in _normalize_text(act_addr):
                return 0.0, f"Generic landmark '{cand_name}' matched wrong city '{act_city}'."
            score += 34.0
            match_reasons.append(f"Phrase match '{cand_name}'")
    else:
        return 0.0, "Candidate lacks a specific landmark or venue name to verify."

    # Compare visual landmark category vs geocoded place types when available
    landmark_type = str(candidate.get('landmark_type') or '').lower().strip()
    if landmark_type and act_types:
        if landmark_type == 'temple_math' and bool(act_types & {'temple', 'hindu_temple', 'place_of_worship', 'amenity', 'historic'}):
            score += 6.0
        elif landmark_type == 'mall_commercial' and bool(act_types & {'mall', 'shopping_mall', 'store', 'department_store', 'shop'}):
            score += 6.0
        elif landmark_type == 'college_school' and bool(act_types & {'college', 'school', 'university'}):
            score += 6.0
        elif landmark_type == 'monument_fort' and bool(act_types & {'monument', 'tourist_attraction', 'historic', 'tourism', 'museum'}):
            score += 6.0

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

    # City/state/country corroboration
    if cand_city and act_city and (_normalize_text(cand_city) in _normalize_text(act_city) or _normalize_text(act_city) in _normalize_text(cand_city)):
        score += 14.0
        match_reasons.append(f"City confirmed ({act_city})")
    elif cand_city and act_city:
        score += 4.0
        match_reasons.append(f"Located in {act_city} (overriding uncertain city guess)")

    if cand_state and act_state:
        score += 8.0
    if cand_country and act_country:
        score += 6.0

    # Provider weight: Google Places/Geocoding higher trust than OSM Nominatim
    prov = geocoded.get('provider', '')
    if 'Google' in prov:
        score += 12.0
        match_reasons.append(f"Verified via {prov}")
    else:
        score += 4.0
        match_reasons.append(f"Matched via {prov}")

    return round(min(score, 98.0), 1), "; ".join(match_reasons)

CITY_SPELLING_EQUIV = [
    {'hubli', 'hubballi'},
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
    hay = _normalize_text(f"{geo_result.get('city', '')} {osm_vals} {geo_result.get('formatted_address', '')}")
    if not hay:
        return False
    return any(re.search(rf'\b{re.escape(v)}\b', hay) for v in variants)

def resolve_area_boundary(area_query):
    """
    Dynamically resolve the geographic coordinates, bounding box, and state/country metadata
    for any city, town, or district via Google Geocoding API (with Nominatim fallback).
    Never returns an area center as a photo's location; used strictly for boundary enforcement.
    """
    raw = str(area_query or '').strip()
    if not raw:
        return None
    cache_key = raw.lower()
    if cache_key in _AREA_BOUNDARY_CACHE:
        return _AREA_BOUNDARY_CACHE[cache_key]

    results = _forward_geocode_google_list(raw, max_results=5)
    if not results:
        results = _forward_geocode_nominatim_list(raw, max_results=5)
    if not results:
        return None

    variants = set(_city_variants(raw))
    wants_district = bool(re.search(r'\b(district|taluk|tehsil|county|mandal)\b', raw, re.IGNORECASE))
    area_types = {
        'locality', 'administrative_area_level_2', 'administrative_area_level_3', 'sublocality',
        'postal_town', 'boundary', 'administrative', 'city', 'town', 'village', 'district',
        'municipality', 'county', 'state_district', 'suburb', 'political'
    }
    district_types = {'administrative_area_level_2', 'district', 'county', 'state_district', 'administrative'}
    settlement_types = {'locality', 'city', 'town', 'village', 'postal_town', 'municipality'}

    scored = []
    for r in results:
        r_types = {str(t).lower() for t in (r.get('types') or [])}
        # Skip whole-country/continent features for sub-national city/town/district queries
        if ('country' in r_types or 'continent' in r_types) and not (r_types & area_types):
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

        pname_norm = _normalize_text(r.get('place_name') or r.get('city') or '')
        if pname_norm in variants or any(v in pname_norm for v in variants):
            score += 22.0
        b = r.get('bounds')
        if b:
            span = max(abs(b['north'] - b['south']), abs(b['east'] - b['west']))
            if 0.03 <= span <= 2.5:
                score += 8.0
        scored.append((score, r))

    if not scored:
        return None
    scored.sort(key=lambda item: item[0], reverse=True)
    best = scored[0][1]

    c_lat = float(best['latitude'])
    c_lon = float(best['longitude'])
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
    eff_south = min(south, c_lat - 0.075) if is_point_box else south - 0.005
    eff_north = max(north, c_lat + 0.075) if is_point_box else north + 0.005
    eff_west = min(west, c_lon - 0.075) if is_point_box else west - 0.005
    eff_east = max(east, c_lon + 0.075) if is_point_box else east + 0.005

    locality_names = set(variants)
    for k in (best.get('place_name'), best.get('city')):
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
        "country": best.get('country') or '',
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

def verify_and_rank_candidates(candidates, visible_text=None, city_explicitly_visible=False, city_filter=''):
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

    def fetch_for_query(q, strict_bounded=False):
        cache_k = (q, strict_bounded)
        if cache_k in query_cache:
            return query_cache[cache_k]
        results = []
        g_places = _validate_with_google_places_list(q, max_results=5, location_bounds=search_bounds if strict_bounded else None)
        if g_places:
            results.extend(g_places)
        g_geo = _forward_geocode_google_list(q, max_results=5, location_bounds=search_bounds if strict_bounded else None)
        if g_geo:
            results.extend(g_geo)
        if not results:
            results.extend(_forward_geocode_nominatim_list(
                q,
                max_results=5,
                location_bounds=search_bounds if strict_bounded else None,
                strict_bounded=strict_bounded
            ))
        query_cache[cache_k] = results
        return results

    seen_queries = set()
    for cand in candidates:
        cand_name = str(cand.get('landmark') or cand.get('name') or cand.get('location_name') or '').strip()
        cand_city = str(cand.get('city') or '').strip()
        cand_state = str(cand.get('state') or '').strip()
        cand_country = str(cand.get('country') or '').strip()
        if not cand_name:
            continue

        # Include generic Indian institution spelling alternates (e.g. Math <-> Mutt) when candidate contains them
        name_variants = [cand_name]
        if re.search(r'\bmatha?\b', cand_name, flags=re.IGNORECASE):
            name_variants.append(re.sub(r'\bmatha?\b', 'Mutt', cand_name, flags=re.IGNORECASE))
        elif re.search(r'\bmutt\b', cand_name, flags=re.IGNORECASE):
            name_variants.append(re.sub(r'\bmutt\b', 'Math', cand_name, flags=re.IGNORECASE))

        queries = []
        for nv in name_variants:
            if city_filter:
                area_primary = city_filter.split(',')[0].strip()
                area_state = (area_boundary or {}).get('state', '')
                area_country = (area_boundary or {}).get('country', '')
                constrained_parts = [p for p in [nv, area_primary, area_state, area_country] if p]
                queries.append((", ".join(constrained_parts), True, True))
                queries.append((f"{nv}, {city_filter}", True, True))
            else:
                specific_parts = [p for p in [nv, cand_city, cand_state, cand_country] if p]
                queries.append((", ".join(specific_parts), True, False))
                if not city_explicitly_visible and cand_city and (cand_state or cand_country):
                    unbiased_parts = [p for p in [nv, cand_state, cand_country] if p]
                    queries.append((", ".join(unbiased_parts), False, False))

        for q, was_city_specific, strict_in_city in queries:
            if not q or q.lower() in seen_queries:
                continue
            seen_queries.add(q.lower())

            geo_results = fetch_for_query(q, strict_bounded=bool(city_filter))
            for geo in geo_results:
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
                if match_score >= 60.0:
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

                    calibrated_cand_conf = round(
                        min(max(0.55 * cand_conf + (0.42 if google_verified else 0.32) * match_score, 58.0), 94.0 if google_verified else 82.0),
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
                        "candidate": eval_cand
                    }
                    verified_pool.append(candidate_entry)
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

        # If city was NOT explicitly printed in image and top 2 verified matches in different cities
        # tie closely in score, treat as ambiguous instead of picking one city arbitrarily
        if best and not city_explicitly_visible and len(verified_pool) > 1:
            second = verified_pool[1]
            c1 = _normalize_text(best.get("city"))
            c2 = _normalize_text(second.get("city"))
            if c1 and c2 and c1 != c2 and (best["combined_rank"] - second["combined_rank"]) < 3.5:
                rejected_notes.insert(
                    0,
                    f"Ambiguous close matches across cities ('{best.get('place_name')}, {best.get('city')}' vs '{second.get('place_name')}, {second.get('city')}')."
                )
                best = None

    # Enrich winning Google Places result with reverse geocoding address if needed
    if best and best.get("provider") == "Google Places API":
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
        city_filter=city_filter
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
        if len(raw_bytes) <= 450 * 1024 and max_dim <= 1400:
            return raw_bytes, mime_type
        img_copy = pil_image.copy()
        if max_dim > 1400:
            img_copy.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
        if img_copy.mode not in ('RGB', 'L'):
            img_copy = img_copy.convert('RGB')
        out_buf = io.BytesIO()
        img_copy.save(out_buf, format='JPEG', quality=85, optimize=True)
        compressed = out_buf.getvalue()
        if compressed and len(compressed) < len(raw_bytes):
            return compressed, 'image/jpeg'
    except Exception as e:
        sys.stderr.write(f"Image resize notice: {e}\n")
    return raw_bytes, mime_type

def call_gemini_vision(image_bytes, mime_type, api_key, city_filter=''):
    """
    Analyzes uploaded image using Google Gemini Vision API.
    Supports optional city_filter as a search constraint (never treated as proof).
    Never invents exact GPS coordinates; returns structured candidates for
    independent Google Places & Geocoding validation.
    """
    models = [
        "gemini-flash-latest",
        "gemini-3.1-flash-lite-preview",
        "gemini-3-flash-preview"
    ]
    custom_model = os.environ.get('GEMINI_MODEL', '').strip()
    if custom_model:
        models = [custom_model] + [m for m in models if m != custom_model]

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
        "You are an expert geographical intelligence and OSINT computer vision system covering ALL 28 Indian States and 8 Union Territories, plus landmarks worldwide.\n\n"
        f"{city_constraint_note}"
        "FIRST CHECK — CAN A REAL-WORLD PLACE BE IDENTIFIED?\n"
        "If the photograph is solid-colored, blank, abstract, blurry, generic indoor without distinct signage/landmarks, or lacks recognizable geographical clues, "
        "YOU MUST return status=\"uncertain\", identified=false, confidence<=25, and empty location fields. NEVER guess or hallucinate a landmark when no geographical features are visible in the pixels.\n\n"
        "IF GEOGRAPHICAL FEATURES ARE VISIBLE, examine:\n"
        "- Landmarks, temples, forts, palaces, bridges, memorials, buildings\n"
        "- Architectural styles (Indo-Islamic, Dravidian, Nagara, Rajput, colonial, vernacular hill/coastal)\n"
        "- Terrain & vegetation (Himalayas, Western Ghats, Thar Desert, backwaters, tea gardens, islands)\n"
        "- Signage, vehicle plates, road markings, and scripts (Devanagari, Tamil, Telugu, Kannada, Malayalam, Bengali, Gujarati, Gurmukhi, Odia, Assamese, Urdu, English, etc.)\n\n"
        "STRICT RULES:\n"
        "1. EXTRACT PERMANENT SIGNAGE vs WATERMARKS: List permanent physical signage, shop boards, mall/college/temple names, street/road signs, PIN codes, and scripts in visible_text. Treat social handles/photo watermarks (like @cityname) only as weak hints—do NOT pretend a watermark names the building.\n"
        "2. DO NOT FABRICATE CITY OR BUILDING CERTAINTY: Set city_explicitly_visible=true ONLY if the city/town name is printed on permanent signage OR the landmark is globally unmistakable. If ambiguous, set city_explicitly_visible=false, reflect realistic uncertainty in confidence (<75), and provide 3-5 candidate venues across plausible cities.\n"
        "3. GENERIC SCENES MUST BE UNCERTAIN: If the photograph shows a generic doorway, wall, street, interior, or tree without distinctive signage or unique landmark features, return status=\"uncertain\", identified=false, confidence<=40.\n"
        "4. PAN-INDIA COVERAGE WITHOUT FORCING: Consider all 28 Indian States and 8 Union Territories equally without defaulting to Bengaluru, Delhi, or Mumbai, and do not force India when clues point elsewhere.\n"
        "5. NEVER INVENT COORDINATES: Always set latitude and longitude to null.\n\n"
        "Respond with a STRICT JSON object only (no markdown fences):\n"
        "If uncertain or unidentifiable:\n"
        "{\n"
        '  "status": "uncertain",\n'
        '  "identified": false,\n'
        '  "city_explicitly_visible": false,\n'
        '  "landmark_type": "other",\n'
        '  "visible_text": [],\n'
        '  "location_name": "Uncertain Location",\n'
        '  "landmark": "",\n'
        '  "city": "",\n'
        '  "state": "",\n'
        '  "country": "",\n'
        '  "latitude": null,\n'
        '  "longitude": null,\n'
        '  "confidence": 20,\n'
        '  "uncertainty_reason": "Clear explanation of why the location cannot be reliably determined.",\n'
        '  "visual_evidence": ["Specific observation of what is visible and why it lacks geographic clues"],\n'
        '  "alternative_matches": []\n'
        "}\n\n"
        "Or if a real-world place IS identifiable from visible evidence:\n"
        "{\n"
        '  "status": "identified",\n'
        '  "identified": true,\n'
        '  "city_explicitly_visible": false,\n'
        '  "landmark_type": "temple_math | mall_commercial | college_school | monument_fort | street_market | nature_landscape | other",\n'
        '  "visible_text": ["Exact readable text on permanent signage or boards"],\n'
        '  "location_name": "Full place or landmark name",\n'
        '  "landmark": "Specific landmark, mall, college, temple, or shop name",\n'
        '  "city": "Most likely city, town, or village",\n'
        '  "state": "State or Union Territory / province name",\n'
        '  "country": "Country name",\n'
        '  "latitude": null,\n'
        '  "longitude": null,\n'
        '  "confidence": 75,\n'
        '  "reasoning": "Concise explanation of visual clues, landmark type, and any uncertainty.",\n'
        '  "visual_evidence": ["Concrete clue visible directly in the image"],\n'
        '  "uncertainty_reason": "",\n'
        '  "alternative_matches": [\n'
        '    {"name": "Candidate 1", "landmark": "Landmark", "landmark_type": "other", "city": "City A", "state": "State/UT", "country": "India", "confidence": 70, "reason": "Why plausible"},\n'
        '    {"name": "Candidate 2", "landmark": "Landmark", "landmark_type": "other", "city": "City B", "state": "State/UT", "country": "India", "confidence": 60, "reason": "Why also plausible"}\n'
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
            with urllib.request.urlopen(req, timeout=25) as resp:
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
                            visible_text = [str(v).strip() for v in (model_json.get('visible_text') or []) if str(v).strip()]
                            city_explicit = bool(model_json.get('city_explicitly_visible', False))
                            landmark_type = str(model_json.get('landmark_type') or 'other').strip()
                            evidence = model_json.get('visual_evidence') or []
                            alternatives = model_json.get('alternative_matches') or []
                            reasoning = str(model_json.get('reasoning') or '').strip()
                            uncertainty_reason = str(model_json.get('uncertainty_reason') or model_json.get('message') or '').strip()

                            # Build ordered multi-candidate verification list (primary + alternatives)
                            primary_candidate = {
                                "name": loc_name,
                                "landmark": landmark or loc_name,
                                "landmark_type": landmark_type,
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

                            # Filter out placeholder names when evaluating city-constrained clues
                            is_low_conf_uncertain = (not is_identified or confidence < 52 or (not loc_name and not city and not state))
                            if is_low_conf_uncertain and not city_filter:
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
                                    "confidence": min(confidence, 48.0),
                                    "verified": False,
                                    "is_estimate": True,
                                    "match_precision": "unverified",
                                    "visible_text": visible_text,
                                    "city_explicitly_visible": city_explicit,
                                    "candidates": candidate_pool,
                                    "result_reason": uncertainty_reason or "Visual clues are insufficient to reliably determine an exact location.",
                                    "source_type": "AI_ESTIMATE",
                                    "verification_status": "AI_UNCERTAIN",
                                    "visual_evidence": evidence,
                                    "visual_clues": evidence,
                                    "alternative_matches": alternatives
                                }

                            if is_low_conf_uncertain and city_filter:
                                candidate_pool = [
                                    c for c in candidate_pool
                                    if str(c.get('landmark') or c.get('name') or '').strip()
                                    and _normalize_text(c.get('landmark') or c.get('name')) not in {'uncertain location', 'unknown'}
                                ]
                                if not candidate_pool:
                                    return {
                                        "success": False,
                                        "status": "uncertain",
                                        "error": "NO_CITY_MATCH",
                                        "message": "No reliable match found within the selected area.",
                                        "location_name": "No Match in Selected Area",
                                        "landmark": "",
                                        "city": city_filter,
                                        "state": state,
                                        "country": country,
                                        "region": city_filter,
                                        "latitude": None,
                                        "longitude": None,
                                        "confidence": min(confidence, 45.0),
                                        "verified": False,
                                        "is_estimate": True,
                                        "match_precision": "unverified",
                                        "place_validated": False,
                                        "city_filter": city_filter,
                                        "city_candidates": [],
                                        "source_type": "AI_ESTIMATE",
                                        "verification_status": "AI_UNCERTAIN",
                                        "result_reason": uncertainty_reason or f"No verified landmark or venue matching the visual clues was found within the boundaries of {city_filter}.",
                                        "visible_text": visible_text,
                                        "city_explicitly_visible": city_explicit,
                                        "candidates": [],
                                        "model_used": model,
                                        "visual_evidence": evidence,
                                        "visual_clues": evidence,
                                        "alternative_matches": []
                                    }

                            # Verify ALL candidates and compare geocoded names/addresses against visual evidence
                            validated, verification_notes, in_city_matches, outside_city_matches = verify_and_rank_candidates(
                                candidate_pool,
                                visible_text=visible_text,
                                city_explicitly_visible=city_explicit,
                                city_filter=city_filter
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
                                final_country = validated.get("country") or matched_cand.get("country") or country
                                region = ", ".join(filter(None, [final_city, final_state, final_country])) or resolved_place
                                address = validated.get("formatted_address") or f"{resolved_place}, {region}"

                                within_india = is_within_india_bounds(lat, lon)
                                if final_country.lower() == 'india' and not within_india:
                                    return {
                                        "success": False,
                                        "status": "uncertain",
                                        "error": "BOUNDS_VALIDATION_MISMATCH",
                                        "message": "Candidate matched coordinates outside India's geographic bounds; returning uncertain result instead of a false location.",
                                        "location_name": resolved_place,
                                        "landmark": landmark,
                                        "city": final_city,
                                        "state": final_state,
                                        "country": final_country,
                                        "latitude": None,
                                        "longitude": None,
                                        "confidence": min(confidence, 45.0),
                                        "verified": False,
                                        "is_estimate": True,
                                        "match_precision": "unverified",
                                        "city_filter": city_filter,
                                        "city_candidates": [],
                                        "visible_text": visible_text,
                                        "candidates": candidate_pool,
                                        "verification_notes": verification_notes,
                                        "source_type": "AI_ESTIMATE",
                                        "verification_status": "AI_UNCERTAIN",
                                        "visual_evidence": evidence,
                                        "visual_clues": evidence,
                                        "alternative_matches": [] if city_filter else alternatives
                                    }

                                google_verified = bool(validated.get("google_verified"))
                                provider_name = validated.get("provider", "Geocoding Validation")
                                ev_score = float(validated.get("evidence_score", 60.0))
                                cand_conf = float(matched_cand.get("confidence") or confidence)

                                if google_verified:
                                    calibrated_conf = round(min(max(0.55 * cand_conf + 0.40 * ev_score, 65.0), 93.0), 1)
                                    verification_status = "AI_ESTIMATE_VALIDATED_PLACE"
                                    reason_summary = (
                                        f"{validated.get('match_reason')}. {reasoning or ''}"
                                    ).strip()
                                else:
                                    calibrated_conf = round(min(max(0.48 * cand_conf + 0.34 * ev_score, 55.0), 78.0), 1)
                                    verification_status = "AI_ESTIMATE_OSM_MATCH"
                                    reason_summary = (
                                        f"{validated.get('match_reason')} (unverified by Google Places/EXIF GPS). {reasoning or ''}"
                                    ).strip()

                                display_name = resolved_place if (not final_city or final_city.lower() in resolved_place.lower()) else f"{resolved_place}, {final_city}"

                                # Strictly suppress outside-city or unverified alternatives whenever a city/area filter is active
                                final_alternatives = [] if city_filter else alternatives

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
                                    "place_validated": True,
                                    "validation_provider": provider_name,
                                    "source_type": "AI_ESTIMATE",
                                    "verification_status": verification_status,
                                    "result_reason": reason_summary,
                                    "city_filter": city_filter,
                                    "city_candidates": formatted_city_candidates if city_filter else [],
                                    "visible_text": visible_text,
                                    "city_explicitly_visible": city_explicit,
                                    "candidates": candidate_pool,
                                    "verification_notes": verification_notes,
                                    "method": f"Gemini Vision AI + {provider_name}",
                                    "model_used": model,
                                    "visual_evidence": evidence,
                                    "visual_clues": evidence,
                                    "alternative_matches": final_alternatives
                                }

                            # If user entered a city filter and NO candidate inside that area verified
                            if city_filter:
                                return {
                                    "success": False,
                                    "status": "uncertain",
                                    "error": "NO_CITY_MATCH",
                                    "message": "No reliable match found within the selected area.",
                                    "location_name": "No Match in Selected Area",
                                    "landmark": "",
                                    "city": city_filter,
                                    "state": state,
                                    "country": country,
                                    "region": city_filter,
                                    "latitude": None,
                                    "longitude": None,
                                    "confidence": min(confidence, 45.0),
                                    "verified": False,
                                    "is_estimate": True,
                                    "match_precision": "unverified",
                                    "place_validated": False,
                                    "city_filter": city_filter,
                                    "city_candidates": [],
                                    "source_type": "AI_ESTIMATE",
                                    "verification_status": "AI_UNCERTAIN",
                                    "result_reason": reasoning or f"No verified landmark or venue matching the visual clues was found within the boundaries of {city_filter}.",
                                    "visible_text": visible_text,
                                    "city_explicitly_visible": city_explicit,
                                    "candidates": candidate_pool,
                                    "verification_notes": verification_notes,
                                    "model_used": model,
                                    "visual_evidence": evidence,
                                    "visual_clues": evidence,
                                    "alternative_matches": []
                                }

                            # No candidate passed visual-evidence + name verification -> return uncertain instead of inventing/wrong pin
                            region = ", ".join(filter(None, [city, state, country])) or loc_name
                            return {
                                "success": False,
                                "status": "uncertain",
                                "error": "INSUFFICIENT_VERIFICATION",
                                "message": (
                                    f"Visual clues suggest '{loc_name}' ({region}), but independent Google Places/Geocoding could not verify a matching place with those clues. Returning uncertain result instead of guessing coordinates."
                                ),
                                "location_name": loc_name,
                                "landmark": landmark,
                                "city": city,
                                "state": state,
                                "country": country,
                                "region": region,
                                "latitude": None,
                                "longitude": None,
                                "confidence": min(confidence, 49.0),
                                "verified": False,
                                "is_estimate": True,
                                "match_precision": "unverified",
                                "place_validated": False,
                                "source_type": "AI_ESTIMATE",
                                "verification_status": "AI_UNCERTAIN",
                                "result_reason": reasoning or "Geocoded candidates did not match the visible signage or landmark name in the photograph.",
                                "visible_text": visible_text,
                                "city_explicitly_visible": city_explicit,
                                "candidates": candidate_pool,
                                "verification_notes": verification_notes,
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
                return jsonify({
                    "success": False,
                    "status": "uncertain",
                    "error": "NO_CITY_MATCH",
                    "message": "No reliable match found within the selected area.",
                    "location_name": "No Match in Selected Area",
                    "landmark": "",
                    "city": city_filter,
                    "state": "",
                    "country": "",
                    "region": city_filter,
                    "latitude": None,
                    "longitude": None,
                    "altitude": None,
                    "within_india": within_india,
                    "exif_status": exif_status,
                    "exif_message": exif_message,
                    "confidence": 0.0,
                    "verified": False,
                    "is_estimate": True,
                    "match_precision": "unverified",
                    "place_validated": False,
                    "source_type": "EXIF_GPS",
                    "verification_status": "AI_UNCERTAIN",
                    "city_filter": city_filter,
                    "city_candidates": [],
                    "result_reason": (
                        f"Camera EXIF GPS coordinates ({lat:.5f}, {lon:.5f}) are located in '{city or region}', "
                        f"outside the boundaries of '{city_filter}'. {area_reason}"
                    ).strip(),
                    "visual_evidence": evidence,
                    "visual_clues": evidence,
                    "alternative_matches": []
                }), 422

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
            "city_filter": city_filter,
            "city_candidates": [],
            "result_reason": (
                "Coordinates were extracted directly from camera EXIF GPS metadata."
                if not city_filter
                else f"Verified camera EXIF GPS metadata falls within the selected area '{city_filter}'."
            ),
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

    ai_bytes, ai_mime = _prepare_ai_image_bytes(pil_image, file_bytes, mime_type)
    ai_result = call_gemini_vision(ai_bytes, ai_mime, api_key, city_filter=city_filter)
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
        if ai_result.get('error') in ['LOCATION_NOT_FOUND', 'LOCATION_UNCERTAIN', 'COORDINATES_UNVERIFIED', 'INSUFFICIENT_VERIFICATION', 'NO_CITY_MATCH', 'BOUNDS_VALIDATION_MISMATCH']:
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

    city_filter = str(payload.get('city_filter') or '').strip()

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
        country=country,
        city_filter=city_filter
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
    final_city = validated.get('city') or city
    final_state = validated.get('state') or state
    final_country = validated.get('country') or country
    resolved_place = validated.get('place_name') or landmark or name or 'Validated Candidate'
    display_name = resolved_place if (not final_city or final_city.lower() in resolved_place.lower()) else f"{resolved_place}, {final_city}"
    region = ", ".join(filter(None, [final_city, final_state, final_country])) or resolved_place

    return jsonify({
        "success": True,
        "status": "identified",
        "location_name": display_name,
        "landmark": resolved_place,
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
        "confidence": round(min(float(payload.get('confidence') or 72.0), 88.0), 1),
        "verified": False,
        "is_estimate": True,
        "match_precision": validated.get('match_precision', 'exact_place'),
        "place_validated": True,
        "validation_provider": validated.get('provider', 'Google Places / Geocoding'),
        "source_type": "AI_ESTIMATE",
        "verification_status": "AI_ESTIMATE_VALIDATED_PLACE" if validated.get('google_verified') else "AI_ESTIMATE_OSM_MATCH",
        "result_reason": validated.get('match_reason') or f"Candidate validated via {validated.get('provider', 'Geocoding')}.",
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
