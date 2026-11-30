import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import 'leaflet/dist/leaflet.css';
import App from './App.jsx'
import TripLogixFinanceQA from './TripLogixFinanceQA.jsx'

// The QA screen mounts no legacy dispatch listeners or automatic route writes.
const Root = import.meta.env.VITE_TRIPLOGIX_FINANCE_QA === 'true' ? TripLogixFinanceQA : App;

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
