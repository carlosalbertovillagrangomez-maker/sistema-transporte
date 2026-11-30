import {initializeApp,getApps} from 'firebase/app';
import {getAuth} from 'firebase/auth';

// A named staging app keeps this pilot separate from the dispatcher's legacy SDK.
const config={
  apiKey:import.meta.env.VITE_TRIPLOGIX_FIREBASE_STAGING_API_KEY,
  authDomain:import.meta.env.VITE_TRIPLOGIX_FIREBASE_STAGING_AUTH_DOMAIN,
  projectId:import.meta.env.VITE_TRIPLOGIX_FIREBASE_STAGING_PROJECT_ID,
  storageBucket:import.meta.env.VITE_TRIPLOGIX_FIREBASE_STAGING_STORAGE_BUCKET,
  messagingSenderId:import.meta.env.VITE_TRIPLOGIX_FIREBASE_STAGING_MESSAGING_SENDER_ID,
  appId:import.meta.env.VITE_TRIPLOGIX_FIREBASE_STAGING_APP_ID,
};
const ready=import.meta.env.VITE_TRIPLOGIX_FINANCE_QA==='true' && config.projectId==='triplogix-auth-staging' &&
  Object.values(config).every(value=>typeof value==='string' && value.trim());
const app=ready?(getApps().find(value=>value.name==='triplogix-finance-qa') || initializeApp(config,'triplogix-finance-qa')):null;
export const financeAuth=app?getAuth(app):null;
