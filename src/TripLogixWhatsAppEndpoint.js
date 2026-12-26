/**
 * NEUBOX is the sole sender. The web deployment and Capacitor use HTTPS
 * rather than an API relative to the Vercel app or the native local origin.
 * No account credentials or Meta secrets are included in the client.
 */
const BASE = 'https://qa-despachador.triplogix.org';
export function whatsappApiUrl(path, origin = globalThis.location?.origin) {
    if (!/^\/api\/whatsapp\/(sync|consent)(\?[a-zA-Z0-9=&_-]+)?$/.test(path)) {
        throw new Error('Ruta WhatsApp inválida');
    }
    return origin === BASE ? path : BASE + path;
}
