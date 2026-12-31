import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {validatePhotos,downloadBkeysImage,importBkeysPhotos} from '../src/mcp/photos.js';

const host='https://bkeys-uk-thmbs.s3.eu-west-2.amazonaws.com/';
const gallery='c8b0236c-2ce9-4eea-903e-3c53540794e4/';
const photo=host+gallery+'8ff78896d6254bf79ca5f346c023b6c3-main.jpg';
const second=host+gallery+'db24331a7ecf4848a09f21f48f682caa-main.jpg';
const args={bienId:4,titreAttendu:'Appartement',photos:[photo,second]};
function database({publie=false,titre='Appartement'}={}) {
  const bien={id:4,titre,publie};
  const rows=[{bienId:4,url:'/uploads/manual.webp',ordre:5}];
  const db={
    bien:{
      findUnique:async()=>bien,
      updateMany:async({where})=>({count:where.id===bien.id && where.titre===bien.titre && where.publie===bien.publie?1:0}),
    },
    photo:{
      findMany:async()=>rows.map(r=>({...r})),
      create:async({data})=>{rows.push(data);return data;},
    },
    $transaction:async fn=>fn(db),
  };
  return {db,rows,bien};
}

test('allowlist exact, same gallery, no duplicates',()=>{
  assert.deepEqual(validatePhotos([photo,photo,second]),[photo,second]);
  for(const url of [
    'http://169.254.169.254/latest/meta-data/',photo.replace('https:','http:'),
    photo.replace('.amazonaws.com','.amazonaws.com.evil.example'),
    photo.replace('https://','https://user@'),photo.replace('.com/','.com:443/'),
    photo+'?token=abc',photo+'\n',photo.replace('-main.jpg','-main.svg'),
  ]) assert.throws(()=>validatePhotos([url]));
  assert.throws(()=>validatePhotos([photo,second.replace(gallery,'a327e5d6-bbcf-4de2-8ef3-35761a45d7ff/')]));
});

test('download blocks redirects, non-JPEG and oversized bodies',async()=>{
  await assert.rejects(downloadBkeysImage(photo,async (url,options)=>{
    assert.equal(options.redirect,'error'); return new Response(null,{status:302,headers:{location:'https://example.com'}});
  }));
  await assert.rejects(downloadBkeysImage(photo,async()=>new Response('html',{headers:{'content-type':'text/html'}})));
  await assert.rejects(downloadBkeysImage(photo,async()=>new Response('x',{headers:{'content-type':'image/jpeg','content-length':'20000000'}})));
  await assert.rejects(downloadBkeysImage(photo,async()=>new Response(new Uint8Array(13*1024*1024),{headers:{'content-type':'image/jpeg'}})));
  const bytes=await downloadBkeysImage(photo,async()=>new Response('jpeg',{headers:{'content-type':'image/jpeg'}}));
  assert.equal(bytes.toString(),'jpeg');
});

test('imports local ordered photos, preserves old images, safe retry',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'immo-photos-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {db,rows}=database();
  let downloads=0;
  const options={root,download:async()=>{downloads++;return Buffer.from('fake-jpeg');},convert:async()=>Buffer.from('test-webp')};
  const first=await importBkeysPhotos(db,args,options);
  assert.equal(first.ajoutees,2); assert.equal(rows.length,3); assert.deepEqual(rows.map(r=>r.ordre),[5,6,7]);
  for (const url of first.photos) {
    assert.match(url,/^\/uploads\/bien-4\/bkeys-[a-f0-9]{32}\.webp$/);
    assert.equal(await fs.readFile(path.join(root,url.slice('/uploads/'.length)),'utf8'),'test-webp');
  }
  const retry=await importBkeysPhotos(db,args,options);
  assert.equal(retry.ajoutees,0); assert.equal(retry.dejaPresentes,2); assert.equal(downloads,2);
  assert.equal(rows.length,3);
  await fs.unlink(path.join(root,first.photos[0].slice('/uploads/'.length)));
  const repair=await importBkeysPhotos(db,args,options);
  assert.equal(repair.ajoutees,0); assert.equal(downloads,3);
});

test('rejects wrong or published property before downloading',async()=>{
  const options={download:async()=>assert.fail('download called')};
  await assert.rejects(importBkeysPhotos(database({titre:'Other'}).db,args,options),/titre/);
  await assert.rejects(importBkeysPhotos(database({publie:true}).db,args,options),/brouillon/);
});

test('failed download leaves catalogue unchanged',async()=>{
  const {db,rows}=database();
  await assert.rejects(importBkeysPhotos(db,args,{download:async()=>{throw Error('offline');}}),/Impossible/);
  assert.equal(rows.length,1);
});

test('manifest has 14 exact galleries and 51 images',async()=>{
  const rows=JSON.parse(await fs.readFile(new URL('../scripts/bkeys-photos-2026-12-31.json',import.meta.url),'utf8'));
  assert.equal(rows.length,14);
  assert.equal(rows.reduce((n,r)=>n+validatePhotos(r.photos).length,0),51);
  assert.deepEqual(rows.map(r=>r.bienId),Array.from({length:14},(_,i)=>i+4));
});
