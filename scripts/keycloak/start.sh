#!/usr/bin/env bash
# Starts a throwaway Keycloak over HTTPS with a private CA. Usage: start.sh <empty work directory>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; work="$1"
image="${KEYCLOAK_IMAGE:-quay.io/keycloak/keycloak:26.8.4}"
mkdir -p "$work/certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Taskbay CI CA" -keyout "$work/ca.key" -out "$work/ca.pem" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$work/certs/server.key" -out "$work/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > "$work/ext"
openssl x509 -req -in "$work/server.csr" -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial -days 2 -extfile "$work/ext" -out "$work/certs/server.pem" 2>/dev/null
chmod 755 "$work" "$work/certs"; chmod 644 "$work/certs/server.key" "$work/certs/server.pem"   # the container user is not the runner user
docker run -d --name taskbay-keycloak -p 127.0.0.1:8443:8443 -p 127.0.0.1:9000:9000 \
  -v "$work/certs:/certs:ro" -v "$here/taskbay-realm.json:/opt/keycloak/data/import/taskbay-realm.json:ro" \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=ci-bootstrap -e KC_BOOTSTRAP_ADMIN_PASSWORD=ci-only-password \
  -e KC_HOSTNAME=https://localhost:8443 -e KC_HEALTH_ENABLED=true -e KC_HTTP_MANAGEMENT_SCHEME=http \
  -e KC_HTTPS_CERTIFICATE_FILE=/certs/server.pem -e KC_HTTPS_CERTIFICATE_KEY_FILE=/certs/server.key \
  "$image" start-dev --import-realm
for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null http://127.0.0.1:9000/health/ready 2>/dev/null &&
     curl -fsS -o /dev/null --cacert "$work/ca.pem" https://localhost:8443/realms/taskbay/.well-known/openid-configuration 2>/dev/null; then exit 0; fi
  sleep 2
done
docker logs taskbay-keycloak; exit 1
