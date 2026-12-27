# TRIPLOGIX · Candidato de automatización de avisos (26/12/2026)

**No es una activación de producción.** Mantener `automationSend: false` hasta que PHP, CORS, la identidad del operador y la política de gasto hayan sido verificados. No reemplazar la carpeta `private` ni sus secretos. No realizar nuevos envíos reales para validar este paquete.

## Alcance inicial
- Dos eventos ya comprobados con el piloto: servicio programado de pasajeros y propuesta de servicio al conductor.
- Se solicitan automáticamente al confirmar una cuadrilla nueva desde una sesión verificada de operador. No se escanean rutas existentes ni se inicia un viaje. Las rutas manuales, recordatorios, cancelaciones y proximidad quedan pendientes de su revisión específica.
- Firma del contenido operativo: el cliente calcula SHA-256 de los campos exactos de la cuadrilla que acaba de guardar. El backend comprueba el mismo contenido, pertenencia a empresa, fecha posterior al inicio autorizado y creación reciente, consentimiento protegido actual y registro de destinatario verificado. No se envían avisos a un teléfono introducido arbitrariamente.
- El servidor reserva en una transacción un aviso por ruta/empresa/rol/contacto, el registro de entrega y el contador diario global (día en America/Mexico_City). Si el resultado es incierto, no se reintenta automáticamente.
- Los nombres visibles se obtienen de un registro autorizado, no de un correo usado como alias.

## Control de activación
El servidor de NEUBOX sigue siendo el único emisor. La interfaz web de Vercel y la APK actualizada llaman por HTTPS al mismo endpoint; no llevan tokens de Meta. El CORS del candidato permite orígenes explícitos, incluida la URL de producción de Vercel y el origen local de Capacitor. No se habilitan despliegues de preview de forma genérica.

1. Antes de instalar, guardar copia de los archivos públicos y de servidor existentes. Validar el candidato en una copia QA privada (PHP 8.2):
   `find deploy/neubox-whatsapp -name '*.php' -exec php -l {} \;`
   `php deploy/neubox-whatsapp/tests/smoke.php`
   `node --test tests/whatsappEndpointSeal.test.js`
   `npx vite build`
   La prueba PHP es sintética y no utiliza credenciales reales, no contacta Meta.
2. Desplegar solo los archivos públicos/de servidor ya verificados. No sobrescribir `private/settings.json`, `whatsapp-pilot.json`, la clave de Google ni la cola. Añadir `"automationSend": false` a los ajustes existentes.
3. Comprobar el piloto y la salud de la cola. Desde la versión Vercel y APK, verificar login e historial, sin enviar. Mantener las variables heredadas de Vercel `WHATSAPP_LIVE_ENABLED=false` y `WHATSAPP_AUTOMATION_ENABLED=false` para no crear un segundo emisor. No habilitar cron Vercel.
4. Aprobar explícitamente el costo máximo operativo (tope de intentos diarios, no dinero fijo) y las empresas iniciales. Construir `private/whatsapp-automation.json` con empresa(s) exactas, inicio UTC, caducidad UTC de máximo 7 días y máximo 1–10 intentos/día o el valor exacto `"unlimited"` si el administrador autorizó expresamente retirar el límite diario. El ejemplo vacío es deliberadamente inválido. Permisos 0600.
5. Cada destinatario necesita una vinculación **administrativamente verificada** en Firestore: colección privada `whatsappControlesV2`, ID `auto_contact_` + SHA256 del JSON compacto de [companyId, role, phoneHash]. Campos: `active: true`, `companyId`, `role` (passenger o driver), `phoneHash`, `recordName` exacto del contacto, `displayName` verificado sin correo electrónico y `consentEvent` del consentimiento protegido vigente. No provisionar automáticamente de listas heredadas. Una revocación o cambio de consentimiento inhabilita la vinculación.
6. Solo después de aprobación del administrador, verificación de registros y pruebas, ajustar `automationSend: true`. El estado `automation: true` indica que la política está vigente y la cola sana. `live: false` permanece intencionalmente; no se abren todavía los demás eventos.
7. Si se necesita detener, ajustar `automationSend: false`. Los avisos ya aceptados por Meta no se pueden retirar. Cualquier fallo o estado desconocido se revisa en el historial; no repetir el despacho de la ruta.

## APK y Vercel
El código requiere recompilar el Despachador. La APK instalada actualmente no adquiere esta función por sí sola. Usar la acción existente Build Android APK una vez que la rama esté validada. Vercel debe desplegar el frontend actualizado desde su repositorio, sin forzar envíos directos mediante el backend Vercel heredado. No se publica automáticamente desde este paquete.

## Cambio autorizado 26/12/2026: límite diario ilimitado
- Actualizar `server/DispatchAutomation.php` y `public/index.php` antes de editar la política.
- Cambiar únicamente `maxDailyMessages` a la cadena JSON `"unlimited"`. Conservar empresa(s), fecha de inicio, caducidad, registros de consentimiento y demás controles. No cambiar `liveSend`.
- El contador sigue registrando intentos de forma atómica; no se aplicará el tope diario de TRIPLOGIX. Meta mantiene sus propias restricciones y los mensajes pueden generar cargos.
- Comprobar el estado de solo lectura: `automation: true` y `automationDailyLimit: "unlimited"`.
