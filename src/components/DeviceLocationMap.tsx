import { useEffect, useRef, useState, type FormEvent } from "react";
import { ExternalLink, Maximize2, Minimize2, X } from "lucide-react";
import L, { type Circle, type CircleMarker, type Map as LeafletMap, type Marker, type TileLayer } from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Coordinates, Place } from "../lib/types";
import { formatDistance } from "../lib/format";
import { encodePlusCode } from "../lib/plusCode";

type Basemap = "google" | "satellite" | "streets";

const BASEMAPS: Record<Exclude<Basemap, "google">, { url: string; attribution: string; maxZoom: number }> = {
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics; imagery dates vary and may be older",
    maxZoom: 19
  },
  streets: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    maxZoom: 19
  }
};

function zoomForAccuracy(accuracy: number) {
  if (accuracy <= 50) return 19;
  if (accuracy <= 150) return 18;
  if (accuracy <= 500) return 16;
  return 14;
}

function placePopup(place: Place) {
  const content = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = place.name;
  const distance = document.createElement("div");
  distance.textContent = `${place.category} · ${formatDistance(place.distanceMeters)}`;
  content.append(name, distance);
  return content;
}

export default function DeviceLocationMap({
  location,
  places,
  sources,
  refreshing,
  onRefresh,
  onLocationConfirm
}: {
  location: Coordinates;
  places: Place[];
  sources: { attribution: string; attributionUrl: string }[];
  refreshing: boolean;
  onRefresh: () => void;
  onLocationConfirm?: (lat: number, lng: number, plusCode: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const tileLayerRef = useRef<TileLayer | null>(null);
  const accuracyCircleRef = useRef<Circle | null>(null);
  const deviceMarkerRef = useRef<Marker | null>(null);
  const onLocationConfirmRef = useRef(onLocationConfirm);
  onLocationConfirmRef.current = onLocationConfirm;
  const placeMarkersRef = useRef<CircleMarker[]>([]);
  const [basemap, setBasemap] = useState<Basemap>("google");
  const [tileError, setTileError] = useState(false);
  const [following, setFollowing] = useState(true);
  const [googleSearch, setGoogleSearch] = useState("");
  const [submittedGoogleSearch, setSubmittedGoogleSearch] = useState("");
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const mapWrapRef = useRef<HTMLDivElement>(null);
  const [confirmedLocation, setConfirmedLocation] = useState<{ lat: number; lng: number; plusCode: string } | null>(null);

  useEffect(() => {
    if (location.userConfirmed) {
      const plusCode = location.plusCode ?? encodePlusCode(location.latitude, location.longitude);
      if (plusCode) {
        setConfirmedLocation({ lat: location.latitude, lng: location.longitude, plusCode });
      }
    } else {
      setConfirmedLocation(null);
    }
  }, [location.userConfirmed, location.latitude, location.longitude, location.plusCode]);

  useEffect(() => {
    if (!containerRef.current) return;
    const map = L.map(containerRef.current, {
      center: [location.latitude, location.longitude],
      zoom: zoomForAccuracy(location.accuracy),
      zoomControl: false,
      attributionControl: true
    });
    L.control.zoom({ position: "topright" }).addTo(map);
    L.control.scale({ position: "bottomleft", metric: true, imperial: false }).addTo(map);
    accuracyCircleRef.current = L.circle([location.latitude, location.longitude], {
      radius: Math.max(1, location.accuracy),
      color: "#2563eb",
      weight: 2,
      opacity: location.userConfirmed ? 0 : 0.9,
      fillColor: "#3b82f6",
      fillOpacity: location.userConfirmed ? 0 : 0.18
    }).addTo(map);
    deviceMarkerRef.current = L.marker([location.latitude, location.longitude], {
      icon: L.divIcon({
        className: "device-pin-icon",
        html: '<span class="device-pin-dot"></span>',
        iconSize: [20, 20],
        iconAnchor: [10, 10]
      }),
      draggable: true,
      keyboard: true,
      title: "Drag to select a location"
    })
      .bindTooltip("Drag to select a location", { permanent: true, direction: "top", offset: [0, -12] })
      .on("dragstart", () => {
        setFollowing(false);
        setDragging(true);
        draggingRef.current = true;
      })
      .on("drag", (e) => {
        accuracyCircleRef.current?.setLatLng(e.target.getLatLng());
      })
      .on("dragend", (e) => {
        setDragging(false);
        draggingRef.current = false;
        const latlng = e.target.getLatLng();
        accuracyCircleRef.current?.setLatLng(latlng);
        const plusCode = encodePlusCode(latlng.lat, latlng.lng);
        if (plusCode) {
          setConfirmedLocation({ lat: latlng.lat, lng: latlng.lng, plusCode });
          onLocationConfirmRef.current?.(latlng.lat, latlng.lng, plusCode);
        }
      })
      .addTo(map);
    map.on("dragstart", () => setFollowing(false));
    mapRef.current = map;
    requestAnimationFrame(() => map.invalidateSize());

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      accuracyCircleRef.current = null;
      deviceMarkerRef.current = null;
      placeMarkersRef.current = [];
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current && map.hasLayer(tileLayerRef.current)) {
      map.removeLayer(tileLayerRef.current);
    }
    if (basemap === "google") {
      tileLayerRef.current = null;
      setTileError(false);
      return;
    }
    const source = BASEMAPS[basemap];
    const layer = L.tileLayer(source.url, {
      attribution: source.attribution,
      maxZoom: source.maxZoom,
      crossOrigin: true
    });
    layer.on("tileerror", () => setTileError(true));
    layer.on("load", () => setTileError(false));
    layer.addTo(map);
    tileLayerRef.current = layer;
    setTileError(false);
    return () => {
      if (map.hasLayer(layer)) map.removeLayer(layer);
      if (tileLayerRef.current === layer) tileLayerRef.current = null;
    };
  }, [basemap]);

  useEffect(() => {
    if (draggingRef.current) return;
    const map = mapRef.current;
    const center = L.latLng(location.latitude, location.longitude);
    accuracyCircleRef.current?.setLatLng(center).setRadius(Math.max(1, location.accuracy)).setStyle({
      opacity: location.userConfirmed ? 0 : 0.9,
      fillOpacity: location.userConfirmed ? 0 : 0.18
    });
    deviceMarkerRef.current?.setLatLng(center);
    if (following && map) map.panTo(center, { animate: false });
  }, [following, location.accuracy, location.latitude, location.longitude]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    placeMarkersRef.current.forEach((marker) => map.removeLayer(marker));
    placeMarkersRef.current = places
      .filter((place) => place.mapEligible)
      .map((place) => L.circleMarker([place.coordinates.latitude, place.coordinates.longitude], {
        radius: 6,
        color: "#ffffff",
        weight: 2,
        fillColor: "#f97316",
        fillOpacity: 0.95
      }).bindPopup(placePopup(place)).addTo(map));
  }, [places]);

  useEffect(() => {
    const onChange = () => {
      setIsFullscreen(document.fullscreenElement === mapWrapRef.current);
      requestAnimationFrame(() => mapRef.current?.invalidateSize());
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  async function toggleFullscreen() {
    if (isFullscreen) {
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
        } catch {
          setIsFullscreen(false);
        }
      } else {
        setIsFullscreen(false);
      }
      return;
    }

    const mapWrap = mapWrapRef.current;
    if (!mapWrap) return;
    if (mapWrap.requestFullscreen) {
      try {
        await mapWrap.requestFullscreen();
        setIsFullscreen(true);
        return;
      } catch {
        // Embedded browsers can reject the Fullscreen API; use the CSS fallback.
      }
    }
    setIsFullscreen(true);
  }

  useEffect(() => {
    const mapWrap = mapWrapRef.current;
    if (!mapWrap || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => requestAnimationFrame(() => mapRef.current?.invalidateSize()));
    observer.observe(mapWrap);
    return () => observer.disconnect();
  }, []);

  function centerOnDevice() {
    setFollowing(true);
    mapRef.current?.flyTo(
      [location.latitude, location.longitude],
      Math.max(mapRef.current.getZoom(), zoomForAccuracy(location.accuracy))
    );
  }

  function submitGoogleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittedGoogleSearch(googleSearch.trim());
  }

  const googleMapQuery = submittedGoogleSearch
    ? `${submittedGoogleSearch} near ${location.latitude},${location.longitude}`
    : `${location.latitude},${location.longitude}`;
  const googleMapUrl = `https://www.google.com/maps?q=${encodeURIComponent(googleMapQuery)}&ll=${location.latitude},${location.longitude}&z=16&output=embed`;
  const googleMapsSearchUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(googleMapQuery)}`;

  function fitNearbyPlaces() {
    const map = mapRef.current;
    if (!map || !placeMarkersRef.current.length) return;
    const bounds = L.latLngBounds([
      [location.latitude, location.longitude],
      ...placeMarkersRef.current.map((marker) => marker.getLatLng())
    ]);
    setFollowing(false);
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 17 });
  }

  const mappablePlaceCount = places.filter(
    (place) => place.mapEligible
  ).length;
  const hasSeparatelyLinkedPlaces = places.some((place) => !place.mapEligible);

  return (
    <div className="nearby-map-content">
      <div className="nearby-map-controls">
        <div className="segmented" role="group" aria-label="Map style">
          <button type="button" aria-pressed={basemap === "google"} onClick={() => setBasemap("google")}>Google Maps</button>
          <button type="button" aria-pressed={basemap === "satellite"} onClick={() => setBasemap("satellite")}>Satellite</button>
          <button type="button" aria-pressed={basemap === "streets"} onClick={() => setBasemap("streets")}>Streets</button>
        </div>
        <div className="row wrap">
          <button type="button" className="btn sm" onClick={centerOnDevice}>{location.userConfirmed ? "Center on selected pin" : "Center on me"}</button>
          <a
            className="btn sm"
            href={googleMapsSearchUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={14} /> Open Google Maps
          </a>
          {basemap === "google" && mappablePlaceCount > 0 && (
            <button type="button" className="btn sm" onClick={() => setBasemap("streets")}>Show nearby pins</button>
          )}
          {basemap !== "google" && mappablePlaceCount > 0 && (
            <button type="button" className="btn sm" onClick={fitNearbyPlaces}>Fit nearby pins</button>
          )}
          <button type="button" className="btn sm" onClick={onRefresh} disabled={refreshing}>
            {refreshing ? "Updating…" : "Refresh location"}
          </button>
          <button type="button" className="btn sm" onClick={() => void toggleFullscreen()} aria-pressed={isFullscreen} title={isFullscreen ? "Exit full screen" : "View map full screen"}>
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {isFullscreen ? "Exit full screen" : "Full screen"}
          </button>
        </div>
      </div>
      <div ref={mapWrapRef} className={`device-map-wrap${isFullscreen && document.fullscreenElement !== mapWrapRef.current ? " css-fullscreen" : ""}`}>
        {basemap === "google" && (
          <form className="google-map-search" onSubmit={submitGoogleSearch}>
            <label className="sr-only" htmlFor="google-map-search">Search an area or place near this location</label>
            <input
              id="google-map-search"
              value={googleSearch}
              onChange={(event) => setGoogleSearch(event.target.value)}
              placeholder="Search an area or place…"
            />
            <button className="btn sm" type="submit">Search</button>
          </form>
        )}
        <div ref={containerRef} className="device-location-map" style={basemap === "google" ? { visibility: "hidden" } : undefined} role="application" aria-label="Map showing your device location and mapped nearby places" />
        {basemap === "google" && (
          <iframe
            className="device-location-google-map"
            title="Google Maps view"
            key={`${googleMapUrl}:${location.userConfirmed ? "selected" : "device"}`}
            src={googleMapUrl}
            loading="lazy"
            allow="geolocation"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        )}
        {isFullscreen && (
          <button type="button" className="device-map-exit-fullscreen" onClick={() => void toggleFullscreen()} aria-label="Exit full screen map" title="Exit full screen">
            <X size={20} />
          </button>
        )}
      </div>
      {tileError && <p className="small muted" role="status">Some map tiles could not load. Check your connection or switch map style.</p>}
      <div className="nearby-map-legend">
        <span><i className="map-legend-device" />{location.userConfirmed ? "User-set map pin" : "Device estimate"}</span>
        {!location.userConfirmed && <span><i className="map-legend-accuracy" />Reported accuracy area · ±{formatDistance(Math.round(location.accuracy))}</span>}
        {basemap !== "google" && mappablePlaceCount > 0 && <span><i className="map-legend-place" />Mapped nearby places</span>}
      </div>
      {dragging && (
        <div className="drag-instruction" role="status">
          <strong>Drag the blue dot to select a map location</strong>
          <br />
          <em>The accuracy circle shows your device's current position estimate</em>
        </div>
      )}
      {confirmedLocation && (
        <div className="confirmed-location" role="status">
          <strong>Confirmed location:</strong> {confirmedLocation.lat.toFixed(6)}, {confirmedLocation.lng.toFixed(6)}
          <br />
          <strong>Plus Code:</strong> {confirmedLocation.plusCode}
        </div>
      )}
      <p className="small muted">
        The map is loaded only when opened. Map services receive tile requests for the viewed area.
        Google Maps is externally hosted and may not update instantly; place labels, imagery, and coverage vary by country and provider. Satellite imagery and other basemaps are not live/real-time and imagery dates vary.
        {basemap === "google"
          ? "Google Maps is an external map layer; switch to Streets or Satellite to see DreamLine's orange nearby-result pins. "
          : "Orange pins show additional map results; place coverage is not exhaustive. "}
        {hasSeparatelyLinkedPlaces ? " Some nearby listings are linked separately instead of being overlaid on this map." : ""}
      </p>
      {sources.length > 0 && (
        <div className="nearby-map-attributions" role="group" aria-label="Nearby place data sources">
          {sources.map((source) => (
            <a key={source.attributionUrl} href={source.attributionUrl} target="_blank" rel="noopener noreferrer">{source.attribution}</a>
          ))}
        </div>
      )}
    </div>
  );
}
