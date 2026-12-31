import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';

export class PhotoImportError extends Error {}
const ensure = (ok, message) => { if (!ok) throw new PhotoImportError(message); };
const MAX_BYTES = 12 * 1024 * 1024;
const PHOTO_URL = /^https:\/\/bkeys-uk-thmbs\.s3\.eu-west-2\.amazonaws\.com\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[0-9a-f]{32}-main\.jpg$/;

export function validatePhotos(photos) {
  ensure(Array.isArray(photos) && photos.length >= 1 && photos.length <= 10, 'Fournir entre 1 et 10 photos Bkeys.');
  const matches = photos.map(url => typeof url === 'string' && PHOTO_URL.exec(url));
  ensure(matches.every((m,i) => m && m[0] === photos[i]), 'Seules les images JPG du CDN Bkeys autorisé sont acceptées.');
  ensure(matches.every(m => m[1] === matches[0][1]), 'Les photos doivent appartenir à la même galerie Bkeys.');
  return [...new Set(photos)];
}

export async function downloadBkeysImage(url, fetcher = fetch) {
  validatePhotos([url]);
  const response = await fetcher(url, {redirect:'error', signal:AbortSignal.timeout(12000), headers:{accept:'image/jpeg'}});
  ensure(response.ok && !response.redirected && response.body, 'Image Bkeys inaccessible.');
  ensure(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'image/jpeg', 'Le fichier Bkeys ne renvoie pas une image JPEG.');
  const length = Number(response.headers.get('content-length'));
  ensure(!Number.isFinite(length) || length <= MAX_BYTES, 'Image Bkeys trop volumineuse.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    ensure(size <= MAX_BYTES, 'Image Bkeys trop volumineuse.');
    chunks.push(chunk);
  }
  ensure(size > 0, 'Image Bkeys vide.');
  return Buffer.concat(chunks, size);
}

async function convertImage(bytes) {
  const {default:sharp} = await import('sharp');
  const image = sharp(bytes, {limitInputPixels:40000000, failOn:'error'});
  ensure((await image.metadata()).format === 'jpeg', 'Le fichier Bkeys ne contient pas une image JPEG valide.');
  return image.rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).webp({quality:82}).toBuffer();
}

function assertDraft(bien, titreAttendu) {
  ensure(bien && bien.titre === titreAttendu, 'Le titre ne correspond pas au bien sélectionné.');
  ensure(bien.publie === false, 'Seules les fiches en brouillon peuvent être modifiées par cet outil.');
}

export async function importBkeysPhotos(db, {bienId,titreAttendu,photos}, {
  root = path.resolve(process.env.UPLOADS_DIR || 'uploads'),
  download = downloadBkeysImage, convert = convertImage,
} = {}) {
  ensure(Number.isSafeInteger(bienId) && bienId > 0 && bienId <= 2147483647, 'Identifiant de bien invalide.');
  const urls = validatePhotos(photos);
  const select = {titre:true,publie:true};
  assertDraft(await db.bien.findUnique({where:{id:bienId},select}), titreAttendu);

  const entries = urls.map(source => {
    const name = 'bkeys-' + createHash('sha256').update(source).digest('hex').slice(0,32) + '.webp';
    return {source, name, url:'/uploads/bien-' + bienId + '/' + name};
  });
  const dir = path.join(root, 'bien-' + bienId);
  const existing = await db.photo.findMany({where:{bienId},select:{url:true}});
  const existingUrls = new Set(existing.map(p=>p.url));
  // Download outside the transaction. Existing imported files need not be downloaded again.
  for (const entry of entries) {
    if (existingUrls.has(entry.url)) {
      try { await fs.access(path.join(dir,entry.name)); continue; } catch (e) { if(e.code !== 'ENOENT') throw e; }
    }
    try { entry.bytes = await convert(await download(entry.source)); }
    catch (e) {
      if(e instanceof PhotoImportError) throw e;
      throw new PhotoImportError('Impossible de télécharger ou convertir une photo Bkeys. Réessayer plus tard.');
    }
  }

  return db.$transaction(async tx => {
    // Update locks the draft row, serializing concurrent MCP imports for this property.
    const lock = await tx.bien.updateMany({where:{id:bienId,publie:false,titre:titreAttendu},data:{updatedAt:new Date()}});
    ensure(lock.count === 1, 'La fiche a été modifiée ou publiée. Relire la fiche.');
    assertDraft(await tx.bien.findUnique({where:{id:bienId},select}),titreAttendu);
    const current = await tx.photo.findMany({where:{bienId},select:{url:true,ordre:true},orderBy:{ordre:'asc'}});
    const seen = new Set(current.map(p=>p.url));
    let ordre = Math.max(-1,...current.map(p=>p.ordre)) + 1;
    let ajoutees = 0;
    await fs.mkdir(dir,{recursive:true});
    for (const entry of entries) {
      if (entry.bytes) {
        const file = path.join(dir,entry.name);
        const temporary = file + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(temporary,entry.bytes,{flag:'wx'});
          await fs.rename(temporary,file);
        } finally { await fs.rm(temporary,{force:true}); }
      }
      // A file must actually exist before a photo entry can be added.
      await fs.access(path.join(dir,entry.name));
      if (!seen.has(entry.url)) {
        await tx.photo.create({data:{bienId,url:entry.url,ordre:ordre++}});
        seen.add(entry.url);
        ajoutees++;
      }
    }
    return {bienId,ajoutees,dejaPresentes:entries.length-ajoutees,photos:entries.map(e=>e.url),publie:false};
  }, {timeout:15000});
}
