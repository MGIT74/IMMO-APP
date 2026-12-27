import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { installMcp } from '../src/mcp/index.js';
import { mcpConfig, pkceChallenge, digest, secret, SCOPE, mailReady } from '../src/mcp/config.js';
import { authenticateMcp, validateAuthorization } from '../src/mcp/oauth.js';
import { createBienDraft, createReplyDraft, bienSchema, emailSchema } from '../src/mcp/tools.js';
import { sendApprovedDraft } from '../src/mcp/mail.js';

const config=mcpConfig({MCP_ENABLED:'true',MCP_PUBLIC_ORIGIN:'https://app.example.test'});
const actor={userId:1,clientId:'client'};
const redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const matches=(row,where)=>Object.entries(where).every(([key,w])=>{
  if(key==='OR') return w.some(val=>matches(row,val));
  if(key==='userId_tool_requestKey') return matches(row,w);
  if(w&&typeof w==='object'&&'gt' in w) return row[key]>w.gt;
  if(w&&typeof w==='object'&&'in' in w) return w.in.includes(row[key]);
  return row[key]===w;
});
function fakeDb() {
  const db={};const rows={};let counter=0;
  for(const name of ['mcpOAuthClient','mcpAuthorizationCode','mcpSession','mcpAction','mcpMailDraft','bien','lead','leadEvenement','user']){
    const list=rows[name]=[];
    db[name]={
      create:async({data})=>{const row={id:++counter,revokedAt:null,consumedAt:null,version:0,statut:'brouillon',...data};list.push(row);return row;},
      findUnique:async({where,include})=>{const row=list.find(r=>matches(r,where));return row&&include?.lead?{...row,lead:rows.lead.find(l=>l.id===row.leadId)}:row||null;},
      findMany:async({where={}}={})=>list.filter(r=>matches(r,where)),
      update:async({where,data})=>{const row=list.find(r=>matches(r,where));assert.ok(row);Object.assign(row,data);return row;},
      updateMany:async({where,data})=>{const found=list.filter(r=>matches(r,where));for(const row of found)for(const[k,v]of Object.entries(data))row[k]=v&&typeof v==='object'&&'increment'in v?row[k]+v.increment:v;return {count:found.length};},
      count:async({where})=>list.filter(r=>matches(r,where)).length,
    };
  }
  db.$transaction=fn=>typeof fn==='function'?fn(db):Promise.all(fn);
  rows.user.push({id:1,active:true,role:'admin'});
  rows.lead.push({id:3,nom:'Client de test',email:'client@example.test',consent:true,statut:'nouveau',message:'Question test',mcpMailDrafts:[]});
  return {db,rows};
}
const auth=(req,res,next)=>{if(req.get('authorization')!=='Bearer admin-test')return res.status(401).json({error:'auth'});req.user={id:1,active:true,role:'admin'};next();};
const admin=(_req,_res,next)=>next();

test('Configuration sûre par défaut, redirections exactes et PKCE',()=>{
  assert.equal(mcpConfig({}).enabled,false);
  assert.throws(()=>mcpConfig({MCP_PUBLIC_ORIGIN:'http://example.test'}));
  assert.equal(mailReady({}),false);
  const x={client_id:'x',redirect_uri:redirect,response_type:'code',code_challenge:pkceChallenge(secret()),code_challenge_method:'S256',resource:config.resource,scope:SCOPE,state:'state'};
  const client={id:'x',redirectUris:[redirect]};
  assert.equal(validateAuthorization(x,client,config),null);
  assert.equal(validateAuthorization({...x,redirect_uri:redirect+'/evil'},client,config),'invalid_request');
  assert.equal(validateAuthorization({...x,code_challenge_method:'plain'},client,config),'invalid_request');
  assert.equal(validateAuthorization({...x,resource:'https://other.test'},client,config),'invalid_target');
  assert.equal(validateAuthorization({...x,scope:'admin'},client,config),'invalid_scope');
});

test('Vrai transport MCP via SDK + OAuth complet : PKCE, DCR, liste, outil, rotation et révocation',async()=>{
  const {db,rows}=fakeDb();
  const app=express();app.use(express.json());installMcp(app,{db,requireAuth:auth,requireAdmin:admin,config,env:{}});
  const http=app.listen(0,'127.0.0.1');await new Promise(r=>http.once('listening',r));
  const base='http://127.0.0.1:'+http.address().port;
  const post=async(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const token=body=>fetch(base+'/api/mcp/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
  let client;
  try {
    const blocked=await fetch(base+'/api/mcp');assert.equal(blocked.status,401);assert.match(blocked.headers.get('www-authenticate'),/resource_metadata=/);
    const metadata=await (await fetch(base+'/.well-known/oauth-protected-resource/api/mcp')).json();assert.equal(metadata.resource,config.resource);
    const wrong=await post('/api/mcp/oauth/register',{redirect_uris:['https://evil.test/callback']});assert.equal(wrong.status,400);
    const registration=await post('/api/mcp/oauth/register',{redirect_uris:[redirect],token_endpoint_auth_method:'none'});assert.equal(registration.status,201);
    const {client_id}=await registration.json();
    const verifier=secret(),params={client_id,redirect_uri:redirect,response_type:'code',code_challenge:pkceChallenge(verifier),code_challenge_method:'S256',state:'test-state',scope:SCOPE,resource:config.resource};
    const screen=await fetch(base+'/api/mcp/oauth/authorize?'+new URLSearchParams(params));assert.equal(screen.status,200);assert.match(await screen.text(),/Autoriser/);
    const origin={Origin:config.origin};assert.equal((await post('/api/mcp/oauth/authorize',{...params,approved:true},origin)).status,401);
    const grant=await post('/api/mcp/oauth/authorize',{...params,approved:true},{...origin,Authorization:'Bearer admin-test'});assert.equal(grant.status,200);
    const cb=new URL((await grant.json()).redirect);assert.equal(cb.searchParams.get('state'),'test-state');assert.equal(cb.searchParams.get('iss'),config.origin);
    const exchange={grant_type:'authorization_code',client_id,code:cb.searchParams.get('code'),redirect_uri:redirect,code_verifier:verifier,resource:config.resource};
    assert.equal((await token({...exchange,code_verifier:secret()})).status,400);
    const res=await token(exchange);assert.equal(res.status,200);const issued=await res.json();
    assert.equal((await token(exchange)).status,400);
    assert.ok(!JSON.stringify(rows.mcpSession).includes(issued.access_token));
    assert.equal(rows.mcpSession[0].accessHash,digest(issued.access_token));
    client=new Client({name:'test-client',version:'1.0.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+'/api/mcp'),{requestInit:{headers:{Authorization:'Bearer '+issued.access_token}}}));
    const tools=(await client.listTools()).tools;
    assert.equal(tools.length,6);assert.ok(!tools.some(t=>/envoyer|publier|supprimer/.test(t.name)));
    const args={titre:'T3 test',type:'Appartement',categorie:'ancien',prix:310000,ville:'Annemasse',requestKey:'test-property-001'};
    const created=await client.callTool({name:'creer_bien_brouillon',arguments:args});assert.equal(created.isError??false,false);
    assert.equal(rows.bien[0].publie,false);
    const again=await client.callTool({name:'creer_bien_brouillon',arguments:args});assert.equal(JSON.parse(again.content[0].text).dejaCree,true);assert.equal(rows.bien.length,1);
    const reply=await client.callTool({name:'preparer_reponse_email',arguments:{leadId:3,sujet:'Votre demande',message:'Bonjour, voici une réponse.',requestKey:'test-reply-001'}});
    assert.equal(reply.isError??false,false);assert.equal(rows.mcpMailDraft[0].destinataire,'client@example.test');assert.equal(rows.mcpMailDraft[0].statut,'brouillon');
    const refreshed=await token({grant_type:'refresh_token',client_id,refresh_token:issued.refresh_token,resource:config.resource});assert.equal(refreshed.status,200);
    const next=await refreshed.json();assert.equal(await authenticateMcp(db,'Bearer '+issued.access_token,config),null);assert.ok(await authenticateMcp(db,'Bearer '+next.access_token,config));
    assert.equal((await token({grant_type:'refresh_token',client_id,refresh_token:issued.refresh_token})).status,400);
    await post('/api/admin/mcp/revoke-all',{}, {Authorization:'Bearer admin-test'});
    assert.equal(await authenticateMcp(db,'Bearer '+next.access_token,config),null);
  }finally{await client?.close();http.closeAllConnections();await new Promise(r=>http.close(r));}
});

test('Brouillons : rejet publication forcée, modification de référence, destinataire libre, prospect sans consentement',async()=>{
  const {db,rows}=fakeDb();
  const args={titre:'Maison test',type:'Maison',categorie:'ancien',prix:1,ville:'Test',requestKey:'idem-key-0001'};
  assert.throws(()=>bienSchema.parse({...args,publie:true}));
  // La même clé et un autre prix ne créent pas un second bien.
  await createBienDraft(db,actor,args);
  await assert.rejects(createBienDraft(db,actor,{...args,prix:2}),/données différentes/);
  const email={leadId:3,sujet:'Info',message:'Texte',requestKey:'idem-reply-001'};
  assert.throws(()=>emailSchema.parse({sujet:'a\r\nBcc: other',message:'Texte'}));
  await assert.rejects(async()=>createReplyDraft(db,actor,{...email,destinataire:'other@example.test'}));
  rows.lead[0].consent=false;
  await assert.rejects(createReplyDraft(db,actor,email),/ne permet pas/);
});

test('Envoi validé : double clic bloqué, journal et statut CRM',async()=>{
  const {db,rows}=fakeDb();
  const result=await createReplyDraft(db,actor,{leadId:3,sujet:'Info',message:'Texte',requestKey:'mail-test-001'});
  let count=0;const args={id:result.id,version:0,sujet:'Info relue',message:'Texte relu',adminId:1};
  const send=async data=>{count++;assert.equal(data.destinataire,'client@example.test');return 'id-test';};
  await sendApprovedDraft(db,args,send);
  await assert.rejects(sendApprovedDraft(db,args,send),/déjà traité/);
  assert.equal(count,1);assert.equal(rows.mcpMailDraft[0].statut,'envoye');assert.equal(rows.leadEvenement[0].type,'email');assert.equal(rows.lead[0].statut,'contacte');
});

test('SMTP incertain et adresse modifiée : pas de relance automatique',async()=>{
  const {db,rows}=fakeDb();
  const d=await createReplyDraft(db,actor,{leadId:3,sujet:'Info',message:'Texte',requestKey:'mail-test-002'});
  const args={id:d.id,version:0,sujet:'Info',message:'Texte',adminId:1};let called=0;
  rows.lead[0].email='changed@example.test';
  await assert.rejects(sendApprovedDraft(db,args,async()=>called++),/destinataire/);assert.equal(called,0);
  rows.lead[0].email='client@example.test';
  await assert.rejects(sendApprovedDraft(db,args,async()=>{called++;throw new Error('timeout');}),/non confirmé/);
  assert.equal(rows.mcpMailDraft[0].statut,'incertain');await assert.rejects(sendApprovedDraft(db,args,async()=>called++),/déjà traité/);assert.equal(called,1);
});
