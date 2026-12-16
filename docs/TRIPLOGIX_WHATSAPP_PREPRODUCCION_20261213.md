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
GCP_SERVICE_ACCOUNT_EMAIL=
GCP_WORKLOAD_IDENTITY_POOL_ID=
GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID=
```

Usar un proveedor que confíe únicamente en el equipo, proyecto y entorno aprobados; confirmar issuer mode de Vercel. Preview no debe recibir acceso al proyecto operativo. Conceder impersonación solo al sujeto previsto, sobre una cuenta de servicio auditada. No conceder propietario/editor ni permisos de administración de usuarios/claims al runtime. La propuesta de rol está en `security/whatsapp/backend-role.proposal.json`; validar compatibilidad y alcance antes de concederlo. IAM de Firestore evita las Security Rules; un rol estándar no demuestra aislamiento por colección.

`bash scripts/audit-whatsapp-iam.sh` consulta metadatos de IAM, cuentas, políticas, pools y claves existentes. No crea ni exporta claves. Ejecutarlo solo en una sesión administrativa autorizada y mantener su salida privada. No se han aplicado cambios IAM desde esta rama.

El backend también comprueba el estado actual de verificación del correo, además de JWT, revocación, cuenta activa y claims por empresa. No reutilizar roles de localStorage para conceder acceso.

El acceso admite cualquier cuenta de operador autorizada del Despachador, sin lista fija de correos ni condición por dominio. Cada alta, cambio de rol o baja debe administrarse desde una identidad confiable y actualizar los claims actuales por empresa. Tener un correo o aparecer en el login histórico no sustituye la verificación de identidad. Los datos de las cuentas iniciales se mantienen en el informe privado.

## Propuesta de reglas aislada

`security/whatsapp/firestore.candidate.rules` solo sirve para el emulador. Niega acceso cliente a las colecciones de credenciales/integración/WhatsApp, permite lectura de ruta y empresa por scope y deniega mutaciones cliente. **No es una política completa para las tres apps. No desplegarla en una base compartida.** Primero migrar autenticación, consultas y mutaciones de Despachador/Cliente/Conductor, definir política de las demás colecciones y validar en staging.

```bash
npx --yes firebase-tools@15.39.0 emulators:exec --only firestore --project demo-triplogix-whatsapp --config security/whatsapp/firebase.emulator.json 'node --test security/whatsapp/firestore.rules.test.js'
node --test tests/*.test.js
npm run build
```

Validación local de este candidato: 120 pruebas de aplicación y 5 pruebas de reglas en emulador aprobadas; compilación Vite correcta. WIF se probó con proveedores simulados. Esto no acredita una conexión real con Google, autorización de operadores reales, compatibilidad Android, recepción de webhooks comerciales ni entrega WhatsApp.

## Condiciones de activación

Mantener Preview sin envíos y sin acceso a datos reales. Revisar identidades/claims, políticas, fuente de consentimiento, registros históricos, método de pago, publicación Meta y disponibilidad pública HTTPS del webhook. Un Preview accesible mediante sesión/conector autenticado no demuestra que Meta pueda alcanzarlo. No desactivar globalmente la protección Vercel para probar el callback.

No configurar `WHATSAPP_DATA_SECURITY_VERIFIED`, `WHATSAPP_LEGACY_RECONCILED` o `WHATSAPP_WEBHOOK_VERIFIED` para eludir auditorías. No activar automatización ni un cron comercial. El evento de llegada exige confirmación y GPS reciente; cualquier disparador durable nuevo debe diseñarse y probarse por separado. No reenviar rutas antiguas para hacer pruebas.

La publicación en producción y cualquier prueba con destinatario real requieren la aprobación concreta del candidato, alcance y costo. Reversión: apagar envíos sin borrar ledger/bajas y volver al despliegue aprobado previo; no abrir reglas ni purgar registros para forzar reintentos.

Referencias: https://vercel.com/docs/oidc/gcp · https://vercel.com/docs/oidc/reference · https://firebase.google.com/docs/auth/admin/custom-claims · https://docs.cloud.google.com/firestore/native/docs/security/iam
