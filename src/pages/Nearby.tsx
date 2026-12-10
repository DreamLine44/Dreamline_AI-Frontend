import { useEffect, useState } from "react";
import { CloudSun, Compass, ExternalLink, MapPin, Navigation, Store } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatDistance } from "../lib/format";
import type { Forecast, Geocode, Nearby, Weather } from "../lib/types";
import { isLocationFresh, useDeviceLocation } from "../context/LocationContext";
import { useToast } from "../context/ToastContext";
import { EmptyState, Notice, PageHead, Spinner } from "../components/ui";

const CATEGORIES: [string, string][] = [
  ["pharmacy", "Pharmacies"], ["food", "Food"], ["groceries", "Groceries"], ["fuel", "Fuel stations"], ["healthcare", "Healthcare"], ["hospitals", "Hospitals"], ["hotels", "Hotels and lodging"],
  ["banks", "Banks"], ["atms", "ATMs"], ["shopping", "Shopping centres"], ["parks", "Parks"], ["transit", "Public transport"], ["post_offices", "Post offices"]
];
const RADII = [500, 1000, 2000, 5000];
const MAX_NEARBY_ACCURACY_METERS = 100;

export default function NearbyPage() {
  const toast = useToast();
  const device = useDeviceLocation();
  const [busy, setBusy] = useState<string | null>(null);
  const [place, setPlace] = useState<Geocode | null>(null);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [nearby, setNearby] = useState<Nearby | null>(null);
  const [nearbyProvider, setNearbyProvider] = useState<"google_places" | "openstreetmap" | null>(null);
  const [category, setCategory] = useState("pharmacy");
  const [radius, setRadius] = useState(2000);
  const [preciseLookup, setPreciseLookup] = useState(false);
  const positionIsCurrent = device.coords ? isLocationFresh(device.coords.timestamp) : false;
  const locationAccuracyMeters = device.coords?.accuracy ?? Infinity;
  const geocodeAccuracyLimit = preciseLookup ? 100 : 5000;

  useEffect(() => {
    let active = true;
    api<{ provider: "google_places" | "openstreetmap" }>("/location/nearby-provider")
      .then(({ provider }) => { if (active) setNearbyProvider(provider); })
      .catch(() => { if (active) setNearbyProvider(null); });
    return () => { active = false; };
  }, []);

  async function run<T>(name: string, path: string, body: object, set: (v: T) => void, maximumAccuracyMeters?: number) {
    if (!device.coords || !isLocationFresh(device.coords.timestamp)) {
      toast.error("Update your device location before using nearby services.");
      return;
    }
    if (maximumAccuracyMeters !== undefined && device.coords.accuracy > maximumAccuracyMeters) {
      toast.error(`Location accuracy is ±${Math.round(device.coords.accuracy)} m, too imprecise for this lookup. Improve location precision and try again.`);
      return;
    }
    setBusy(name);
    try { set(await api<T>(path, { method: "POST", body })); }
    catch (e) { toast.error(e instanceof ApiError ? e.message : "That request failed."); }
    finally { setBusy(null); }
  }
  const pos = device.coords && positionIsCurrent
    ? { latitude: device.coords.latitude, longitude: device.coords.longitude }
    : null;
  const movementLabel = device.movement === "moving" ? "moving" : device.movement === "stationary" ? "stationary" : "uncertain";

  return (
    <div className="page">
      <PageHead title="Nearby" subtitle="Your device location is used only after you share it or start visible tracking." />

      <section className="panel stack">
        <h2><MapPin size={18} /> Your position</h2>
        {device.error && <Notice tone="error">{device.error}</Notice>}
        {device.coords ? (
          <div className="stack">
            <div className="row wrap">
              <span>
                {positionIsCurrent
                  ? locationAccuracyMeters > 1000 ? "Approximate current device reading" : "Current device reading"
                  : "Last known (stale)"}: {device.coords.latitude.toFixed(6)}, {device.coords.longitude.toFixed(6)}
                <span className="muted small"> · ±{Math.round(device.coords.accuracy)} m · {new Date(device.coords.timestamp).toLocaleString()}</span>
                {device.coords.speed !== undefined && <span className="muted small"> · {(device.coords.speed * 3.6).toFixed(1)} km/h</span>}
                {device.coords.heading !== undefined && <span className="muted small"> · heading {Math.round(device.coords.heading)}°</span>}
                {device.coords.altitude !== undefined && <span className="muted small"> · altitude {Math.round(device.coords.altitude)} m</span>}
              </span>
              <span className="grow" />
              <button className="btn ghost sm" onClick={() => void device.request()} disabled={device.loading}>{device.loading ? <Spinner label="Updating" /> : "Update once"}</button>
              <button className="btn ghost sm" onClick={() => { device.clear(); setPlace(null); setWeather(null); setForecast(null); setNearby(null); }}>Forget location and history</button>
            </div>
            {device.trackingState === "active" && (
              <div className="small muted" role="status">
                Movement estimate: {movementLabel}; about {formatDistance(Math.round(device.distanceTravelledMeters))} recorded since tracking started.
                This uses location changes only, not activity or motion sensors.
              </div>
            )}
            {device.history.length > 0 && (
              <details>
                <summary>Recent location history ({device.history.length} fixes; kept in this tab only)</summary>
                <ul className="places">
                  {device.history.slice(0, 10).map((entry, index) => (
                    <li key={`${entry.timestamp}-${entry.latitude}-${entry.longitude}-${index}`}>
                      <div><strong>{new Date(entry.timestamp).toLocaleTimeString()}</strong> · {entry.latitude.toFixed(6)}, {entry.longitude.toFixed(6)}</div>
                      <div className="small muted">
                        ±{Math.round(entry.accuracy)} m · {entry.confidence} confidence · {entry.movement} · {entry.source}
                        {entry.speed !== undefined ? ` · ${(entry.speed * 3.6).toFixed(1)} km/h` : ""}
                        {entry.heading !== undefined ? ` · heading ${Math.round(entry.heading)}°` : ""}
                        {entry.altitude !== undefined ? ` · altitude ${Math.round(entry.altitude)} m` : ""}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ) : (
          <div className="row wrap">
            <p className="muted grow">Share your device location to enable the tools below. It stays in this tab’s memory and is never saved.</p>
            <button className="btn primary" onClick={() => void device.request()} disabled={device.loading}>{device.loading ? <Spinner label="Locating" /> : "Share location once"}</button>
          </div>
        )}
        {device.coords && locationAccuracyMeters > 1000 && (
          <Notice tone="warn">
            The browser reports location uncertainty of about ±{formatDistance(Math.round(locationAccuracyMeters))}. This is approximate, not a precise GPS fix. Weather may be for a nearby area; place lookups are blocked when this uncertainty is too large for the requested result. Check your operating system and browser location settings for precise location access.
          </Notice>
        )}
        <div className="row wrap">
          <span className="small muted">Permission: {device.permission} · Tracking: {device.trackingState} · Always share in chat: {device.alwaysShareLocation ? "on" : "off"}</span>
          <span className="grow" />
          {device.trackingState === "active" ? (
            <button className="btn ghost sm" onClick={device.pauseTracking}>Pause tracking</button>
          ) : (
            <button className="btn ghost sm" onClick={device.startTracking} disabled={device.permission === "denied"}>
              {device.trackingState === "paused" ? "Resume tracking" : "Start foreground tracking"}
            </button>
          )}
          {device.trackingState !== "off" && <button className="btn ghost sm" onClick={device.stopTracking}>Stop tracking</button>}
          <button className="btn ghost sm" onClick={device.clearHistory} disabled={!device.history.length}>Delete history</button>
        </div>
        <div className="row wrap">
          <span className="small muted">
            Motion hint: {device.motionState === "active"
              ? device.motionSignal === "motion_detected"
                ? "movement detected"
                : device.motionSignal === "no_significant_motion"
                  ? "no significant motion reported"
                  : "uncertain"
              : device.motionState}
          </span>
          <span className="grow" />
          {device.motionState === "active" || device.motionState === "starting" ? (
            <button className="btn ghost sm" onClick={device.stopMotionMonitoring}>Disable motion sensing</button>
          ) : (
            <button className="btn ghost sm" onClick={() => void device.startMotionMonitoring()}>
              {device.motionState === "paused" ? "Resume motion sensing" : device.motionState === "unavailable" ? "Try motion sensing again" : "Enable motion sensing"}
            </button>
          )}
        </div>
        {device.motionError && <Notice tone="error">{device.motionError}</Notice>}
        <div className="row wrap">
          <span className="small muted">
            Screen wake lock: {device.wakeLockActive ? "active" : device.wakeLockEnabled ? "enabled, reacquiring when visible" : "off"}
          </span>
          <span className="grow" />
          <button className="btn ghost sm" onClick={() => void device.toggleScreenWakeLock()}>
            {device.wakeLockEnabled ? "Turn off wake lock" : "Keep screen awake"}
          </button>
        </div>
        {device.wakeLockError && <Notice tone="error">{device.wakeLockError}</Notice>}
        <p className="small muted">Motion sensing is optional and starts only after you enable it; readings stay on this device and are never saved or sent. It reports only a rough motion hint—not walking, running, vehicle travel, direction, or proof that the device is stationary. Pausing when this tab is hidden may require you to resume it.</p>
        {device.permission === "denied" && <p className="small muted">Location is unavailable until you allow it in browser site settings. This page cannot bypass that permission.</p>}
        <p className="small muted">Tracking runs only while this tab is visible and resumes when it becomes visible again. Coordinates stay in memory and are sent with chat messages only while “Always share location” is enabled. Browser location may combine GPS, Wi-Fi, or cellular signals; the app cannot choose the source.</p>
      </section>

      {!pos ? <EmptyState icon={<Compass size={28} />} title={device.coords ? "Your last location is stale" : "Share your location to begin"}>Update your device location to look up your area, the weather, or places nearby.</EmptyState> : (
        <div className="grid-2">
          <section className="panel stack">
            <h2><CloudSun size={18} /> Weather</h2>
            <div className="row wrap">
              <button className="btn" disabled={!!busy} onClick={() => { setWeather(null); void run<Weather>("weather", "/location/weather", pos, setWeather); }}>{busy === "weather" ? <Spinner /> : "Weather now"}</button>
              <button className="btn" disabled={!!busy} onClick={() => { setForecast(null); void run<Forecast>("forecast", "/location/forecast", pos, setForecast); }}>{busy === "forecast" ? <Spinner /> : "Next 24 hours"}</button>
              <button className="btn" disabled={!!busy || locationAccuracyMeters > geocodeAccuracyLimit} title={locationAccuracyMeters > geocodeAccuracyLimit ? `This lookup requires accuracy within ${formatDistance(geocodeAccuracyLimit)}.` : undefined} onClick={() => { setPlace(null); void run<Geocode>("place", "/location/reverse-geocode", { ...pos, precise: preciseLookup }, setPlace, geocodeAccuracyLimit); }}>{busy === "place" ? <Spinner /> : preciseLookup ? "Look up address" : "Name this area"}</button>
            </div>
            <label className="check">
              <input type="checkbox" checked={preciseLookup} onChange={(event) => setPreciseLookup(event.target.checked)} />
              <span>Use precise address lookup (sends full coordinates to OpenStreetMap)</span>
            </label>
            <p className="small muted">Area lookup rounds coordinates to about 1 km and requires location accuracy within 5 km. Precise address lookup requires accuracy within 100 m, sends full coordinates to public OpenStreetMap Nominatim, and may still return only an approximate place. Limits: 10 weather, 5 forecast and 5 location lookups per hour.</p>
            {place && <div className="result"><strong>{place.label}</strong> <span className="small muted">({place.precision} lookup)</span><br /><a className="small" href={place.attributionUrl} target="_blank" rel="noopener noreferrer">{place.attribution}</a></div>}
            {weather && (
              <div className="result weather">
                <div className="temp">{Math.round(weather.temperatureC)}°C</div>
                <div><strong>{weather.location}</strong><div className="muted">{weather.condition}</div>
                  <div className="small muted">Feels like {Math.round(weather.feelsLikeC)}°C · Humidity {weather.humidityPercent}% · Wind {(weather.windSpeedMetersPerSecond * 3.6).toFixed(0)} km/h</div>
                  <div className="small muted">Observed {new Date(weather.observedAt).toLocaleString()}</div></div>
              </div>
            )}
            {forecast && (
              <ul className="forecast">
                {forecast.periods.map((p) => (
                  <li key={p.at}><span className="small muted">{new Date(p.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span><strong>{Math.round(p.temperatureC)}°</strong><span className="small">{p.condition}</span></li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel stack">
            <h2><Store size={18} /> Places nearby</h2>
            <div className="row wrap">
              <label className="field inline">Looking for
                <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </label>
              <label className="field inline">Within
                <select className="select" value={radius} onChange={(e) => setRadius(Number(e.target.value))}>{RADII.map((r) => <option key={r} value={r}>{formatDistance(r)}</option>)}</select>
              </label>
              <button
                className="btn primary"
                disabled={!!busy || locationAccuracyMeters > Math.min(radius, MAX_NEARBY_ACCURACY_METERS)}
                title={locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS ? `Nearby search requires location accuracy within ${formatDistance(MAX_NEARBY_ACCURACY_METERS)}.` : undefined}
                onClick={() => {
                  setNearby(null);
                  void run<Nearby>("nearby", "/location/nearby", {
                    ...pos,
                    accuracy: device.coords?.accuracy,
                    timestamp: device.coords?.timestamp,
                    category,
                    radiusMeters: radius
                  }, setNearby, MAX_NEARBY_ACCURACY_METERS);
                }}
              >{busy === "nearby" ? <Spinner /> : "Find places"}</button>
            </div>
            <p className="small muted">
              {nearbyProvider === "google_places"
                ? "Google Places (Google Maps) is enabled. Your device coordinates are sent to Google when you search; this paid API requires billing. Google listings are shown live and not saved in chat history."
                : nearbyProvider === "openstreetmap"
                  ? "Uses the free public OpenStreetMap stack; coverage can be incomplete. No API key or billing is required."
                  : "Nearby search provider status is unavailable."}
              {" "}Searches need a fresh fix with device-reported accuracy within 100 m and are limited to 5 per hour. Results are ordered by straight-line distance; road distance may differ. Up to 20 matching places are returned.
            </p>
            {locationAccuracyMeters > MAX_NEARBY_ACCURACY_METERS && <p className="small muted">Search unavailable: this device fix is uncertain by ±{formatDistance(Math.round(locationAccuracyMeters))}; the maximum allowed uncertainty is {formatDistance(MAX_NEARBY_ACCURACY_METERS)}. Enable precise location and update the fix.</p>}
            {nearby && (nearby.results.length === 0 ? <p className="muted">No named {nearby.category.toLowerCase()} found within {formatDistance(nearby.radiusMeters)}. Try a wider radius.</p> : (
              <ul className="places">
                {nearby.results.map((p) => (
                  <li key={p.googleMapsUri ?? p.openStreetMapUrl ?? p.directionsUrl}>
                    <div><strong>{p.name}</strong> <span className="muted small">{formatDistance(p.distanceMeters)}</span></div>
                    <div className="small muted">{[p.address, p.openingHours, p.phone].filter(Boolean).join(" · ")}</div>
                    <div className="row small">
                      <a href={p.directionsUrl} target="_blank" rel="noopener noreferrer"><Navigation size={13} /> Directions</a>
                      <a href={p.googleMapsUri ?? p.openStreetMapUrl ?? p.directionsUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> {nearby.provider === "google_places" ? "Google Maps" : "Map"}</a>
                      {p.website && <a href={p.website} target="_blank" rel="noopener noreferrer nofollow"><ExternalLink size={13} /> Website</a>}
                    </div>
                  </li>
                ))}
              </ul>
            ))}
            {nearby && <a className="small" href={nearby.attributionUrl} target="_blank" rel="noopener noreferrer">{nearby.attribution}</a>}
            {nearby?.retrievedAt && <p className="small muted">Retrieved {new Date(nearby.retrievedAt).toLocaleString()}.</p>}
            {nearby && nearby.provider !== "google_places" && <p className="small muted">Directions open Google Maps and share that place’s coordinates with Google.</p>}
          </section>
        </div>
      )}
    </div>
  );
}
