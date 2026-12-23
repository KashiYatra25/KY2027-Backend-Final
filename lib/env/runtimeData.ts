import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/**
 * Create validated environment configuration
 */
function createRuntimeEnvironment(
  runtimeEnv: Record<string, string | undefined> = process.env,
) {
  return createEnv({
    server: {
      HTTP_SERVER_PORT: z
        .string()
        .min(4, "Port must be at least 4 characters long")
        .max(5, "Port must be at most 5 characters long")
        .regex(/^\d+$/, "Port must be a number"),
      REDIS_HOST: z
        .string()
        .min(1, "Redis host is required")
        .default("localhost"),
      REDIS_PORT: z
        .string()
        .regex(/^\d+$/, "Port must be a number")
        .transform(Number)
        .default(6379),
      REDIS_USERNAME: z.string().min(1).default("default"),
      REDIS_PASSWORD: z.string().min(5, "Redis password is required"),
      DATABASE_URL: z.string().min(10, "Postgres Database URL is required"),
      Mongodb_Database_URL: z
        .string()
        .min(10, "MongoDB Database URL is required"),
      BASE_API_ENDPOINT: z.string().min(1, "Base API Endpoint is required"),
      JWT_SECRET: z.string().min(10, "JWT Secret is required"),
      ENCRYPTION_KEY: z.string().min(10, "Encryption Key is required"),
      CSRF_TOKEN_EXPIRATION_TIME: z
        .string()
        .regex(/^\d+$/, "CSRF Token Expiration Time must be a number")
        .transform(Number),
      CSRF_TOKEN_HEADER_NAME: z
        .string()
        .min(5, "CSRF Token Header Name is required"),
      SUPER_ADMIN_EMAIL: z
        .email("Invalid email address")
        .min(5, "Super Admin Email is required"),
      OTP_RATE_LIMIT_MAX: z
        .string()
        .regex(/^\d+$/, "OTP Rate Limit Max must be a number")
        .transform(Number)
        .default(3),
      OTP_RATE_LIMIT_WINDOW_SECONDS: z
        .string()
        .regex(/^\d+$/, "OTP Rate Limit Window must be a number")
        .transform(Number)
        .default(600),
      OTP_THROTTLE_COOLDOWN_SECONDS: z
        .string()
        .regex(/^\d+$/, "OTP Throttle Cooldown must be a number")
        .transform(Number)
        .default(60),

      // AWS Configuration
      AWS_REGION: z
        .string()
        .min(5, "AWS Region is required")
        .default("ap-south-1"),

      // Email Configuration (Brevo HTTP API)
      // Uses Brevo's transactional email API instead of SMTP
      // This bypasses port 587 restrictions on platforms like Render free tier
      EMAIL_FROM: z.email("Invalid email address").min(5, "Email is required"),
      BREVO_API_KEY: z.string().min(10, "Brevo API Key is required (must be xkeysib-* format for HTTP API)"),
      
      // Legacy SMTP config (optional - kept for backward compatibility, not used)
      BREVO_SMTP_HOST: z.string().optional().default("smtp-relay.brevo.com"),
      BREVO_SMTP_PORT: z
        .string()
        .regex(/^\d+$/, "Brevo SMTP port must be a number")
        .optional()
        .default("587")
        .transform(Number),
      BREVO_SMTP_USER: z.string().optional(),

      // S3 Configuration
      S3_BUCKET: z.string().min(3, "S3 Bucket is required"),

      // Cloudflare R2 Configuration
      R2_ACCOUNT_ID: z.string().min(10, "R2 Account ID is required"),
      R2_ACCESS_KEY_ID: z.string().min(10, "R2 Access Key ID is required"),
      R2_SECRET_ACCESS_KEY: z.string().min(10, "R2 Secret Access Key is required"),
      R2_BUCKET_NAME: z.string().min(3, "R2 Bucket Name is required"),
      R2_PUBLIC_URL: z.string().url("R2 Public URL must be valid").optional(),

      // Google OAuth Configuration (for server-side token verification)
      GOOGLE_CLIENT_ID: z
        .string()
        .min(20, "Google Client ID is required for OAuth verification"),

      // Admin JWT Configuration
      ADMIN_JWT_ACCESS_SECRET: z
        .string()
        .min(32, "Admin JWT Access Secret must be at least 32 characters"),
      ADMIN_JWT_REFRESH_SECRET: z
        .string()
        .min(32, "Admin JWT Refresh Secret must be at least 32 characters"),
      ADMIN_JWT_ACCESS_EXPIRY: z.string().default("2h"),
      ADMIN_JWT_REFRESH_EXPIRY: z.string().default("7d"),

      // KonfHub Webhook Configuration (optional - for signature verification)
      // If set, webhook requests will be verified using this secret
      KONFHUB_WEBHOOK_SECRET: z.string().optional().default(""),

      // KonfHub custom-field key that carries our Kashiyatra ID in the
      // webhook payload (attendee details). Must match the field name
      // configured on the KonfHub event form (e.g. "KY_ID" or "KY-2027-ID").
      KONFHUB_KY_ID_FIELD: z.string().min(1).default("KY_ID"),

      // KonfHub ticket-name -> pass tier mapping (keyword-based, comma-separated).
      // Matching is case-insensitive substring match on ticket name.
      // Anything unmatched defaults to Yatri.
      KONFHUB_DARBAR_KEYWORDS: z.string().default("darbar,vip,platinum"),
      KONFHUB_SWARNIM_KEYWORDS: z.string().default("swarnim,gold"),

      // KonfHub Zonals ticket-name keyword mappings (comma-separated, case-insensitive).
      // Each college has SINGLE and MULTI keywords - ticket name is matched against these.
      // Same pattern as KONFHUB_DARBAR_KEYWORDS / KONFHUB_SWARNIM_KEYWORDS for main fest.

      // RGIPT Zonals
      KONFHUB_ZONALS_RGIPT_SINGLE_KEYWORDS: z.string().default("rgipt single"),
      KONFHUB_ZONALS_RGIPT_MULTI_KEYWORDS: z
        .string()
        .default("rgipt multi,rgipt all"),

      // OGI Zonals
      KONFHUB_ZONALS_OGI_SINGLE_KEYWORDS: z.string().default("ogi single,oriental single"),
      KONFHUB_ZONALS_OGI_MULTI_KEYWORDS: z
        .string()
        .default("ogi multi,oriental multi,ogi all,oriental all"),

      KONFHUB_TICKET_TIER_MAP: z.string(),

      // Add more colleges as needed:
      // KONFHUB_ZONALS_NITP_SINGLE_KEYWORDS: z.string().default("nit patna single,nitp single"),
      // KONFHUB_ZONALS_NITP_MULTI_KEYWORDS: z.string().default("nit patna multi,nitp multi"),

      // ═══════════════════════════════════════════════════════════════════
      // OBSERVABILITY - Loki / Grafana Cloud
      // ═══════════════════════════════════════════════════════════════════

      // Loki endpoint - local or Grafana Cloud
      // Local: http://localhost:3100
      // Grafana Cloud: https://logs-prod-xxx.grafana.net
      LOKI_HOST: z.string().url().default("http://localhost:3100"),

      // Grafana Cloud auth (optional - only needed for Grafana Cloud)
      // Get these from: Grafana Cloud → Your Stack → Loki → Details
      LOKI_USER: z.string().optional(),
      LOKI_API_KEY: z.string().optional(),

      // Grafana Cloud OTLP for metrics (optional)
      // Get these from: Grafana Cloud → Your Stack → OpenTelemetry → Configure
      GRAFANA_OTLP_ENDPOINT: z.string().url().optional(),
      GRAFANA_OTLP_INSTANCE_ID: z.string().optional(),
      GRAFANA_OTLP_TOKEN: z.string().optional(),

      // Google Sheets export (optional)
      // Completed user profiles are appended to a Google Sheet via a service account.
      // If CLIENT_EMAIL, PRIVATE_KEY or SPREADSHEET_ID is missing, the server still
      // starts but NO exports happen (an error is logged at startup and per skipped user).
      GOOGLE_SHEETS_CLIENT_EMAIL: z.string().optional(),
      GOOGLE_SHEETS_PRIVATE_KEY: z.string().optional(),
      GOOGLE_SHEETS_SPREADSHEET_ID: z.string().optional(),
      GOOGLE_SHEETS_TAB_NAME: z.string().min(1).default("Users"),
      GOOGLE_SHEETS_PAYMENTS_SPREADSHEET_ID: z
        .string()
        .default("131gpNsWNYS19lWeUMopbl8ricouCA5poeVPyNGFkJ7U"),
      GOOGLE_SHEETS_MANUAL_PAYMENTS_SPREADSHEET_ID: z
        .string()
        .default("1Of4gca8DJ8xd7uWgce8NBO7NWaVLrvHYKvC2C8U_Ur8"),
      GOOGLE_SHEETS_MANUAL_PAYMENTS_TAB_NAME: z.string().min(1).default("Manual Payments"),
      GOOGLE_SHEETS_WEBSITE_PAYMENTS_TAB_NAME: z.string().min(1).default("Verified Payments"),
      GOOGLE_SHEETS_ZONALS_TAB_NAME: z.string().min(1).default("Zonals Registrations"),

      // Kashiyatra pass prices (INR) used to price manual payment requests.
      // Override per environment; defaults match the public passes page.
      PASS_PRICE_YATRI: z.string().regex(/^\d+$/, "Must be a whole number").transform(Number).default(2399),
      PASS_PRICE_DARBAR: z.string().regex(/^\d+$/, "Must be a whole number").transform(Number).default(2699),
      PASS_PRICE_SWARNIM: z.string().regex(/^\d+$/, "Must be a whole number").transform(Number).default(2999),

      // Runtime
      NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    },
    clientPrefix: "CLIENT",
    client: {
      CLIENT_ORIGIN: z.url("Invalid URL").default("http://localhost:3000"),
      CLIENT_ADMIN_PANEL_ORIGIN: z
        .url("Invalid URL")
        .default("http://localhost:3000"),
    },
    runtimeEnv,
  });
}

export { createRuntimeEnvironment };
