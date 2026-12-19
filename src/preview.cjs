const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {initialData}=require('./seed.cjs');
const routes={
  '/':{file:path.join(__dirname,'../demo/index.html'),type:'text/html; charset=utf-8'},
  '/core.js':{file:path.join(__dirname,'../google-apps-script/Core.js'),type:'text/javascript; charset=utf-8'}
};
const server=http.createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='GET'){res.writeHead(405);res.end();return;}
  if(req.url==='/seed'){
    const data=initialData();data.sellers=data.sellers.map(({id,name})=>({id,name}));
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(data));return;
  }
  const route=routes[req.url];
  if(!route){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'content-type':route.type});res.end(fs.readFileSync(route.file));
});
server.listen(3210,'127.0.0.1',()=>console.log('Prueba local: http://127.0.0.1:3210 — no escribe en Google ni en WhatsApp.'));
