import { useState, type FormEvent } from "react";
import { ArrowUpRight, BriefcaseBusiness, MapPin, Search } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { JobSearchResult } from "../lib/types";
import { useToast } from "../context/ToastContext";
import { Notice, Spinner } from "../components/ui";

export default function JobFinder({ enabled }: { enabled?: boolean }) {
  const toast = useToast();
  const [role, setRole] = useState("");
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<JobSearchResult | null>(null);

  async function search(e: FormEvent) {
    e.preventDefault();
    const requestedRole = role.trim();
    const requestedLocation = location.trim();
    if (!requestedRole || !requestedLocation) return;

    setBusy(true);
    setResult(null);
    try {
      setResult(await api<JobSearchResult>("/research/jobs", {
        method: "POST",
        body: { role: requestedRole, location: requestedLocation }
      }));
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not search for jobs.");
    } finally {
      setBusy(false);
    }
  }

  const providerNames = new Map((result?.providers ?? []).map((provider) => [provider.id, provider.name]));

  return (
    <section className="panel stack job-finder">
      <div className="row wrap">
        <h2><BriefcaseBusiness size={19} /> Job finder</h2>
        {result && <span className="pill ok">{result.opportunities.length} leads</span>}
      </div>
      <p className="muted small">Search live web indexes for recent openings across experience levels. Older and undated sources are labeled; the source itself must still confirm that a role is open.</p>
      {enabled === false && <Notice tone="warn">Live web search is not configured on the server.</Notice>}
      <form className="job-search-form" onSubmit={search}>
        <label className="field">Role or keywords
          <input className="input" value={role} maxLength={160} onChange={(event) => setRole(event.target.value)} placeholder="e.g. nursing, software developer" required />
        </label>
        <label className="field">Country or region
          <input className="input" value={location} maxLength={160} onChange={(event) => setLocation(event.target.value)} placeholder="e.g. The Gambia, Europe" required />
        </label>
        <button className="btn primary" type="submit" disabled={!role.trim() || !location.trim() || busy || enabled === false}>
          {busy ? <Spinner /> : <><Search size={16} /> Search jobs</>}
        </button>
      </form>
      <p className="small muted">Each search queries every configured web provider once and may read up to 3 public job pages. Provider quotas or credits may apply; limited to 3 searches per hour.</p>

      {result && (
        <div className="stack job-search-results" aria-live="polite">
          <div className="row wrap small muted">
            <span>Searching for <strong>{result.role}</strong> in <strong>{result.location}</strong></span>
            <span className="grow" />
            {result.pageReads.attempted > 0 && (
              <span className="pill">{result.pageReads.provider}: {result.pageReads.succeeded}/{result.pageReads.attempted} pages read</span>
            )}
            {result.providers.map((provider) => (
              <span className={`pill ${provider.status === "searched" ? "ok" : "off"}`} key={provider.id}>
                {provider.name}: {provider.status === "searched" ? `${provider.resultCount} results` : "unavailable"}
              </span>
            ))}
          </div>
          <Notice tone="warn">{result.notice}</Notice>
          {result.opportunities.length > 0 && (
            <p className="small muted">Sorted by source-date freshness first, then source-indicated recruiting status and nearest stated future deadline. Source dates may not be job posting dates.</p>
          )}
          {result.opportunities.length === 0 ? (
            <div className="empty">
              <div className="empty-icon"><Search size={24} /></div>
              <h3>No job leads returned</h3>
              <p>Try a shorter role description or a more specific country or region.</p>
            </div>
          ) : (
            <ul className="job-list">
              {result.opportunities.map((job) => {
                const detailSource = job.source.pageRead ? "source page" : "search excerpt";
                return (
                  <li className="job-opportunity" key={job.source.url}>
                    <div className="row wrap job-heading">
                      <h3>{job.title || "Untitled listing"}</h3>
                      <span className={`pill job-status-${job.recruitingStatus}`}>
                        {job.recruitingStatus === "open_claimed"
                          ? "Source indicates open"
                          : job.recruitingStatus === "closed_claimed" ? "Source indicates closed" : "Status unverified"}
                      </span>
                    </div>
                    {job.recruitingEvidence && <p className="small muted">Status evidence: “{job.recruitingEvidence}” in the {detailSource}.</p>}
                    <div className="job-facts">
                      <p><strong>Employer</strong><span>{job.employer ?? `Not stated in the ${detailSource}`}</span></p>
                      <p><strong>Location</strong><span>{job.location ?? `Not explicitly stated in the ${detailSource}`} <small>(requested: {job.requestedLocation})</small></span></p>
                      <p><strong>Deadline</strong><span>{job.deadline
                        ? <>{job.deadline}{job.deadlinePassed ? " - date appears to have passed" : ""}</>
                        : `Not found in the ${detailSource}`}</span></p>
                      <p><strong>Salary</strong><span>{job.salary ?? `Not found in the ${detailSource}`}</span></p>
                      <p><strong>Contact</strong><span>
                        {job.contacts.emails.length || job.contacts.phones.length ? (
                          <>
                            {job.contacts.emails.map((email) => <a key={email} href={`mailto:${email}`}>{email}</a>)}
                            {job.contacts.phones.map((phone) => <a key={phone} href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a>)}
                          </>
                        ) : `No contact details found in the ${detailSource}`}
                      </span></p>
                      <p><strong>Source date</strong><span>{job.source.publishedAt ? formatDate(job.source.publishedAt) : "Not provided"} <small>({sourceFreshnessLabel(job.source.freshness)}; this may not be the job posting date)</small></span></p>
                    </div>
                    <p className="job-excerpt">{job.excerpt}</p>
                    <div className="row wrap small muted">
                      <span>Found via {providerNames.get(job.source.provider) ?? job.source.provider} · {job.source.pageRead ? "source page read" : "search excerpt"}</span>
                      <span className="grow" />
                      <a className="btn ghost sm" href={job.source.url} target="_blank" rel="noopener noreferrer nofollow">
                        Open source listing <ArrowUpRight size={14} />
                      </a>
                    </div>
                    <p className="small muted"><MapPin size={13} /> Verify the actual work location and application instructions on the source page.</p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function sourceFreshnessLabel(freshness: JobSearchResult["opportunities"][number]["source"]["freshness"]) {
  switch (freshness) {
    case "recent": return "dated within 30 days";
    case "older": return "dated 31-180 days ago; verify availability";
    case "stale": return "dated over 180 days ago; may be outdated";
    case "undated": return "date unavailable; verify availability";
  }
}
