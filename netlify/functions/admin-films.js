// ZEEBOX admin-only film manager API.
// Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Netlify environment.
// An administrator must have app_metadata.zeebox_role === "admin".
// Never use user_metadata for roles: users can edit their own user metadata.
const ORIGIN = "https://zeebox.netlify.app";
const respond = (statusCode, body) => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": ORIGIN,
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "vary": "Origin"
  },
  body: JSON.stringify(body)
});

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(204, {});
  if (!["GET", "POST"].includes(event.httpMethod)) return respond(405, { error: "Use GET or POST." });

  const base = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !serviceKey) return respond(503, { error: "Admin service is not configured. Set the Supabase server environment variables in Netlify." });

  const auth = String(event.headers?.authorization || event.headers?.Authorization || "");
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return respond(401, { error: "Sign in with the ZEEBOX administrator account." });

  const adminHeaders = {
    apikey: serviceKey,
    authorization: "Bearer " + serviceKey,
    "content-type": "application/json"
  };

  try {
    const userResponse = await fetch(base + "/auth/v1/user", {
      headers: { apikey: serviceKey, authorization: "Bearer " + match[1] }
    });
    if (!userResponse.ok) return respond(401, { error: "Your session is invalid. Sign in again." });
    const user = await userResponse.json();
    if (user?.app_metadata?.zeebox_role !== "admin") {
      return respond(403, { error: "This account is not authorised to manage ZEEBOX films." });
    }

    if (event.httpMethod === "GET") {
      const query = new URLSearchParams({
        select: "id,title,description,poster_url,release_year,category,access_tier,is_published,streaming_allowed,download_allowed,territories,licence_expires_at,created_at",
        order: "created_at.desc",
        limit: "200"
      });
      const result = await fetch(base + "/rest/v1/films?" + query, { headers: adminHeaders });
      if (!result.ok) throw new Error("Could not load films. Confirm the database migration has been applied.");
      return respond(200, { films: await result.json() });
    }

    let body;
    try { body = JSON.parse(event.body || "{}"); }
    catch (_) { return respond(400, { error: "Request body must be valid JSON." }); }

    const title = String(body.title || "").trim().slice(0, 180);
    if (!title) return respond(400, { error: "Film title is required." });
    const tier = body.access_tier === "premium" ? "premium" : "free";
    const year = body.release_year === "" || body.release_year == null ? null : Number(body.release_year);
    if (year !== null && (!Number.isInteger(year) || year < 1888 || year > 2200)) {
      return respond(400, { error: "Enter a valid release year." });
    }
    const territories = Array.isArray(body.territories)
      ? [...new Set(body.territories.map(x => String(x).trim().toUpperCase()).filter(x => /^[A-Z]{2}$/.test(x)))]
      : ["NG"];
    if (!territories.length) return respond(400, { error: "At least one valid territory code is required." });

    const film = {
      title,
      description: String(body.description || "").trim().slice(0, 5000) || null,
      poster_url: String(body.poster_url || "").trim().slice(0, 1000) || null,
      release_year: year,
      category: String(body.category || "").trim().slice(0, 80) || null,
      access_tier: tier,
      is_published: body.is_published === true,
      streaming_allowed: body.streaming_allowed === true,
      download_allowed: body.download_allowed === true,
      territories,
      licence_expires_at: body.licence_expires_at ? new Date(body.licence_expires_at).toISOString() : null,
      updated_at: new Date().toISOString()
    };
    if (body.id) film.id = String(body.id);

    const filmResponse = await fetch(base + "/rest/v1/films?on_conflict=id", {
      method: "POST",
      headers: { ...adminHeaders, prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(film)
    });
    const filmResult = await filmResponse.json().catch(() => []);
    if (!filmResponse.ok || !filmResult[0]?.id) {
      throw new Error(filmResult.message || filmResult.details || "Could not save film details.");
    }
    const saved = filmResult[0];

    const assets = [];
    for (const type of ["stream", "download"]) {
      const path = String(body[type + "_path"] || "").trim();
      if (!path) continue;
      const assetResponse = await fetch(base + "/rest/v1/film_assets?on_conflict=film_id,asset_type", {
        method: "POST",
        headers: { ...adminHeaders, prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          film_id: saved.id,
          asset_type: type,
          storage_bucket: "licensed-films",
          storage_path: path
        })
      });
      if (!assetResponse.ok) {
        const issue = await assetResponse.json().catch(() => ({}));
        throw new Error(issue.message || "Film saved, but the " + type + " asset path could not be registered.");
      }
      assets.push(type);
    }

    return respond(200, { film: saved, registeredAssets: assets });
  } catch (error) {
    return respond(500, { error: error.message || "Admin film operation failed." });
  }
};
