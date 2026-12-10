import { Children, isValidElement, memo, useState, type ReactElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

const textOf = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map(textOf).join("")
    : isValidElement(node) ? textOf((node as ReactElement<{ children?: ReactNode }>).props.children) : "";

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const code = Children.toArray(children)[0];
  const lang = isValidElement(code) ? /language-([\w-]+)/.exec(String((code.props as { className?: string }).className ?? ""))?.[1] : undefined;
  const text = textOf(children).replace(/\n$/, "");
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  }
  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span>{lang ?? "code"}</span>
        <button className="codeblock-copy" onClick={copy} aria-label="Copy code">{copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}</button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

// Model output and extracted web pages are untrusted. Raw HTML is never rendered (react-markdown's
// default), links open safely, and images are shown as plain links so a page or reply cannot make
// the browser fetch remote pixels on its own.
function Markdown({ children }: { children: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer nofollow" />,
          img: ({ node: _n, src, alt }) => (src ? <a href={src} target="_blank" rel="noopener noreferrer nofollow">{alt || "image"}</a> : null),
          pre: ({ children: c }) => <CodeBlock>{c}</CodeBlock>
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
export default memo(Markdown);
