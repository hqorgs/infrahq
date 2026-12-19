# InfraHQ Database Schema (Auto-Generated from `app/Models/*.ts`)

Every table below is defined once as a Stacks model under `app/Models/` and auto-compiled into SQLite and PostgreSQL migrations under `database/migrations/`.

- **Total modeled tables:** 47
- **SQLite corpus:** `database/migrations/*.sql`
- **PostgreSQL 17 corpus (with RLS policies):** `database/migrations/postgres/*.sql`

```mermaid
erDiagram
  ALERT_RULES {
    string id
    string team_id
    string name
    string provider
    string metric
    string operator
    float threshold
    integer window_minutes
  }
  API_TOKENS {
    string id
    string team_id
    string label
    string token_hash
    string role
    text scopes_json
    string expires_at
    string revoked_at
  }
  APP_SESSIONS {
    string id
    string user_id
    string team_id
    string token_hash
    string step_up_verified_at
    string expires_at
    string created_at
  }
  APP_USERS {
    string id
    string email
    string name
    text password_hash
    text totp_secret_encrypted
    string passkey_credential_id
    string created_at
  }
  AUDIT_LOGS {
    string id
    string team_id
    string actor
    string role
    string action
    string target_type
    string target_id
    text metadata_json
  }
  BACKGROUND_JOBS {
    string id
    string team_id
    string queue
    string job_name
    text payload_json
    string status
    integer attempts
    integer max_attempts
  }
  BACKUP_SNAPSHOTS {
    string id
    string team_id
    string target_type
    string target_id
    string target_name
    string destination
    integer encrypted
    integer size_mb
  }
  CLI_CONNECT_SESSIONS {
    string code
    string confirm_code
    string app_name
    string status
    string team_id
    string project_slug
    text issued_key
    text issued_read_key
  }
  CLOUD_ACCOUNTS {
    string id
    string team_id
    string provider
    string label
    string region
    integer allow_write_actions
    text encrypted_creds
    string status
  }
  CRON_HEARTBEATS {
    string id
    string team_id
    string cron_id
    string status
    integer duration_ms
    integer exit_code
    string received_at
  }
  CRON_JOBS {
    string id
    string team_id
    string server_id
    string environment_id
    string name
    string schedule
    text command
    string heartbeat_token
  }
  DAEMONS {
    string id
    string team_id
    string server_id
    string name
    text command
    string user
    integer replicas
    integer memory_high_mb
  }
  DEMO_SANDBOXES {
    string id
    string team_id
    string project_id
    string name
    string branch
    string url
    string status
    string expires_at
  }
  DEPLOY_APPROVALS {
    string id
    string team_id
    string project_id
    string environment_id
    string requested_by
    string branch
    string commit_sha
    text commit_message
  }
  DEPLOY_FREEZES {
    string id
    string team_id
    string project_id
    text reason
    string starts_at
    string ends_at
    integer allow_owner_override
    integer active
  }
  DEPLOYMENTS {
    string id
    string team_id
    string project_id
    string environment_id
    string branch
    string commit_sha
    text commit_message
    string author
  }
  DEV_TUNNELS {
    string id
    string team_id
    string slug
    integer local_port
    string public_url
    integer require_sso
    string status
    string created_at
  }
  EDGE_KV_ENTRIES {
    string id
    string team_id
    string project_id
    string namespace
    string key
    text value_json
    string updated_at
  }
  EDGE_RULES {
    string id
    string team_id
    string project_id
    string kind
    string source_pattern
    string target
    integer status_code
    text config_json
  }
  ENV_SECRET_VERSIONS {
    string id
    string team_id
    string project_id
    string scope
    string key
    integer version
    text value_encrypted
    string masked_value
  }
  ENV_SECRETS {
    string id
    string team_id
    string project_id
    string scope
    string key
    text value_encrypted
    string masked_value
    integer version
  }
  ENVIRONMENTS {
    string id
    string team_id
    string project_id
    string name
    string kind
    string branch
    integer pr_number
    string vanity_url
  }
  FEATURE_FLAGS {
    string id
    string team_id
    string project_id
    string key
    integer enabled
    integer rollout_pct
    text rules_json
    string updated_at
  }
  FORGE_RECORDS {
    integer id
    string team_id
    string kind
    string native_id
    integer server_id
    integer site_id
    integer parent_id
    string name
  }
  FORM_SUBMISSIONS {
    string id
    string team_id
    string project_id
    string form_name
    text payload_json
    float spam_score
    string created_at
  }
  GPU_NODES {
    string id
    string team_id
    string provider
    string name
    string gpu_model
    integer vram_gb
    integer vram_used_pct
    integer tokens_per_sec
  }
  HQ_CONNECTIONS {
    string id
    string team_id
    string service
    string url
    string project_slug
    text key_encrypted
    text read_key_encrypted
    string status
  }
  IDEMPOTENCY_KEYS {
    string id
    string team_id
    string route_key
    string idempotency_key
    integer status_code
    text response_json
    string expires_at
    string created_at
  }
  JIT_ACCESS_GRANTS {
    string id
    string team_id
    string actor_email
    string requested_role
    text reason
    string status
    string approved_by
    string expires_at
  }
  KV_OVERRIDES {
    string team_id
    string namespace
    string item_key
    text value
    string updated_at
  }
  MANAGED_DATABASES {
    string id
    string team_id
    string provider
    string name
    string engine
    string version
    string region
    string tier
  }
  MESH_PEERS {
    string id
    string team_id
    string server_id
    string server_name
    string mesh_ip
    string public_key
    string endpoint
    string status
  }
  METRIC_SAMPLES {
    string id
    string team_id
    string resource_id
    string metric
    float value
    string sampled_at
  }
  POLICY_RUNBOOKS {
    string id
    string team_id
    string name
    string trigger_metric
    float threshold
    string action_kind
    integer cooldown_minutes
    integer enabled
  }
  POSTMORTEMS {
    string id
    string team_id
    string title
    string severity
    string window_start
    string window_end
    text markdown
    string created_by
  }
  PROJECTS {
    string id
    string team_id
    string slug
    string name
    string repo_url
    string git_provider
    string default_branch
    string framework
  }
  PUSH_TOKENS {
    string id
    string team_id
    string user_id
    string platform
    string token
    string created_at
  }
  SERVERS {
    string id
    string team_id
    string account_id
    string provider
    string name
    string region
    string instance_type
    integer vcpus
  }
  SITES {
    string id
    string team_id
    string server_id
    string project_id
    string domain
    string root_path
    integer loopback_port
    string proxy_engine
  }
  TEAM_INVITES {
    string id
    string team_id
    string email
    string role
    string token_hash
    string invited_by
    string status
    string expires_at
  }
  TEAM_MEMBERS {
    string id
    string team_id
    string user_id
    string email
    string role
    string joined_at
  }
  TEAM_SUBSCRIPTIONS {
    string team_id
    string plan
    string status
    string currency
    string stripe_customer_id
    string stripe_subscription_id
    integer seats_limit
    integer build_minutes_used
  }
  TEAMS {
    string id
    string slug
    string name
    string created_by
    string created_at
  }
  TUNNEL_REQUESTS {
    string id
    string team_id
    string tunnel_id
    string method
    string path
    text headers_json
    text body_text
    integer status_code
  }
  USERS {
    string id
    string name
    string email
    string password
    string created_at
  }
  WEBHOOK_CHANNELS {
    string id
    string team_id
    string channel
    string label
    string target_masked
    text url_encrypted
    text signing_secret_encrypted
    text events_json
  }
  WEBHOOK_DELIVERIES {
    string id
    string team_id
    string webhook_id
    string event
    integer status_code
    integer ok
    integer latency_ms
    text error
  }
```
