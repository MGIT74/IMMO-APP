import { Router } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { mcpConfig, mailReady, SCOPE, MCP_PATH } from './config.js';
import { createOAuthRouter, oauthMetadata, resourceMetadata, authenticateMcp } from './oauth.js';
import { createImmoServer, ActionError, emailSchema } from './tools.js';
import { sendApprovedDraft, smtpSender } from './mail.js';

const safe=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const numId=z.coerce.number().int().positive().max(2147483647);
const version=z.number().int().nonnegative();
export function installMcp(app,{db,requireAuth,requireAdmin,config=mcpConfig(),env=process.env}) {
  const noStore=(req,res,next)=>{res.set('Cache-Control','private, no-store');next();};
  function resource(req,res){return config.enabled?res.json(resourceMetadata(config)):res.status(503).json({error:'mcp_disabled'});}
  app.get(['/.well-known/oauth-protected-resource'+MCP_PATH,'/.well-known/oauth-protected-resource'],noStore,resource);
  app.get('/.well-known/oauth-authorization-server',noStore,(req,res)=>config.enabled?res.json(oauthMetadata(config)):res.status(503).json({error:'mcp_disabled'}));
  // Alias de diagnostic si Nginx ne route encore que /api.
  app.get(MCP_PATH+'/oauth/resource',noStore,resource);
  app.use(MCP_PATH+'/oauth',createOAuthRouter({db,requireAuth,requireAdmin,config}));
  const auth=safe(async(req,res,next)=>{
    if(!config.enabled) return res.status(503).json({error:'mcp_disabled'});
    const origin=req.get('origin');
    if(origin && origin!==config.origin) return res.status(403).json({error:'invalid_origin'});
    const actor=await authenticateMcp(db,req.get('authorization'),config);
    if(!actor){res.set('WWW-Authenticate',`Bearer resource_metadata="${config.metadata}", scope="${SCOPE}"`);return res.status(401).json({error:'invalid_token'});}
    req.mcpActor=actor;next();
  });
  app.post(MCP_PATH,noStore,auth,safe(async(req,res)=>{
    const server=createImmoServer(db,req.mcpActor);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    try{
      await server.connect(transport);
      await transport.handleRequest(req,res,req.body);
    }finally{await server.close();}
  }));
  // Le serveur est stateless; aucune connexion SSE persistante.
  app.get(MCP_PATH,noStore,auth,(req,res)=>res.set('Allow','POST').status(405).end());
  app.delete(MCP_PATH,noStore,auth,(req,res)=>res.set('Allow','POST').status(405).end());

  const admin=Router();
  admin.use(noStore,requireAuth,requireAdmin);
  admin.get('/status',safe(async(req,res)=>{
    const info={enabled:config.enabled,url:config.resource,smtpReady:mailReady(env),sessions:0};
    if(config.enabled) info.sessions=await db.mcpSession.count({where:{userId:req.user.id,revokedAt:null,refreshExpiresAt:{gt:new Date()}}});
    res.json(info);
  }));
  admin.post('/revoke-all',safe(async(req,res)=>{
    await db.$transaction([
      db.mcpSession.updateMany({where:{userId:req.user.id,revokedAt:null},data:{revokedAt:new Date()}}),
      db.mcpAuthorizationCode.updateMany({where:{userId:req.user.id,consumedAt:null},data:{consumedAt:new Date()}}),
    ]);
    res.json({ok:true});
  }));
  admin.get('/drafts',safe(async(req,res)=>{
    const where={statut:{in:['brouillon','envoi','incertain']}};
    const [pending, recent]=await Promise.all([
      db.mcpMailDraft.findMany({where,orderBy:{createdAt:'desc'},take:100,include:{lead:{select:{id:true,nom:true,bien:{select:{titre:true}}}}}}),
      db.mcpMailDraft.findMany({where:{statut:{in:['envoye','annule']}},orderBy:{updatedAt:'desc'},take:20,include:{lead:{select:{id:true,nom:true,bien:{select:{titre:true}}}}}}),
    ]);
    res.json([...pending,...recent]);
  }));
  admin.post('/drafts/:id/send',safe(async(req,res)=>{
    if(req.body?.confirmation!==true) return res.status(400).json({error:'Confirmation de l’envoi requise.'});
    const id=numId.parse(req.params.id),v=version.parse(req.body.version);
    const email=emailSchema.parse({sujet:req.body.sujet,message:req.body.message});
    const send=smtpSender(env);
    res.json(await sendApprovedDraft(db,{id,version:v,...email,adminId:req.user.id},send));
  }));
  admin.post('/drafts/:id/cancel',safe(async(req,res)=>{
    const id=numId.parse(req.params.id),v=version.parse(req.body?.version);
    const r=await db.mcpMailDraft.updateMany({where:{id,version:v,statut:'brouillon'},data:{statut:'annule',version:{increment:1},approvedBy:req.user.id}});
    if(r.count!==1) return res.status(409).json({error:'Brouillon déjà traité ou modifié.'});
    res.json({ok:true});
  }));
  app.use('/api/admin/mcp',admin);
  // Erreurs du module uniquement : ne pas exposer les détails Prisma/SMTP ni les jetons.
  app.use(['/api/mcp','/api/admin/mcp'],(err,req,res,next)=>{
    if(res.headersSent) return next(err);
    if(err instanceof ActionError) return res.status(409).json({error:err.message});
    if(err instanceof z.ZodError) return res.status(400).json({error:'Paramètres invalides.'});
    console.error('[mcp] Requête échouée',err?.code||err?.name||'error');
    res.status(500).json({error:'Erreur du module MCP. Consultez les journaux du serveur.'});
  });
}
