import test from 'node:test';
import assert from 'node:assert/strict';
import { messageErreurPige, enregistrerErreurPige } from '../src/pige/errors.js';

test('retire le token et limite les erreurs sans couper les caractères Unicode', () => {
  const message = messageErreurPige(new Error('apify_api_example ' + '😀'.repeat(500)), 191);
  assert.ok(!message.includes('apify_api_example'));
  assert.equal(Array.from(message).length, 191);
  assert.ok(message.endsWith('…'));
});

test('enregistre une erreur longue et réessaie avec 191 caractères sur ancienne base', async () => {
  const messages = [];
  const client = { pigeRun: { update: async ({ data }) => {
    messages.push(data);
    if (messages.length === 1) throw Object.assign(new Error('Trop long'), { code: 'P2000' });
  } } };
  await enregistrerErreurPige(client, 7, 'panne Apify '.repeat(100));
  assert.equal(messages.length, 2);
  assert.equal(messages[1].statut, 'error');
  assert.equal(Array.from(messages[1].erreur).length, 191);
  assert.ok(messages[1].erreur.startsWith('panne Apify'));
  assert.ok(messages[1].finishedAt instanceof Date);
});

test('conserve les messages longs sur une base migrée', async () => {
  const message = 'Erreur initiale '.repeat(300);
  let saved;
  await enregistrerErreurPige({ pigeRun: { update: async ({ data }) => { saved = data; } } }, 1, message);
  assert.equal(saved.erreur, message);
});
