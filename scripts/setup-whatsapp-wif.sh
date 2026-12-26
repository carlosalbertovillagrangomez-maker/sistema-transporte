#!/usr/bin/env bash
# Explicit administrative setup, intended to be reviewed and run by the project owner.
# Creates only dedicated WhatsApp resources. No keys, messages, rule changes or deployments.
set -euo pipefail
project='sistema-transporte-dec9d'
number='779301031888'
account='triplogix-whatsapp'
email="$account@$project.iam.gserviceaccount.com"
pool='triplogix-wa-prod'
provider='vercel-production'
role='triplogixWhatsAppRuntime'
subject='owner:carlos-villagrans-projects:project:sistema-transporte:environment:production'
audience="https://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/providers/$provider"
actual_number=$(gcloud projects describe "$project" --format='value(projectNumber)')
[[ "$actual_number" == "$number" ]] || { echo 'Proyecto inesperado. Sin cambios.'; exit 1; }
# Never update or reuse an existing asset without inspecting it first.
if gcloud iam service-accounts describe "$email" --project="$project" >/dev/null 2>&1; then
  echo 'La cuenta dedicada ya existe. Detener y auditar antes de continuar.'; exit 1
fi
if gcloud iam roles describe "$role" --project="$project" >/dev/null 2>&1; then
  echo 'El rol dedicado ya existe. Detener y auditar antes de continuar.'; exit 1
fi
if gcloud iam workload-identity-pools describe "$pool" --project="$project" --location=global >/dev/null 2>&1; then
  echo 'El pool dedicado ya existe. Detener y auditar antes de continuar.'; exit 1
fi
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com firestore.googleapis.com identitytoolkit.googleapis.com --project="$project"
gcloud iam service-accounts create "$account" --project="$project" --display-name='TRIPLOGIX WhatsApp runtime'
gcloud iam roles create "$role" --project="$project" --title='TRIPLOGIX WhatsApp runtime' --stage=GA --permissions='datastore.entities.get,datastore.entities.list,datastore.entities.create,datastore.entities.update,firebaseauth.users.get'
# IAM authorizes backend access at project/database scope; it does NOT enforce per-company rules.
# The backend must enforce company authorization. Do not activate messaging until the data migration is verified.
gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$email" --role="projects/$project/roles/$role" --condition=None
gcloud iam workload-identity-pools create "$pool" --project="$project" --location=global --display-name='TRIPLOGIX WhatsApp production'
gcloud iam workload-identity-pools providers create-oidc "$provider" --project="$project" --location=global --workload-identity-pool="$pool" --issuer-uri='https://oidc.vercel.com/carlos-villagrans-projects' --allowed-audiences="$audience" --attribute-mapping='google.subject=assertion.sub' --attribute-condition="assertion.owner_id=='team_ci5rKJR2FyMcYHyAlphbHoGj' && assertion.project_id=='prj_qE39OJJ1xLiTCrTLL725QWMsclu6' && assertion.environment=='production' && assertion.sub=='$subject'"
gcloud iam service-accounts add-iam-policy-binding "$email" --project="$project" --role='roles/iam.workloadIdentityUser' --member="principal://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/subject/$subject"
echo 'CONFIGURACION WIF CREADA. No se activaron envios ni se crearon claves.'
gcloud iam workload-identity-pools providers describe "$provider" --project="$project" --location=global --workload-identity-pool="$pool" --format='json(name,state,oidc,attributeMapping,attributeCondition)'
gcloud iam service-accounts get-iam-policy "$email" --project="$project" --format='json(bindings)'
echo "WHATSAPP_FIREBASE_AUTH_MODE=wif"
echo "GCP_PROJECT_ID=$project"
echo "GCP_PROJECT_NUMBER=$number"
echo "GCP_SERVICE_ACCOUNT_EMAIL=$email"
echo "GCP_WORKLOAD_IDENTITY_POOL_ID=$pool"
echo "GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID=$provider"
