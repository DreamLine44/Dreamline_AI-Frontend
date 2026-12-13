import { useEffect, useRef, useState } from "react";
import { Activity, CloudSun, Compass, ExternalLink, LocateFixed, MapPin, Navigation, Pause, Play, RefreshCw, Square, Store, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatDistance } from "../lib/format";
import type { Forecast, Geocode, Nearby, Weather } from "../lib/types";
import { isLocationFresh, useDeviceLocation } from "../context/LocationContext";
import { isNativeApp, openNativeLocationSettings } from "../lib/nativeLocation";
import { useToast } from "../context/ToastContext";
import { EmptyState, Notice, PageHead, Spinner } from "../components/ui";

const CATEGORIES: [string, string][] = [
  ["places", "Nearby places"], ["pharmacy", "Pharmacies"], ["food", "Food"], ["groceries", "Groceries"], ["fuel", "Fuel stations"], ["healthcare", "Healthcare"], ["hospitals", "Hospitals"], ["hotels", "Hotels and lodging"],
  ["banks", "Banks"], ["atms", "ATMs"], ["shopping", "Shopping centres"], ["parks", "Parks"], ["transit", "Public transport"], ["post_offices", "Post offices"]
];
const RADII = [500, 1000, 2000, 5000];
const MAX_NEARBY_ACCURACY_METERS = 100;
const CLEAR_RESULTS_AFTER_MOVEMENT_METERS = 100;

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

export default function NearbyPage() {
  const toast = useToast();
  const device = useDeviceLocation();
  const [busy, setBusy] = useState<string | null>(null);
  const [place, setPlace] = useState<Geocode | null>(null);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [nearby, setNearby] = useState<Nearby | null>(null);
  const [nearbyProvider, setNearbyProvider] = useState<string>("unconfigured");
  const [locationIqNearbyDisabled, setLocationIqNearbyDisabled] = useState(false);
  const nearbyRequestGeneration = useRef(0);
  const [lookupCoordinates, setLookupCoordinates] = useState<{ latitude: number; longitude: number; accuracy: number } | null>(null);
  const [category, setCategory] = useState("pharmacy");
  const [radius, setRadius] = useState(5000);
  const [preciseLookup, setPreciseLookup] = useState(false);
  const positionIsCurrent = device.coords ? isLocationFresh(device.coords.timestamp) : false;
  const locationAccuracyMeters = device.coords?.accuracy ?? Infinity;
  const geocodeAccuracyLimit = preciseLookup ? 100 : 5000;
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

  async function run<T>(name: string, path: string, body: object, set: (v: T) => void, maximumAccuracyMeters?: number) {
    const needsFreshFix = name === "place" || name === "nearby";
    const requestGeneration = name === "nearby" ? ++nearbyRequestGeneration.current : null;
    setBusy(name);
    if (name === "nearby") setNearby(null);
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
      const result = await api<T>(path, { method: "POST", body: requestBody });
      if (requestGeneration !== null && requestGeneration !== nearbyRequestGeneration.current) return;
      if (lookupCoordinates && movedBeyondReliableThreshold(lookupCoordinates, location)) {
        setPlace(null);
        setWeather(null);
        setForecast(null);
        setNearby(null);
      }
      set(result);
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
  useEffect(() => {
    if (!lookupCoordinates || !device.coords) return;
    if (!movedBeyondReliableThreshold(lookupCoordinates, device.coords)) return;
    nearbyRequestGeneration.current++;
    setBusy(null);
    setPlace(null);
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
  function toggleAutoResearchSurroundings() {
    if (!device.alwaysShareLocation) {
      toast.error("Enable continuous location sharing before automatically researching surroundings.");
      return;
    }
    device.setAutoResearchSurroundings(!device.autoResearchSurroundings);
  }
  function forgetLocation() {
    nearbyRequestGeneration.current++;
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
            <p className="small muted">Address and place searches request a fresh fix. Weather uses your latest current fix.</p>
          </div>
          <span className={`status-pill ${!positionIsCurrent && device.coords ? "not_ready" : positionIsCurrent && locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? "approximate" : positionIsCurrent ? "ready" : ""}`} role="status">
            {positionIsCurrent
              ? locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? `Approximate · ±${formatDistance(Math.round(locationAccuracyMeters))}` : `Current · ±${formatDistance(Math.round(locationAccuracyMeters))}`
              : device.coords ? "Last fix · stale" : "Not shared"}
          </span>
        </div>
        {device.error && <Notice tone="error">{device.error}</Notice>}
        <div className="nearby-location-grid">
          <div className="nearby-reading">
            {device.coords ? (
              <>
                <p className="nearby-reading-label">
                  {positionIsCurrent
                    ? locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? "Approximate device location" : "Current device location"
                    : "Last known location"}
                </p>
                <strong className="nearby-coordinates">
                  {device.coords.latitude.toFixed(6)}, {device.coords.longitude.toFixed(6)}
                </strong>
                <dl className="nearby-facts">
                  <div><dt>Accuracy</dt><dd>±{formatDistance(Math.round(locationAccuracyMeters))}</dd></div>
                  <div><dt>Updated</dt><dd>{new Date(device.coords.timestamp).toLocaleString()}</dd></div>
                  {positionIsCurrent && device.coords.speed !== undefined && <div><dt>Reported speed</dt><dd>{(device.coords.speed * 3.6).toFixed(1)} km/h</dd></div>}
                  {positionIsCurrent && device.coords.heading !== undefined && <div><dt>Direction of travel</dt><dd>{Math.round(device.coords.heading)}°</dd></div>}
                  {device.coords.altitude !== undefined && <div><dt>Altitude</dt><dd>{Math.round(device.coords.altitude)} m</dd></div>}
                </dl>
                <div className="nearby-action-row">
                  <button className="btn primary" onClick={() => void device.request()} disabled={device.loading || device.permission === "denied"}>
                    <RefreshCw size={16} /> {device.loading ? <Spinner label="Updating location" /> : "Update location"}
                  </button>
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
                <span><strong>Include location in every chat</strong><small>When enabled, a fresh location is attached to each message. Turn this off at any time.</small></span>
              </label>
              <label className="nearby-option">
                <input
                  type="checkbox"
                  checked={device.autoResearchSurroundings}
                  onChange={toggleAutoResearchSurroundings}
                  disabled={!device.alwaysShareLocation}
                />
                <span><strong>Automatically research surroundings</strong><small>Off by default. With continuous sharing enabled, searches mapped places within 5 km after a fresh fix, at most once every 15 minutes. Results stay in this app for up to 10 minutes and may be reused for a nearby chat question.</small></span>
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
                <div><h3 id="nearby-motion-title"><Activity size={17} /> Movement sensors</h3><p className="small muted">Optional estimates from supported device sensors.</p></div>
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
            This fix is approximate (±{formatDistance(Math.round(locationAccuracyMeters))}), not a precise GPS reading. Address and nearby-place lookups require accuracy within 100 m; weather can still use this approximate position. {nativeApp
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
            <p>Location- or movement-dependent chat questions send one fresh fix with that message. Other chat messages include location only when “Include location in every chat” is enabled. Location is not continuously streamed to the AI or saved in conversation history.</p>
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
              <button className="btn" disabled={!!busy} title={`A fresh device fix is requested; this lookup requires accuracy within ${formatDistance(geocodeAccuracyLimit)}.`} onClick={() => void run<Geocode>("place", "/location/reverse-geocode", { ...pos, precise: preciseLookup }, setPlace, geocodeAccuracyLimit)}>{busy === "place" ? <Spinner label="Finding address" /> : preciseLookup ? "Find address" : "Name this area"}</button>
            </div>
            <label className="check">
              <input type="checkbox" checked={preciseLookup} onChange={(event) => setPreciseLookup(event.target.checked)} />
              <span>Use precise address lookup (sends full coordinates to configured geocoding providers until one returns an address)</span>
            </label>
            <details className="nearby-details">
              <summary>What gets shared and lookup limits</summary>
              <p className="small muted">Area lookup sends coordinates rounded to three decimal places (about a 100 m grid) and requires device accuracy within 5 km. Precise address lookup requires accuracy within 100 m, sends full coordinates to the configured location providers as needed, and may still return only an approximate place.</p>
            </details>
            {place && <div className="result"><strong>{place.label}</strong> <span className="small muted">({place.precision} lookup)</span><br /><a className="small" href={place.attributionUrl} target="_blank" rel="noopener noreferrer">{place.attribution}</a></div>}
            {place && preciseLookup && place.precision !== "address" && (
              <Notice tone="warn">
                {place.providerMatches && place.providerMatches.length > 1
                  ? <>Your device's accuracy describes the coordinates, not confidence in the map label. Configured geocoders disagree on the approximate area; none confirms your exact locality:
                    <ul>{place.providerMatches.map((match) => <li key={`${match.provider}-${match.label}`}>{providerLabel(match.provider)}: {match.label}</li>)}</ul>
                  </>
                  : "No configured geocoder returned a street-level address for this coordinate. Device accuracy describes the coordinates, not confidence in this map label; the place name above is only an approximate mapped area."}
              </Notice>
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
                <select className="select" value={category} onChange={(e) => { nearbyRequestGeneration.current++; setBusy(null); setCategory(e.target.value); setNearby(null); }}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </label>
              <label className="field inline">Within
                <select className="select" value={radius} onChange={(e) => { nearbyRequestGeneration.current++; setBusy(null); setRadius(Number(e.target.value)); setNearby(null); }}>{RADII.map((r) => <option key={r} value={r}>{formatDistance(r)}</option>)}</select>
              </label>
              <button
                className="btn primary"
                disabled={!!busy}
                title={`A current device fix is required; nearby search requires accuracy within ${formatDistance(MAX_NEARBY_ACCURACY_METERS)}.`}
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
            {nearbyProvider === "google_places" ? (
              <Notice tone="warn">Google Places may incur charges. Coordinates are sent to Google when it handles a nearby search, after earlier configured providers if available. Google listings are live and are not saved in chat history.</Notice>
            ) : nearbyProvider === "unconfigured" ? (
              <Notice tone="warn">No live places provider is configured. Add a Geoapify or TomTom key on the server to enable nearby searches.</Notice>
            ) : (
              <p className="small muted">Search combines listings from configured Geoapify, entitled LocationIQ, and TomTom providers to improve local coverage; each provider may use its own request quota. Google Places, if enabled, is only queried when those return no listings and may incur charges. Provider map data can still be incomplete.</p>
            )}
            {locationIqNearbyDisabled && <Notice tone="warn">LocationIQ is configured for reverse geocoding, but its Nearby/POI service is not enabled. Its published Free plan does not list Nearby access; it will stay out of place searches unless your account confirms entitlement and `LOCATIONIQ_NEARBY_ENABLED=true` is set on the server.</Notice>}
            <p className="small muted">The default search radius is 5 km to include surrounding settlements; choose a smaller radius to narrow it. Searches require a fresh device fix accurate to ±100 m or better. Results are limited to the selected radius, sorted by straight-line distance (road distance may differ), and include up to 20 mapped listings. We do not silently expand the search radius; provider data may omit real places.</p>
            {locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS && <p className="small muted">The current device fix is uncertain by ±{formatDistance(Math.round(locationAccuracyMeters))}; nearby search requires {formatDistance(MAX_NEARBY_ACCURACY_METERS)} or better. Find places requests another fix and continues only if it meets that limit.</p>}
            {nearby && (nearby.results.length === 0 ? <p className="muted">No mapped {nearby.category.toLowerCase()} listings were returned by {(nearby.providers ?? [{ id: nearby.provider ?? "unknown" }]).map(({ id }) => providerLabel(id)).join(", ")} within {formatDistance(nearby.radiusMeters)}. This does not prove that no such places exist.</p> : (
              <ul className="places">
                {nearby.results.map((p) => (
                  <li key={p.googleMapsUri ?? p.openStreetMapUrl ?? p.directionsUrl}>
                    <div><strong>{p.name}</strong> <span className="muted small">{formatDistance(p.distanceMeters)}</span></div>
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
            ))}
            {nearby && (nearby.providers?.length
              ? <div className="row small wrap">{nearby.providers.map((source) => (
                  <a key={source.id} href={source.attributionUrl} target="_blank" rel="noopener noreferrer">{source.attribution}</a>
                ))}</div>
              : <a className="small" href={nearby.attributionUrl} target="_blank" rel="noopener noreferrer">{nearby.attribution}</a>)}
            {nearby?.retrievedAt && <p className="small muted">Retrieved {new Date(nearby.retrievedAt).toLocaleString()}.</p>}
            {nearby && <p className="small muted">Opening directions may share the selected place coordinates with Google Maps.</p>}
          </section>
        </div>
      )}
      {lookupCoordinates && (place || weather || forecast || nearby) && (
        <p className="nearby-result-context" role="status">Results are for the location used at lookup. They clear when tracking reports movement beyond the location accuracy uncertainty (at least {CLEAR_RESULTS_AFTER_MOVEMENT_METERS} m).</p>
      )}
    </div>
  );
}
