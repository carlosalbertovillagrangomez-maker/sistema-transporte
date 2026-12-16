#!/usr/bin/env bash
# Read-only: no credentials, documents, users, or IAM policies are modified.
set -euo pipefail
triplogix_project='sistema-transporte-dec9d'
gcloud projects describe "$triplogix_project" --format='json(projectId,projectNumber,lifecycleState)'
gcloud iam service-accounts list --project="$triplogix_project" --format='table(email,displayName,disabled)'
gcloud projects get-iam-policy "$triplogix_project" --flatten='bindings[].members' --filter='bindings.members:serviceAccount:' --format='table(bindings.role,bindings.members,bindings.condition.expression)'
gcloud iam workload-identity-pools list --project="$triplogix_project" --location=global --format='table(name,state,disabled)'
while IFS= read -r pool; do
  [[ -n "$pool" ]] || continue
  pool="${pool##*/}"
  gcloud iam workload-identity-pools providers list --project="$triplogix_project" --location=global --workload-identity-pool="$pool" --format='json(name,state,disabled,oidc.issuerUri,oidc.allowedAudiences,attributeMapping,attributeCondition)'
done < <(gcloud iam workload-identity-pools list --project="$triplogix_project" --location=global --format='value(name)')
# Key metadata only: does not create, export or display any key material.
while IFS= read -r account; do
  [[ -n "$account" ]] || continue
  gcloud iam service-accounts get-iam-policy "$account" --project="$triplogix_project" --format='json(bindings)'
  gcloud iam service-accounts keys list --iam-account="$account" --project="$triplogix_project" --filter='keyType=USER_MANAGED' --format='table(name,validAfterTime,validBeforeTime,disabled)'
done < <(gcloud iam service-accounts list --project="$triplogix_project" --format='value(email)')
