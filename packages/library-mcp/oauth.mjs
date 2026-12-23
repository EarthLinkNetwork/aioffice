// One running gateway represents one office user. Grants expire on restart.
import { randomBytes, createHash } from 'node:crypto';
import { mcpAuthRouter, createOAuthMetadata } from '@modelcontextprotocol/sdk/server/auth/router.js';
import {
  InvalidGrantError,
  InvalidClientMetadataError,
  InvalidTargetError,
  InvalidScopeError,
  AccessDeniedError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import express from 'express';

export const digest = (s) => createHash('sha256').update(s).digest('hex');
const random = () => randomBytes(32).toString('base64url');
const scopes = (client) => (client.write ? ['library.read', 'library.write'] : ['library.read']);
const ttl = { pending: 300, code: 90, access: 3600, refresh: 2592000 };
function cache(seconds, evictOldest = false) {
  const items = new Map();
  function get(k) {
    const item = items.get(k);
    if (item?.until > Date.now()) return item.value;
    items.delete(k);
  }
  return {
    get,
    remove: (k) => items.delete(k),
    set(k, value) {
      if (items.size >= 1000) {
        for (const key of items.keys()) get(key);
        if (items.size >= 1000 && !items.has(k)) {
          if (!evictOldest) throw new AccessDeniedError();
          items.delete(items.keys().next().value);
        }
      }
      items.set(k, { value, until: Date.now() + seconds * 1000 });
    },
  };
}
export function installAuth(app, origin, clients) {
  const resource = new URL('/mcp', origin);
  const unapproved = cache(ttl.pending * 2, true),
    registered = cache(ttl.refresh),
    pending = cache(ttl.pending),
    codes = cache(ttl.code);
  const active = cache(ttl.access),
    refresh = cache(ttl.refresh);
  const byCallback = new Map(),
    byHash = new Map();
  if (
    !Array.isArray(clients) ||
    !clients.length ||
    new Set(clients.map((c) => c.label)).size !== clients.length
  )
    throw Error('invalid client list');
  for (const raw of clients) {
    const c = { ...raw, learning: raw.learning === undefined ? raw.write : raw.learning };
    if (
      typeof c.label !== 'string' ||
      !/^[\w.-]{1,64}$/.test(c.label) ||
      typeof c.write !== 'boolean' ||
      (c.learning !== undefined && (typeof c.learning !== 'boolean' || (c.learning && !c.write))) ||
      (!c.callback && !c.hash)
    )
      throw Error('invalid client');
    if (c.callback) {
      const url = new URL(c.callback);
      if (url.protocol !== 'https:' || url.hash || url.username || url.password || byCallback.has(c.callback))
        throw Error('invalid callback');
      byCallback.set(c.callback, c);
    }
    if (c.hash) {
      if (!/^[0-9a-f]{64}$/.test(c.hash) || byHash.has(c.hash)) throw Error('invalid credential');
      byHash.set(c.hash, c);
    }
  }
  function checkResource(r) {
    if (r && r.href !== resource.href) throw new InvalidTargetError();
  }
  function grant(client, key, store) {
    const g = store.get(digest(key));
    if (!g || g.id !== client.client_id) throw new InvalidGrantError();
    return g;
  }
  function issue(g) {
    const access_token = random(),
      refresh_token = random();
    active.set(digest(access_token), g.client);
    refresh.set(digest(refresh_token), g);
    return {
      token_type: 'Bearer',
      access_token,
      refresh_token,
      expires_in: ttl.access,
      scope: scopes(g.client).join(' '),
    };
  }
  const provider = {
    clientsStore: {
      getClient: (id) => registered.get(id) ?? unapproved.get(id),
      registerClient(c) {
        if (c.redirect_uris.length !== 1 || !byCallback.has(c.redirect_uris[0]))
          throw new InvalidClientMetadataError();
        unapproved.set(c.client_id, c);
        return c;
      },
    },
    async authorize(c, p, res) {
      checkResource(p.resource);
      const client = byCallback.get(p.redirectUri);
      if (!client || !p.state || !/^[A-Za-z0-9_-]{43}$/.test(p.codeChallenge)) throw new AccessDeniedError();
      if (p.scopes.length && !p.scopes.includes('library.read')) throw new InvalidScopeError();
      if (p.scopes.some((s) => !scopes(client).includes(s))) throw new InvalidScopeError();
      const write = client.write && (!p.scopes.length || p.scopes.includes('library.write'));
      const request = randomBytes(12).toString('hex');
      pending.set(request, {
        id: c.client_id,
        p,
        client: { label: client.label, write, learning: write && client.learning === true },
      });
      // no-referrer turns a browser form POST's Origin into null. Keep the origin, never the query.
      res.set('Referrer-Policy', 'strict-origin');
      res.type('html').send(`<!doctype html><meta charset="utf-8"><title>AI Office</title>
        <h1>AI Office / ${client.label}</h1><p>個人メモと許可済み資料の閲覧${write ? '、個人メモの追加・訂正' : ''}${write && client.learning ? '、会話からの自動記録' : ''}</p>
        <p>ご自身で始めた接続の場合だけ、図書室サーバーの端末で次の照合番号を承認してください。</p>
        <pre>approve ${request}</pre><form action="/continue" method="post">
        <input type="hidden" name="request" value="${request}"><button>承認後に接続する</button></form>`);
    },
    async challengeForAuthorizationCode(c, code) {
      return grant(c, code, codes).p.codeChallenge;
    },
    async exchangeAuthorizationCode(c, code, verifier, uri, r) {
      const g = grant(c, code, codes);
      checkResource(r);
      if (uri !== g.p.redirectUri) throw new InvalidGrantError();
      registered.set(c.client_id, c);
      unapproved.remove(c.client_id);
      codes.remove(digest(code));
      return issue({ id: g.id, client: g.client });
    },
    async exchangeRefreshToken(c, key, s, r) {
      const g = grant(c, key, refresh);
      checkResource(r);
      if (s && [...s].sort().join(' ') !== scopes(g.client).sort().join(' ')) throw new InvalidScopeError();
      registered.set(c.client_id, c);
      refresh.remove(digest(key));
      return issue(g);
    },
  };
  const issuerUrl = new URL(origin);
  if (byCallback.size) {
    const options = {
      provider,
      issuerUrl,
      resourceServerUrl: resource,
      scopesSupported: ['library.read', 'library.write'],
      resourceName: 'AI Office Library',
    };
    const metadata = createOAuthMetadata(options);
    app.get('/.well-known/oauth-authorization-server', (_, res) =>
      res.json({ ...metadata, authorization_response_iss_parameter_supported: true }),
    );
    // RFC 9207: send the same issuer in authorization successes and errors.
    app.use('/authorize', (req, res, next) => {
      const redirect = res.redirect.bind(res);
      res.redirect = (status, to) => {
        const url = new URL(to);
        url.searchParams.set('iss', issuerUrl.href);
        return redirect(status, url.href);
      };
      next();
    });
    app.use(mcpAuthRouter(options));
  }
  app.post('/continue', express.urlencoded({ extended: false, limit: '1kb' }), (req, res) => {
    const request = req.body?.request,
      g = pending.get(request);
    if (req.headers.origin !== origin || !g?.approved) return res.status(403).send('Approval required');
    pending.remove(request);
    const url = new URL(g.p.redirectUri),
      code = random();
    codes.set(digest(code), g);
    url.searchParams.set('iss', issuerUrl.href);
    url.searchParams.set('state', g.p.state);
    url.searchParams.set('code', code);
    res.redirect(303, url.href);
  });
  return {
    approve(request) {
      const g = pending.get(request);
      if (!g) return false;
      g.approved = true;
      return true;
    },
    identify(token) {
      const key = digest(token);
      return active.get(key) || byHash.get(key);
    },
  };
}
