Actualización 16 diciembre: candidato recuperado sobre main 984144aa, que ya incluye PR #11. La activación productiva sigue pendiente de validación de identidad, reglas y webhook.

# WhatsApp: candidato combinado de preproducción

Esta rama combina PR #11 (edición concurrente) y PR #12 (ocho avisos WhatsApp). No cambia main ni activa envíos. El informe privado de configuración contiene el estado de cuentas, facturación y auditoría; no publicar credenciales ni resultados administrativos en este repositorio.

## Identidad de servidor

`server/whatsapp/federation.js` añade WIF al intercambio OAuth/Firestore existente. Usa `google-auth-library` y `@vercel/oidc` para intercambiar la aserción de cada solicitud por una credencial de cuenta de servicio de 900 segundos. No persiste claves ni tokens. WIF incompleto falla cerrado y no recurre a una clave histórica.

Variables a configurar después de auditar IAM:

```dotenv
WHATSAPP_FIREBASE_AUTH_MODE=wif
GCP_PROJECT_ID=sistema-transporte-dec9d
GCP_PROJECT_NUMBER=779301031888
GCP_SERVICE_ACCOUNT_EMAIL=triplogix-whatsapp@sistema-transporte-dec9d.iam.gserviceaccount.com
GCP_WORKLOAD_IDENTITY_POOL_ID=triplogix-wa-prod
GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID=vercel-production
```

Usar un proveedor que confíe únicamente en el equipo, proyecto y entorno aprobados; confirmar issuer mode de Vercel. Preview no debe recibir acceso al proyecto operativo. Conceder impersonación solo al sujeto previsto, sobre una cuenta de servicio auditada. No conceder propietario/editor ni permisos de administración de usuarios/claims al runtime. La propuesta de rol está en `security/whatsapp/backend-role.proposal.json`; validar compatibilidad y alcance antes de concederlo. IAM de Firestore evita las Security Rules; un rol estándar no demuestra aislamiento por colección.

El proveedor dedicado usa una audiencia HTTPS explícita; `@vercel/oidc` obtiene para ella un token con emisor del equipo. El recurso previsto es `triplogix-wa-prod`, sin sufijos adicionales. Confirmar la configuración administrativa antes de establecer estas variables en producción; no basta con que sus nombres tengan formato válido.

`bash scripts/audit-whatsapp-iam.sh` consulta metadatos de IAM, cuentas, políticas, pools y claves existentes. No crea ni exporta claves. Ejecutarlo solo en una sesión administrativa autorizada y mantener su salida privada. No se han aplicado cambios IAM desde esta rama.

El backend también comprueba el estado actual de verificación del correo, además de JWT, revocación, cuenta activa y claims por empresa. No reutilizar roles de localStorage para conceder acceso.

El acceso admite cualquier cuenta de operador autorizada del Despachador, sin lista fija de correos ni condición por dominio. Cada alta, cambio de rol o baja debe administrarse desde una identidad confiable y actualizar los claims actuales por empresa. Tener un correo o aparecer en el login histórico no sustituye la verificación de identidad. Los datos de las cuentas iniciales se mantienen en el informe privado.

## Activación y comprobación del acceso

El enlace `/#activar-whatsapp` distingue usuario habitual y correo real. El operador registra un buzón al que tiene acceso, crea su contraseña segura y solicita un enlace de verificación por acción propia. El alias se guarda como nombre de perfil autodeclarado, sin valor de autorización. Registrar o verificar un correo no asigna rol ni empresas: el administrador debe confirmar el correo real y conceder los claims mediante una sesión confiable.

La página también permite iniciar sesión, recuperar contraseña y comprobar permisos. Carga de forma independiente, sin montar el Despachador ni sus suscripciones de datos. No envía correos al abrirla, no sustituye el usuario del login histórico y no asigna permisos usando un alias público. Firebase envía un enlace de confirmación; este flujo no usa códigos numéricos.

`POST /api/whatsapp/sync?session=1` comprueba exclusivamente la identidad del solicitante en producción. Exige JWT válido y firmado, cuenta actual habilitada, correo verificado y claims actuales por empresa. Obtiene la credencial de Google de forma diferida, después de validar la firma. Solo consulta la cuenta de Auth y devuelve verificación, rol y número de empresas; no devuelve IDs, correos ni documentos operativos. No consulta Firestore ni Meta, no escribe y no envía mensajes. Preview rechaza esta comprobación antes de obtener credenciales.

Esta consulta permite revisar permisos mientras los envíos están desactivados. No cambia los controles de consentimiento, auditoría, conciliación ni webhook exigidos para mensajes operativos. El POST normal de envío conserva sus gates originales.

## Comprobación real de conexión, sin envíos

`npm run build` ejecuta primero `scripts/verify-whatsapp-wif.mjs`. Por defecto devuelve `skipped`, sin solicitar credenciales ni consultar Google. Solo una publicación de producción expresamente autorizada con `WHATSAPP_WIF_BUILD_CHECK=true` ejecuta el intercambio WIF real. Un error detiene la compilación antes de publicar.

La comprobación consulta exclusivamente la colección reservada `_triplogix_whatsapp_connectivity` con límite 1 y busca un UID aleatorio con prefijo `triplogix_connectivity_`. No escribe documentos, no busca operadores reales y no consulta Meta. Solo imprime indicadores de resultado y la etapa de fallo, sin datos de respuesta ni tokens. No crea un endpoint público de diagnóstico ni habilita los gates de mensajería. El resultado `passed` acredita intercambio y permisos de consulta; no acredita identidad de operadores, reglas seguras, consentimiento o entrega de mensajes.

## Alta administrativa de operadores

`scripts/provision-whatsapp-operators.py` se ejecuta exclusivamente con la sesión administrativa existente de Cloud Shell y `firebase-admin==7.8.0`. Comprobar el administrador y el proyecto; no dar estos permisos a la cuenta de ejecución del backend. Por defecto es una consulta sin cambios. `--apply` crea las cuentas que faltan y asigna los claims después de recibir autorización para esas cuentas y empresas.

La opción explícita `--all-current-companies` toma una instantánea de documentos `clientes` de tipo `Empresa`, solicitando únicamente el campo `type`. No lee pasajeros, conductores ni contraseñas. Asigna IDs concretos, no comodines ni altas futuras. Conserva otros claims y detiene cuentas deshabilitadas, roles distintos, modificaciones concurrentes o claims superiores a 1,000 bytes. Verifica cada escritura. Un fallo parcial no borra cuentas ni revierte otras integraciones; la salida indica qué cuentas se completaron.

El script no establece contraseñas, no marca correos verificados, no envía correos ni WhatsApps y no cambia reglas o permisos IAM. El token de la sesión del propietario permanece solo en memoria. Para el nuevo flujo de correo real, usar `--require-verified`: rechaza cuentas inexistentes o correos sin verificar antes de conceder permisos. El administrador debe aprobar la asociación entre operador y correo real; el nombre de perfil autodeclarado nunca autoriza la vinculación. La autorización final exige correo verificado y claims actuales en servidor. No confundir el registro con la activación de mensajería.

El diagnóstico muestra la etapa y únicamente códigos permitidos: proyecto/cuenta incorrectos, dependencias, red, estado HTTP y códigos canónicos de Google. Nunca imprime el texto original del proveedor, sus cabeceras, URLs, stderr o cuerpos de respuesta. Una interrupción por teclado identifica la etapa sin reintentar. Las llamadas de gcloud tienen un límite de 45 segundos y las consultas de Auth de 30 segundos.

Las solicitudes administrativas con la credencial temporal del propietario indican explícitamente el proyecto de cuota `sistema-transporte-dec9d`, mediante `x-goog-user-project` en REST y `quota_project_id` en el SDK. No cambia IAM ni registra pagos. Referencia oficial: https://docs.cloud.google.com/docs/authentication/rest.

Validación del alta: once pruebas unitarias de aislamiento, límites, concurrencia, rechazo previo de otro proyecto/administrador, no divulgación de errores y exigencia de correo real registrado/verificado. El flujo previo completo de dos cuentas y su cabecera de proyecto se comprobó con Firebase Admin SDK 7.8.0 y HTTP simulado, sin crear usuarios reales.

```bash
python3 -m unittest discover -s tests -p 'test_whatsapp_operator_provision.py'
```

## Propuesta de reglas aislada

`security/whatsapp/firestore.candidate.rules` solo sirve para el emulador. Niega acceso cliente a las colecciones de credenciales/integración/WhatsApp, permite lectura de ruta y empresa por scope y deniega mutaciones cliente. **No es una política completa para las tres apps. No desplegarla en una base compartida.** Primero migrar autenticación, consultas y mutaciones de Despachador/Cliente/Conductor, definir política de las demás colecciones y validar en staging.

```bash
npx --yes firebase-tools@15.39.0 emulators:exec --only firestore --project demo-triplogix-whatsapp --config security/whatsapp/firebase.emulator.json 'node --test security/whatsapp/firestore.rules.test.js'
node --test tests/*.test.js
npm run build
```

Validación local de este candidato: 127 pruebas de aplicación aprobadas y compilación Vite correcta. Las 5 pruebas de reglas en emulador se aprobaron antes de añadir las comprobaciones de compilación y sesión; las reglas no cambiaron. La comprobación de sesión se probó con cuentas simuladas y JWT firmados. Esto no acredita verificación de correos de operadores reales, compatibilidad Android, recepción de webhooks comerciales ni entrega WhatsApp. El informe privado conserva los resultados de la comprobación real de WIF y del alta administrativa.

## Condiciones de activación

Mantener Preview sin envíos y sin acceso a datos reales. Revisar identidades/claims, políticas, fuente de consentimiento, registros históricos, método de pago, publicación Meta y disponibilidad pública HTTPS del webhook. Un Preview accesible mediante sesión/conector autenticado no demuestra que Meta pueda alcanzarlo. No desactivar globalmente la protección Vercel para probar el callback.

No configurar `WHATSAPP_DATA_SECURITY_VERIFIED`, `WHATSAPP_LEGACY_RECONCILED` o `WHATSAPP_WEBHOOK_VERIFIED` para eludir auditorías. No activar automatización ni un cron comercial. El evento de llegada exige confirmación y GPS reciente; cualquier disparador durable nuevo debe diseñarse y probarse por separado. No reenviar rutas antiguas para hacer pruebas.

La publicación en producción y cualquier prueba con destinatario real requieren la aprobación concreta del candidato, alcance y costo. Reversión: apagar envíos sin borrar ledger/bajas y volver al despliegue aprobado previo; no abrir reglas ni purgar registros para forzar reintentos.

Referencias: https://vercel.com/docs/oidc/gcp · https://vercel.com/docs/oidc/reference · https://firebase.google.com/docs/auth/admin/custom-claims · https://docs.cloud.google.com/firestore/native/docs/security/iam
