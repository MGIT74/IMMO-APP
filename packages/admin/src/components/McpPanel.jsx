import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

const panel={background:'#fff',border:'1px solid #e6e9ef',borderRadius:16,padding:24,marginBottom:22};
const labels={brouillon:'À valider',envoi:'En cours',incertain:'Envoi à vérifier',envoye:'Envoyé',annule:'Annulé'};
const field={display:'grid',gap:6,fontWeight:600,fontSize:13};
const input={width:'100%',padding:12,border:'1px solid #d9dee7',borderRadius:8,font:'inherit',boxSizing:'border-box',background:'#fff',color:'#111'};
const secondary={background:'#edf0f4',color:'#222'};

function Draft({draft,smtpReady,onDone}) {
  const [sujet,setSujet]=useState(draft.sujet),[message,setMessage]=useState(draft.message);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=draft.statut==='brouillon';
  async function act(action) {
    if(action==='send' && !window.confirm('Envoyer cet email à '+draft.destinataire+' ?')) return;
    if(action==='cancel' && !window.confirm('Annuler ce brouillon ?')) return;
    setBusy(true);setError('');
    try {
      await api.post('/api/admin/mcp/drafts/'+draft.id+'/'+action,
        {version:draft.version,...(action==='send'?{sujet,message,confirmation:true}:{})});
      await onDone();
    } catch(e) {setError(e.message); if(action==='send') await onDone();}
    finally{setBusy(false);}
  }
  return <article style={{border:'1px solid #e5e7eb',borderRadius:12,padding:16,display:'grid',gap:12}}>
    <div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
      <div><strong>{draft.lead?.nom || 'Demande #'+draft.leadId}</strong><div className="muted" style={{fontSize:12,overflowWrap:'anywhere'}}>{draft.destinataire} · {draft.lead?.bien?.titre || 'Demande générale'}</div></div>
      <span style={{fontSize:12,fontWeight:700,color:draft.statut==='incertain'?'#9a5700':draft.statut==='envoye'?'#167044':'#444'}}>{labels[draft.statut]||draft.statut}</span>
    </div>
    {pending ? <>
      <label style={field}>Objet<input style={input} value={sujet} onChange={e=>setSujet(e.target.value)} maxLength={190} disabled={busy}/></label>
      <label style={field}>Réponse<textarea style={{...input,minHeight:140,resize:'vertical'}} value={message} onChange={e=>setMessage(e.target.value)} maxLength={12000} disabled={busy}/></label>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button type="button" disabled={busy||!smtpReady||!sujet.trim()||!message.trim()} onClick={()=>act('send')}>Valider et envoyer</button>
        <button type="button" disabled={busy} style={secondary} onClick={()=>act('cancel')}>Annuler le brouillon</button>
      </div>
    </> : <>
      <strong>{draft.sujet}</strong><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:0,fontSize:14}}>{draft.message}</p>
      {['envoi','incertain'].includes(draft.statut) && <p className="muted" style={{margin:0,fontSize:13}}>Vérifier les journaux SMTP avant tout nouvel envoi. Aucune relance automatique.</p>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </article>;
}

export default function McpPanel() {
  const [status,setStatus]=useState(null),[drafts,setDrafts]=useState([]),[error,setError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(true);
  async function refresh(){
    setLoading(true);setError('');
    try{
      const data=await api.get('/api/admin/mcp/status',{cache:'no-store'});
      setStatus(data);
      const rows=await api.get('/api/admin/mcp/drafts',{cache:'no-store'});setDrafts(rows||[]);
    }catch(e){setError(e.message);}
    finally{setLoading(false);}
  }
  useEffect(()=>{refresh();},[]);
  const pending=drafts.filter(d=>['brouillon','envoi','incertain'].includes(d.statut)),history=drafts.filter(d=>!pending.includes(d));
  return <section style={panel}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:12,flexWrap:'wrap'}}>
      <div><h2 style={{margin:'0 0 6px',fontSize:21}}>Automatisations IA</h2><p className="muted" style={{margin:0}}>ChatGPT et Claude — catalogue, demandes et réponses email.</p></div>
      <button type="button" style={secondary} onClick={refresh} disabled={loading}>{loading?'Chargement…':'Actualiser'}</button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {status && <div style={{margin:'20px 0',padding:16,border:'1px solid #e5e7eb',borderRadius:12}}>
      <div style={{display:'flex',gap:16,flexWrap:'wrap',fontSize:13,marginBottom:12}}><span>MCP : <b>{status.enabled?'Actif':'Désactivé'}</b></span><span>SMTP : <b>{status.smtpReady?'Configuré':'Non configuré'}</b></span><span>Connexions : <b>{status.sessions}</b></span></div>
      <label style={field}>URL du connecteur MCP<input readOnly value={status.url} style={input} onFocus={e=>e.target.select()}/></label>
      <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}>
        <button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(status.url);setNotice('Adresse copiée.');}catch{setNotice('Sélectionnez et copiez l’adresse ci-dessus.');}}}>Copier l’adresse</button>
        <button disabled={!status.sessions} type="button" style={secondary} onClick={async()=>{if(!window.confirm('Révoquer vos connexions IA ?'))return;try{await api.post('/api/admin/mcp/revoke-all',{});setNotice('Connexions révoquées.');await refresh();}catch(e){setError(e.message);}}}>Déconnecter les assistants</button>
      </div>
      {!status.enabled && <p className="muted" style={{fontSize:13,marginBottom:0}}>Le connecteur doit être activé sur le serveur avant de l’ajouter dans ChatGPT ou Claude.</p>}
      {!status.smtpReady && <p className="muted" style={{fontSize:13,marginBottom:0}}>Configurez la messagerie SMTP de l’agence pour autoriser l’envoi des réponses validées.</p>}
    </div>}
    <h3 style={{fontSize:17,marginBottom:12}}>Réponses à valider ({pending.length})</h3>
    {!loading&&!pending.length && !error && <p className="muted">Aucune réponse à valider.</p>}
    <div style={{display:'grid',gap:12}}>{pending.map(d=><Draft key={d.id+':'+d.version} draft={d} smtpReady={status?.smtpReady} onDone={refresh}/>)}</div>
    {history.length>0&&<details style={{marginTop:20}}><summary style={{cursor:'pointer',fontWeight:600}}>Historique récent ({history.length})</summary><div style={{display:'grid',gap:12,marginTop:12}}>{history.map(d=><Draft key={d.id+':'+d.version} draft={d} onDone={refresh}/>)}</div></details>}
  </section>;
}
