// Returns only published film metadata that the visitor is entitled to see.
// Media files are never returned by this endpoint; use film-access.js for playback/download.
const SITE_ORIGIN = "https://zeebox.netlify.app";
const reply = (statusCode, body) => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": SITE_ORIGIN,
    "access-control-allow-headers": "authorization",
    "access-control-allow-methods": "GET, OPTIONS",
    "vary": "Origin"
  },
  body: JSON.stringify(body)
});

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return reply(204, {});
  if (event.httpMethod !== "GET") return reply(405, { error: "Use GET to load the ZEEBOX catalogue." });

  const base = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) return reply(503, { error: "The ZEEBOX catalogue service is not configured yet." });

  const headers = { apikey: key, authorization: "Bearer " + key };
  let userId = null;
  let premium = false;
  const authHeader = String(event.headers?.authorization || event.headers?.Authorization || "");
  const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);

  try {
    if (tokenMatch) {
      const auth = await fetch(base + "/auth/v1/user", {
        headers: { apikey: key, authorization: "Bearer " + tokenMatch[1] }
      });
      if (auth.ok) {
        const user = await auth.json();
        userId = user?.id || null;
      }
    }

    if (userId) {
      const now = new Date().toISOString();
      const subQuery = new URLSearchParams({
        select: "id",
        user_id: "eq." + userId,
        status: "eq.active",
        period_starts_at: "lte." + now,
        period_ends_at: "gt." + now,
        limit: "1"
      });
      const subResponse = await fetch(base + "/rest/v1/subscriptions?" + subQuery, { headers });
      if (!subResponse.ok) throw new Error("Could not verify Premium membership.");
      premium = (await subResponse.json()).length > 0;
    }

    const now = new Date().toISOString();
    const query = new URLSearchParams({
      select: "id,title,description,poster_url,release_year,category,access_tier,download_allowed",
      is_published: "eq.true",
      streaming_allowed: "eq.true",
      territories: "cs.{NG}",
      or: "(licence_expires_at.is.null,licence_expires_at.gt." + now + ")",
      order: "created_at.desc",
      limit: "100"
    });
    query.set("access_tier", premium ? "in.(free,premium)" : "eq.free");

    const response = await fetch(base + "/rest/v1/films?" + query, { headers });
    if (!response.ok) throw new Error("Could not load the authorised film catalogue.");
    const films = await response.json();

    return reply(200, {
      plan: premium ? "premium" : "free",
      signedIn: Boolean(userId),
      items: films
    });
  } catch (error) {
    return reply(502, { error: error.message || "The ZEEBOX catalogue is temporarily unavailable." });
  }
};
