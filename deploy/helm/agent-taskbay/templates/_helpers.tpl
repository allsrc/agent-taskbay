{{- define "taskbay.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "taskbay.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "taskbay.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
app.kubernetes.io/name: {{ include "taskbay.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "taskbay.selector" -}}
app.kubernetes.io/name: {{ include "taskbay.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "taskbay.webImage" -}}
{{ .Values.image.web.repository }}:{{ .Values.image.web.tag | default .Chart.AppVersion }}
{{- end -}}

{{- define "taskbay.workerImage" -}}
{{ .Values.image.worker.repository }}:{{ .Values.image.worker.tag | default .Chart.AppVersion }}
{{- end -}}

{{- define "taskbay.secretName" -}}
{{- .Values.secrets.existingSecret | default (printf "%s-secrets" (include "taskbay.fullname" .)) -}}
{{- end -}}

{{- define "taskbay.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- .Values.serviceAccount.name | default (include "taskbay.fullname" .) -}}
{{- else -}}
{{- .Values.serviceAccount.name | default "default" -}}
{{- end -}}
{{- end -}}

{{- define "taskbay.artifactsClaim" -}}
{{- .Values.artifacts.existingClaim | default (printf "%s-artifacts" (include "taskbay.fullname" .)) -}}
{{- end -}}

{{/* "true" when artifacts live on a volume. S3 and Azure Blob Storage need none, unless artifacts.keepVolume asks for it while files are copied. */}}
{{- define "taskbay.artifactsVolume" -}}
{{- if or .Values.artifacts.keepVolume (not (has (toString .Values.config.A2A_ARTIFACT_STORE) (list "s3" "azure-blob"))) -}}true{{- end -}}
{{- end -}}

{{/* Settings every Taskbay container reads: the shared ConfigMap and Secret, then extraEnv. */}}
{{- define "taskbay.env" -}}
envFrom:
  - configMapRef:
      name: {{ include "taskbay.fullname" . }}-config
  - secretRef:
      name: {{ include "taskbay.secretName" . }}
{{- with .Values.extraEnv }}
env:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/* Waits for the migration job, so new code never runs against an older schema. */}}
{{- define "taskbay.waitForSchema" -}}
- name: wait-for-schema
  image: {{ include "taskbay.workerImage" . }}
  imagePullPolicy: {{ .Values.image.pullPolicy }}
  args: ["wait-for-schema"]
  {{- include "taskbay.env" . | nindent 2 }}
  {{- if not .Values.extraEnv }}
  env:
  {{- end }}
    - name: A2A_SCHEMA_WAIT_SECONDS
      value: {{ .Values.schemaWaitSeconds | quote }}
  securityContext:
    {{- toYaml .Values.containerSecurityContext | nindent 4 }}
  resources:
    requests: { cpu: 50m, memory: 128Mi }
    limits: { memory: 256Mi }
  volumeMounts:
    - { name: tmp, mountPath: /tmp }
{{- end -}}

{{- define "taskbay.podSpecCommon" -}}
serviceAccountName: {{ include "taskbay.serviceAccountName" . }}
automountServiceAccountToken: false
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
securityContext:
  {{- toYaml .Values.podSecurityContext | nindent 2 }}
{{- end -}}

{{- define "taskbay.checksums" -}}
checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
{{- if not .Values.secrets.existingSecret }}
checksum/secret: {{ include (print $.Template.BasePath "/secret.yaml") . | sha256sum }}
{{- end }}
{{- end -}}

{{/*
Annotation values must be strings; quote each so `--set key=2` or `true` in values does not fail the apply.
*/}}
{{- define "taskbay.annotations" -}}
{{- range $k, $v := . }}
{{ $k }}: {{ $v | toString | quote }}
{{- end }}
{{- end }}
