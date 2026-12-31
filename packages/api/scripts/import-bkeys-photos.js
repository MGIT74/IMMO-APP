import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { importBkeysPhotos, validatePhotos } from '../src/mcp/photos.js';

const apply = process.argv.includes('--apply');
const db = new PrismaClient();
try {
  const rows = JSON.parse(await readFile(new URL('./bkeys-photos-2026-12-31.json',import.meta.url),'utf8'));
  // Preflight all properties before writing anything.
  for (const row of rows) {
    validatePhotos(row.photos);
    const bien = await db.bien.findUnique({where:{id:row.bienId},select:{titre:true,publie:true}});
    if (!bien || bien.titre !== row.titreAttendu || bien.publie) throw new Error('Fiche inattendue ou publiée : ' + row.bienId);
    console.log(row.bienId, row.titreAttendu, row.photos.length + ' photos');
  }
  if (apply) {
    let failures = 0;
    for (const row of rows) {
      try { console.log(await importBkeysPhotos(db,row)); }
      catch(e) { failures++; console.error('Échec bien',row.bienId,e.message); }
    }
    if (failures) process.exitCode = 1;
  } else console.log('Contrôle terminé. Rien modifié ; ajouter --apply pour importer.');
} finally {
  await db.$disconnect();
}
