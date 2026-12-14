// Bridges a Netlify-style handler ((event) => {statusCode, headers, body})
// to a Vercel Node function ((req, res) => ...). The existing functions in
// ../netlify/functions stay untouched and keep working on Netlify.
module.exports = function bridge(handler) {
  return async (req, res) => {
    const qs = {};
    for (const [k, v] of Object.entries(req.query || {})) {
      qs[k] = Array.isArray(v) ? v[0] : v;
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) {
      headers[String(k).toLowerCase()] = v;
    }
    let body = null;
    if (typeof req.body === "string") body = req.body;
    else if (req.body !== undefined && req.body !== null) body = JSON.stringify(req.body);

    const event = {
      httpMethod: req.method || "GET",
      path: req.url || "",
      headers,
      queryStringParameters: qs,
      multiValueQueryStringParameters: {},
      body,
      isBase64Encoded: false,
    };

    try {
      const out = await handler(event, {});
      const status = (out && out.statusCode) || 200;
      const hdrs = (out && out.headers) || {};
      for (const [k, v] of Object.entries(hdrs)) {
        try { res.setHeader(k, v); } catch (_) {}
      }
      res.status(status);
      const b = out && out.body !== undefined ? out.body : "";
      if (b && typeof b === "object") return res.json(b);
      return res.send(b);
    } catch (_) {
      try { res.status(500).json({ error: "internal_error" }); } catch (__) {}
    }
  };
};
