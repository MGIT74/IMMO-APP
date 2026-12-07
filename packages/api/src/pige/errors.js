// Les erreurs Apify peuvent contenir des requêtes, des tokens et de longs messages.
export function messageErreurPige(err, max = 16000) {
  let message = String(err?.message ?? err ?? 'Erreur inconnue');
  for (const secret of [process.env.APIFY_TOKEN, process.env.PIGE_INGEST_SECRET, process.env.DATABASE_URL, process.env.JWT_SECRET]) {
    if (secret) message = message.split(secret).join('[masqué]');
  }
  message = message.replace(/apify_api_[\w-]+/gi, '[masqué]').trim();
  if (!message) message = 'Erreur inconnue';
  const chars = Array.from(message);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : message;
}

/** Préserve l'erreur initiale même si la journalisation échoue (ancienne colonne VARCHAR). */
export async function enregistrerErreurPige(client, id, message) {
  const update = (erreur) => client.pigeRun.update({
    where: { id },
    data: { statut: 'error', erreur, finishedAt: new Date() },
  });
  try {
    await update(message);
  } catch (err) {
    if (err?.code !== 'P2000') throw err;
    await update(messageErreurPige(message, 191));
  }
}
