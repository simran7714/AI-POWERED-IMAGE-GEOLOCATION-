# AI-Powered Image Geolocation

> **"Upload an Image. Discover Its Location."**

An intelligence platform that allows users to upload a photograph of a place and identify its real-world location through EXIF metadata extraction, neural visual feature detection, and GIS mapping.

---

## Complete Workflow

```
Upload Image ──► Analyze Image ──► Identify Place ──► Retrieve Location ──► Display on Map ──► Get Directions
```

---

## Visual Design & Color Palette

Designed with a warm light and warm dark aesthetic:

### Light Mode Palette
- **Warm Ivory:** `#F7F5EF` (Primary background)
- **Soft Cream:** `#EEECE4` (Card & section backgrounds)
- **White:** `#FFFFFF` (Surface cards)
- **Charcoal Text:** `#252722` (High-contrast typography)
- **Sage Green:** `#82947C` (Primary active accent)
- **Muted Olive:** `#A6AA87` (Secondary accent)
- **Soft Grey:** `#D9D9D1` (Borders & dividers)

### Dark Mode Palette
- **Warm Charcoal:** `#242621` (Dark background)
- **Deep Graphite:** `#30332D` (Card & panel surface)
- **Soft Black:** `#1D1F1B` (Deep contrasts)
- **Warm White Text:** `#F4F2EA` (Typography)
- **Sage Green:** `#A2B49A` (Dark mode accent)
- **Muted Olive:** `#B5B48C` (Dark mode secondary)

*Strictly avoids dark navy blue, blue-heavy gradients, neon colors, and excessive purple.*

---

## System Architecture & Features

### 1. Sticky Navigation Bar
- Project branding: **GeoLocate AI** with radar compass icon
- Smooth navigation links: **Home**, **How It Works**, **Image Analysis**, **Map Explorer**
- Quick access to **Analysis History** (stored in `localStorage`)
- **Backend API Status indicator** (pings `/api/health` with live ping status)
- **Light / Dark Mode toggle** with persistent state across sessions
- **Get Started** call-to-action button
- Mobile responsive hamburger menu

### 2. Hero / Landing Section
- Main Heading: *"Discover the Real-World Location Behind Every Image."*
- Tagline & Description with dual CTA buttons
- Technical feature badges (*EXIF Extraction*, *Visual Clue Analysis*, *WGS-84 Coordinates*, *Interactive Routing*)
- Geographical HUD with radar sweep cone, topographical contours, WGS-84 datum indicator, and subtle interface status cards

### 3. How It Works Section
Five connected step cards:
1. **Step 1 — Upload Image:** Upload a photograph of a real-world place.
2. **Step 2 — AI Image Analysis:** The system examines visual features, landmarks, signboards, architecture and other available clues.
3. **Step 3 — Place Identification:** The system searches for a matching landmark or possible real-world place.
4. **Step 4 — Location Retrieval:** Retrieve verified geographical coordinates and relevant place information when a reliable match is found.
5. **Step 5 — Map Visualization:** Display the identified location on an interactive map and provide directions.

### 4. Main Image Upload and Analysis Form (Part 6)
- **Image Upload Area:**
  - Drag-and-drop file upload zone with interactive hover & drop feedback
  - Format support: JPG, JPEG, PNG, WEBP (up to 15 MB limit)
  - File picker browse button
  - Validation for file formats and size constraints
  - Zero stock image insertion — operates strictly on user-provided images
- **Image Preview Area:**
  - Displays original uploaded photograph
  - Filename, formatted size (KB/MB), and resolution (width × height px)
  - Remove Image & Replace Image controls
  - Prominent **Analyze Location** execution button
- **Sequential Analysis Engine & Loading Animation:**
  - Stage 1: Uploading Image
  - Stage 2: Extracting Image Information
  - Stage 3: Detecting Visual Clues
  - Stage 4: Matching Geographical Signatures
  - Stage 5: Resolving Real-World Coordinates
- **Hardware GPS Detection:** Automatically extracts camera GPS coordinates from EXIF tags via `exifr` and queries OpenStreetMap Nominatim for verified address and administrative region.
- **Backend API Integration:** Automatically forwards original image to the configured backend API (`/api/analyze`).
- **Demonstration Mode Simulator:** Optional toggle for evaluating the UI workflow even when offline.

### 5. Interactive Map Explorer
- Leaflet GIS map with custom pulsing location marker and confidence radius
- Map layer selector: **Carto Terrain**, **OpenStreetMap**, **Satellite Imagery**
- Target recenter and zoom controls
- Full coordinate display in **Decimal Degrees** and **Degrees, Minutes, Seconds (DMS)**
- **Get Directions** button linking directly to Google Maps navigation
- **Route on OpenStreetMap** for open-source navigation
- One-click coordinate copying to clipboard

### 6. Analysis History
- Saves analyzed images, coordinates, confidence scores, and timestamps in browser `localStorage`
- Instant recall: Click any past item to view its coordinates on the interactive map
- Delete individual records or clear complete history

---

## Getting Started

### Use the Same Workspace in VS Code and Antigravity
Open this exact project folder (`AI POWERED IMAGE GEOLOCATION`) in **new Antigravity**, and open either the same folder or `AI POWERED IMAGE GEOLOCATION.code-workspace` in **VS Code** and **old Antigravity**. Both `.vscode/settings.json` and `AI POWERED IMAGE GEOLOCATION.code-workspace` enable one-second auto-save (`1000` ms), `git.autorefresh`, and file-watcher exclusions for large folders (`.venv`, `node_modules`, `dist`), so edits made in any of the three are flushed to the shared folder and appear in the others automatically. Do not open separate copies or clones if you want changes to stay in sync.

To apply this same 3-editor sync configuration to another project folder:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/sync-editors.ps1 -TargetPath "C:\path\to\your-other-project"
```

### 1. Run Frontend & Backend Together (Same in All 3 Editors)
Use the unified launcher from **VS Code**, **old Antigravity**, or **new Antigravity** (press `F5` for Run & Debug, `Ctrl+Shift+B` for `Start Full App (Frontend + Backend)`, or run in terminal). It uses `.venv\Scripts\python.exe` automatically and reuses already-running ports (`5000` / `5173`) to avoid port conflicts:
```bash
npm run dev:all
```
To launch and automatically open `http://localhost:5173` in your browser:
```bash
npm run dev:open
```

### 2. Run Individually
Frontend (`http://localhost:5173`):
```bash
npm run dev
```

Companion Backend (`http://localhost:5000/api/health`, `http://localhost:5000/api/analyze`):
The backend now includes real multimodal vision recognition via Google Gemini Vision API and hardware EXIF extraction:
```bash
npm run dev:backend
```
Or directly with Python:
```bash
python backend/app.py
```

#### Configuring Worldwide Vision Recognition
To identify images that lack embedded hardware GPS (e.g. photos from the web or social media):
1. Get a free API key from [Google AI Studio](https://aistudio.google.com/apikey).
2. Either enter it directly in the website under **API Config** in the top navigation bar, OR add it to `backend/.env`:
   ```bash
   GEMINI_API_KEY=your_gemini_api_key_here
   ```

---

## Build for Production

```bash
npm run build
```
Generates optimized, minified production assets in the `dist/` directory.
