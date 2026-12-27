import { Router } from 'express';
import express from 'express';
import { mcpConfig, SCOPE, secret, digest, pkceChallenge, isPKCEVerifier } from './config.js';

const ACCESS_SECONDS = 3600;
const REFRESH_MS = 30 * 86400_000;
const CODE_MS = 5 * 60_000;
const str = (v, max = 2048) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isAdmin = user => user?.active === true && user?.role === 'admin';
const now = () => new Date();

export function oauthMetadata(config) {
  return {
    issuer: config.origin,
    authorization_endpoint: config.resource + '/oauth/authorize',
    token_endpoint: config.resource + '/oauth/token',
    registration_endpoint: config.resource + '/oauth/register',
    revocation_endpoint: config.resource + '/oauth/revoke',
    authorization_response_iss_parameter_supported: true,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [SCOPE],
  };
}

export function resourceMetadata(config) {
  return { resource: config.resource, authorization_servers: [config.origin],
    scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Ambassadeur Immo' };
}

function validRedirect(params,client,config) {
  return client && client.id===params.client_id && str(params.redirect_uri) &&
    config.redirects.has(params.redirect_uri) && Array.isArray(client.redirectUris) &&
    client.redirectUris.includes(params.redirect_uri);
}
export function validateAuthorization(params, client, config) {
  const { response_type, code_challenge, code_challenge_method, state, scope, resource } = params;
  if (!validRedirect(params,client,config)) {
    return 'invalid_request';
  }
  if (response_type !== 'code') return 'unsupported_response_type';
  if (!str(code_challenge, 43) || !/^[A-Za-z0-9_-]{43}$/.test(code_challenge) || code_challenge_method !== 'S256') return 'invalid_request';
  if (state !== undefined && !str(state, 1024)) return 'invalid_request';
  if (scope !== undefined && scope !== SCOPE) return 'invalid_scope';
  if (resource !== undefined && resource !== config.resource) return 'invalid_target';
  return null;
}

function callback(params, config, values) {
  const url = new URL(params.redirect_uri);
  for (const [k,v] of Object.entries(values)) url.searchParams.set(k, v);
  if (params.state !== undefined) url.searchParams.set('state', params.state);
  url.searchParams.set('iss', config.origin);
  return url.href;
}

function consentPage(nonce, config) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Autoriser Ambassadeur Immo</title><style nonce="${nonce}">*{box-sizing:border-box}body{font:16px/1.6 Helvetica,Arial,sans-serif;background:#f4f4f4;color:#171717;margin:0;padding:24px;min-height:100vh;display:grid;place-items:center}main{max-width:480px;background:#fff;border:1px solid #ddd;border-radius:14px;padding:32px}h1{font-size:26px;line-height:1.2}button,a{font:inherit}button{background:#111;color:#fff;border:0;border-radius:6px;padding:12px 16px;cursor:pointer}button:disabled{opacity:.5}a{color:#111}#status{min-height:28px}small{color:#666}</style></head><body><main><small>AMBASSADEUR IMMO</small><h1>Connecter votre assistant IA</h1><p id="provider"></p><p>Cette connexion autorise l'assistant à consulter le catalogue et les demandes clients, à créer des biens non publiés et à préparer des réponses email.</p><p>Les emails et la publication des annonces restent soumis à une action humaine dans l'administration.</p><p id="account">Vérification de votre compte…</p><p><a href="/login" target="_blank" rel="noopener noreferrer">Se connecter à l’administration dans un nouvel onglet</a></p><button id="approve" disabled>Autoriser</button> <button id="deny">Refuser</button><p id="status" role="status"></p></main><script nonce="${nonce}">
const account=document.getElementById('account'), status=document.getElementById('status'), approve=document.getElementById('approve'), deny=document.getElementById('deny');
const params=Object.fromEntries(new URLSearchParams(location.search));
const host=new URL(params.redirect_uri).hostname;document.getElementById('provider').textContent='Destination : '+(host==='chatgpt.com'?'ChatGPT':host==='claude.ai'?'Claude':host);
async function session(){const token=localStorage.getItem('immo_admin_token');if(!token){account.textContent='Connectez-vous, puis revenez sur cet onglet.';approve.disabled=true;return;}try{const r=await fetch('/api/auth/me',{headers:{Authorization:'Bearer '+token},cache:'no-store'});const d=await r.json();approve.disabled=!r.ok||d.role!=='admin';account.textContent=approve.disabled?'Un compte administrateur actif est requis.':'Compte : '+d.email;}catch{approve.disabled=true;account.textContent='Impossible de vérifier le compte.'}}
async function submit(allowed){approve.disabled=true;deny.disabled=true;status.textContent='En cours…';try{const token=localStorage.getItem('immo_admin_token');const r=await fetch('${config.resource}/oauth/authorize',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify({...params,approved:allowed})});const d=await r.json();if(!r.ok||!d.redirect)throw Error(d.error||'Impossible de terminer la connexion.');location.replace(d.redirect);}catch(e){status.textContent=e.message;deny.disabled=false;session();}}
approve.onclick=()=>submit(true);deny.onclick=()=>submit(false);window.addEventListener('focus',session);session();
</script></body></html>`;
}

async function issueSession(tx, grant) {
  const access = 'immo_at_' + secret(), refresh = 'immo_rt_' + secret();
  await tx.mcpSession.create({ data: {
    userId: grant.userId, clientId: grant.clientId, resource: grant.resource, scope: grant.scope,
    accessHash: digest(access), refreshHash: digest(refresh),
    expiresAt: new Date(Date.now() + ACCESS_SECONDS * 1000), refreshExpiresAt: new Date(Date.now() + REFRESH_MS),
  } });
  return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: ACCESS_SECONDS, scope: grant.scope };
}

export async function exchangeCode(db, body, config) {
  if (!str(body.code, 128) || !str(body.client_id, 128) || !isPKCEVerifier(body.code_verifier) ||
      (body.resource !== undefined && body.resource !== config.resource)) return null;
  const grant = await db.mcpAuthorizationCode.findUnique({ where: { codeHash: digest(body.code) } });
  if (!grant || grant.consumedAt || grant.expiresAt <= now() || grant.clientId !== body.client_id ||
      grant.redirectUri !== body.redirect_uri || !config.redirects.has(grant.redirectUri) ||
      grant.resource !== config.resource || grant.scope !== SCOPE || grant.challenge !== pkceChallenge(body.code_verifier)) return null;
  const user = await db.user.findUnique({ where: { id: grant.userId }, select: { active: true, role: true } });
  if (!isAdmin(user)) return null;
  return db.$transaction(async tx => {
    const claim = await tx.mcpAuthorizationCode.updateMany({ where: { id: grant.id, consumedAt: null, expiresAt: { gt: now() } }, data: { consumedAt: now() } });
    return claim.count === 1 ? issueSession(tx, grant) : null;
  });
}

export async function rotateSession(db, body, config) {
  if (!str(body.refresh_token, 128) || !str(body.client_id, 128) ||
      (body.resource !== undefined && body.resource !== config.resource) ||
      (body.scope !== undefined && body.scope !== SCOPE)) return null;
  const grant = await db.mcpSession.findUnique({ where: { refreshHash: digest(body.refresh_token) } });
  if (!grant || grant.revokedAt || grant.refreshExpiresAt <= now() || grant.clientId !== body.client_id ||
      grant.resource !== config.resource || grant.scope !== SCOPE) return null;
  const user = await db.user.findUnique({ where: { id: grant.userId }, select: { active: true, role: true } });
  if (!isAdmin(user)) return null;
  return db.$transaction(async tx => {
    const claim = await tx.mcpSession.updateMany({ where: { id: grant.id, revokedAt: null, refreshExpiresAt: { gt: now() } }, data: { revokedAt: now() } });
    return claim.count === 1 ? issueSession(tx, grant) : null;
  });
}

export async function authenticateMcp(db, header, config) {
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!/^immo_at_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const session = await db.mcpSession.findUnique({ where: { accessHash: digest(token) } });
  if (!session || session.revokedAt || session.expiresAt <= now() || session.resource !== config.resource || session.scope !== SCOPE) return null;
  const user = await db.user.findUnique({ where: { id: session.userId }, select: { id: true, active: true, role: true } });
  return isAdmin(user) ? { userId: user.id, clientId: session.clientId } : null;
}

export function createOAuthRouter({ db, requireAuth, requireAdmin, config = mcpConfig() }) {
  const router = Router();
  const fail = (res, error, status = 400) => res.status(status).json({ error });
  const safe = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
  const clients = new Map();
  // Borne l'enregistrement public par IP sans conserver d'information de session.
  function registrationLimit(req,res,next) {
    const t = Date.now();
    for (const [key, val] of clients) if (val.until <= t) clients.delete(key);
    const key = req.ip;
    const entry = clients.get(key) || { count: 0, until: t + 60_000 };
    if (++entry.count > 30 || (!clients.has(key) && clients.size >= 10000)) return fail(res,'rate_limit',429);
    clients.set(key,entry); next();
  }
  router.use((req,res,next) => {
    res.set('Cache-Control','no-store'); res.set('Referrer-Policy','no-referrer');
    if (!config.enabled) return fail(res, 'mcp_disabled', 503);
    next();
  });
  const lookup = (p) => str(p.client_id, 128) ? db.mcpOAuthClient.findUnique({where:{id:p.client_id}}) : null;
  router.post('/register', registrationLimit, safe(async (req,res) => {
    const { redirect_uris, token_endpoint_auth_method, grant_types, response_types } = req.body || {};
    if (!Array.isArray(redirect_uris) || !redirect_uris.length || redirect_uris.length > 5 ||
        redirect_uris.some(u => !str(u, 2048) || !config.redirects.has(u))) return fail(res,'invalid_redirect_uri');
    if (token_endpoint_auth_method !== undefined && token_endpoint_auth_method !== 'none') return fail(res,'invalid_client_metadata');
    if (grant_types !== undefined && (!Array.isArray(grant_types) || !grant_types.includes('authorization_code') || grant_types.some(g => !['authorization_code','refresh_token'].includes(g)))) return fail(res,'invalid_client_metadata');
    if (response_types !== undefined && (!Array.isArray(response_types) || response_types.length !== 1 || response_types[0] !== 'code')) return fail(res,'invalid_client_metadata');
    const id = 'immo_' + secret();
    await db.mcpOAuthClient.create({data:{id,redirectUris:[...new Set(redirect_uris)]}});
    res.status(201).json({client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),redirect_uris:[...new Set(redirect_uris)],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope:SCOPE});
  }));
  router.get('/authorize', safe(async (req,res) => {
    const client = await lookup(req.query);
    const error = validateAuthorization(req.query,client,config);
    if (error) {
      // Ne rediriger qu'après avoir authentifié le client et validé son URI exacte.
      if(validRedirect(req.query,client,config)) {
        const p={...req.query};
        if(!str(p.state,1024)) delete p.state;
        return res.redirect(302,callback(p,config,{error}));
      }
      return fail(res,error);
    }
    const nonce=secret();
    res.set('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    res.set('X-Frame-Options','DENY'); res.type('html').send(consentPage(nonce,config));
  }));
  // Refus OAuth sans connexion possible, mais toute approbation exige le JWT admin actuel.
  router.post('/authorize', safe(async (req,res,next) => {
    const p = req.body || {};
    if (req.get('origin') !== config.origin) return fail(res,'invalid_origin',403);
    const error = validateAuthorization(p,await lookup(p),config);
    if (error) return fail(res,error);
    if (p.approved === false) return res.json({redirect:callback(p,config,{error:'access_denied'})});
    if (p.approved !== true) return fail(res,'invalid_request');
    next();
  }), requireAuth, requireAdmin, safe(async (req,res) => {
    const p = req.body, code = secret();
    await db.mcpAuthorizationCode.create({data:{
      codeHash:digest(code), userId:req.user.id, clientId:p.client_id, redirectUri:p.redirect_uri,
      challenge:p.code_challenge, resource:config.resource, scope:SCOPE, expiresAt:new Date(Date.now()+CODE_MS),
    }});
    res.json({redirect:callback(p,config,{code})});
  }));
  router.post('/token', express.urlencoded({extended:false,limit:'12kb'}), safe(async (req,res) => {
    const b = req.body || {};
    if (b.client_secret !== undefined || req.get('authorization')) return fail(res,'invalid_client',401);
    if (!['authorization_code','refresh_token'].includes(b.grant_type)) return fail(res,'unsupported_grant_type');
    const result = b.grant_type === 'authorization_code' ? await exchangeCode(db,b,config) : await rotateSession(db,b,config);
    return result ? res.json(result) : fail(res,'invalid_grant');
  }));
  router.post('/revoke', express.urlencoded({extended:false,limit:'12kb'}), safe(async(req,res)=>{
    const b=req.body||{};
    if(str(b.token,128)&&str(b.client_id,128)){
      const hash=digest(b.token);
      await db.mcpSession.updateMany({where:{clientId:b.client_id,revokedAt:null,OR:[{accessHash:hash},{refreshHash:hash}]},data:{revokedAt:now()}});
    }
    res.status(200).end();
  }));
  return router;
}
