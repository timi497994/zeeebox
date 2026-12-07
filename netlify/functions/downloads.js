exports.handler = async (event) => {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*"
  };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers };
  const q = String(event.queryStringParameters?.q || "").trim().slice(0, 100);
  // Search records labelled Public Domain, CC0, CC BY, CC BY-SA or CC BY-ND.
  // NonCommercial licences are deliberately excluded because ZEEBOX plans a mixed model.
  const safeTitle = q.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ").replace(/\s+/g, " ").trim();
  const terms = safeTitle ? ' AND title:(' + safeTitle + ')' : "";
  const licenceQuery = '(licenseurl:http*publicdomain* OR licenseurl:http*zero* OR licenseurl:http*creativecommons.org/licenses/by/* OR licenseurl:http*creativecommons.org/licenses/by-sa/* OR licenseurl:http*creativecommons.org/licenses/by-nd/*)';
  const query = licenceQuery + ' AND mediatype:movies' + terms;
  try {
    const params = new URLSearchParams({
      q: query,
      "fl[]": "identifier,title,year,licenseurl,rights",
      rows: "100",
      output: "json",
      "sort[]": "downloads desc"
    });
    const response = await fetch("https://archive.org/advancedsearch.php?" + params.toString());
    if (!response.ok) throw new Error("Internet Archive search failed");
    const search = await response.json();
    const docs = search.response?.docs || [];
    const items = await Promise.all(docs.slice(0, 60).map(async (doc) => {
      try {
        const metaResponse = await fetch("https://archive.org/metadata/" + encodeURIComponent(doc.identifier));
        if (!metaResponse.ok) return null;
        const meta = await metaResponse.json();
        const license = String(meta.metadata?.licenseurl || doc.licenseurl || "").toLowerCase();
        const isPublicDomain = license.includes("publicdomain") || license.includes("/zero/");
        const isCCBY = /creativecommons\.org\/licenses\/by\/[0-9.]+/.test(license);
        const isCCBYSA = /creativecommons\.org\/licenses\/by-sa\/[0-9.]+/.test(license);
        const isCCBYND = /creativecommons\.org\/licenses\/by-nd\/[0-9.]+/.test(license);
        if (!isPublicDomain && !isCCBY && !isCCBYSA && !isCCBYND) return null;
        const files = (meta.files || []).filter(file => {
          const name = String(file.name || "").toLowerCase();
          const format = String(file.format || "").toLowerCase();
          return name.endsWith(".mp4") &&
            !String(file.source || "").toLowerCase().includes("stream only") &&
            Number(file.size || 0) > 0 &&
            (format.includes("mpeg4") || format.includes("h.264") || format.includes("mp4") || name.endsWith(".mp4"));
        }).sort((a,b) => Number(a.size || 0) - Number(b.size || 0));
        if (!files.length) return null;
        const file = files[0];
        const id = doc.identifier;
        const filename = file.name.split("/").map(encodeURIComponent).join("/");
        const rightsLabel = isPublicDomain ? (license.includes("/zero/") ? "CC0 · Public domain dedication" : "Public Domain") : isCCBYSA ? "CC BY-SA · Attribution + ShareAlike" : isCCBYND ? "CC BY-ND · Attribution + NoDerivatives" : "CC BY · Attribution";
        return {
          id,
          title: String(meta.metadata?.title || doc.title || id).slice(0, 180),
          year: String(meta.metadata?.year || doc.year || ""),
          creator: String(meta.metadata?.creator || meta.metadata?.contributor || "Creator not listed").slice(0, 180),
          format: "MP4",
          rightsLabel,
          licenseUrl: license,
          poster: "https://archive.org/services/img/" + encodeURIComponent(id),
          downloadUrl: "https://archive.org/download/" + encodeURIComponent(id) + "/" + filename,
          sourceUrl: "https://archive.org/details/" + encodeURIComponent(id)
        };
      } catch (_) {
        return null;
      }
    }));
    const archiveItems = items.filter(Boolean);
    let commonsItems = [];
    try {
      const commonsParams = new URLSearchParams({
        action: "query",
        format: "json",
        generator: "search",
        gsrsearch: "filetype:video " + (safeTitle || "short film"),
        gsrnamespace: "6",
        gsrlimit: "25",
        prop: "imageinfo",
        iiprop: "url|mime|size|extmetadata",
        iiurlwidth: "400"
      });
      const commonsResponse = await fetch("https://commons.wikimedia.org/w/api.php?" + commonsParams.toString(), {
        headers: { "user-agent": "ZEEBOX movie catalogue (https://zeebox.netlify.app/)" }
      });
      if (commonsResponse.ok) {
        const commonsData = await commonsResponse.json();
        const pages = Object.values(commonsData.query?.pages || {});
        commonsItems = pages.map(page => {
          const info = page.imageinfo?.[0];
          const mime = String(info?.mime || "").toLowerCase();
          if (!info || !info.url || !mime.startsWith("video/") || !(mime.includes("mp4") || mime.includes("webm"))) return null;
          const meta = info.extmetadata || {};
          const license = String(meta.LicenseShortName?.value || "").replace(/<[^>]*>/g, "").trim();
          const licenseUrl = String(meta.LicenseUrl?.value || "").trim();
          const licenseText = license.toLowerCase();
          const permitted = /public domain|cc0|cc by(?:\s|$)|cc by-sa|cc by-nd/.test(licenseText);
          if (!permitted || /non.?commercial|nc-/.test(licenseText) || !licenseUrl) return null;
          if (String(meta.Restrictions?.value || "").replace(/<[^>]*>/g, "").trim()) return null;
          const plain = value => String(value || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
          const title = String(page.title || "").replace(/^File:/, "").replace(/\.[^.]+$/, "").replace(/_/g, " ");
          const creator = plain(meta.Artist?.value || meta.Credit?.value || "Creator not listed");
          return {
            id: "commons:" + page.pageid,
            title: title.slice(0, 180),
            year: "",
            creator: creator.slice(0, 180),
            format: String(info.mime).includes("webm") ? "WebM" : String(info.mime).includes("ogg") ? "OGV" : "Video",
            rightsLabel: license,
            licenseUrl,
            poster: info.thumburl || "",
            downloadUrl: info.url,
            sourceUrl: info.descriptionurl || ("https://commons.wikimedia.org/wiki/" + encodeURIComponent(page.title).replace(/%3A/g, ":")),
            source: "Wikimedia Commons"
          };
        }).filter(Boolean);
      }
    } catch (_) {
      // Keep Internet Archive results available if Commons is temporarily unavailable.
    }
    const combined = [...archiveItems, ...commonsItems];
    const seen = new Set();
    const unique = combined.filter(item => {
      const key = String(item.title || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 30);
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        items: unique,
        sources: ["Internet Archive", "Wikimedia Commons"],
        total: Number(search.response?.numFound || 0) + commonsItems.length
      })
    };
  } catch (error) {
    return { statusCode: 502, headers, body: JSON.stringify({ error: "The authorised-download catalogue could not be reached. Please try again shortly." }) };
  }
};
