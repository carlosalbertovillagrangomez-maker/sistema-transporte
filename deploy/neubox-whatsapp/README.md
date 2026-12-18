# Despachador TRIPLOGIX en NEUBOX

Paquete de validación paralela para PHP 8.2 o posterior con cURL y OpenSSL. La raíz del subdominio debe apuntar exclusivamente al directorio `public/`. `server/` y `private/` quedan al mismo nivel que `public/`. Mantén `private/` con permisos 0700 y los archivos de configuración con 0600.

Generar el paquete en el repositorio con `npm ci`, `npm run build` y `python3 deploy/neubox-whatsapp/package.py /ruta/TRIPLOGIX_NEUBOX_WHATSAPP.zip`. El paquete contiene la interfaz, las rutas de prueba de WhatsApp y el código PHP. La raíz de prueba puede abrirse en paralelo al Despachador actual. El paquete incluye la exportación por enlace de Google Sheets. Hace falta comprobarla desde el nuevo dominio junto con los demás flujos antes del cambio de URL para los operadores.

`/api/whatsapp/health` permite comprobar el runtime sin credenciales. El diagnóstico y los ejemplos sintéticos se consultan en `/api/whatsapp/sync`. La recepción verifica la firma del cuerpo y el número exacto de TRIPLOGIX. El historial comprueba la cuenta vigente de Firebase y el alcance de empresas. La captura, el retiro del consentimiento y la deduplicación escriben en colecciones protegidas. Este candidato tiene la salida de mensajes desactivada.

La prueba privada contra Firebase requiere una credencial temporal de hasta 900 segundos en `private/google-token.json`, emitida para una identidad de prueba autorizada con permisos mínimos. Los campos requeridos son `project_id`, `issued_at`, `expires_at` y `access_token`. Las pruebas automatizadas usan datos ficticios. Para operación continua hace falta definir y autorizar una forma de renovar la identidad de Firebase. La preparación del paquete no genera credenciales.

`settings.example.json` documenta los parámetros que se introducen directamente en `private/settings.json`. Las opciones `receipts` y `captureConsent` quedan apagadas durante la prueba pública. Mantén el webhook vigente hasta que el nuevo responda con HTTPS válido, desafío correcto y eventos de una cuenta de prueba. Los envíos y los cambios de facturación requieren los controles de consentimiento, costos y entrega definidos para TRIPLOGIX.
