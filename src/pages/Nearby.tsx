import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Activity, CloudSun, Compass, ExternalLink, LocateFixed, Map as MapIcon, MapPin, Navigation, Pause, Play, RefreshCw, Square, Store, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatDistance } from "../lib/format";
import type { Forecast, Geocode, Nearby, PlaceResearchResult, ResearchStatus, Weather } from "../lib/types";
import { isLocationFresh, useDeviceLocation, type LocationFix } from "../context/LocationContext";
import { isNativeApp, openNativeLocationSettings } from "../lib/nativeLocation";
import { useToast } from "../context/ToastContext";
import { EmptyState, Modal, Notice, PageHead, Spinner } from "../components/ui";

const DeviceLocationMap = lazy(() => import("../components/DeviceLocationMap"));

const CATEGORIES: [string, string][] = [
  ["places", "Nearby places"], ["pharmacy", "Pharmacies"], ["food", "Food"], ["groceries", "Groceries"], ["fuel", "Fuel stations"], ["healthcare", "Healthcare"], ["hospitals", "Hospitals"], ["hotels", "Hotels and lodging"],
  ["banks", "Banks"], ["atms", "ATMs"], ["shopping", "Shopping centres"], ["parks", "Parks"], ["transit", "Public transport"], ["post_offices", "Post offices"]
];
const RADII = [500, 1000, 2000, 5000];
const MAX_NEARBY_ACCURACY_METERS = 100;
const MAX_WEB_AREA_SEARCH_ACCURACY_METERS = 5000;
const MAX_PRECISE_GEOCODE_ACCURACY_METERS = 500;
const CLEAR_RESULTS_AFTER_MOVEMENT_METERS = 100;
const CLOSE_PLACES_RADIUS_METERS = 1000;
const GEOCODE_PROVIDER_ORDER: Record<string, number> = {
  locationiq: 0,
  geoapify: 1,
  openstreetmap: 2,
  tomtom: 3
};

function orderedGeocodeProviderMatches(matches: NonNullable<Geocode["providerMatches"]>) {
  return [...matches].sort((first, second) =>
    (GEOCODE_PROVIDER_ORDER[first.provider] ?? Number.MAX_SAFE_INTEGER)
      - (GEOCODE_PROVIDER_ORDER[second.provider] ?? Number.MAX_SAFE_INTEGER)
  );
}

function providerLabel(provider: string) {
  return ({
    geoapify: "Geoapify",
    locationiq: "LocationIQ",
    tomtom: "TomTom",
    google_places: "Google Places",
    openstreetmap: "OpenStreetMap"
  } as Record<string, string>)[provider] ?? "configured provider";
}

function distanceBetweenCoordinates(
  first: { latitude: number; longitude: number },
  second: { latitude: number; longitude: number }
) {
  const latitudeDelta = (second.latitude - first.latitude) * 111_320;
  const longitudeDelta = (second.longitude - first.longitude) *
    111_320 * Math.cos(first.latitude * Math.PI / 180);
  return Math.hypot(latitudeDelta, longitudeDelta);
}

function movedBeyondReliableThreshold(
  first: { latitude: number; longitude: number; accuracy: number },
  second: { latitude: number; longitude: number; accuracy: number }
) {
  const movementThreshold = Math.max(
    CLEAR_RESULTS_AFTER_MOVEMENT_METERS,
    first.accuracy + second.accuracy
  );
  return distanceBetweenCoordinates(first, second) > movementThreshold;
}

function cleanResearchExcerpt(content: string) {
  const cleaned = content
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[`*_~|>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 360 ? `${cleaned.slice(0, 357).trimEnd()}...` : cleaned;
}

export default function NearbyPage() {
  const toast = useToast();
  const device = useDeviceLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const [place, setPlace] = useState<Geocode | null>(null);
  const [placeResearchEnabled, setPlaceResearchEnabled] = useState(false);
  const [placeResearchStatusLoaded, setPlaceResearchStatusLoaded] = useState(false);
  const [researchAreaOnline, setResearchAreaOnline] = useState(false);
  const [areaResearchBusy, setAreaResearchBusy] = useState(false);
  const [areaResearchResult, setAreaResearchResult] = useState<PlaceResearchResult | null>(null);
  const [liveNearbyResearchBusy, setLiveNearbyResearchBusy] = useState(false);
  const [liveNearbyResearch, setLiveNearbyResearch] = useState<PlaceResearchResult | null>(null);
  const [liveNearbyResearchError, setLiveNearbyResearchError] = useState<string | null>(null);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [nearby, setNearby] = useState<Nearby | null>(null);
  const [nearbyProvider, setNearbyProvider] = useState<string>("unconfigured");
  const [locationIqNearbyDisabled, setLocationIqNearbyDisabled] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapLoading, setMapLoading] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const nearbyRequestGeneration = useRef(0);
  const areaResearchGeneration = useRef(0);
  const liveNearbyResearchControllerRef = useRef<AbortController | null>(null);
  const mapRequestGeneration = useRef(0);
  const mapRouteHandled = useRef(false);
  const [lookupCoordinates, setLookupCoordinates] = useState<{ latitude: number; longitude: number; accuracy: number } | null>(null);
  const [category, setCategory] = useState("places");
  const [radius, setRadius] = useState(5000);
  const [preciseLookup, setPreciseLookup] = useState(false);
  const positionIsCurrent = device.coords ? isLocationFresh(device.coords.timestamp) : false;
  const locationAccuracyMeters = device.coords?.accuracy ?? Infinity;
  const geocodeAccuracyLimit = preciseLookup ? MAX_PRECISE_GEOCODE_ACCURACY_METERS : 5000;
  const nativeApp = isNativeApp();
  const wakeLockSupported = !nativeApp && typeof navigator !== "undefined" && "wakeLock" in navigator;
  const browserLocationHelp = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    ? "On iPhone/iPad: tap the AA or lock icon in the address bar, open Website Settings, set Location to Allow, then reload."
    : /Android/i.test(navigator.userAgent)
      ? "On Android: tap the lock icon next to the address, open Permissions, set Location to Allow, then reload."
      : "Click the lock/site icon next to the address, open Site settings, set Location to Allow, then reload.";

  useEffect(() => {
    let active = true;
    api<{
      nearby?: { provider?: string; providers?: Array<{ id: string; configured: boolean }> };
      reverseGeocoding?: { providers?: Array<{ id: string; configured: boolean }> };
    }>("/location/providers")
      .then(({ nearby: nearbyStatus, reverseGeocoding }) => {
        if (!active) return;
        setNearbyProvider(nearbyStatus?.provider ?? "unconfigured");
        const nearbyLocationIqEnabled = nearbyStatus?.providers?.some(
          (provider) => provider.id === "locationiq" && provider.configured
        ) ?? false;
        const locationIqReverseConfigured = reverseGeocoding?.providers?.some(
          (provider) => provider.id === "locationiq" && provider.configured
        ) ?? false;
        setLocationIqNearbyDisabled(locationIqReverseConfigured && !nearbyLocationIqEnabled);
      })
      .catch(() => { if (active) setNearbyProvider("unconfigured"); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    api<ResearchStatus>("/research/status")
      .then((status) => {
        if (!active) return;
        setPlaceResearchEnabled(status.enabled);
        setPlaceResearchStatusLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setPlaceResearchEnabled(false);
        setPlaceResearchStatusLoaded(true);
      });
    return () => { active = false; };
  }, []);
  useEffect(() => () => liveNearbyResearchControllerRef.current?.abort(), []);

  async function run<T>(
    name: string,
    path: string,
    body: object,
    set: (v: T) => void,
    maximumAccuracyMeters?: number,
    onSuccess?: (value: T, location: LocationFix) => void
  ) {
    const needsFreshFix = name === "place" || name === "nearby";
    const requestGeneration = name === "nearby" ? ++nearbyRequestGeneration.current : null;
    setBusy(name);
    if (name === "nearby") {
      liveNearbyResearchControllerRef.current?.abort();
      liveNearbyResearchControllerRef.current = null;
      setLiveNearbyResearchBusy(false);
      setNearby(null);
      setLiveNearbyResearch(null);
      setLiveNearbyResearchError(null);
    }
    try {
      const currentLocation = device.coords && isLocationFresh(device.coords.timestamp) ? device.coords : null;
      const location = needsFreshFix
        ? await device.request()
        : currentLocation ?? device.coords;
      if (!location || !isLocationFresh(location.timestamp)) {
        toast.error(device.error ?? "Could not obtain a fresh device location. Update your location and try again.");
        return;
      }
      if (maximumAccuracyMeters !== undefined && location.accuracy > maximumAccuracyMeters) {
        if (name === "nearby" && requestGeneration !== null && location.accuracy <= MAX_WEB_AREA_SEARCH_ACCURACY_METERS) {
          setLookupCoordinates({ latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy });
          toast.info(`The ±${Math.round(location.accuracy)} m fix is too coarse for distance-verified map listings. Searching web sources by named area only.`);
          void researchLiveNearby(location, requestGeneration);
          return;
        }
        toast.error(`Location accuracy is ±${Math.round(location.accuracy)} m, too imprecise for this lookup. Improve location precision and try again.`);
        return;
      }
      const requestBody = needsFreshFix
        ? {
            ...body,
            latitude: location.latitude,
            longitude: location.longitude,
            ...(name === "nearby"
              ? { accuracy: location.accuracy, timestamp: location.timestamp }
              : {})
          }
        : body;
      if (requestGeneration !== null) {
        setLookupCoordinates({ latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy });
        void researchLiveNearby(location, requestGeneration);
      }
      const result = await api<T>(path, { method: "POST", body: requestBody });
      if (requestGeneration !== null && requestGeneration !== nearbyRequestGeneration.current) return;
      if (lookupCoordinates && movedBeyondReliableThreshold(lookupCoordinates, location)) {
        setPlace(null);
        setWeather(null);
        setForecast(null);
        setNearby(null);
      }
      set(result);
      onSuccess?.(result, location);
      setLookupCoordinates({ latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy });
    }
    catch (e) {
      if (requestGeneration === null || requestGeneration === nearbyRequestGeneration.current) {
        toast.error(e instanceof ApiError ? e.message : "That request failed.");
      }
    }
    finally {
      if (requestGeneration === null || requestGeneration === nearbyRequestGeneration.current) {
        setBusy(null);
      }
    }
  }
  function findAddress() {
    areaResearchGeneration.current++;
    setAreaResearchResult(null);
    setAreaResearchBusy(false);
    void run<Geocode>(
      "place",
      "/location/reverse-geocode",
      { ...pos, precise: preciseLookup, forceRefresh: true },
      setPlace,
      geocodeAccuracyLimit,
      (result) => {
        if (!preciseLookup || !researchAreaOnline || result.precision === "address") return;
        const generation = ++areaResearchGeneration.current;
        setAreaResearchBusy(true);
        void api<PlaceResearchResult>("/research/places", {
          method: "POST",
          body: { query: `named streets and landmarks near ${result.label}`.slice(0, 500) }
        })
          .then((research) => {
            if (generation === areaResearchGeneration.current) setAreaResearchResult(research);
          })
          .catch((error) => {
            if (generation === areaResearchGeneration.current) {
              toast.error(error instanceof ApiError ? error.message : "Could not research this named area.");
            }
          })
          .finally(() => {
            if (generation === areaResearchGeneration.current) setAreaResearchBusy(false);
          });
      }
    );
  }
  async function researchLiveNearby(location: LocationFix, requestGeneration: number) {
    if (placeResearchStatusLoaded && !placeResearchEnabled) {
      setLiveNearbyResearchError("Live web research is not configured on the server; only mapped-provider results are available.");
      return;
    }
    const controller = new AbortController();
    liveNearbyResearchControllerRef.current?.abort();
    liveNearbyResearchControllerRef.current = controller;
    setLiveNearbyResearchBusy(true);
    setLiveNearbyResearchError(null);
    try {
      const currentAddress = await api<Geocode>("/location/reverse-geocode", {
        method: "POST",
        body: { latitude: location.latitude, longitude: location.longitude, precise: false, forceRefresh: true },
        signal: controller.signal
      });
      if (requestGeneration !== nearbyRequestGeneration.current) return;
      const areaParts = [
        currentAddress.neighbourhood,
        currentAddress.locality,
        currentAddress.administrativeArea,
        currentAddress.region
      ].filter((part): part is string => Boolean(part?.trim()));
      const area = [...new Map(areaParts.map((part) => [part.toLocaleLowerCase(), part])).values()]
        .join(", ")
        .slice(0, 220);
      if (!area) {
        setLiveNearbyResearchError("A named local area was unavailable, so no coordinates were sent to web search.");
        return;
      }

      const categoryLabel = CATEGORIES.find(([id]) => id === category)?.[1] ?? "Nearby places";
      const categoryQuery = category === "places"
        ? "newly opened or recently updated businesses and public services"
        : `newly opened or recently updated ${categoryLabel.toLowerCase()}`;
      const year = new Date().getUTCFullYear();
      const result = await api<PlaceResearchResult>("/research/places", {
        method: "POST",
        body: { query: `${categoryQuery} near ${area}, current listings ${year}`.slice(0, 500), readPages: true },
        signal: controller.signal
      });
      if (requestGeneration === nearbyRequestGeneration.current) setLiveNearbyResearch(result);
    } catch (error) {
      if ((error as Error).name === "AbortError" || requestGeneration !== nearbyRequestGeneration.current) return;
      setLiveNearbyResearchError(error instanceof ApiError
        ? error.message
        : "Could not check live web sources for newer nearby places.");
    } finally {
      if (liveNearbyResearchControllerRef.current === controller) {
        liveNearbyResearchControllerRef.current = null;
        if (requestGeneration === nearbyRequestGeneration.current) setLiveNearbyResearchBusy(false);
      }
    }
  }
  useEffect(() => {
    if (!lookupCoordinates || !device.coords) return;
    if (!movedBeyondReliableThreshold(lookupCoordinates, device.coords)) return;
    nearbyRequestGeneration.current++;
    liveNearbyResearchControllerRef.current?.abort();
    liveNearbyResearchControllerRef.current = null;
    setLiveNearbyResearchBusy(false);
    setLiveNearbyResearch(null);
    setLiveNearbyResearchError(null);
    setBusy(null);
    setPlace(null);
    areaResearchGeneration.current++;
    setAreaResearchResult(null);
    setAreaResearchBusy(false);
    setWeather(null);
    setForecast(null);
    setNearby(null);
    setLookupCoordinates(null);
  }, [device.coords?.latitude, device.coords?.longitude, lookupCoordinates]);
  async function openLocationSettings() {
    try { await openNativeLocationSettings(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not open location settings."); }
  }
  async function toggleAlwaysShareLocation() {
    if (device.alwaysShareLocation) {
      device.disableAlwaysShareLocation();
      return;
    }
    const location = await device.request();
    if (location) device.enableAlwaysShareLocation();
    else toast.error(device.error ?? "Could not enable location sharing.");
  }
  async function openLocationMap() {
    const requestId = ++mapRequestGeneration.current;
    setMapOpen(true);
    setMapError(null);
    if (device.coords && isLocationFresh(device.coords.timestamp)) return;
    setMapLoading(true);
    try {
      const location = await device.request();
      if (!location && requestId === mapRequestGeneration.current) {
        setMapError(device.error ?? "Could not get a fresh device location. Check permission and try again.");
      }
    } catch (error) {
      if (requestId === mapRequestGeneration.current) {
        setMapError(error instanceof Error ? error.message : "Could not update your location.");
      }
    } finally {
      if (requestId === mapRequestGeneration.current) setMapLoading(false);
    }
  }
  function closeLocationMap() {
    mapRequestGeneration.current++;
    setMapOpen(false);
    setMapLoading(false);
    setMapError(null);
    if (searchParams.has("map")) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("map");
      setSearchParams(nextParams, { replace: true });
    }
  }
  useEffect(() => {
    if (searchParams.get("map") !== "1") {
      mapRouteHandled.current = false;
      return;
    }
    if (mapRouteHandled.current) return;
    mapRouteHandled.current = true;
    void openLocationMap();
  }, [searchParams, setSearchParams]);
  async function refreshMapLocation() {
    const requestId = ++mapRequestGeneration.current;
    setMapError(null);
    setMapLoading(true);
    try {
      const location = await device.request({ forceFresh: true });
      if (!location && requestId === mapRequestGeneration.current) {
        setMapError(device.error ?? "Could not get a fresh device location. Check permission and try again.");
      }
    } catch (error) {
      if (requestId === mapRequestGeneration.current) {
        setMapError(error instanceof Error ? error.message : "Could not update your location.");
      }
    } finally {
      if (requestId === mapRequestGeneration.current) setMapLoading(false);
    }
  }
  function toggleAutoResearchSurroundings() {
    if (!device.alwaysShareLocation) {
      toast.error("Enable continuous location sharing before automatically researching surroundings.");
      return;
    }
    device.setAutoResearchSurroundings(!device.autoResearchSurroundings);
  }
  function forgetLocation() {
    closeLocationMap();
    nearbyRequestGeneration.current++;
    liveNearbyResearchControllerRef.current?.abort();
    liveNearbyResearchControllerRef.current = null;
    setLiveNearbyResearchBusy(false);
    setLiveNearbyResearch(null);
    setLiveNearbyResearchError(null);
    setBusy(null);
    device.clear();
    setPlace(null);
    setWeather(null);
    setForecast(null);
    setNearby(null);
    setLookupCoordinates(null);
  }
  const pos = device.coords && positionIsCurrent
    ? { latitude: device.coords.latitude, longitude: device.coords.longitude }
    : null;

  return (
    <div className="page nearby-page">
      <PageHead title="Nearby" subtitle="Use your device location for a local address, weather, or nearby places." />

      <section className="panel nearby-location-panel">
        <div className="nearby-section-heading">
          <div>
            <h2><MapPin size={18} /> Your location</h2>
            <p className="small muted">Address and place searches request a fresh fix. Weather uses the latest current fix or map pin you selected.</p>
          </div>
          <div className="nearby-location-heading-actions">
            <span className={`status-pill ${device.coords?.userConfirmed ? "approximate" : !positionIsCurrent && device.coords ? "not_ready" : positionIsCurrent && locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? "approximate" : positionIsCurrent ? "ready" : ""}`} role="status">
              {device.coords?.userConfirmed
                ? "User-set map pin"
                : positionIsCurrent
                ? locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? `Approximate · ±${formatDistance(Math.round(locationAccuracyMeters))}` : `Current · ±${formatDistance(Math.round(locationAccuracyMeters))}`
                : device.coords ? "Last fix · stale" : "Not shared"}
            </span>
            <button type="button" className="btn primary" onClick={() => void openLocationMap()} disabled={mapLoading}>
              <MapIcon size={16} /> {device.coords && positionIsCurrent ? "Open map" : "Find me on map"}
            </button>
          </div>
        </div>
        {device.error && (
          <Notice tone={device.coords ? "warn" : "error"}>
            {device.coords
              ? `Could not refresh the location. ${positionIsCurrent ? "The latest fix is still current." : "The displayed fix is stale."} ${device.error}`
              : device.error}
          </Notice>
        )}
        <div className="nearby-location-grid">
          <div className="nearby-reading">
            {device.coords ? (
              <>
                <p className="nearby-reading-label">
                  {device.coords.userConfirmed
                    ? "User-set map location"
                    : positionIsCurrent
                    ? locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? "Approximate device location" : "Current device location"
                    : "Last known location"}
                </p>
                <strong className="nearby-coordinates">
                  {device.coords.latitude.toFixed(6)}, {device.coords.longitude.toFixed(6)}
                </strong>
                <dl className="nearby-facts">
                  {device.coords.userConfirmed
                    ? <div><dt>Source</dt><dd>Map pin selected by you</dd></div>
                    : <div><dt>Device-reported accuracy</dt><dd>±{formatDistance(Math.round(locationAccuracyMeters))}</dd></div>}
                  <div><dt>{device.coords.userConfirmed ? "Selected" : "Updated"}</dt><dd>{new Date(device.coords.timestamp).toLocaleString()}</dd></div>
                  {!device.coords.userConfirmed && positionIsCurrent && device.coords.speed !== undefined && <div><dt>Reported speed</dt><dd>{(device.coords.speed * 3.6).toFixed(1)} km/h</dd></div>}
                  {!device.coords.userConfirmed && positionIsCurrent && device.coords.heading !== undefined && <div><dt>Direction of travel</dt><dd>{Math.round(device.coords.heading)}°</dd></div>}
                  {!device.coords.userConfirmed && device.coords.altitude !== undefined && <div><dt>Altitude</dt><dd>{Math.round(device.coords.altitude)} m</dd></div>}
                </dl>
                <div className="nearby-action-row">
                  <button className="btn primary" onClick={() => void device.request({ forceFresh: true })} disabled={device.loading || device.permission === "denied"}>
                    <RefreshCw size={16} /> {device.loading ? <Spinner label="Updating location" /> : "Update location"}
                  </button>
                  {device.coords.userConfirmed && (
                    <button className="btn" onClick={() => device.discardConfirmedLocation()} disabled={device.loading}>
                      <MapPin size={16} /> Use GPS instead
                    </button>
                  )}
                  <button className="btn danger-outline" onClick={forgetLocation}>
                    <Trash2 size={16} /> Forget location & history
                  </button>
                </div>
              </>
            ) : (
              <div className="nearby-no-location">
                <div className="empty-icon"><LocateFixed size={24} /></div>
                <div>
                  <strong>No location shared yet</strong>
                  <p className="small muted">Share a one-time fix to see local information. Your browser or device will ask for permission.</p>
                </div>
                <button className="btn primary" onClick={() => void device.request()} disabled={device.loading || device.permission === "denied"}>
                  <MapPin size={16} /> {device.loading ? <Spinner label="Finding location" /> : "Share location once"}
                </button>
              </div>
            )}
          </div>

          <div className="nearby-control-stack">
            <section className="nearby-control-card" aria-labelledby="nearby-tracking-title">
              <div className="nearby-control-heading">
                <div><h3 id="nearby-tracking-title">Location tracking</h3><p className="small muted">Updates while tracking is active; it does not continuously send coordinates to chat.</p></div>
                <span className={`status-pill ${device.trackingState === "active" ? positionIsCurrent ? "ready" : "s-pending" : device.trackingState === "starting" ? "s-pending" : ""}`} role="status">
                  {device.trackingState === "active"
                    ? positionIsCurrent
                      ? device.trackingMode === "background" ? "Background tracking" : "Tracking"
                      : device.trackingMode === "background" ? "Waiting for background fix" : "Waiting for fix"
                    : device.trackingState === "starting" ? "Starting" : device.trackingState === "paused" ? "Paused" : "Off"}
                </span>
              </div>
              {device.trackingState === "active" && !positionIsCurrent && (
                <p className="small muted" role="status">
                  Tracking has started, but no fresh location fix has arrived yet. Keep the app open, check that device Location Services and Precise Location are enabled, and wait for a GPS update.
                </p>
              )}
              <div className="nearby-action-row">
                {device.trackingState === "active" ? (
                  <button className="btn" onClick={device.pauseTracking}><Pause size={16} /> Pause tracking</button>
                ) : device.trackingState === "starting" ? (
                  <button className="btn" disabled><Spinner label="Starting tracking" /></button>
                ) : (
                  <button className="btn primary" onClick={device.startTracking} disabled={device.permission === "denied"}>
                    <Play size={16} /> {device.trackingState === "paused" ? "Resume tracking" : "Start tracking"}
                  </button>
                )}
                {device.trackingState !== "off" && device.trackingState !== "starting" && (
                  <button className="btn danger-outline" onClick={device.stopTracking}><Square size={15} /> Stop tracking</button>
                )}
              </div>
              <label className="nearby-option">
                <input type="checkbox" checked={device.alwaysShareLocation} onChange={() => void toggleAlwaysShareLocation()} disabled={device.loading} />
                <span><strong>Keep location tracking active</strong><small>Keeps tracking on and attaches a fresh fix to each chat message. The native app can continue in the background only when your OS allows it; browser tracking pauses when its tab is hidden. Turn this off at any time.</small></span>
              </label>
              <label className="nearby-option">
                <input
                  type="checkbox"
                  checked={device.autoResearchSurroundings}
                  onChange={toggleAutoResearchSurroundings}
                  disabled={!device.alwaysShareLocation}
                />
                <span><strong>Automatically research surroundings</strong><small>Off by default. With continuous sharing enabled, searches mapped places within 5 km after a fresh fix, at most once every 15 minutes. This is a recent snapshot; every new nearby chat question makes a fresh provider request.</small></span>
              </label>
              {device.autoResearchSurroundings && (
                <p className="small muted" role="status">
                  {device.surroundingsState === "searching" ? "Researching mapped places around your current location…" :
                    device.surroundingsState === "ready" ? `Surroundings updated ${device.surroundings?.retrievedAt ? new Date(device.surroundings.retrievedAt).toLocaleTimeString() : "recently"}.` :
                      device.surroundingsState === "error" ? device.surroundingsError ?? "Surroundings research is unavailable." :
                        "Waiting for a fresh, accurate location fix."}
                </p>
              )}
              {device.surroundingsError && <Notice tone="warn">{device.surroundingsError}</Notice>}
              {device.autoResearchSurroundings && device.surroundings && (
                <div className="small muted">
                  <strong>Mapped places in your surroundings</strong>
                  {device.surroundings.results.length ? (
                    <ul>
                      {device.surroundings.results.slice(0, 8).map((item) => (
                        <li key={`${item.name}:${item.coordinates.latitude}:${item.coordinates.longitude}`}>
                          {item.name} · {formatDistance(item.distanceMeters)}
                        </li>
                      ))}
                    </ul>
                  ) : <p>No mapped places were returned for this search area.</p>}
                  <a href={device.surroundings.attributionUrl} target="_blank" rel="noopener noreferrer">{device.surroundings.attribution}</a>
                </div>
              )}
              {device.trackingNotice && <Notice tone="warn">{device.trackingNotice}</Notice>}
            </section>

            <section className="nearby-control-card" aria-labelledby="nearby-motion-title">
              <div className="nearby-control-heading">
                <div><h3 id="nearby-motion-title"><Activity size={17} /> Movement sensors</h3><p className="small muted">Runs with tracking where supported; background delivery depends on the operating system.</p></div>
                <span className={`status-pill ${device.motionState === "active" ? "ready" : device.motionState === "unavailable" ? "not_ready" : ""}`}>
                  {device.motionSupported === false ? `Unavailable · ${device.deviceFormFactor}` : device.motionState === "active" ? "On" : device.motionState}
                </span>
              </div>
              {device.motionSupported === false && device.motionState !== "active" && device.motionState !== "starting" ? (
                <p className="small muted">Motion sensors are unavailable on this device. Location tracking can still estimate movement from fresh GPS fixes.</p>
              ) : <div className="nearby-action-row">
                {device.motionState === "active" || device.motionState === "starting" ? (
                  <button className="btn" onClick={device.stopMotionMonitoring}><Pause size={16} /> Disable sensors</button>
                ) : (
                  <button className="btn" onClick={() => void device.startMotionMonitoring()}>
                    <Activity size={16} /> {device.motionState === "paused" ? "Resume sensors" : "Enable sensors"}
                  </button>
                )}
              </div>}
              <label className="nearby-option">
                <input type="checkbox" checked={device.shareMotionTelemetry} onChange={(event) => device.setShareMotionTelemetry(event.target.checked)} />
                <span><strong>Share sensor estimates with chat</strong><small>Off by default. Shares activity, orientation and heading when available; raw acceleration stays on this device.</small></span>
              </label>
              {device.motionError && <Notice tone="error">{device.motionError}</Notice>}
              {device.coords && device.trackingState === "active" && (
                <p className="nearby-live-status" role="status">
                  GPS estimate: {device.isCurrent ? device.coords.movementState : "uncertain"} · {formatDistance(Math.round(device.distanceTravelledMeters))} recorded since tracking began
                  {device.isCurrent && device.coords.speed !== undefined && device.coords.accuracy <= 100 ? ` · ${(device.coords.speed * 3.6).toFixed(1)} km/h` : ""}
                  {device.motionState === "active" && device.activityEstimate !== "UNKNOWN" ? ` · Sensor estimate: ${device.activityEstimate.toLowerCase().replaceAll("_", " ")}` : ""}
                </p>
              )}
            </section>
          </div>
        </div>

        {device.coords && locationAccuracyMeters > 1000 && (
          <Notice tone="warn">
            This fix is approximate (±{formatDistance(Math.round(locationAccuracyMeters))}), not a precise GPS reading. Street lookup requires accuracy within 500 m; nearby-place lookup requires 100 m or better. Weather can still use this approximate position. {nativeApp
              ? "Enable Precise Location for DreamLine AI in device settings, ensure Location Services are on, and try again outdoors with a clear view of the sky."
              : "Allow precise location for this site in your browser and device settings, ensure Location Services are on, and try again outdoors with a clear view of the sky."}
          </Notice>
        )}
        <div className="nearby-secondary-controls">
          <span className="small muted">Device permission: {device.permission}</span>
          <span className="grow" />
          {device.history.length > 0 && <button className="btn ghost sm" onClick={device.clearHistory}><Trash2 size={14} /> Delete history</button>}
          {nativeApp && device.permission === "denied" && <button className="btn ghost sm" onClick={() => void openLocationSettings()}>Open device settings</button>}
        </div>
        {device.history.length > 0 && (
          <details className="nearby-details">
            <summary>Recent location history ({device.history.length}; stored in this tab)</summary>
            <ul className="places">
              {device.history.slice(0, 10).map((entry, index) => (
                <li key={`${entry.timestamp}-${entry.latitude}-${entry.longitude}-${index}`}>
                  <div><strong>{new Date(entry.timestamp).toLocaleTimeString()}</strong> · {entry.latitude.toFixed(6)}, {entry.longitude.toFixed(6)}</div>
                  <div className="small muted">
                    ±{Math.round(entry.accuracy)} m · {entry.confidence} confidence · {entry.movement} · {entry.source}
                    {entry.speed !== undefined ? ` · ${(entry.speed * 3.6).toFixed(1)} km/h` : ""}
                    {entry.heading !== undefined ? ` · direction ${Math.round(entry.heading)}°` : ""}
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
        {device.permission === "denied" && (
          <Notice tone="warn">
            Location permission is blocked for this site. Turn on device location first, then
            {nativeApp ? " allow location in the app's device settings." : ` ${browserLocationHelp}`}
            {" "}DreamLine cannot change browser permission from inside the app.
          </Notice>
        )}
        <details className="nearby-details">
          <summary>About privacy and location accuracy</summary>
          <div className="nearby-details-content">
            <p>Location- or movement-dependent chat questions send one fresh fix with that message. Other chat messages include location only when continuous tracking is enabled. Location is not continuously streamed to the AI; a “Where am I?” reply includes and saves coordinates, while location metadata is not saved.</p>
            <p>{nativeApp
              ? "Background tracking depends on operating-system permissions, notifications, and battery policy. It may stop after force-quit or system restrictions; foreground tracking is used when background access is unavailable."
              : "Browser tracking pauses while this tab is hidden and resumes when it becomes visible. A screen wake lock cannot keep location active while the browser is in the background."}</p>
            <p>Device location may combine GPS, Wi-Fi, or cellular signals; the app cannot choose the source. Address and nearby results are estimates, not proof of an exact position.</p>
            {!nativeApp && <div className="row wrap">
              <span className="small muted">Screen wake lock: {device.wakeLockActive ? "active" : device.wakeLockEnabled ? "enabled" : "off"}</span>
              <button className="btn sm" onClick={() => void device.toggleScreenWakeLock()} disabled={!wakeLockSupported}>
                {device.wakeLockEnabled ? "Turn off wake lock" : "Keep screen awake"}
              </button>
              {device.wakeLockError && <Notice tone="error">{device.wakeLockError}</Notice>}
              {!wakeLockSupported && <span className="small muted">Not available in this browser.</span>}
            </div>}
          </div>
        </details>
      </section>

      {!pos ? <EmptyState icon={<Compass size={28} />} title={device.coords ? "Your last location is stale" : "Share your location to begin"}>Update your device location to look up your area, the weather, or places nearby.</EmptyState> : (
        <div className="grid-2">
          <section className="panel stack">
            <h2><CloudSun size={18} /> Weather</h2>
            <div className="row wrap">
              <button className="btn" disabled={!!busy} onClick={() => void run<Weather>("weather", "/location/weather", pos, setWeather)}>{busy === "weather" ? <Spinner label="Loading weather" /> : "Current weather"}</button>
              <button className="btn" disabled={!!busy} onClick={() => void run<Forecast>("forecast", "/location/forecast", pos, setForecast)}>{busy === "forecast" ? <Spinner label="Loading forecast" /> : "24-hour forecast"}</button>
              <button className="btn primary" disabled={!!busy} title={`A fresh device fix is requested; this lookup requires accuracy within ${formatDistance(geocodeAccuracyLimit)}.`} onClick={findAddress}>{busy === "place" ? <Spinner label="Finding address" /> : preciseLookup ? "Find address" : "Name this area"}</button>
            </div>
            <label className="check">
              <input type="checkbox" checked={preciseLookup} onChange={(event) => setPreciseLookup(event.target.checked)} />
              <span>Precise address lookup (shares exact coordinates with configured map services)</span>
            </label>
            {preciseLookup && <label className="check">
              <input type="checkbox" checked={researchAreaOnline} disabled={!placeResearchEnabled} onChange={(event) => setResearchAreaOnline(event.target.checked)} />
              <span>If no street is mapped, search the web for this area name (not your coordinates)</span>
            </label>}
            {preciseLookup && !placeResearchEnabled && <p className="small muted">Area web research is unavailable until a web-search provider is configured.</p>}
            <details className="nearby-details">
              <summary>What gets shared and lookup limits</summary>
              <p className="small muted">Area lookup rounds coordinates to about a 100 m grid; precise lookup shares exact coordinates and requires accuracy within 500 m. Nearby distance search requires accuracy within 100 m. Map coverage can be incomplete.</p>
              <p className="small muted">Each lookup bypasses the app's cached answer. Precise lookup compares configured geocoders and prioritizes agreement among LocationIQ, Geoapify, and OpenStreetMap. TomTom stays last in the comparison and cannot override conflicting results. Provider data may still be outdated; provider quotas or fees may apply.</p>
            </details>
            {place && <div className="result"><strong>{place.label}</strong> <span className="small muted">({place.precision} lookup)</span>{place.plusCode && <><br /><span className="small">Plus Code: <strong>{place.plusCode}</strong></span></>}<br /><a className="small" href={place.attributionUrl} target="_blank" rel="noopener noreferrer">{place.attribution}</a></div>}
            {place && (
              place.ignoredProviders?.length || (place.providerMatches && place.providerMatches.length > 1)
            ) && (
              <details className="nearby-details">
                <summary>
                  {place.ignoredProviders?.length
                    ? `Compare sources (conflicting results are shown but not selected: ${place.ignoredProviders.map(providerLabel).join(", ")})`
                    : "Compare map sources"}
                </summary>
                <ul>{place.providerMatches && orderedGeocodeProviderMatches(place.providerMatches).map((match) => (
                  <li key={`${match.provider}-${match.label}`}>
                    {providerLabel(match.provider)}{place.ignoredProviders?.includes(match.provider) ? " (not used for the main result)" : ""}: {match.label}
                  </li>
                ))}</ul>
              </details>
            )}
            {place && preciseLookup && place.precision !== "address" && !place.providerMatches?.length && (
              <Notice tone="warn">No mapped street-level address was found for this point. Device accuracy describes how precisely the device estimated its position, not whether map data contains a street here. Use the coordinates or Plus Code to identify the point; the area label is not a street address.</Notice>
            )}
            {areaResearchBusy && <div role="status"><Spinner label="Researching the named area" /></div>}
            {areaResearchResult && (
              <section className="result stack" aria-label="Web research for this area">
                <strong>Web research for {areaResearchResult.query}</strong>
                <p className="small muted">These provider snippets may help identify local names, but they are not map-verified and do not establish an exact street address or your precise position.</p>
                {areaResearchResult.partial && <Notice tone="warn">Some web sources were unavailable; the findings may be incomplete.</Notice>}
                {!areaResearchResult.sources.length
                  ? <p className="small muted">No usable web mentions were returned for this area.</p>
                  : <ul className="places">{areaResearchResult.sources.map((source) => (
                    <li key={`${source.provider}:${source.url}`}>
                      <a href={source.url} target="_blank" rel="noopener noreferrer nofollow"><strong>{source.title}</strong></a>
                      <span className="small muted">{source.provider}{source.publishedAt ? ` · Provider date: ${new Date(source.publishedAt).toLocaleDateString()}` : ""}</span>
                      <p className="small">{cleanResearchExcerpt(source.content)}</p>
                    </li>
                  ))}</ul>}
              </section>
            )}
            {weather && (
              <div className="result weather">
                <div className="temp">{Math.round(weather.temperatureC)}°C</div>
                <div><strong>{weather.location}</strong><div className="muted">{weather.condition}</div>
                  <div className="small muted">Feels like {Math.round(weather.feelsLikeC)}°C · Humidity {weather.humidityPercent}% · Wind {(weather.windSpeedMetersPerSecond * 3.6).toFixed(0)} km/h</div>
                  <div className="small muted">Observed {new Date(weather.observedAt).toLocaleString()}</div></div>
                {weather.attribution && <div className="small muted">{weather.attribution}</div>}
              </div>
            )}
            {forecast && (
              <>
                {forecast.attribution && <div className="small muted">{forecast.attribution}</div>}
                <ul className="forecast">
                  {forecast.periods.map((p) => (
                    <li key={p.at}><span className="small muted">{new Date(p.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span><strong>{Math.round(p.temperatureC)}°</strong><span className="small">{p.condition}</span></li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="panel stack">
            <h2><Store size={18} /> Places nearby</h2>
            <div className="row wrap">
              <label className="field inline">Looking for
                <select className="select" value={category} onChange={(e) => {
                  nearbyRequestGeneration.current++;
                  liveNearbyResearchControllerRef.current?.abort();
                  liveNearbyResearchControllerRef.current = null;
                  setLiveNearbyResearchBusy(false);
                  setLiveNearbyResearch(null);
                  setLiveNearbyResearchError(null);
                  setBusy(null);
                  setCategory(e.target.value);
                  setNearby(null);
                }}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </label>
              <label className="field inline">Within
                <select className="select" value={radius} onChange={(e) => {
                  nearbyRequestGeneration.current++;
                  liveNearbyResearchControllerRef.current?.abort();
                  liveNearbyResearchControllerRef.current = null;
                  setLiveNearbyResearchBusy(false);
                  setLiveNearbyResearch(null);
                  setLiveNearbyResearchError(null);
                  setBusy(null);
                  setRadius(Number(e.target.value));
                  setNearby(null);
                }}>{RADII.map((r) => <option key={r} value={r}>{formatDistance(r)}</option>)}</select>
              </label>
              <button
                className="btn primary"
                disabled={!!busy}
                title={`Map listings require accuracy within ${formatDistance(MAX_NEARBY_ACCURACY_METERS)}; less precise fixes can only search web sources by named area.`}
                onClick={() => {
                  void run<Nearby>("nearby", "/location/nearby", {
                    ...pos,
                    accuracy: device.coords?.accuracy,
                    timestamp: device.coords?.timestamp,
                    category,
                    radiusMeters: radius
                  }, setNearby, MAX_NEARBY_ACCURACY_METERS);
                }}
              >{busy === "nearby" ? <Spinner label="Searching places" /> : "Find places"}</button>
            </div>
            <p className="small muted">Each lookup starts a live web search for newer local leads using only a named area, never raw coordinates. Mapped listings require a fresh fix within ±100 m; a coarser fix up to ±5 km runs area-only web research without mapped distances. Up to 3 source pages may be read. Provider quotas or extraction costs may apply; limited to 10 research searches per hour.</p>
            {nearbyProvider === "google_places" ? (
              <Notice tone="warn">Google Places is used for the closest 1 km when explicitly enabled and may incur charges. Geoapify and eligible LocationIQ providers can search the selected radius; TomTom is only used beyond 1 km and never supplies the closest listings. Every new lookup requests fresh provider results; Google listings link to Google Maps.</Notice>
            ) : nearbyProvider === "unconfigured" ? (
              <Notice tone="warn">No close-range places provider is configured. Add a Geoapify key or explicitly enable Google Places on the server. TomTom alone can only contribute to searches wider than 1 km.</Notice>
            ) : (
              <p className="small muted">Geoapify and eligible LocationIQ sources can search your selected radius. TomTom is only used beyond 1 km and its closer results are excluded. If Google Places is explicitly enabled, it checks the closest 1 km and may incur charges. Results are grouped by distance and show their source; provider coverage can still be incomplete.</p>
            )}
            {locationIqNearbyDisabled && <Notice tone="warn">LocationIQ is configured for reverse geocoding, but its Nearby/POI service is not enabled. Its published Free plan does not list Nearby access; it will stay out of place searches unless your account confirms entitlement and `LOCATIONIQ_NEARBY_ENABLED=true` is set on the server.</Notice>}
            <p className="small muted">Searches need a fresh fix accurate to ±100 m or better. Results stay within your chosen radius and prioritize up to 14 listings within 1 km plus up to 6 farther listings; unused farther slots go to closer results. These are mapped businesses and places—not detection of every physical object—and real places may be missing from provider data.</p>
            {locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS && <p className="small muted">The current device fix is uncertain by ±{formatDistance(Math.round(locationAccuracyMeters))}; distance-verified map search needs {formatDistance(MAX_NEARBY_ACCURACY_METERS)} or better. Find places can still use a fresh fix up to {formatDistance(MAX_WEB_AREA_SEARCH_ACCURACY_METERS)} for named-area web research only.</p>}
            {nearby?.unavailableProviders?.length ? (
              <Notice tone="warn">Some data sources did not respond: {nearby.unavailableProviders.map(providerLabel).join(", ")}. The results below are partial.</Notice>
            ) : null}
            {nearby && (nearby.results.length === 0 ? <p className="muted">No mapped {nearby.category.toLowerCase()} listings were returned by {(nearby.providers ?? [{ id: nearby.provider ?? "unknown" }]).map(({ id }) => providerLabel(id)).join(", ")} within {formatDistance(nearby.radiusMeters)}. This does not prove that no such places exist.</p> : (
              <>
                {[
                  {
                    id: "close",
                    title: `Closest · within ${formatDistance(Math.min(CLOSE_PLACES_RADIUS_METERS, nearby.radiusMeters))}`,
                    places: nearby.results.filter((item) => item.distanceMeters <= Math.min(CLOSE_PLACES_RADIUS_METERS, nearby.radiusMeters))
                  },
                  {
                    id: "extended",
                    title: `Further away · beyond ${formatDistance(CLOSE_PLACES_RADIUS_METERS)}`,
                    places: nearby.results.filter((item) => item.distanceMeters > CLOSE_PLACES_RADIUS_METERS)
                  }
                ].filter((group) => group.places.length > 0).map((group) => (
                  <section className="nearby-proximity-group" key={group.id} aria-label={group.title}>
                    <h3>{group.title}<span>{group.places.length} {group.places.length === 1 ? "place" : "places"}</span></h3>
                    <ul className="places">
                      {group.places.map((p) => (
                        <li key={`${p.name}:${p.coordinates.latitude}:${p.coordinates.longitude}`}>
                          <div><strong>{p.name}</strong> <span className="muted small">{formatDistance(p.distanceMeters)}</span></div>
                          <div className="small muted">{p.category}</div>
                          <div className="small muted">{[p.address, p.openingHours, p.phone].filter(Boolean).join(" · ")}</div>
                          <div className="small muted">Mapped by {(p.providers ?? (p.provider ? [p.provider] : [nearby.provider ?? "unknown"])).map(providerLabel).join(", ")}</div>
                          <div className="row small">
                            <a href={p.directionsUrl} target="_blank" rel="noopener noreferrer"><Navigation size={13} /> Directions</a>
                            <a href={p.googleMapsUri ?? p.openStreetMapUrl ?? p.directionsUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Map</a>
                            {p.website && <a href={p.website} target="_blank" rel="noopener noreferrer nofollow"><ExternalLink size={13} /> Website</a>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </>
            ))}
            {nearby && (nearby.providers?.length
              ? <div className="row small wrap">{nearby.providers.map((source) => (
                  <a key={source.id} href={source.attributionUrl} target="_blank" rel="noopener noreferrer">{source.attribution}</a>
                ))}</div>
              : <a className="small" href={nearby.attributionUrl} target="_blank" rel="noopener noreferrer">{nearby.attribution}</a>)}
            {nearby?.retrievedAt && <p className="small muted">Retrieved {new Date(nearby.retrievedAt).toLocaleString()}.</p>}
            {nearby && <p className="small muted">Opening directions may share the selected place coordinates with Google Maps.</p>}
            {liveNearbyResearchBusy && <div role="status"><Spinner label="Checking live web sources for newer nearby places" /></div>}
            {liveNearbyResearchError && <Notice tone="warn">{liveNearbyResearchError}</Notice>}
            {liveNearbyResearch && (
              <section className="result stack" aria-label="Live web leads near your area">
                <h3>Additional live web leads</h3>
                <p className="small muted">
                  Searched {new Date(liveNearbyResearch.searchedAt).toLocaleString()} for “{liveNearbyResearch.query}”.
                  These results come from web sources, not verified map listings. They may be stale or imprecise, and are not placed on the map or assigned a distance.
                </p>
                {lookupCoordinates && lookupCoordinates.accuracy > MAX_NEARBY_ACCURACY_METERS && (
                  <Notice tone="warn">The device fix was only accurate to ±{formatDistance(Math.round(lookupCoordinates.accuracy))}; this search is area-only and may include nearby districts. No precise location or distance is implied.</Notice>
                )}
                {liveNearbyResearch.pageReads.attempted > 0 && (
                  <p className="small muted">{liveNearbyResearch.pageReads.provider} read {liveNearbyResearch.pageReads.succeeded} of {liveNearbyResearch.pageReads.attempted} source pages.</p>
                )}
                {liveNearbyResearch.partial && <Notice tone="warn">Some web-search providers were unavailable; the live findings may be incomplete.</Notice>}
                {!liveNearbyResearch.sources.length
                  ? <p className="small muted">No usable live web mentions were returned for this search.</p>
                  : <ul className="places">{liveNearbyResearch.sources.map((source) => (
                    <li key={`${source.provider}:${source.url}`}>
                      <a href={source.url} target="_blank" rel="noopener noreferrer nofollow"><strong>{source.title}</strong></a>
                      <span className="small muted">
                        {source.provider ?? "Web source"}
                        {source.pageRead ? " · page read" : " · search snippet"}
                        {source.publishedAt ? ` · source date ${new Date(source.publishedAt).toLocaleDateString()}` : " · no source date"}
                      </span>
                      <p className="small">{cleanResearchExcerpt(source.content)}</p>
                    </li>
                  ))}</ul>}
              </section>
            )}
          </section>
        </div>
      )}
      {lookupCoordinates && (place || weather || forecast || nearby || liveNearbyResearch) && (
        <p className="nearby-result-context" role="status">Results are for the location used at lookup. They clear when tracking reports movement beyond the location accuracy uncertainty (at least {CLEAR_RESULTS_AFTER_MOVEMENT_METERS} m).</p>
      )}
      {mapOpen && (
        <Modal
          title="Your device location map"
          onClose={closeLocationMap}
          wide
          footer={(
            <>
              {device.trackingState === "active" ? (
                <button type="button" className="btn" onClick={device.pauseTracking}><Pause size={16} /> Pause tracking</button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  onClick={device.startTracking}
                  disabled={device.trackingState === "starting" || device.permission === "denied"}
                >
                  {device.trackingState === "starting" ? <Spinner label="Starting tracking" /> : <><Play size={16} /> {device.trackingState === "paused" ? "Resume live tracking" : "Start live tracking"}</>}
                </button>
              )}
              {device.trackingState !== "off" && device.trackingState !== "starting" && (
                <button type="button" className="btn danger-outline" onClick={device.stopTracking}><Square size={15} /> Stop tracking</button>
              )}
              <button type="button" className="btn" onClick={closeLocationMap}>Done</button>
            </>
          )}
        >
          <div className="nearby-map-summary">
            <div>
              <span className={`status-pill ${positionIsCurrent ? locationAccuracyMeters <= MAX_NEARBY_ACCURACY_METERS ? "ready" : "approximate" : "not_ready"}`}>
                {positionIsCurrent ? "Current device fix" : device.coords ? "Last known fix" : "Waiting for location"}
              </span>
              {device.coords && <p className="small muted">{device.coords.latitude.toFixed(6)}, {device.coords.longitude.toFixed(6)} · ±{formatDistance(Math.round(device.coords.accuracy))} · {new Date(device.coords.timestamp).toLocaleTimeString()}</p>}
            </div>
            <div className="nearby-map-movement" role="status">
              <Activity size={16} />
              <span><strong>{device.isCurrent ? device.movement : "uncertain"}</strong>
                <small>{device.trackingState === "active"
                  ? device.motionState === "active" && device.activityEstimate !== "UNKNOWN"
                    ? `Sensor estimate: ${device.activityEstimate.toLowerCase().replaceAll("_", " ")}`
                    : "Movement estimated from location updates"
                  : "Start tracking to detect movement continuously"}</small>
              </span>
            </div>
          </div>
          {mapError ? <Notice tone="error">{mapError}</Notice> : device.error && <Notice tone="error">{device.error}</Notice>}
          {device.trackingNotice && <Notice tone="warn">{device.trackingNotice}</Notice>}
          {device.motionError && <Notice tone="error">{device.motionError}</Notice>}
          {mapLoading && !device.coords && <div className="empty"><Spinner label="Getting a fresh device location" /></div>}
          {device.coords && (
            <Suspense fallback={<div className="empty"><Spinner label="Opening map" /></div>}>
              <DeviceLocationMap
                location={device.coords}
                places={nearby?.results ?? []}
                sources={nearby?.providers ?? []}
                refreshing={mapLoading}
                onRefresh={() => void refreshMapLocation()}
                onLocationConfirm={(lat, lng, plusCode) => device.confirmLocation(lat, lng, plusCode)}
              />
            </Suspense>
          )}
          {!device.coords && !mapLoading && (
            <div className="empty">
              <div className="empty-icon"><LocateFixed size={24} /></div>
              <h3>Location is needed to place the map</h3>
              <p>Allow location access when your device asks. DreamLine will show the reported accuracy instead of guessing.</p>
              <button type="button" className="btn primary" onClick={() => void refreshMapLocation()}><RefreshCw size={16} /> Try again</button>
            </div>
          )}
          <div className="nearby-map-movement-note">
            <p className="small muted">Live movement requires location tracking to be on. Tracking requests location updates; motion sensors, when available, are used only as estimates. You can pause or stop tracking at any time.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
