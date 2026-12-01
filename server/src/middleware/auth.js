const { verifyToken } = require('../core/auth');
const { hasScope } = require('../core/permissions');

/** Verifies the JWT and attaches the user (id, username, role, scopes, ...) to req.user.
 *  The token rides EITHER the Authorization header (fetch clients) OR the
 *  `token` query param — plain <img>/<a>/<audio> tags cannot send headers;
 *  the events WebSocket (/api/v1/events?token=…) established that pattern. */
function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  let token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) {
    const q = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (q && q.length > 8) token = q;
  }
  if (!token) return res.status(401).json({ error: 'missing bearer token' });
  try {
    const payload = verifyToken(token);
    // the JWT carries the user id as `sub` (jwt convention) — expose it as
    // `.id` too so per-user stores (session language, media, audit)
    // address real users instead of the key "undefined"
    req.user = { ...payload, id: payload.sub };
    next();
  } catch {
    return res.status(401).json({ error: 'invalid or expired token' });
  }
}

function requireScope(scope) {
  return (req, res, next) => {
    if (hasScope(req.user?.scopes, scope)) return next();
    return res.status(403).json({ error: `token is missing the "${scope}" scope` });
  };
}

module.exports = { authenticate, requireScope };
