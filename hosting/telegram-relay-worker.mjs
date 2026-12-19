// Worker gratuito: reconoce a Telegram y espera la respuesta real de Apps Script.
// TELEGRAM_SECRET y GOOGLE_WEBHOOK_URL son secretos, nunca valores en el código.
export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('Not found', {status: 404});
    if (!env.TELEGRAM_SECRET || !env.GOOGLE_WEBHOOK_URL || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.TELEGRAM_SECRET) return new Response('Forbidden', {status: 403});
    try {
      const response = await fetch(env.GOOGLE_WEBHOOK_URL, {method:'POST',headers:{'content-type':'application/json'},body:await request.text(),redirect:'follow'});
      if (!response.ok) return new Response('Upstream unavailable', {status:502});
      const result = await response.json();
      return result.ok === true ? new Response('OK') : new Response('Upstream failed', {status:502});
    } catch {
      return new Response('Upstream unavailable', {status:502});
    }
  }
};
