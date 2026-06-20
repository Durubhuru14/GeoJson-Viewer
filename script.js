(function() {
    const CONFIG = {
        defaultCenter: [20.5937, 78.9629],
        defaultZoom: 5,
        maxLabelsForViewport: 3000,
        labelZoomMin: 14,
        searchDebounceMs: 250,
        highlightDurationMs: 2200,
        parcelFillColor: '#e8a87c',
        parcelBoundaryColor: '#6b3f22',
        highlightColor: '#ff4500',
        highlightFillColor: '#ff8c52',
    };

    const $ = (sel) => document.querySelector(sel);
    const mapEl = $('#map');
    const instructionOverlay = $('#instruction-overlay');
    const fileInput = $('#file-input');
    const dropZone = $('#drop-zone');
    const loadingOverlay = $('#loading-overlay');
    const loadingText = $('#loading-text');
    const loadingProgressBar = $('#loading-progress-bar');
    const searchInput = $('#search-input');
    const searchResults = $('#search-results');
    const sidebar = $('#sidebar');
    const sidebarToggle = $('#sidebar-toggle');
    const toastContainer = $('#toast-container');

    const sliderFillOpacity = $('#slider-fill-opacity');
    const sliderBoundaryOpacity = $('#slider-boundary-opacity');
    const sliderLabelOpacity = $('#slider-label-opacity');
    const sliderBoundaryWidth = $('#slider-boundary-width');
    const sliderLabelSize = $('#slider-label-size');
    const toggleLabels = $('#toggle-labels');
    const toggleBoundaries = $('#toggle-boundaries');
    const selectBasemap = $('#select-basemap');
    const pickerFillColor = $('#picker-fill-color');
    const valFillColor = $('#val-fill-color');

    let allFeatures = [];
    let labelMarkers = [];
    let geojsonLayer = null;
    let labelLayerGroup = null;
    let highlightLayer = null;
    let currentBasemapLayer = null;
    let parcelFillOpacity = 0.4;
    let parcelBoundaryOpacity = 0.8;
    let labelOpacity = 0.9;
    let parcelBoundaryWidth = 2;
    let labelFontSize = 11;
    let labelsVisible = true;
    let boundariesVisible = true;
    let searchIndex = [];
    let selectedFeatureId = null;
    let highlightTimeout = null;
    let parcelFillColor = CONFIG.parcelFillColor;

    const BASEMAPS = {
        'esri-imagery': {
            url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            options: {
                attribution: '&copy; Esri …',
                maxZoom: 18,
                maxNativeZoom: 18,
            },
        },
        'osm': {
            url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
            options: {
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
                maxZoom: 19,
                maxNativeZoom: 19,
            },
        },
        'carto-light': {
            url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
            options: {
                attribution: '&copy; <a href="https://carto.com/">CartoDB</a>',
                maxZoom: 20,
                maxNativeZoom: 20,
            },
        },
    };

    const map = L.map(mapEl, {
        center: CONFIG.defaultCenter,
        zoom: CONFIG.defaultZoom,
        zoomControl: true,
        preferCanvas: true,
        renderer: L.canvas({ tolerance: 3 }),
        maxZoom: 18,
    });

    currentBasemapLayer = L.tileLayer(BASEMAPS['esri-imagery'].url, BASEMAPS['esri-imagery'].options).addTo(map);

    map.createPane('labels-pane');
    map.getPane('labels-pane').style.zIndex = 650;
    map.getPane('labels-pane').style.pointerEvents = 'none';
    labelLayerGroup = L.layerGroup(null, { pane: 'labels-pane' }).addTo(map);

    map.createPane('highlight-pane');
    map.getPane('highlight-pane').style.zIndex = 500;
    highlightLayer = L.geoJSON(null, {
        pane: 'highlight-pane',
        style: {
            color: CONFIG.highlightColor,
            fillColor: CONFIG.highlightFillColor,
            fillOpacity: 0.55,
            weight: 5,
            opacity: 1,
        },
    }).addTo(map);

    function toggleFullscreen() {
        const el = document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement;
        if (!el) {
            const requestFS = mapEl.requestFullscreen || mapEl.webkitRequestFullscreen || mapEl.msRequestFullscreen;
            if (requestFS) requestFS.call(mapEl).catch(() => {});
        } else {
            const exitFS = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
            if (exitFS) exitFS.call(document).catch(() => {});
        }
    }

    function getSystemTheme() {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
    }
    function toggleDarkMode() {
        const current = document.documentElement.getAttribute('data-theme');
        const next = current === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        try { localStorage.setItem('cadastral-theme', next); } catch (e) {}
    }
    const savedTheme = (function() {
        try { return localStorage.getItem('cadastral-theme'); } catch (e) { return null; }
    })();
    applyTheme(savedTheme || getSystemTheme());
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (!savedTheme) applyTheme(getSystemTheme());
    });

    function showToast(message, type = '') {
        const toast = document.createElement('div');
        toast.className = 'toast ' + type;
        toast.textContent = message;
        toastContainer.appendChild(toast);
        setTimeout(() => {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 2900);
    }

    function showLoading(text = 'Processing…', progress = -1) {
        loadingOverlay.classList.add('active');
        loadingText.textContent = text;
        if (progress >= 0) {
            loadingProgressBar.style.width = Math.min(100, Math.round(progress)) + '%';
        } else {
            loadingProgressBar.style.width = '0%';
        }
    }
    function hideLoading() {
        loadingOverlay.classList.remove('active');
        loadingProgressBar.style.width = '0%';
    }

    function validateGeoJSON(data) {
        if (!data) return { valid: false, error: 'Empty file or invalid data.' };
        if (data.type !== 'FeatureCollection') {
            if (data.type === 'Feature') {
                return { valid: true, isSingleFeature: true, data: { type: 'FeatureCollection', features: [data] } };
            }
            if (data.type === 'Polygon' || data.type === 'MultiPolygon') {
                return { valid: true, isSingleGeometry: true, data: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: data, properties: {} }] } };
            }
            return { valid: false, error: 'Invalid GeoJSON: Root must be a FeatureCollection, Feature, Polygon, or MultiPolygon.' };
        }
        if (!Array.isArray(data.features) || data.features.length === 0) {
            return { valid: false, error: 'GeoJSON FeatureCollection has no features.' };
        }
        const validGeomTypes = ['Polygon', 'MultiPolygon'];
        const invalidFeatures = data.features.filter(f => !f.geometry || !validGeomTypes.includes(f.geometry.type));
        if (invalidFeatures.length === data.features.length) {
            return { valid: false, error: `No valid Polygon/MultiPolygon geometries found.` };
        }
        if (invalidFeatures.length > 0) {
            const validFeatures = data.features.filter(f => f.geometry && validGeomTypes.includes(f.geometry.type));
            return { valid: true, warning: `${invalidFeatures.length} feature(s) skipped.`, data: { ...data, features: validFeatures } };
        }
        return { valid: true, data };
    }

    function getPlotNo(properties) {
        if (!properties) return null;
        const candidates = ['plotno', 'plot_no', 'plot number', 'survey_no', 'survey_number', 'surveynumber', 'plotid', 'plot_id', 'id', 'parcel_id', 'parcelno'];
        for (const key of candidates) {
            if (properties[key] !== undefined && properties[key] !== null && properties[key] !== '') {
                return String(properties[key]).trim();
            }
        }
        for (const k of Object.keys(properties)) {
            if (k.toLowerCase().includes('plot') || k.toLowerCase().includes('survey') || k.toLowerCase().includes('parcel')) {
                const v = properties[k];
                if (v !== undefined && v !== null && v !== '') return String(v).trim();
            }
        }
        return null;
    }

    function computeLabelPoint(feature) {
        try {
            const pt = turf.pointOnFeature(feature);
            if (pt && pt.geometry && pt.geometry.coordinates) {
                return [pt.geometry.coordinates[1], pt.geometry.coordinates[0]];
            }
        } catch (e) {}
        try {
            const layer = L.geoJSON(feature);
            const bounds = layer.getBounds();
            if (bounds.isValid()) {
                const center = bounds.getCenter();
                return [center.lat, center.lng];
            }
        } catch (e2) {}
        return null;
    }

    function getPixelBounds(feature) {
        const layer = L.geoJSON(feature);
        const bounds = layer.getBounds();
        const topLeft = map.latLngToContainerPoint(bounds.getNorthWest());
        const bottomRight = map.latLngToContainerPoint(bounds.getSouthEast());
        return {
            width: bottomRight.x - topLeft.x,
            height: bottomRight.y - topLeft.y,
        };
    }

    function createLabelMarker(latLng, plotNo, fontSize) {
        const icon = L.divIcon({
            className: 'parcel-label-icon',
            html: `<span class="parcel-label-text" style="
                font-size:${fontSize}px;
                opacity:${labelOpacity};
                color: inherit;
                text-shadow: 0 0 3px rgba(255,255,255,0.8), 0 0 6px rgba(255,255,255,0.6), 0 1px 2px rgba(0,0,0,0.5);
                font-weight:700;
                pointer-events:none;
                white-space:nowrap;
                letter-spacing:0.02em;
            ">${escapeHtml(plotNo)}</span>`,
            iconSize: null,
            iconAnchor: null,
        });
        return L.marker(latLng, { icon, interactive: false, keyboard: false, pane: 'labels-pane' });
    }

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function updateLabelMarkers() {
        labelLayerGroup.clearLayers();
        labelMarkers = [];
        if (!labelsVisible || allFeatures.length === 0) return;
        if (map.getZoom() < CONFIG.labelZoomMin) return;

        const bounds = map.getBounds().pad(0.08);
        let count = 0;
        for (const item of allFeatures) {
            if (!item.labelPoint) continue;
            const latLng = L.latLng(item.labelPoint[0], item.labelPoint[1]);
            if (!bounds.contains(latLng)) continue;

            let fontSize = labelFontSize;
            try {
                const pixel = getPixelBounds(item.feature);
                const minDim = Math.min(pixel.width, pixel.height);
                if (minDim > 0) {
                    const autoSize = Math.max(6, minDim * 0.6);
                    fontSize = Math.min(fontSize, autoSize);
                }
            } catch (e) {}

            const plotNo = item.plotNo || '?';
            const marker = createLabelMarker(latLng, plotNo, fontSize);
            marker.setOpacity(labelOpacity);
            labelLayerGroup.addLayer(marker);
            labelMarkers.push(marker);
            count++;
            if (count >= CONFIG.maxLabelsForViewport) break;
        }
    }

    function updateLabelOpacity() {
        labelLayerGroup.eachLayer(marker => marker.setOpacity(labelOpacity));
    }

    let labelUpdateTimer = null;
    function debouncedUpdateLabels() {
        if (labelUpdateTimer) clearTimeout(labelUpdateTimer);
        labelUpdateTimer = setTimeout(updateLabelMarkers, 150);
    }

    function processGeoJSON(geojsonData) {
        showLoading('Validating GeoJSON…', 5);
        const validation = validateGeoJSON(geojsonData);
        if (!validation.valid) {
            hideLoading();
            showToast(validation.error, 'error');
            return;
        }
        if (validation.warning) showToast(validation.warning, '');
        const features = validation.data.features;
        const total = features.length;
        showLoading(`Processing ${total.toLocaleString()} parcels…`, 10);
        clearAllLayers();
        allFeatures = [];
        searchIndex = [];
        selectedFeatureId = null;
        requestAnimationFrame(() => {
            setTimeout(() => processFeaturesBatch(features, 0, total), 50);
        });
    }

    function processFeaturesBatch(features, startIndex, total) {
        const BATCH_SIZE = 200;
        const endIndex = Math.min(startIndex + BATCH_SIZE, total);
        for (let i = startIndex; i < endIndex; i++) {
            const feature = features[i];
            const plotNo = getPlotNo(feature.properties);
            const labelPoint = computeLabelPoint(feature);
            allFeatures.push({ feature, plotNo, labelPoint, leafletId: null });
            if (plotNo) {
                searchIndex.push({
                    plotnoLower: plotNo.toLowerCase(),
                    plotnoRaw: plotNo,
                    featureIndex: allFeatures.length - 1,
                });
            }
        }
        const progress = 10 + Math.round((endIndex / total) * 60);
        loadingProgressBar.style.width = progress + '%';
        loadingText.textContent = `Processing parcels… ${endIndex.toLocaleString()} / ${total.toLocaleString()}`;
        if (endIndex < total) {
            requestAnimationFrame(() => {
                setTimeout(() => processFeaturesBatch(features, endIndex, total), 10);
            });
        } else {
            buildGeoJSONLayer(total);
        }
    }

    function buildGeoJSONLayer(total) {
        showLoading('Building map layers…', 75);
        requestAnimationFrame(() => {
            const featureCollection = {
                type: 'FeatureCollection',
                features: allFeatures.map(item => item.feature),
            };
            geojsonLayer = L.geoJSON(featureCollection, {
                renderer: L.canvas({ tolerance: 3, padding: 0.5 }),
                style: getParcelStyle,
                onEachFeature: onEachFeatureHandler,
            }).addTo(map);
            geojsonLayer.eachLayer(layer => {
                const leafletId = layer._leaflet_id;
                const idx = geojsonLayer.getLayerId(layer);
                if (idx !== undefined && allFeatures[idx]) {
                    allFeatures[idx].leafletId = leafletId;
                }
            });
            try {
                const bounds = geojsonLayer.getBounds();
                if (bounds.isValid()) {
                    map.fitBounds(bounds, { padding: [30, 30], maxZoom: 18, animate: true });
                }
            } catch (e) {
                map.setView(CONFIG.defaultCenter, CONFIG.defaultZoom);
            }
            showLoading('Placing labels…', 90);
            requestAnimationFrame(() => {
                updateLabelMarkers();
                hideLoading();
                searchInput.disabled = false;
                instructionOverlay.classList.add('hidden');
                showToast(`✅ Loaded ${total.toLocaleString()} parcels successfully.`);
            });
        });
    }

    function onEachFeatureHandler(feature, layer) {
        layer.on('click', function(e) {
            L.DomEvent.stopPropagation(e);
            showParcelPopup(feature, e.latlng);
        });
    }

    function getParcelStyle() {
        return {
            color: CONFIG.parcelBoundaryColor,
            weight: parcelBoundaryWidth,
            opacity: boundariesVisible ? parcelBoundaryOpacity : 0,
            fillColor: parcelFillColor,
            fillOpacity: parcelFillOpacity,
            stroke: boundariesVisible,
        };
    }

    function clearAllLayers() {
        if (geojsonLayer) {
            map.removeLayer(geojsonLayer);
            geojsonLayer = null;
        }
        labelLayerGroup.clearLayers();
        labelMarkers = [];
        highlightLayer.clearLayers();
        allFeatures = [];
        searchIndex = [];
        selectedFeatureId = null;
        searchInput.value = '';
        searchInput.disabled = true;
        searchResults.classList.remove('active');
        searchResults.innerHTML = '';
        instructionOverlay.classList.remove('hidden');
    }

    function showParcelPopup(feature, latlng) {
        const props = feature.properties || {};
        const plotNo = getPlotNo(props) || 'Unknown';

        // ── Area with m² unit (from file) ────
        let areaDisplay = 'N/A';
        if (props.area !== undefined && props.area !== null) {
            const num = parseFloat(props.area);
            if (!isNaN(num)) {
                areaDisplay = num.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' m²';
            } else {
                areaDisplay = props.area + ' m²';
            }
        }

        const owner = props.owner || props.owner_name || props.ownername || 'N/A';
        const khata = props.khata || props.khata_no || props.khatano || 'N/A';
        const village = props.village || props.village_name || 'N/A';
        const plotId = props.plotid || props.plot_id || props.id || 'N/A';
        let html = `
            <div style="font-family:'Segoe UI',system-ui,sans-serif;min-width:180px;max-width:320px;">
                <h4 style="margin:0 0 8px;font-size:1rem;color:#6b3f22;">📋 Survey #${escapeHtml(String(plotNo))}</h4>
                <table style="width:100%;font-size:0.82rem;border-collapse:collapse;">
                    <tr><td style="padding:4px 8px 4px 0;font-weight:600;">Area</td><td>${areaDisplay}</td></tr>
                    <tr><td style="padding:4px 8px 4px 0;font-weight:600;">Owner</td><td>${escapeHtml(String(owner))}</td></tr>
                    <tr><td style="padding:4px 8px 4px 0;font-weight:600;">Khata</td><td>${escapeHtml(String(khata))}</td></tr>
                    <tr><td style="padding:4px 8px 4px 0;font-weight:600;">Village</td><td>${escapeHtml(String(village))}</td></tr>
                    <tr><td style="padding:4px 8px 4px 0;font-weight:600;">Plot ID</td><td>${escapeHtml(String(plotId))}</td></tr>
                </table>`;
        const knownKeys = new Set(['plotno', 'plot_no', 'plot number', 'survey_no', 'survey_number', 'surveynumber', 'plotid', 'plot_id', 'id', 'parcel_id', 'parcelno', 'area', 'owner', 'owner_name', 'ownername', 'khata', 'khata_no', 'khatano', 'village', 'village_name']);
        const extraProps = Object.entries(props).filter(([k]) => !knownKeys.has(k.toLowerCase()));
        if (extraProps.length > 0) {
            html += '<hr style="border:none;border-top:1px solid #ddd;margin:8px 0;"><table style="width:100%;font-size:0.78rem;border-collapse:collapse;">';
            for (const [k, v] of extraProps.slice(0, 10)) {
                html += `<tr><td style="padding:2px 8px 2px 0;font-weight:600;color:#888;">${escapeHtml(String(k))}</td><td>${escapeHtml(String(v ?? 'N/A'))}</td></tr>`;
            }
            if (extraProps.length > 10) {
                html += `<tr><td colspan="2" style="color:#888;font-style:italic;">+${extraProps.length - 10} more properties</td></tr>`;
            }
            html += '</table>';
        }
        html += '</div>';
        L.popup({ maxWidth: 340, offset: [0, -8] })
            .setLatLng(latlng)
            .setContent(html)
            .openOn(map);
    }

    // ─── Search (unchanged) ───
    function performSearch(query) {
        const q = query.trim().toLowerCase();
        searchResults.innerHTML = '';
        if (!q || searchIndex.length === 0) {
            searchResults.classList.remove('active');
            return;
        }
        const exact = [], partial = [];
        for (const entry of searchIndex) {
            if (entry.plotnoLower === q) exact.push(entry);
            else if (entry.plotnoLower.includes(q)) partial.push(entry);
        }
        const results = [...exact, ...partial].slice(0, 30);
        if (results.length === 0) {
            searchResults.innerHTML = '<div class="no-results">🚫 No Results Found</div>';
            searchResults.classList.add('active');
            return;
        }
        const frag = document.createDocumentFragment();
        for (const entry of results) {
            const div = document.createElement('div');
            div.className = 'result-item';
            div.textContent = entry.plotnoRaw;
            div.addEventListener('click', () => selectSearchResult(entry));
            div.addEventListener('keydown', (e) => { if (e.key === 'Enter') selectSearchResult(entry); });
            div.tabIndex = 0;
            div.setAttribute('role', 'option');
            frag.appendChild(div);
        }
        searchResults.appendChild(frag);
        searchResults.classList.add('active');
    }

    function selectSearchResult(entry) {
        searchResults.classList.remove('active');
        searchInput.value = entry.plotnoRaw;
        const item = allFeatures[entry.featureIndex];
        if (!item) return;
        try {
            const bounds = L.geoJSON(item.feature).getBounds();
            if (bounds.isValid()) map.fitBounds(bounds, { padding: [60,60], maxZoom: 19, animate: true });
        } catch (e) {
            if (item.labelPoint) map.setView(item.labelPoint, 18, { animate: true });
        }
        highlightParcel(item);
        setTimeout(() => {
            const latlng = item.labelPoint ? L.latLng(item.labelPoint[0], item.labelPoint[1]) : map.getCenter();
            showParcelPopup(item.feature, latlng);
        }, 600);
        selectedFeatureId = item.leafletId;
    }

    function highlightParcel(item) {
        highlightLayer.clearLayers();
        if (highlightTimeout) clearTimeout(highlightTimeout);
        highlightLayer.addData(item.feature);
        if (geojsonLayer && item.leafletId) {
            try {
                geojsonLayer.setFeatureStyle(item.leafletId, {
                    color: CONFIG.highlightColor,
                    weight: Math.max(parcelBoundaryWidth + 3, 5),
                    opacity: 1,
                    fillColor: CONFIG.highlightFillColor,
                    fillOpacity: 0.55,
                });
            } catch (e) {}
        }
        highlightTimeout = setTimeout(() => {
            highlightLayer.clearLayers();
            if (geojsonLayer && item.leafletId) {
                try { geojsonLayer.setFeatureStyle(item.leafletId, getParcelStyle()); } catch (e) {}
            }
            selectedFeatureId = null;
        }, CONFIG.highlightDurationMs);
    }

    let searchDebounceTimer = null;
    searchInput.addEventListener('input', function() {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => performSearch(searchInput.value), CONFIG.searchDebounceMs);
    });
    searchInput.addEventListener('focus', () => {
        if (searchInput.value.trim() && searchIndex.length > 0) performSearch(searchInput.value);
    });
    searchInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
            const q = searchInput.value.trim().toLowerCase();
            if (q && searchIndex.length > 0) {
                const match = searchIndex.find(s => s.plotnoLower === q) || searchIndex.find(s => s.plotnoLower.includes(q));
                if (match) selectSearchResult(match);
                else showToast('No Results Found', 'error');
            }
        }
    });
    document.addEventListener('click', (e) => {
        if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) searchResults.classList.remove('active');
    });

    function loadFile(file) {
        if (!file) return;
        const ext = file.name.split('.').pop().toLowerCase();
        if (!['geojson', 'json'].includes(ext)) {
            showToast('Please upload a .geojson or .json file.', 'error');
            return;
        }
        if (file.size > 200 * 1024 * 1024) {
            showToast('File is too large (max 200 MB).', 'error');
            return;
        }
        showLoading('Reading file…', 0);
        const reader = new FileReader();
        reader.onprogress = (e) => { if (e.lengthComputable) loadingProgressBar.style.width = Math.round((e.loaded/e.total)*8) + '%'; };
        reader.onload = (e) => {
            try { processGeoJSON(JSON.parse(e.target.result)); }
            catch (err) { hideLoading(); showToast('Invalid JSON file.', 'error'); }
        };
        reader.onerror = () => { hideLoading(); showToast('Error reading file.', 'error'); };
        reader.readAsText(file);
    }

    function handleFileSelect(e) {
        const file = e.target.files[0];
        if (file) loadFile(file);
        fileInput.value = '';
    }

    let dragCounter = 0;
    function handleDragEnter(e) { e.preventDefault(); e.stopPropagation(); dragCounter++; if (dragCounter === 1) dropZone.classList.add('active'); }
    function handleDragOver(e) { e.preventDefault(); e.stopPropagation(); }
    function handleDragLeave(e) { e.preventDefault(); e.stopPropagation(); dragCounter--; if (dragCounter <= 0) { dragCounter = 0; dropZone.classList.remove('active'); } }
    function handleDrop(e) { e.preventDefault(); e.stopPropagation(); dragCounter = 0; dropZone.classList.remove('active'); const files = e.dataTransfer.files; if (files.length > 0) loadFile(files[0]); }

    document.addEventListener('dragenter', handleDragEnter);
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);

    $('#btn-load').addEventListener('click', () => fileInput.click());
    $('#btn-load-instruct').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', handleFileSelect);
    $('#btn-darkmode').addEventListener('click', toggleDarkMode);
    $('#btn-fullscreen').addEventListener('click', toggleFullscreen);

    sidebarToggle.addEventListener('click', () => sidebar.classList.toggle('collapsed'));
    $('#btn-collapse-sidebar').addEventListener('click', () => sidebar.classList.add('collapsed'));

    pickerFillColor.addEventListener('input', function() {
        parcelFillColor = this.value;
        valFillColor.textContent = this.value;
        if (geojsonLayer) geojsonLayer.setStyle({ fillColor: parcelFillColor });
    });

    sliderFillOpacity.addEventListener('input', function() {
        parcelFillOpacity = parseInt(this.value) / 100;
        $('#val-fill-opacity').textContent = this.value + '%';
        if (geojsonLayer) geojsonLayer.setStyle({ fillOpacity: parcelFillOpacity });
    });
    sliderBoundaryOpacity.addEventListener('input', function() {
        parcelBoundaryOpacity = parseInt(this.value) / 100;
        $('#val-boundary-opacity').textContent = this.value + '%';
        if (geojsonLayer && boundariesVisible) geojsonLayer.setStyle({ opacity: parcelBoundaryOpacity });
    });
    sliderLabelOpacity.addEventListener('input', function() {
        labelOpacity = parseInt(this.value) / 100;
        $('#val-label-opacity').textContent = this.value + '%';
        updateLabelOpacity();
    });
    sliderBoundaryWidth.addEventListener('input', function() {
        parcelBoundaryWidth = parseFloat(this.value);
        $('#val-boundary-width').textContent = parcelBoundaryWidth + 'px';
        if (geojsonLayer && boundariesVisible) geojsonLayer.setStyle({ weight: parcelBoundaryWidth });
    });
    sliderLabelSize.addEventListener('input', function() {
        labelFontSize = parseInt(this.value);
        $('#val-label-size').textContent = labelFontSize + 'px';
        updateLabelMarkers();
    });
    toggleLabels.addEventListener('change', function() {
        labelsVisible = this.checked;
        if (!labelsVisible) { labelLayerGroup.clearLayers(); labelMarkers = []; }
        else updateLabelMarkers();
    });
    toggleBoundaries.addEventListener('change', function() {
        boundariesVisible = this.checked;
        if (geojsonLayer) {
            geojsonLayer.setStyle(boundariesVisible ? {
                stroke: true, weight: parcelBoundaryWidth, opacity: parcelBoundaryOpacity
            } : {
                stroke: false, weight: 0, opacity: 0
            });
        }
    });

    selectBasemap.addEventListener('change', function() {
        const key = this.value;
        if (BASEMAPS[key] && currentBasemapLayer) {
            map.removeLayer(currentBasemapLayer);
            currentBasemapLayer = L.tileLayer(BASEMAPS[key].url, BASEMAPS[key].options).addTo(map);
            map.getPane('labels-pane').style.zIndex = 650;
            map.getPane('highlight-pane').style.zIndex = 500;
        }
    });

    map.on('moveend', debouncedUpdateLabels);
    map.on('zoomend', debouncedUpdateLabels);
    map.on('click', () => searchResults.classList.remove('active'));

    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'o') {
            e.preventDefault();
            fileInput.click();
        }
    });

    searchInput.disabled = true;
    if (window.innerWidth < 768) sidebar.classList.add('collapsed');
})();