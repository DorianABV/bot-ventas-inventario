/* Gateway de Cloud API: verifica firmas y conserva entradas/salidas en SQLite. */
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {render}=require('./whatsapp-ui.cjs');

function validSignature(body, signature, secret) {
  if (!secret || !/^sha256=[a-f0-9]{64}$/.test(signature||'')) return false;
  const expected=crypto.createHmac('sha256',secret).update(body).digest();
  const supplied=Buffer.from(signature.slice(7),'hex');
  return supplied.length===expected.length && crypto.timingSafeEqual(expected,supplied);
}
function extract(payload,phoneId) {
  const messages=[];
  if(payload.object!=='whatsapp_business_account') return messages;
  for(const entry of payload.entry||[]) for(const change of entry.changes||[]) {
    const v=change.value;
    if(v?.metadata?.phone_number_id!==phoneId) continue;
    for(const m of v.messages||[]) {
      if(!m.id || !/^\d{8,15}$/.test(m.from||'')) continue;
      const text=m.type==='text'?m.text?.body:m.type==='interactive'?(m.interactive?.button_reply?.id||m.interactive?.list_reply?.id):null;
      messages.push({eventId:m.id,sender:m.from,text:typeof text==='string'?text.slice(0,1000):'menu'});
    }
  }
  return messages;
}
function start(env=process.env) {
  if(env.WHATSAPP_ENABLED!=='true') throw Error('WhatsApp está desactivado. Configura la cuenta antes de habilitarlo.');
  for(const key of ['APPS_SCRIPT_URL','BACKEND_SECRET','META_APP_SECRET','META_VERIFY_TOKEN','META_ACCESS_TOKEN','META_PHONE_NUMBER_ID','META_GRAPH_VERSION']) if(!env[key]) throw Error('Falta configurar '+key);
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(env.APPS_SCRIPT_URL)) throw Error('APPS_SCRIPT_URL debe ser un despliegue HTTPS de Google Apps Script');
  if(env.BACKEND_SECRET.length<32) throw Error('BACKEND_SECRET requiere al menos 32 caracteres aleatorios');
  if(!/^v\d+\.\d+$/.test(env.META_GRAPH_VERSION)) throw Error('Versión de Graph inválida');
  if(!/^\d+$/.test(env.META_PHONE_NUMBER_ID)) throw Error('ID de número inválido');
  const folder=path.resolve(env.DATA_DIR||'data');
  fs.mkdirSync(folder,{recursive:true});
  const db=new DatabaseSync(path.join(folder,'gateway.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT \'pending\', attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT \'pending\', attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0);');
  const addInbox=db.prepare('INSERT OR IGNORE INTO inbox(id,body) VALUES(?,?)');
  const addOutbox=db.prepare('INSERT OR IGNORE INTO outbox(id,body,state) VALUES(?,?,?)');
  let working=false;
  function retry(table,row) {
    const attempts=row.attempts+1;
    db.prepare('UPDATE '+table+' SET attempts=?,next=?,state=? WHERE id=?').run(attempts,Date.now()+Math.min(3600000,1000*2**Math.min(attempts,12)),attempts>=12?'failed':'pending',row.id);
    if(attempts>=12) console.error('Hay una operación pendiente de revisión en '+table+'. No se registran datos personales en el log.');
  }
  async function worker() {
    if(working) return;
    working=true;
    try {
      const row=db.prepare("SELECT i.* FROM inbox i WHERE i.state='pending' AND i.next<=? AND NOT EXISTS (SELECT 1 FROM inbox older WHERE older.rowid<i.rowid AND older.state IN ('pending','failed') AND json_extract(older.body,'$.sender')=json_extract(i.body,'$.sender')) ORDER BY i.rowid LIMIT 1").get(Date.now());
      if(row) {
        try {
          const r=await fetch(env.APPS_SCRIPT_URL,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...JSON.parse(row.body),secret:env.BACKEND_SECRET}),signal:AbortSignal.timeout(55000)});
          if(!r.ok) throw Error('backend HTTP');
          const result=await r.json();
          if(!result.ok) throw Error('backend no confirmó');
          db.exec('BEGIN IMMEDIATE');
          try {
            addOutbox.run(row.id+':reply',JSON.stringify({to:JSON.parse(row.body).sender,...render(result.ui,result.reply)}),'pending');
            for(const n of result.notifications||[]) addOutbox.run(n.id,JSON.stringify({notification:n}),env.ALERT_TEMPLATE_NAME?'pending':'waiting_template');
            db.prepare('UPDATE inbox SET state=\'done\' WHERE id=?').run(row.id);
            db.exec('COMMIT');
          } catch(err) {db.exec('ROLLBACK');throw err;}
        } catch(err) {retry('inbox',row);}
      }
      if(env.ALERT_TEMPLATE_NAME) db.exec('UPDATE outbox SET state=\'pending\' WHERE state=\'waiting_template\'');
      const outgoing=db.prepare('SELECT * FROM outbox WHERE state=\'pending\' AND next<=? ORDER BY rowid LIMIT 1').get(Date.now());
      if(outgoing) {
        try {
          let body=JSON.parse(outgoing.body);
          if(body.notification) {
            const n=body.notification;
            body={to:n.to,type:'template',template:{name:env.ALERT_TEMPLATE_NAME,language:{code:env.ALERT_TEMPLATE_LANGUAGE||'es_PE'},components:[{type:'body',parameters:[n.seller,n.product,String(n.quantity),n.unit,n.total].map(text=>({type:'text',text}))}]}};
          }
          const r=await fetch('https://graph.facebook.com/'+env.META_GRAPH_VERSION+'/'+env.META_PHONE_NUMBER_ID+'/messages',{method:'POST',headers:{authorization:'Bearer '+env.META_ACCESS_TOKEN,'content-type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',...body}),signal:AbortSignal.timeout(20000)});
          if(!r.ok) throw Error('Meta no confirmó envío');
          const result=await r.json();
          if(!result.messages?.[0]?.id) throw Error('Envío sin ID');
          db.prepare('UPDATE outbox SET state=\'sent\' WHERE id=?').run(outgoing.id);
        } catch(err) {retry('outbox',outgoing);}
      }
    } finally {working=false;}
  }
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(req.method==='GET' && url.pathname==='/health') {res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,channel:'whatsapp'}));return;}
    if(req.method==='GET' && url.pathname==='/webhook') {
      if(url.searchParams.get('hub.mode')==='subscribe' && url.searchParams.get('hub.verify_token')===env.META_VERIFY_TOKEN) {res.writeHead(200);res.end(url.searchParams.get('hub.challenge')||'');}
      else {res.writeHead(403);res.end();} return;
    }
    if(req.method!=='POST' || url.pathname!=='/webhook') {res.writeHead(404);res.end();return;}
    try {
      const chunks=[];let size=0;
      for await(const chunk of req) {size+=chunk.length;if(size>262144){res.writeHead(413);res.end();return;}chunks.push(chunk);}
      const raw=Buffer.concat(chunks);
      if(!validSignature(raw,req.headers['x-hub-signature-256'],env.META_APP_SECRET)) {res.writeHead(403);res.end();return;}
      const messages=extract(JSON.parse(raw.toString('utf8')),env.META_PHONE_NUMBER_ID);
      db.exec('BEGIN IMMEDIATE');
      try {for(const m of messages)addInbox.run(m.eventId,JSON.stringify(m));db.exec('COMMIT');}
      catch(err){db.exec('ROLLBACK');throw err;}
      res.writeHead(200);res.end('ok');
    } catch(err) {res.writeHead(400);res.end('Solicitud inválida');}
  });
  const timer=setInterval(()=>worker().catch(()=>console.error('Error de cola; requiere revisión.')),1000);
  server.requestTimeout=15000;
  server.listen(Number(env.PORT||3000),env.HOST||'127.0.0.1',()=>console.log('Gateway activo. Configura HTTPS /webhook en Meta.'));
  return {server,db,stop:()=>{clearInterval(timer);server.close();db.close();}};
}
module.exports={validSignature,extract,start};
if(require.main===module) {
  try {start();}catch(err){console.error(err.message);process.exitCode=1;}
}
