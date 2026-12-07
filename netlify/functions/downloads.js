exports.handler = async (event) => {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*"
  };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers };
  const q = String(event.queryStringParameters?.q || "").trim().slice(0, 100);
  // Restrict search to records explicitly marked Public Domain or CC0.
  const terms = q ? ' AND title:(' + q.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ").replace(/\s+/g, " ").trim() + ')' : "";
  const query = '(licenseurl:*publicdomain* OR licenseurl:*zero*) AND mediatype:movies' + terms;
  try {
    const params = new URLSearchParams({
      q: query,
      "fl[]": "identifier,title,year,licenseurl,rights",
      rows: "18",
      output: "json",
      "sort[]": "downloads desc"
    });
    const response = await fetch("https://archive.org/advancedsearch.php?" + params.toString());
    if (!response.ok) throw new Error("Internet Archive search failed");
    const search = await response.json();
    const docs = search.response?.docs || [];
    const items = await Promise.all(docs.slice(0, 12).map(async (doc) => {
      try {
        const metaResponse = await fetch("https://archive.org/metadata/" + encodeURIComponent(doc.identifier));
        if (!metaResponse.ok) return null;
        const meta = await metaResponse.json();
        const license = String(meta.metadata?.licenseurl || doc.licenseurl || "").toLowerCase();
        const isPublicDomain = license.includes("publicdomain") || license.includes("/zero/");
        if (!isPublicDomain) return null;
        const files = (meta.files || []).filter(file => {
          const name = String(file.name || "").toLowerCase();
          const format = String(file.format || "").toLowerCase();
          return name.endsWith(".mp4") &&
            !name.includes("_") &&
            !String(file.source || "").toLowerCase().includes("stream only") &&
            Number(file.size || 0) > 0 &&
            (format.includes("mpeg4") || format.includes("h.264") || format.includes("mp4") || name.endsWith(".mp4"));
        }).sort((a,b) => Number(a.size || 0) - Number(b.size || 0));
        if (!files.length) return null;
        const file = files[0];
        const id = doc.identifier;
        const filename = file.name.split("/").map(encodeURIComponent).join("/");
        return {
          id,
          title: String(meta.metadata?.title || doc.title || id).slice(0, 180),
          year: String(meta.metadata?.year || doc.year || ""),
          format: "MP4",
          rightsLabel: license.includes("/zero/") ? "CC0 · Public domain dedication" : "Public Domain",
          poster: "https://archive.org/services/img/" + encodeURIComponent(id),
          downloadUrl: "https://archive.org/download/" + encodeURIComponent(id) + "/" + filename,
          sourceUrl: "https://archive.org/details/" + encodeURIComponent(id)
        };
      } catch (_) {
        return null;
      }
    }));
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ items: items.filter(Boolean), source: "Internet Archive", total: search.response?.numFound || 0 })
    };
  } catch (error) {
    return { statusCode: 502, headers, body: JSON.stringify({ error: "The legal-download catalogue could not be reached. Please try again shortly." }) };
  }
};