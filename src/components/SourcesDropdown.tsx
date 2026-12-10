import { useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { Source } from "../lib/types";

function safeSources(sources: Source[]) {
  return sources.flatMap((source) => {
    try {
      const url = new URL(source.url);
      if (url.protocol !== "https:" || url.username || url.password) return [];
      return [{ ...source, url: url.href, domain: source.domain || url.hostname }];
    } catch {
      return [];
    }
  });
}

export default function SourcesDropdown({ sources, label = "Sources" }: {
  sources: Source[];
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const safe = safeSources(sources);

  if (!safe.length) return null;

  async function copyLinks() {
    try {
      await navigator.clipboard.writeText(safe.map((source) => source.url).join("\n"));
      setCopied(true);
      setCopyError(false);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
      setCopyError(true);
    }
  }

  return (
    <details className="sources-dropdown">
      <summary>{label} ({safe.length})</summary>
      <div className="sources-panel">
        <button className="btn ghost sm" type="button" onClick={copyLinks}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? "Copied" : "Copy links"}
        </button>
        {copyError && <span className="small muted" role="status">Could not copy links.</span>}
        <ol>
          {safe.map((source) => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noopener noreferrer nofollow">
                <span>{source.title || source.domain}</span><ExternalLink size={13} aria-hidden />
              </a>
              <span className="source-meta">
                {[
                  source.domain,
                  source.provider ? `via ${source.provider}` : "",
                  source.publishedAt ? `Published ${source.publishedAt}` : "",
                  source.retrievedAt ? `Retrieved ${source.retrievedAt}` : ""
                ].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
