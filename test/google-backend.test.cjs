const test=require('node:test');
const assert=require('node:assert/strict');
const {requestBackend}=require('../src/google-backend.cjs');
const options={url:'https://script.google.com/macros/s/example/exec',secret:'local-test-secret',payload:{action:'health'}};
test('Google login-only deployment produces specific permission instructions',async()=>{
  for(const status of [401,403])await assert.rejects(requestBackend({...options,fetchImpl:async()=>({status,ok:false})}),/Cualquier persona.*Cuenta de Google/);
});
test('Google login HTML is identified even if HTTP status is 200',async()=>{
  await assert.rejects(requestBackend({...options,fetchImpl:async()=>({status:200,ok:true,url:'https://accounts.google.com/ServiceLogin',text:async()=>'<html>Sign in</html>'})}),/Google exige iniciar sesión/);
});
test('Google health JSON is returned and secret only travels in request body',async()=>{
  let seen;
  const result=await requestBackend({...options,fetchImpl:async(url,init)=>{seen={url,init};return {status:200,ok:true,text:async()=>JSON.stringify({ok:true,spreadsheetId:'sheet'})};}});
  assert.equal(result.spreadsheetId,'sheet');assert.equal(seen.url.includes(options.secret),false);assert.equal(JSON.parse(seen.init.body).secret,options.secret);
});
test('wrong deployment URL and backend setup failures are distinguished',async()=>{
  await assert.rejects(requestBackend({...options,fetchImpl:async()=>({status:404,ok:false})}),/no uses la URL de biblioteca/);
  await assert.rejects(requestBackend({...options,fetchImpl:async()=>({status:200,ok:true,text:async()=>'{"ok":false}'})}),/configurarReservaAurea/);
});
