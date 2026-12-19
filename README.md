# Bot de ventas e inventario 🍷

Proyecto de portafolio para registrar ventas, compras y gastos, consultar stock y visualizar resultados mediante WhatsApp y Telegram, con Google Sheets como almacenamiento. La copia usa exclusivamente datos ficticios y requiere configuración propia antes de conectar servicios.

## Funciones

- Registro de ventas con productos, cantidades, precios, vendedor y forma de pago.
- Inventario, registro de gastos y resumen de ventas.
- Interacción por WhatsApp y Telegram; procesamiento de mensajes y notificaciones.
- Backend en Google Apps Script y puente opcional para Telegram con Cloudflare Workers.

## Demostración local

Requiere Node.js 24 o posterior. Tras clonar el repositorio, ejecuta:

```sh
npm ci
npm run preview
```

Abre http://127.0.0.1:3210 en tu navegador. En el menú, selecciona una opción para registrar una venta, consultar stock o revisar resultados. Sigue las preguntas e introduce las cantidades o los precios cuando se soliciten. Puedes cambiar el vendedor en la parte superior. La demostración usa datos ficticios y no escribe en servicios externos; los cambios se pierden al reiniciarla. Para cerrar el servidor, presiona Ctrl+C.

Para probar desde la terminal usa `npm run demo`, escribe el número de la opción y sigue las preguntas. Las pruebas automáticas incluidas se ejecutan con `npm test`.

## Privacidad y configuración

Nunca subas claves, tokens, números reales, enlaces privados, sesiones o registros. `.env.example` es una plantilla sin secretos para el gateway de ejemplo; cópiala a `.env` solo para tu instalación local. El bot local también guarda configuración y sesiones en `data/`; Google Apps Script usa propiedades de script y el Worker usa secretos de Cloudflare. Estas configuraciones son independientes: crear un `.env` no configura automáticamente todos los componentes.

Los identificadores de hoja y los números de ejemplo son marcadores y deben configurarse para cada instalación. Esta copia de portafolio no está conectada al negocio real.

## Tecnologías

JavaScript, Node.js, Google Apps Script, Google Sheets, Telegram y Cloudflare Workers. La integración local de WhatsApp usa una biblioteca de terceros.

## Uso del código

Código publicado para mostrar el proyecto en un portafolio. No se concede una licencia abierta de reutilización.
