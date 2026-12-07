import test from 'node:test';
import assert from 'node:assert/strict';
import { firstMenuPath, loadAccount } from '../src/lib/account.js';

test('une session Pige valide est rechargée sans cache', async () => {
  const account = { id: 1, role: 'admin', menus: ['pige'] };
  const result = await loadAccount({ get: async (path, options) => {
    assert.equal(path, '/api/auth/me');
    assert.equal(options.cache, 'no-store');
    return account;
  } });
  assert.equal(result, account);
  assert.equal(firstMenuPath(result.menus), '/pige');
});

test('une réponse incomplète ne devient pas un refus d’accès', async () => {
  await assert.rejects(loadAccount({ get: async () => ({ role: 'admin' }) }), /incomplète/);
  await assert.rejects(loadAccount({ get: async () => ({ menus: 'pige' }) }), /incomplète/);
});

test('une erreur réseau reste une erreur réseau', async () => {
  await assert.rejects(loadAccount({ get: async () => { throw new Error('réseau'); } }), /réseau/);
});

test('aucun droit ajouté si aucun menu accordé', async () => {
  const account = await loadAccount({ get: async () => ({ role: 'admin', menus: [] }) });
  assert.equal(firstMenuPath(account.menus), '/no-access');
  assert.equal(firstMenuPath(['settings']), '/settings');
  assert.equal(firstMenuPath('pige'), '/no-access');
  assert.equal(await loadAccount({ get: async () => null }), null);
});
