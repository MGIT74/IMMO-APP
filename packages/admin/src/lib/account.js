// Les menus sont toujours fournis par /api/auth/me ; ne jamais les déduire du stockage local.
const MENU_ROUTES = [
  ['biens', '/'],
  ['pige', '/pige'],
  ['agenda', '/agenda'],
  ['demandes', '/leads'],
  ['dashboard', '/dashboard'],
  ['settings', '/settings'],
];

export function firstMenuPath(menus) {
  if (!Array.isArray(menus)) return '/no-access';
  return MENU_ROUTES.find(([menu]) => menus.includes(menu))?.[1] ?? '/no-access';
}

export async function loadAccount(api) {
  // Une réponse incomplète ou périmée ne signifie pas que les droits ont été retirés.
  const account = await api.get('/api/auth/me', { cache: 'no-store' });
  if (account === null) return null;
  if (!account || !Array.isArray(account.menus) || !account.menus.every(menu => typeof menu === 'string')) {
    throw new Error('Réponse du compte incomplète.');
  }
  return account;
}
