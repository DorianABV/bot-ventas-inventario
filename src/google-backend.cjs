const ACCESS_HELP='Google exige iniciar sesión. En Apps Script, edita la implementación con el lápiz y elige «Cualquier persona» en «Usuarios con acceso», sin «que tenga una Cuenta de Google». Después pulsa Implementar y vuelve a comprobar.';
async function requestBackend({url,secret,payload,fetchImpl=fetch}){
  const r=await fetchImpl(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...payload,secret}),signal:AbortSignal.timeout(55000)});
  if([401,403].includes(r.status))throw Error(ACCESS_HELP);
  if(r.status===404)throw Error('Google no encuentra esa implementación. Copia la URL de la aplicación web, terminada en /exec; no uses la URL de biblioteca.');
  if(!r.ok)throw Error('Google no confirmó la solicitud (HTTP '+r.status+'). Revisa el acceso de la implementación y que la URL termine en /exec.');
  const raw=await r.text();
  let result;
  try{result=JSON.parse(raw);}catch{
    if(/accounts\.google\.com|ServiceLogin|signin|sign in|iniciar sesi[oó]n/i.test(raw)||/accounts\.google\.com/.test(r.url||''))throw Error(ACCESS_HELP);
    throw Error('Google devolvió una página en vez de la respuesta del bot. Comprueba que publicaste la aplicación web para «Cualquier persona» y que usas su URL /exec.');
  }
  if(!result.ok)throw Error('La aplicación de Google respondió, pero rechazó la operación. Ejecuta configurarReservaAurea con el archivo descargado de este panel y publica la versión actual del código.');
  return result;
}
module.exports={requestBackend,ACCESS_HELP};
