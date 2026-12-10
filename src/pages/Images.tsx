import { useState, type FormEvent } from "react";
import { Download, ExternalLink, ImageIcon } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { GeneratedImage } from "../lib/types";
import { useToast } from "../context/ToastContext";
import { ConfirmDialog, EmptyState, PageHead, Spinner } from "../components/ui";

interface Item { id: number; prompt: string; src: string; model?: string; downloadable: boolean }

export default function Images() {
  const toast = useToast();
  const [prompt, setPrompt] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  function ask(e: FormEvent) { e.preventDefault(); if (prompt.trim() && !busy) setConfirm(true); }

  async function generate() {
    setConfirm(false);
    const text = prompt.trim();
    setBusy(true);
    try {
      const r = await api<GeneratedImage>("/ai/images/generate", { method: "POST", body: { prompt: text, size: "1024x1024" } });
      const src = r.image.data && r.image.mimeType
        ? `data:${r.image.mimeType};base64,${r.image.data}`
        : r.image.url;
      if (!src) throw new ApiError("The provider returned no image.", 502, "NO_IMAGE");
      setItems((list) => [{
        id: Date.now(),
        prompt: text,
        src,
        model: r.model?.displayName ?? r.model?.id,
        downloadable: Boolean(r.image.data)
      }, ...list]);
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "Could not generate the image."); }
    finally { setBusy(false); }
  }

  return (
    <div className="page">
      <PageHead title="Images" subtitle="Generate 1024×1024 images when an eligible free UnoRouter model is available." />
      <form className="panel stack" onSubmit={ask}>
        <label className="field">Describe your image
          <textarea className="textarea" rows={3} value={prompt} maxLength={1500} onChange={(e) => setPrompt(e.target.value)}
            placeholder="A fishing boat at sunrise on the Gambia River, soft watercolor" />
        </label>
        <div className="row wrap">
          <p className="small muted grow">Your prompt is sent to UnoRouter after confirmation. Images are limited to 3 per minute and aren’t saved; download what you want to keep.</p>
          <button className="btn primary" disabled={!prompt.trim() || busy}>{busy ? <Spinner label="Generating" /> : "Generate image"}</button>
        </div>
      </form>

      {items.length === 0 ? <EmptyState icon={<ImageIcon size={28} />} title="Nothing generated yet">Your images from this visit appear here.</EmptyState> : (
        <div className="gallery">
          {items.map((it) => (
            <figure key={it.id} className="shot">
              <img src={it.src} alt={`Generated image: ${it.prompt}`} referrerPolicy="no-referrer" loading="lazy" />
              <figcaption>
                <span className="clamp">{it.prompt}</span>
                <a className="btn ghost sm" href={it.src}
                  {...(it.downloadable ? { download: `dreamline-${it.id}.png` } : { target: "_blank", rel: "noopener noreferrer" })}>
                  {it.downloadable ? <Download size={15} /> : <ExternalLink size={15} />}
                  {it.downloadable ? "Save" : "Open image"}
                </a>
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      {confirm && (
        <ConfirmDialog title="Send this prompt to the image model?" confirmLabel="Generate" onConfirm={() => void generate()} onCancel={() => setConfirm(false)}>
          <p>Your description is sent to UnoRouter. Generation requires a free image model exposed to your API key; the live image-generation request contract has not been verified against UnoRouter.</p>
          <p className="muted small">“{prompt.trim().slice(0, 200)}”</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
