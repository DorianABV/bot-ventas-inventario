const crypto=require('node:crypto');

function phoneFromJid(jid){
  if(typeof jid!=='string'||!jid.endsWith('@s.whatsapp.net'))return null;
  const phone=jid.split('@')[0].split(':')[0];return /^\d{8,15}$/.test(phone)?phone:null;
}
function allowedSender(message,allowed,lidMap=new Map()){
  const key=message?.key;
  if(!key?.id||key.fromMe)return null;
  const jid=key.remoteJid||'';
  if(!jid.endsWith('@s.whatsapp.net')&&!jid.endsWith('@lid'))return null;
  const candidates=[jid,key.remoteJidAlt,key.participantAlt].map(phoneFromJid).filter(Boolean);
  if(!candidates.length&&lidMap.has(jid))candidates.push(lidMap.get(jid));
  const phone=candidates.find(phone=>allowed.has(phone));return phone||null;
}
async function resolveAllowedSender(message,allowed,lidMap,mapping,groups=new Set()){
  if(message?.key?.remoteJid?.endsWith('@g.us')){
    if(!groups.has(message.key.remoteJid)||!message.key.participant)return null;
    return resolveAllowedSender({...message,key:{...message.key,remoteJid:message.key.participant,remoteJidAlt:message.key.participantAlt}},allowed,lidMap,mapping);
  }
  const direct=allowedSender(message,allowed,lidMap);
  if(direct)return direct;
  const key=message?.key,jid=key?.remoteJid||'';
  if(!key?.id||key.fromMe||!jid.endsWith('@lid'))return null;
  const pn=await mapping?.getPNForLID(jid);
  const phone=phoneFromJid(pn);
  if(phone&&allowed.has(phone)){lidMap.set(jid,phone);return phone;}
  return null;
}
function textFromMessage(message,interactiveReader){
  const response=interactiveReader?.(message);
  if(response?.id)return response.id;
  if(typeof response?.params?.id==='string')return response.params.id;
  const c=message?.message;
  if(!c)return null;
  if(c.ephemeralMessage)return textFromMessage({...message,message:c.ephemeralMessage.message},interactiveReader);
  return c.conversation||c.extendedTextMessage?.text||null;
}
function eventId(message){return 'local-'+crypto.createHash('sha256').update(message.key.remoteJid+'|'+message.key.id).digest('hex');}
function replyJobs(id,to,result,buttons=true){
  const jobs=[{id:id+':reply',body:{to,result,plainText:true}}];
  if(buttons&&result.ui?.options?.length)jobs.push({id:id+':buttons',body:{to,result,interactiveOnly:true}});
  return jobs;
}
function contentForReply(result,buttons=true,style='native'){
  const ui=result.ui;
  if(!buttons||!ui?.options?.length)return {text:result.reply.slice(0,10000)};
  const page=ui.options.length>10?(ui.page||0):0;
  const options=ui.options.length>10?ui.options.slice(page*8,page*8+8):ui.options;
  const rows=options.map(o=>({id:'choice:'+ui.token+':'+o.id,title:o.title.slice(0,60)}));
  if(ui.options.length>10&&page>0)rows.push({id:'page:'+ui.token+':'+(page-1),title:'← Anteriores'});
  if(ui.options.length>10&&(page+1)*8<ui.options.length)rows.push({id:'page:'+ui.token+':'+(page+1),title:'Siguientes →'});
  const body=result.reply.slice(0,3500);
  if(style==='classic'){
    const footer='Tienda Ejemplo · También puedes responder con números';
    if(rows.length<=3)return {replyButtons:{body,footer,buttons:rows.map(r=>({id:r.id,text:r.title.slice(0,20)}))}};
    return {list:{title:'Tienda Ejemplo',body,footer,buttonText:'Elegir opción',sections:[{title:'Opciones',rows}]}};
  }
  if(rows.length<=3)return {interactive:{body,footer:'Tienda Ejemplo · También puedes responder con números',nativeFlow:{buttons:rows.map(r=>({type:'quick_reply',id:r.id,text:r.title.slice(0,20)}))}}};
  return {interactive:{body,footer:'Tienda Ejemplo · También puedes responder con números',nativeFlow:{buttons:[{type:'single_select',title:'Elegir opción',sections:[{title:'Opciones',rows}]}]}}};
}
function isButtonContent(content){return !!(content.interactive||content.replyButtons||content.list);}

// Estado de autenticación persistente en transacciones SQLite, separado del bot anterior.
function sqliteAuth(db,api){
  db.exec('CREATE TABLE IF NOT EXISTS wa_auth(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const get=db.prepare('SELECT value FROM wa_auth WHERE key=?');
  const put=db.prepare('INSERT INTO wa_auth(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const del=db.prepare('DELETE FROM wa_auth WHERE key=?');
  const parse=v=>JSON.parse(v,api.BufferJSON.reviver);
  const read=k=>{const r=get.get(k);return r?parse(r.value):undefined;};
  const creds=read('creds')||api.initAuthCreds();
  const state={creds,keys:{
    async get(type,ids){const found={};for(const id of ids){let value=read('signal:'+type+':'+id);if(value!==undefined){if(type==='app-state-sync-key')value=api.proto.Message.AppStateSyncKeyData.fromObject(value);found[id]=value;}}return found;},
    async set(data){db.exec('BEGIN IMMEDIATE');try{for(const [type,values]of Object.entries(data))for(const [id,value]of Object.entries(values)){const key='signal:'+type+':'+id;if(value==null)del.run(key);else put.run(key,JSON.stringify(value,api.BufferJSON.replacer));}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}},
    async *listIds(type){const prefix='signal:'+type+':';for(const r of db.prepare('SELECT key FROM wa_auth WHERE key LIKE ?').all(prefix+'%'))yield r.key.slice(prefix.length);}
  }};
  return {state,saveCreds:async()=>put.run('creds',JSON.stringify(creds,api.BufferJSON.replacer))};
}
module.exports={phoneFromJid,allowedSender,resolveAllowedSender,textFromMessage,eventId,replyJobs,contentForReply,isButtonContent,sqliteAuth};
