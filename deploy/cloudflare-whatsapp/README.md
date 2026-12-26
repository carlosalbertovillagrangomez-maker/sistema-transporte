# Recepción de WhatsApp TRIPLOGIX en Cloudflare Free

La app oficial de Meta envía eventos al Worker por `/webhook`. Este valida el desafío GET, el HMAC del cuerpo original y el alcance del número comercial TRIPLOGIX. Persiste el cuerpo original firmado en una cola dedicada y confirma a Meta únicamente después de guardar. NEUBOX consulta la cola por HTTPS y la confirma únicamente tras el procesamiento por el `Webhook` PHP existente. No necesita recibir conexiones POST desde Meta.

## Configurar Cloudflare

1. En la cuenta de Cloudflare de TRIPLOGIX, mantener Workers Free. Crear la cola `triplogix-whatsapp-events`, con HTTP Pull Consumer, retraso de entrega cero y máximo de reintentos 100 si la interfaz lo permite. No habilitar un plan de pago. La retención gratuita es de 24 horas.
2. Desde esta carpeta, con Wrangler autenticado en esa cuenta, usar `npx wrangler deploy`; el `wrangler.toml` vincula la cola. Alternativa en el panel: crear Worker `triplogix-whatsapp-webhook`, pegar `worker.mjs` y agregar el binding de cola llamado `EVENTS`.
3. Guardar `META_APP_SECRET` y `WEBHOOK_VERIFY_TOKEN` como secretos cifrados del Worker, con los mismos valores de `private/settings.json` de NEUBOX, sin copiarlos al repositorio. La URL piloto es la que asigna Cloudflare en `workers.dev`, más `/webhook`.
4. Crear un token de API limitado a Queues Edit de la cuenta autorizada. Guardar el ID de cuenta y el ID de la cola. Nunca usar la clave global de Cloudflare.

## Configurar NEUBOX

Instalar primero los cambios PHP en `triplogix-wa-qa/` (la raíz pública es `public/`). No reemplazar `private/settings.json`, las credenciales Google ni los archivos de aprobación. Conservar `pilotSend: false` mientras se prueba. Habilitar `receipts` y `captureConsent` en el archivo de configuración existente. Copiar `cloudflare-queue.example.json` a `private/cloudflare-queue.json`, completar `accountId`, `queueId` y `apiToken`, y asignar permiso 0600. El directorio `private` debe conservar 0700.

Desde el cron de cPanel, programar cada cinco minutos:

```sh
php -q /home/portalic/triplogix-wa-qa/server/consume-cloudflare-queue.php
```

Confirmar el ejecutable PHP 8.2 o superior que utiliza el plan de hosting; si `php` no corresponde, elegir el binario de la versión del dominio. El script retorna solo estado y contadores, sin cuerpos, tokens ni datos de contacto. Una ejecución manual previa al cron permite comprobar la conectividad. El diagnóstico `/api/whatsapp/sync?check=1` reporta `cloudflareQueueConfigured` y `cloudflareQueueHealthy`. El estado privado exige una consulta vacía y sin backlog, y caduca a los siete minutos. La salida manual del piloto, cuando se habilite, comprueba la cola antes de evaluar el consentimiento. Si hay pendientes o falla una consulta, bloquea el envío. El consumidor usa un bloqueo de archivo para evitar ejecuciones simultáneas y vuelve a intentar registros no confirmados.

## Validar y cambiar el callback

Antes de dirigir Meta al Worker, verificar GET con el token y un desafío numérico; comprobar un POST sin firma (403) y un POST sintético firmado sin mensajes ni estados (200, cola persistida y luego confirmada por NEUBOX). Después, configurar únicamente el override del número `1479658761903037` a la URL del Worker. Confirmar con `GET /v27.0/1479658761903037?fields=webhook_configuration`. Mantener el callback de aplicación y WABA. Hacer un nuevo consentimiento de prueba con el número autorizado y comprobarlo en el backend. Luego elaborar una ruta futura del piloto y validar un aviso pasajero y uno conductor, con aprobación y consentimiento correspondientes. El envío de prueba sólo puede realizarse con autorización del costo si Meta lo cobra. Los envíos generales siguen sujetos a los controles de activación existentes.

Consideraciones: los eventos con cuerpo original de más de 90 000 bytes, de alcance mixto o que no se puedan persistir reciben rechazo para evitar confirmar datos perdidos; supervisar estos casos en Meta. La cuota gratuita puede dejar de aceptar eventos al agotarse. Si pasaron 23 horas sin una consulta sana, el estado privado registra `gap: true` y bloquea el piloto aunque se recupere la cola. Revisar y reconciliar consentimientos, retiros y entregas durante el intervalo antes de habilitar nuevamente, preservando registro de auditoría. Para producción, validar la disponibilidad del dominio del Worker y monitorear la retención y las cuotas. La URL `workers.dev` es para el piloto. El servidor continúa utilizando Meta directo para enviar mensajes. No hay secretos de Firebase ni tokens de envío en Cloudflare.
