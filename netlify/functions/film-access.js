// ZEEBOX protected film access endpoint.
// Required Netlify environment variables:
// SUPABASE_URL
// SUPABASE_SERVICE_ROLE_KEY
// The service-role key must NEVER be exposed to browser JavaScript.

const SITE_ORIGIN = "https://zeebox.netlify.app";
const json = (statusCode, body) => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": SITE_ORIGIN,
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "POST, OPTIONS",
    "vary": "Origin"
  },
  body: JSON.stringify(body)
});

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return json(204, {});
  if (event.httpMethod !== "POST") return json(405, { error: "Use POST for protected film access." });

  const supabaseUrl = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    return json(503, { error: "Protected film access is not configured on the server yet." });
  }

  const authHeader = String(event.headers?.authorization || event.headers?.Authorization || "");
  const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return json(401, { error: "Sign in to ZEEBOX to access this film." });
  const accessToken = tokenMatch[1];

  let input;
  try { input = JSON.parse(event.body || "{}"); }
  catch (_) { return json(400, { error: "Request body must be valid JSON." }); }

  const filmId = String(input.filmId || "").trim();
  const action = String(input.action || "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(filmId)) {
    return json(400, { error: "A valid film ID is required." });
  }
  if (!["stream", "download"].includes(action)) {
    return json(400, { error: "Action must be stream or download." });
  }

  const adminHeaders = {
    apikey: serviceKey,
    authorization: "Bearer " + serviceKey,
    "content-type": "application/json"
  };

  try {
    // Validate the caller's JWT with Supabase Auth; never trust a user ID sent by the browser.
    const authResponse = await fetch(supabaseUrl + "/auth/v1/user", {
      headers: { apikey: serviceKey, authorization: "Bearer " + accessToken }
    });
    if (!authResponse.ok) return json(401, { error: "Your session is invalid or has expired. Please sign in again." });
    const user = await authResponse.json();
    if (!user?.id) return json(401, { error: "Unable to verify your ZEEBOX account." });

    const filmQuery = new URLSearchParams({
      select: "id,title,access_tier,is_published,streaming_allowed,download_allowed,territories,licence_expires_at",
      id: "eq." + filmId,
      limit: "1"
    });
    const filmResponse = await fetch(supabaseUrl + "/rest/v1/films?" + filmQuery, { headers: adminHeaders });
    if (!filmResponse.ok) throw new Error("Could not check film permissions.");
    const films = await filmResponse.json();
    const film = films[0];
    if (!film || film.is_published !== true) return json(404, { error: "This film is not currently available in ZEEBOX." });

    const now = Date.now();
    if (film.licence_expires_at && Date.parse(film.licence_expires_at) <= now) {
      return json(403, { error: "The distribution licence for this film has expired." });
    }
    if (!Array.isArray(film.territories) || !film.territories.includes("NG")) {
      return json(403, { error: "This film is not licensed for access in Nigeria." });
    }
    if (action === "stream" && film.streaming_allowed !== true) {
      return json(403, { error: "Streaming is not authorised for this film." });
    }
    if (action === "download" && film.download_allowed !== true) {
      return json(403, { error: "Offline downloads are not authorised for this film." });
    }

    if (film.access_tier === "premium") {
      const subQuery = new URLSearchParams({
        select: "id",
        user_id: "eq." + user.id,
        status: "eq.active",
        period_starts_at: "lte." + new Date(now).toISOString(),
        period_ends_at: "gt." + new Date(now).toISOString(),
        limit: "1"
      });
      const subResponse = await fetch(supabaseUrl + "/rest/v1/subscriptions?" + subQuery, { headers: adminHeaders });
      if (!subResponse.ok) throw new Error("Could not verify Premium membership.");
      const subscriptions = await subResponse.json();
      if (!subscriptions.length) return json(402, { error: "This is a Premium film. Subscribe for ₦1,500 per month to access it." });
    }

    const assetQuery = new URLSearchParams({
      select: "storage_bucket,storage_path",
      film_id: "eq." + filmId,
      asset_type: "eq." + action,
      limit: "1"
    });
    const assetResponse = await fetch(supabaseUrl + "/rest/v1/film_assets?" + assetQuery, { headers: adminHeaders });
    if (!assetResponse.ok) throw new Error("Could not locate the authorised film file.");
    const assets = await assetResponse.json();
    const asset = assets[0];
    if (!asset?.storage_bucket || !asset?.storage_path) {
      return json(404, { error: "The authorised " + action + " file has not been added for this film yet." });
    }

    const encodedPath = String(asset.storage_path).split("/").map(encodeURIComponent).join("/");
    const signedResponse = await fetch(
      supabaseUrl + "/storage/v1/object/sign/" + encodeURIComponent(asset.storage_bucket) + "/" + encodedPath,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ expiresIn: action === "download" ? 300 : 900 })
      }
    );
    const signedData = await signedResponse.json().catch(() => ({}));
    if (!signedResponse.ok || !signedData.signedURL) {
      throw new Error("Could not create a temporary secure media link.");
    }
    const mediaUrl = signedData.signedURL.startsWith("http")
      ? signedData.signedURL
      : supabaseUrl + (signedData.signedURL.startsWith("/") ? "" : "/") + signedData.signedURL;

    return json(200, {
      filmId: film.id,
      title: film.title,
      action,
      url: mediaUrl,
      expiresIn: action === "download" ? 300 : 900
    });
  } catch (error) {
    return json(500, { error: error.message || "Protected film access failed. Please try again." });
  }
};
