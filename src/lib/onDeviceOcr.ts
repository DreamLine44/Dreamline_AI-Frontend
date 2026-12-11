export async function readEnglishTextOnDevice(image: File): Promise<string> {
  const assetBase = import.meta.env.DEV
    ? new URL("/tesseract/", window.location.origin).href
    : new URL(["..", "tesseract", ""].join("/"), import.meta.url).href;
  const { recognize } = await import("tesseract.js");
  const result = await recognize(image, "eng", {
    workerPath: new URL("worker.min.js", assetBase).href,
    corePath: new URL("tesseract-core-lstm.wasm.js", assetBase).href,
    langPath: assetBase,
    cacheMethod: "write",
    gzip: true
  });
  return result.data.text.replace(/\s+/g, " ").trim().slice(0, 4000);
}
