const test=require('node:test');
const assert=require('node:assert/strict');
test('relay rejects unauthenticated requests and acknowledges only successful processing',async()=>{
  const worker=(await import('../hosting/telegram-relay-worker.mjs')).default;
  const env={TELEGRAM_SECRET:'private-secret',GOOGLE_WEBHOOK_URL:'https://example.invalid/private'};
  assert.equal((await worker.fetch(new Request('https://example.test/',{method:'POST'}),env)).status,403);
  const original=global.fetch;
  try{
    global.fetch=async()=>new Response(JSON.stringify({ok:true}),{status:200});
    const request=()=>new Request('https://example.test/',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':'private-secret'},body:'{}'});
    assert.equal((await worker.fetch(request(),env)).status,200);
    global.fetch=async()=>new Response(JSON.stringify({ok:false}),{status:200});
    assert.equal((await worker.fetch(request(),env)).status,502);
  }finally{global.fetch=original;}
});
