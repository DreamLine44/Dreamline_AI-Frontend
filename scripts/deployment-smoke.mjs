const baseUrl = process.argv[2]?.replace(/\/+$/, "");
if (!baseUrl) {
  console.error("Usage: npm run smoke:deployment -- https://your-vercel-domain");
  process.exit(2);
}

let failed = false;
for (const path of ["/", "/chat/new", "/manifest.webmanifest", "/sw.js"]) {
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      redirect: "follow",
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      failed = true;
      console.error(`FAIL ${path}: HTTP ${response.status}`);
      continue;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (path === "/manifest.webmanifest") {
      const manifest = await response.json();
      if (!manifest.name || !manifest.start_url) {
        failed = true;
        console.error("FAIL /manifest.webmanifest: required manifest fields are missing");
      } else {
        console.log(`OK ${path}: ${manifest.name}`);
      }
    } else if (path === "/sw.js") {
      const cacheControl = response.headers.get("cache-control") ?? "";
      if (!cacheControl.includes("max-age=0") || !cacheControl.includes("must-revalidate")) {
        failed = true;
        console.error("FAIL /sw.js: Cache-Control does not prevent stale service-worker deployment");
      } else {
        console.log(`OK ${path}: service worker is not cached`);
      }
    } else {
      const html = await response.text();
      if (!contentType.includes("text/html") || !html.includes('<div id="root"></div>')) {
        failed = true;
        console.error(`FAIL ${path}: SPA HTML root is missing`);
      } else if (html.includes('src="./assets/') || html.includes('href="./assets/')) {
        failed = true;
        console.error(`FAIL ${path}: relative asset URLs can break deep SPA routes`);
      } else {
        console.log(`OK ${path}: SPA shell`);
      }
    }
  } catch (error) {
    failed = true;
    console.error(`FAIL ${path}: ${error.message}`);
  }
}

process.exit(failed ? 1 : 0);
