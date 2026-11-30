# TRIPLOGIX Despachador — revisión financiera centralizada de TEST

Rama `feature/neubox-finance-qa-2026-11-29`, basada en `main` `933e6e65b51982cdab8980224376c48d71d84462`. No habilitar ni fusionar para operación comercial hasta completar la auditoría y las pruebas integrales.

Con `VITE_TRIPLOGIX_FINANCE_QA=true`, el mismo frontend muestra la pantalla financiera de QA y no monta el portal heredado, sus listeners ni sus escrituras automáticas. Las seis variables Firebase staging son obligatorias, con proyecto exactamente `triplogix-auth-staging`. Se usa una instancia nombrada, independiente de la configuración operativa. La bandera está apagada en la plantilla. En Vercel se configuró exclusivamente la rama Preview de QA con las seis variables públicas staging, el origen central y la bandera de interfaz. Production no cambió. Redeploy READY y HTTP 200 autenticado: https://sistema-transporte-iru13clt9-carlos-villagrans-projects.vercel.app/.

La pantalla inicia sesión mediante Firebase Authentication. Cada operación requiere correo verificado, custom claim `admin` en el ID token y validación definitiva del rol actual en el backend. No utiliza el login ni la sesión de administrador heredados y no permite conceder roles.

El único origen financiero admitido es `https://qa-api.triplogix.org`. El panel consulta la orden privada mediante la API, aprueba tarifas, solicita captura, espera webhook y comisión real para la liquidación, y permite cancelación/reembolso/reversión con revisión explícita. Nunca escribe colecciones financieras con Firestore SDK. Los reintentos de reembolso mantienen ID estable; una recuperación pendiente se muestra como pendiente y no como depósito bancario.

Validación: cuatro pruebas nuevas de importes, identidad, entorno y recuperación; lint de los módulos modificados y build web correctos. El conjunto previo tiene 83 pruebas. El lint general conserva 53 errores y 7 advertencias previas. No se han ejecutado transacciones reales contra Stripe TEST ni se ha creado un administrador financiero de pruebas. El backend y las reglas staging siguen cerrados por defecto.

Bloqueos antes de producción: credenciales de servidor seguras, cuenta Stripe TEST y capacidades MX verificadas, datos ficticios y pruebas integrales, remediación aprobada de los hallazgos de auditoría operativa, retiro del acceso administrativo fijo que existe en el login heredado, cierre de sesiones heredadas y aprobación explícita LIVE. No se cambió el login operativo en esta rama; el backend financiero ignora por completo esa sesión.

Backend, contratos y rollback: `app-cliente-logistica/deploy/neubox/README.md`. Rollback frontend: restaurar despliegue anterior o apagar `VITE_TRIPLOGIX_FINANCE_QA`; conservar registros de operación y conciliación. Ningún pago se revierte editando un estado local.
