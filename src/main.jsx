import { StrictMode, Suspense, lazy, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import 'leaflet/dist/leaflet.css';
const DispatcherApp = lazy(() => import('./App.jsx'))
const WhatsAppActivation = lazy(() => import('./TripLogixWhatsAppActivation.jsx'))

function Entry() {
  const [activation, setActivation] = useState(() => window.location.hash === '#activar-whatsapp')
  useEffect(() => {
    const update = () => setActivation(window.location.hash === '#activar-whatsapp')
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  return <Suspense fallback={<p role="status" className="p-8">Cargando TRIPLOGIX…</p>}>
    {activation ? <WhatsAppActivation /> : <DispatcherApp />}
  </Suspense>
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Entry />
  </StrictMode>,
)

