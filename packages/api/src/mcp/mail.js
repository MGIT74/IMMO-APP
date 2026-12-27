import nodemailer from 'nodemailer';
import {mailReady} from './config.js';
import {emailSchema, validEmail, ActionError} from './tools.js';

export function smtpSender(env=process.env) {
  if(!mailReady(env)) throw new ActionError('Messagerie SMTP non configurée.');
  const port=Number(env.MCP_SMTP_PORT||587);
  const transport=nodemailer.createTransport({
    host:env.MCP_SMTP_HOST,port,secure:port===465,requireTLS:port!==465,
    auth:{user:env.MCP_SMTP_USER,pass:env.MCP_SMTP_PASSWORD},
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,
    disableFileAccess:true,disableUrlAccess:true,
  });
  return async ({destinataire,sujet,message,id}) => {
    const from=env.MCP_MAIL_FROM;
    const result=await transport.sendMail({from:{name:'Ambassadeur Immo',address:from},to:{address:destinataire,name:''},subject:sujet,text:message,
      messageId:'<immo-draft-'+id+'@'+from.split('@')[1]+'>'});
    if(!result.accepted?.length) throw new Error('SMTP n’a pas confirmé le destinataire.');
    return result.messageId;
  };
}

export async function sendApprovedDraft(db,{id,version,sujet,message,adminId},send) {
  const email=emailSchema.parse({sujet,message});
  const draft=await db.mcpMailDraft.findUnique({where:{id},include:{lead:{select:{id:true,email:true,consent:true,statut:true}}}});
  if(!draft || draft.statut!=='brouillon' || draft.version!==version) throw new ActionError('Brouillon déjà traité ou modifié. Actualisez la liste.');
  if(!draft.lead?.consent || draft.lead.statut==='archive' || !validEmail(draft.lead.email) || draft.lead.email!==draft.destinataire)
    throw new ActionError('Le consentement ou le destinataire de cette demande a changé.');
  // Réservation atomique AVANT tout appel externe : un double clic ne peut pas renvoyer le mail.
  const claim=await db.mcpMailDraft.updateMany({where:{id,statut:'brouillon',version},data:{...email,statut:'envoi',version:{increment:1},approvedBy:adminId,approvedAt:new Date()}});
  if(claim.count!==1) throw new ActionError('Brouillon déjà traité ou modifié.');
  let messageId;
  try {
    messageId=await send({...email,destinataire:draft.destinataire,id});
  }catch(e){
    // Même avec un timeout, le SMTP a potentiellement reçu le courrier : ne jamais relancer automatiquement.
    console.error('[mcp] Envoi email non confirmé',id,e?.code||e?.name||'error');
    await db.mcpMailDraft.update({where:{id},data:{statut:'incertain'}});
    throw new ActionError('Envoi non confirmé. Vérifiez la boîte et les journaux SMTP avant toute nouvelle tentative.');
  }
  await db.$transaction(async tx=>{
    await tx.mcpMailDraft.update({where:{id},data:{statut:'envoye',sentAt:new Date(),messageId:String(messageId||'').slice(0,191)}});
    await tx.leadEvenement.create({data:{leadId:draft.leadId,type:'email',detail:'Email envoyé après validation : '+email.sujet}});
    await tx.lead.updateMany({where:{id:draft.leadId,statut:{in:['nouveau','a_contacter']}},data:{statut:'contacte'}});
  });
  return {id,statut:'envoye'};
}
