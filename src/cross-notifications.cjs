async function collectCrossNotifications({db,backend,allowed}) {
  const row=db.prepare("SELECT value FROM settings WHERE key='telegram_cross_cursor'").get();
  const after=row?Number(row.value):-1;
  const result=await backend({action:'crossNotifications',after});
  if(!Number.isSafeInteger(result.cursor)||result.cursor<0||!Array.isArray(result.notifications))throw Error('Respuesta de avisos inválida');
  db.exec('BEGIN IMMEDIATE');
  try {
    const insert=db.prepare('INSERT OR IGNORE INTO outbox(id,body) VALUES(?,?)');
    for(const n of result.notifications){
      if(!n||!allowed.has(n.to)||typeof n.id!=='string'||typeof n.text!=='string')continue;
      insert.run('cross:'+n.id,JSON.stringify({to:n.to+'@s.whatsapp.net',result:{reply:'🍷 '+n.text}}));
    }
    db.prepare("INSERT INTO settings(key,value) VALUES('telegram_cross_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(result.cursor));
    db.exec('COMMIT');
  } catch(e){db.exec('ROLLBACK');throw e;}
}
module.exports={collectCrossNotifications};
