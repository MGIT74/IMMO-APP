import { createHash, randomBytes } from 'node:crypto';

export const SCOPE = 'immo:automation';
export const MCP_PATH = '/api/mcp';
export const DEFAULT_REDIRECTS = [
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://claude.ai/api/mcp/auth_callback',
];
export const secret = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
export const pkceChallenge = verifier => createHash('sha256').update(verifier).digest('base64url');
export const isPKCEVerifier = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value);

export function mcpConfig(env = process.env) {
  const origin = (env.MCP_PUBLIC_ORIGIN || 'https://app.ambassadeur-immo.com').replace(/\/$/, '');
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:' || parsed.origin !== origin || parsed.username || parsed.password) {
    throw new Error('MCP_PUBLIC_ORIGIN doit être une origine HTTPS sans chemin.');
  }
  const redirects = new Set(DEFAULT_REDIRECTS);
  for (const raw of (env.MCP_OAUTH_REDIRECT_URIS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('URI OAuth invalide.');
    redirects.add(raw);
  }
  return {
    enabled: env.MCP_ENABLED === 'true',
    origin, resource: origin + MCP_PATH, redirects,
    metadata: origin + '/.well-known/oauth-protected-resource' + MCP_PATH,
  };
}

export function mailReady(env = process.env) {
  return Boolean(env.MCP_SMTP_HOST && env.MCP_SMTP_USER && env.MCP_SMTP_PASSWORD && env.MCP_MAIL_FROM &&
    /^[^\s@<>(),;:\r\n]+@[^\s@<>(),;:\r\n]+\.[^\s@<>(),;:\r\n]+$/.test(env.MCP_MAIL_FROM) &&
    [465, 587].includes(Number(env.MCP_SMTP_PORT || 587)));
}
