const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const pino=require('pino');
const QRCode=require('qrcode');
const {initialData}=require('./seed.cjs');
const {phoneFromJid,resolveAllowedSender,textFromMessage,eventId,replyJobs,contentForReply,isButtonContent,sqliteAuth}=require('./local-whatsapp.cjs');
const {requestBackend}=require('./google-backend.cjs');
const {sendWrappedButtons}=require('./button-transport.cjs');
const {pollMenuJobs,choiceFromVote,menuNavigation,processIncoming}=require('./poll-menu.cjs');
const {verifyBusinessGroup}=require('./group-access.cjs');
const {collectCrossNotifications}=require('./cross-notifications.cjs');
const source=require('../data-source.json');
const PORT=3211;
const validBackend=url=>/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url||'');

async function start(){
  const folder=path.resolve(__dirname,'../data');fs.mkdirSync(folder,{recursive:true});
  const configFile=path.join(folder,'local-config.json');
  let config=fs.existsSync(configFile)?JSON.parse(fs.readFileSync(configFile,'utf8')):{appsScriptUrl:'',secret:crypto.randomBytes(32).toString('hex'),buttons:false,menuStyle:'poll'};
  if(!config.secret||config.secret.length<32)throw Error('Configuración local incompleta.');
  const saveConfig=()=>{const temporary=configFile+'.tmp';fs.writeFileSync(temporary,JSON.stringify(config,null,2));fs.renameSync(temporary,configFile);};
  saveConfig();
  const db=new DatabaseSync(path.join(folder,'local-queue.sqlite'));
  const authDb=new DatabaseSync(path.join(folder,'whatsapp-auth.sqlite'));
  for(const conn of [db,authDb])conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  db.exec("CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,body TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL DEFAULT 0);CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,body TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL DEFAULT 0);");
  const outColumns=new Set(db.prepare('PRAGMA table_info(outbox)').all().map(c=>c.name));
  if(!outColumns.has('delivery'))db.exec('ALTER TABLE outbox ADD COLUMN delivery INTEGER NOT NULL DEFAULT 0');
  if(!outColumns.has('transportId'))db.exec('ALTER TABLE outbox ADD COLUMN transportId TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS polls(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const insertIn=db.prepare('INSERT OR IGNORE INTO inbox(id,body) VALUES(?,?)');
  const insertOut=db.prepare('INSERT OR IGNORE INTO outbox(id,body) VALUES(?,?)');
  const allowed=new Set(initialData().sellers.map(s=>s.phone));
  const lidMap=new Map(),notices=new Map();
  const groups=new Set();
  const csrf=crypto.randomBytes(24).toString('hex');
  const state={whatsapp:'iniciando',sheets:'pendiente',qr:null,qrAt:null,lastError:null,number:null};
  const reception={events:0,accepted:0,ignoredSender:0,ignoredAge:0,ignoredType:0,ignoredText:0,errors:0,lastAt:null};
  let sock,stopping=false,connected=false,working=false,crossWorking=false,reconnectTimer,reconnectAttempts=0;
  const api=await import('@whiskeysockets/baileys');
  const auth=sqliteAuth(authDb,api);
  const readPoll=id=>{const row=db.prepare('SELECT body FROM polls WHERE id=?').get(id);return row?JSON.parse(row.body,api.BufferJSON.reviver):null;};
  const pollReception={events:0,lastResult:null};
  async function approveGroup(jid,current){
    if(!jid?.endsWith('@g.us')||!config.groupName)return false;
    const metadata=await current.groupMetadata(jid);
    const valid=await verifyBusinessGroup(metadata,{name:config.groupName,sellers:allowed,botPhone:source.proposedBotPhone,botLid:current.user?.lid,mapping:current.signalRepository.lidMapping});
    if(valid){groups.add(jid);state.group='autorizado';}else{groups.delete(jid);state.group='miembros_o_nombre_no_coinciden';}
    return valid;
  }
  async function receiveVote(pollId,vote,current){
    pollReception.events++;
    if(current!==sock||!connected||!validBackend(config.appsScriptUrl)){pollReception.lastResult='conexion_pendiente';return;}
    const poll=readPoll(pollId);if(!poll){pollReception.lastResult='encuesta_no_encontrada';return;}
    const chatId=vote.pollUpdateMessageKey.remoteJid?.endsWith('@g.us')?vote.pollUpdateMessageKey.remoteJid:null;
    if(chatId&&!await approveGroup(chatId,current))return;
    const sender=await resolveAllowedSender({key:vote.pollUpdateMessageKey},allowed,lidMap,current.signalRepository.lidMapping,groups);
    if(!sender||sender!==poll.recipient){pollReception.lastResult='remitente_no_autorizado';return;}
    if(Date.now()-Number(vote.senderTimestampMs||Date.now())>120000){pollReception.lastResult='seleccion_antigua';return;}
    const selected=choiceFromVote(poll.choices,vote.vote);if(!selected){pollReception.lastResult='sin_opcion_unica';return;}
    const text=menuNavigation(poll.choices,selected);
    const id=eventId({key:vote.pollUpdateMessageKey});
    const inserted=insertIn.run(id,JSON.stringify({eventId:id,sender,text,replyJid:vote.pollUpdateMessageKey.remoteJid,...(chatId?{chatId}:{})}));
    if(inserted.changes)reception.accepted++;
    pollReception.lastResult=inserted.changes?'seleccion_recibida':'seleccion_duplicada';
  }

  async function backend(payload,url=config.appsScriptUrl){
    if(!validBackend(url))throw Error('Falta conectar Google Sheets.');
    return requestBackend({url,secret:config.secret,payload});
  }
  async function checkBackend(url=config.appsScriptUrl){
    if(!validBackend(url)){state.sheets='pendiente';return false;}
    try{const result=await backend({action:'health'},url);if(result.spreadsheetId!=='ID_DE_HOJA_DE_EJEMPLO')throw Error('La conexión apunta a una hoja diferente.');if(config.groupName&&!(result.version>=4))throw Error('Aplicando la actualización de ventas y grupos en Google.');state.sheets='conectado';state.lastError=null;return true;}catch(e){state.sheets='error';state.lastError=e.message;return false;}
  }
  function retry(table,row){
    const attempts=row.attempts+1;
    db.prepare('UPDATE '+table+' SET attempts=?,next=?,state=? WHERE id=?').run(attempts,Date.now()+Math.min(600000,1000*2**Math.min(attempts,10)),attempts>=12?'failed':'pending',row.id);
    state.lastError=attempts>=12?'Una operación requiere revisión; sus datos se conservan en esta PC.':'Hay una operación en espera de reintento.';
  }
  async function worker(){
    if(working||!connected||state.sheets!=='conectado')return;
    working=true;
    try{
      const row=db.prepare("SELECT i.* FROM inbox i WHERE i.state='pending' AND i.next<=? AND NOT EXISTS(SELECT 1 FROM inbox o WHERE o.rowid<i.rowid AND o.state IN('pending','failed') AND json_extract(o.body,'$.sender')=json_extract(i.body,'$.sender')) ORDER BY i.rowid LIMIT 1").get(Date.now());
      if(row){try{
        const incoming=JSON.parse(row.body),result=await processIncoming(backend,incoming);
        db.exec('BEGIN IMMEDIATE');
        try{
          const jobs=config.menuStyle==='poll'?pollMenuJobs(row.id,incoming.replyJid,result,incoming.sender):replyJobs(row.id,incoming.replyJid,result,config.buttons);
          if(incoming.chatId){const name=initialData().sellers.find(s=>s.phone===incoming.sender).name;for(const job of jobs){job.body.owner=incoming.sender;if(job.body.pollQuestion)job.body.pollQuestion='Para '+name+' · '+job.body.pollQuestion;else job.body.result={...job.body.result,reply:'Para '+name+'\n'+job.body.result.reply};}}
          for(const job of jobs)insertOut.run(job.id,JSON.stringify(job.body));
          for(const n of result.notifications||[])if(allowed.has(n.to))insertOut.run(n.id,JSON.stringify({to:n.to+'@s.whatsapp.net',result:{reply:n.text}}));
          db.prepare("UPDATE inbox SET state='done' WHERE id=?").run(row.id);db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
      }catch(e){retry('inbox',row);}}
      const out=db.prepare("SELECT * FROM outbox WHERE state='pending' AND next<=? ORDER BY rowid LIMIT 1").get(Date.now());
      if(out){try{
        const item=JSON.parse(out.body);
        if(item.to.endsWith('@g.us')&&!await approveGroup(item.to,sock))throw Error('Grupo no autorizado');
        let content;
        const messageId=crypto.createHash('sha256').update(out.id).digest('hex').slice(0,32).toUpperCase();
        if(item.pollChoices){
          const previous=readPoll(messageId);
          const secret=previous?.message?.messageContextInfo?.messageSecret||crypto.randomBytes(32);
          content={poll:{name:item.pollQuestion,values:item.pollChoices.map(c=>c.label),selectableCount:1,messageSecret:secret}};
          const message=await api.generateWAMessageContent(content,{});
          db.prepare('INSERT OR REPLACE INTO polls(id,body) VALUES(?,?)').run(messageId,JSON.stringify({message,choices:item.pollChoices,to:item.to,recipient:item.recipient},api.BufferJSON.replacer));
        }else content=contentForReply(item.result,config.buttons&&!item.plainText,item.buttonStyle||config.buttonStyle||'native');
        if(item.interactiveOnly&&!isButtonContent(content)){db.prepare("UPDATE outbox SET state='skipped' WHERE id=?").run(out.id);return;}
        db.prepare('UPDATE outbox SET transportId=? WHERE id=?').run(messageId,out.id);
        let sent;
        try{sent=(item.buttonTransport||config.buttonTransport||'wrapped-bot')==='wrapped-bot'&&content.interactive?await sendWrappedButtons(sock,api,item.to,content,messageId):await sock.sendMessage(item.to,content,{messageId});}
        catch(e){if(!isButtonContent(content))throw e;sent=await sock.sendMessage(item.to,{text:item.result.reply.slice(0,10000)},{messageId});}
        if(!sent?.key?.id)throw Error('WhatsApp no confirmó el envío.');
        db.prepare("UPDATE outbox SET state='sent' WHERE id=?").run(out.id);
      }catch(e){retry('outbox',out);}}
    }finally{working=false;}
  }
  async function checkCrossNotifications(){
    if(crossWorking||!connected||state.sheets!=='conectado')return;
    crossWorking=true;
    try{await collectCrossNotifications({db,backend,allowed});}
    catch{state.lastError='Los avisos cruzados están pendientes de sincronización.';}
    finally{crossWorking=false;}
  }
  async function connect(){
    if(stopping)return;
    state.whatsapp='conectando';
    let version;
    try{version=(await api.fetchLatestBaileysVersion()).version;}catch{ /* Usa la versión del paquete si la consulta no está disponible. */ }
    sock=api.default({...(version?{version}:{}),auth:auth.state,logger:pino({level:'silent'}),browser:['Tienda Ejemplo','Chrome','1.0'],syncFullHistory:false,shouldSyncHistoryMessage:()=>false,markOnlineOnConnect:false,getMessage:async key=>readPoll(key.id)?.message});
    const current=sock;
    sock.ev.on('messages.update',async updates=>{
      try{for(const {key,update} of updates){
        if(key.fromMe&&key.id&&Number.isInteger(update.status))db.prepare('UPDATE outbox SET delivery=MAX(delivery,?) WHERE transportId=?').run(update.status,key.id);
        for(const vote of update.pollUpdates||[])await receiveVote(key.id,vote,current);
      }}catch{reception.errors++;state.lastError='No se pudo leer una selección; envía menú para volver a intentarlo.';}
    });
    sock.ev.on('lid-mapping.update',({lid,pn})=>{const phone=phoneFromJid(pn);if(phone&&allowed.has(phone))lidMap.set(lid,phone);});
    sock.ev.on('creds.update',()=>auth.saveCreds().catch(()=>{state.lastError='No se pudo guardar la sesión local.';}));
    sock.ev.on('connection.update',async update=>{
      if(current!==sock||stopping)return;
      if(update.qr){state.qr=update.qr;state.qrAt=Date.now();state.whatsapp='esperando_qr';}
      if(update.connection==='open'){
        const actual=phoneFromJid(sock.user?.id);
        state.qr=null;state.number=actual;
        if(actual!==source.proposedBotPhone){state.whatsapp='numero_distinto';state.lastError='Se vinculó otro número. El bot solo está preparado para Tienda Ejemplo.';connected=false;current.end(new Error('Número distinto'));return;}
        connected=true;state.whatsapp='conectado';reconnectAttempts=0;
        void checkCrossNotifications();
        for(const phone of allowed){try{const lid=await sock.signalRepository.lidMapping.getLIDForPN(phone+'@s.whatsapp.net');if(lid)lidMap.set(lid,phone);}catch{ /* El alias también se resuelve al recibir el mensaje. */ }}
        if(config.groupName){try{const all=await current.groupFetchAllParticipating();const matches=Object.values(all).filter(g=>g.subject.normalize('NFC')===config.groupName.normalize('NFC'));if(matches.length===1)await approveGroup(matches[0].id,current);else state.group=matches.length?'nombre_duplicado':'grupo_no_encontrado';}catch{state.group='pendiente_de_verificar';}}
      }
      if(update.connection==='close'){
        connected=false;state.qr=null;
        if(state.whatsapp==='numero_distinto')return;
        const code=update.lastDisconnect?.error?.output?.statusCode;
        if([401,403,411,440].includes(code)){state.whatsapp='desconectado';state.lastError='WhatsApp cerró la vinculación. Requiere revisión antes de volver a vincular.';return;}
        state.whatsapp='reconectando';
        const delay=code===api.DisconnectReason.restartRequired?1000:Math.min(60000,2000*2**Math.min(reconnectAttempts++,5));
        clearTimeout(reconnectTimer);reconnectTimer=setTimeout(()=>connect().catch(()=>{state.whatsapp='error';state.lastError='No se pudo reconectar con WhatsApp.';}),delay);
      }
    });
    sock.ev.on('messages.upsert',async({messages,type})=>{
      reception.events+=messages.length;reception.lastAt=Date.now();
      if(type!=='notify'||!connected||current!==sock){reception.ignoredType+=messages.length;return;}
      for(const m of messages){
        try{
        const chatId=m.key?.remoteJid?.endsWith('@g.us')?m.key.remoteJid:null;
        if(chatId&&!await approveGroup(chatId,current))continue;
        const sender=await resolveAllowedSender(m,allowed,lidMap,sock.signalRepository.lidMapping,groups);
        if(!sender){reception.ignoredSender++;continue;}
        if(Date.now()/1000-Number(m.messageTimestamp||0)>120){reception.ignoredAge++;continue;}
        if(m.message?.pollUpdateMessage){
          const decoded=await api.decryptMessageAddon({key:m.key,message:m.message,messageTimestamp:m.messageTimestamp},{me:{id:current.user.id,lid:current.user.lid},getParent:async key=>{const p=readPoll(key.id);return p?{messageSecret:p.message.messageContextInfo.messageSecret}:undefined;},lidMapping:current.signalRepository.lidMapping});
          if(decoded.ok&&decoded.kind==='pollVote')await receiveVote(decoded.targetKey.id,{pollUpdateMessageKey:m.key,vote:decoded.message,senderTimestampMs:Number(m.message.pollUpdateMessage.senderTimestampMs)},current);
          else pollReception.lastResult=decoded.reason||'no_descifrado';
          continue;
        }
        let text=textFromMessage(m,api.getInteractiveResponse);
        if(!text||text.length>1000){reception.ignoredText++;continue;}
        if(chatId){
          if(text.trim().toLocaleLowerCase('es')==='registrar')text='menú';
          else{
            const context=m.message?.extendedTextMessage?.contextInfo;
            const quoted=context?.stanzaId;
            const last=db.prepare("SELECT transportId FROM outbox WHERE state='sent' AND json_extract(body,'$.to')=? AND json_extract(body,'$.owner')=? ORDER BY rowid DESC LIMIT 1").get(chatId,sender);
            if(!quoted||!last||quoted!==last.transportId){reception.ignoredText++;continue;}
          }
        }
        if(state.sheets!=='conectado'){
          if(Date.now()-(notices.get(sender)||0)>60000){notices.set(sender,Date.now());await sock.sendMessage(m.key.remoteJid,{text:'La vinculación con Google Sheets todavía está pendiente. No se ha registrado ninguna venta. Revisa el panel de la computadora.'}).catch(()=>{});}
          continue;
        }
        insertIn.run(eventId(m),JSON.stringify({eventId:eventId(m),sender,text,replyJid:m.key.remoteJid,...(chatId?{chatId}:{})}));
        reception.accepted++;
        }catch{reception.errors++;state.lastError='No se pudo recibir un mensaje; vuelve a enviarlo.';}
      }
    });
  }
  let telegramPair=null;
  async function telegramApi(token,method,payload={}){
    const response=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});
    const data=await response.json();if(!response.ok||!data.ok)throw Error('Telegram no aceptó la solicitud. Revisa la clave y vuelve a intentarlo.');return data.result;
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(!/^(127\.0\.0\.1|localhost):3211$/.test(req.headers.host||'')||req.headers['sec-fetch-site']==='cross-site'){res.writeHead(403);res.end();return;}
    const url=new URL(req.url,'http://127.0.0.1:'+PORT);
    if(req.method==='GET'&&url.pathname==='/'){
      res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end(fs.readFileSync(path.join(__dirname,'../demo/panel.html'),'utf8').replace('__CSRF__',csrf));return;
    }
    if(req.method==='GET'&&url.pathname==='/estado'){
      const counts={pending:db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE state='pending'").get().n,failed:db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE state='failed'").get().n,sent:db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE state='sent'").get().n,delivered:db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE delivery>=3").get().n,read:db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE delivery>=4").get().n};
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({whatsapp:state.whatsapp,sheets:state.sheets,group:state.group||'pendiente',qrReady:!!state.qr,qrAt:state.qrAt,number:state.number,lastError:state.lastError,buttons:config.menuStyle==='poll',menuStyle:config.menuStyle||'text',counts,reception,pollReception}));return;
    }
    if(req.method==='GET'&&url.pathname==='/qr.png'){
      if(!state.qr){res.writeHead(404);res.end();return;}
      res.writeHead(200,{'content-type':'image/png'});res.end(await QRCode.toBuffer(state.qr,{width:340,margin:3}));return;
    }
    if(req.method==='GET'&&url.pathname==='/conexion-google.gs'){
      const core=fs.readFileSync(path.join(__dirname,'../google-apps-script/Core.js'),'utf8');
      const backendCode=fs.readFileSync(path.join(__dirname,'../google-apps-script/Backend.js'),'utf8');
      const setup='\nfunction configurarReservaAurea(){PropertiesService.getScriptProperties().setProperties('+JSON.stringify({SPREADSHEET_ID:'ID_DE_HOJA_DE_EJEMPLO',BACKEND_SECRET:config.secret,CATALOG_TABLE_ID:'ID_DE_TABLA_DE_EJEMPLO'})+');}\n';
      res.writeHead(200,{'content-type':'text/plain; charset=utf-8','content-disposition':'attachment; filename="Conexion_Reserva_Aurea.gs"'});res.end(core+'\n'+backendCode+'\n'+setup);return;
    }
    if(req.method==='GET'&&url.pathname==='/codigo-actualizacion.gs'){
      res.writeHead(200,{'content-type':'text/plain; charset=utf-8'});res.end(fs.readFileSync(path.join(__dirname,'../google-apps-script/Core.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../google-apps-script/Backend.js'),'utf8'));return;
    }
    if(req.method==='POST'&&url.pathname==='/vincular-telegram'){
      if(req.headers['x-local-token']!==csrf||req.headers['content-type']!=='application/json'||!['http://127.0.0.1:3211','http://localhost:3211'].includes(req.headers.origin)){res.writeHead(403);res.end();return;}
      let body='';for await(const chunk of req){body+=chunk;if(body.length>4000){res.writeHead(413);res.end();return;}}
      try{
        const data=JSON.parse(body);let result;
        if(data.action==='begin'){
          const botToken=String(data.token||'').trim();if(!/^\d{5,15}:[A-Za-z0-9_-]{30,100}$/.test(botToken))throw Error('La clave del bot no tiene el formato esperado.');
          const me=await telegramApi(botToken,'getMe');const webhook=await telegramApi(botToken,'getWebhookInfo');
          if(webhook.url)throw Error('Este bot ya tiene una conexión activa. Crea un bot nuevo para Tienda Ejemplo.');
          telegramPair={token:botToken,code:crypto.randomBytes(12).toString('hex'),at:Date.now()};result={ok:true,username:me.username,command:'/start '+telegramPair.code};
        }else if(data.action==='finish'){
          if(!telegramPair||Date.now()-telegramPair.at>15*60*1000){telegramPair=null;throw Error('La vinculación venció. Empieza otra vez.');}
          const updates=await telegramApi(telegramPair.token,'getUpdates',{limit:100,timeout:0,allowed_updates:['message']});
          const match=updates.find(u=>u.message?.chat?.type==='private'&&String(u.message.chat.id)===String(u.message.from?.id)&&u.message.text==='/start '+telegramPair.code);
          if(!match)throw Error('Aún no recibo el mensaje de vinculación. Envíalo al bot de Telegram y vuelve a pulsar Comprobar.');
          const response=await requestBackend({url:config.appsScriptUrl,secret:config.secret,payload:{action:'telegramSetup',botToken:telegramPair.token,telegramId:String(match.message.from.id),webhookKey:crypto.randomBytes(32).toString('hex'),webhookUrl:config.appsScriptUrl,ownerPhone:initialData().sellers[0].phone}});
          telegramPair=null;result={ok:true,username:response.username};
        }else throw Error('Operación inválida.');
        res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));
      }catch(e){res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,error:e.message}));}return;
    }
    if(req.method==='POST'&&url.pathname==='/conectar-sheets'){
      if(req.headers['x-local-token']!==csrf||req.headers['content-type']!=='application/json'||!['http://127.0.0.1:3211','http://localhost:3211'].includes(req.headers.origin)){res.writeHead(403);res.end();return;}
      let body='';for await(const chunk of req){body+=chunk;if(body.length>4000){res.writeHead(413);res.end();return;}}
      try{const data=JSON.parse(body);if(typeof data.buttons==='boolean'){config.buttons=false;config.menuStyle=data.buttons?'poll':'text';}
        if(data.url){if(!validBackend(data.url))throw Error('Usa la URL /exec de la aplicación de Google.');if(!await checkBackend(data.url))throw Error(state.lastError);config.appsScriptUrl=data.url;}
        saveConfig();res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true}));
      }catch(e){res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,error:e.message}));}return;
    }
    res.writeHead(404);res.end();
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(PORT,'127.0.0.1',resolve);});
  const timer=setInterval(()=>worker().catch(()=>{state.lastError='La cola requiere revisión.';}),1200);
  const healthTimer=setInterval(()=>{if(!working&&validBackend(config.appsScriptUrl))void checkBackend();},60000);
  const crossTimer=setInterval(()=>void checkCrossNotifications(),60000);
  console.log('Panel del bot: http://127.0.0.1:3211 — conexión local, sin API de pago.');
  await checkBackend();
  void connect().catch(()=>{state.whatsapp='error';state.lastError='No se pudo abrir la conexión de WhatsApp.';});
  async function shutdown(){if(stopping)return;stopping=true;clearInterval(timer);clearInterval(healthTimer);clearInterval(crossTimer);clearTimeout(reconnectTimer);if(sock)sock.end(new Error('Bot detenido por el usuario'));server.close();setTimeout(()=>process.exit(0),1000).unref();}
  process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
  return {server,state};
}
module.exports={validBackend,start};
if(require.main===module)start().catch(e=>{console.error(e.code==='EADDRINUSE'?'El bot ya está abierto en el puerto 3211.':e.message);process.exitCode=1;});
