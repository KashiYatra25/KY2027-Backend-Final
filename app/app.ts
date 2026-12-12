import { aadhaarRouter } from "@api/aadhaar/aadhaar.routes.js";
import { adminRouter } from "@api/admin/admin.routes.js";
import { caRouter } from "@api/ca/ca.routes.js";
import { userRouter } from "@api/user/user.routes.js";
import { eventRouter } from "@api/event/event.routes.js";
import { teamRouter } from "@api/team/team.routes.js";
import { scheduleRouter } from "@api/schedule/schedule.routes.js";
import { paymentRouter } from "@api/payment/payment.routes.js";
import { default as zonalsRouter } from "@api/zonals/zonals.routes.js";
import { corsOptions } from "@constants/cors.options.js";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";
import { createGlobalRateLimiter } from "@root/middleware/limiters/index.js";
import {
  GLOBAL_RATE_LIMIT_WINDOW,
  GLOBAL_RATE_LIMIT_MAX,
} from "@redis/ttls/ttl.constants.js";
import { httpMetricsMiddleware } from "@root/middleware/httpMetrics.middleware.js";
import { requestContextMiddleware } from "@root/middleware/requestContext.middleware.js";
import cookieParser from "cookie-parser";
import cors from "cors";

import type { Application } from "express";
import type { IncomingMessage } from "node:http";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { globalErrorHandler } from "@root/middleware/errorHandler.middleware.js";

/**
 * Replace the value of any `secret` query param with [REDACTED].
 * e.g. /api/v1/payment/webhooks/konfhub?secret=abc&x=1
 *   -> /api/v1/payment/webhooks/konfhub?secret=[REDACTED]&x=1
 */
function redactSecretQueryParam(url: string): string {
  return url.replace(/([?&]secret=)[^&#]*/gi, "$1[REDACTED]");
}

const app: Application = express();

// Trust proxy configuration for NLB → Nginx → Express setup
// With NLB preserving source IP and Nginx setting X-Forwarded-For: $remote_addr,
// we only need to trust the loopback connection from Nginx.
// This ensures req.ip returns the real client IP from X-Forwarded-For header.
app.set("trust proxy", "loopback");

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(requestContextMiddleware); // Generate requestId first
app.use(httpMetricsMiddleware); // Must be after body parsing for GraphQL operation extraction

// Redact the `secret` query param (KonfHub webhook secret) from request logs.
// Overrides morgan's built-in :url token, so the "dev" format output is
// otherwise unchanged.
morgan.token("url", (req: IncomingMessage & { originalUrl?: string }) =>
  redactSecretQueryParam(req.originalUrl || req.url || ""),
);
app.use(morgan("dev"));
app.use(cookieParser());
app.use(helmet());
app.use(cors(corsOptions));

// Global rate limiter - 100 requests/minute per IP across all endpoints.
// KonfHub webhooks are exempt: they arrive from a small set of KonfHub IPs
// in bursts, are authenticated by verifyKonfhubWebhookMiddleware, and a
// dropped (429) webhook means a lost payment confirmation.
const KONFHUB_WEBHOOK_PATHS = new Set([
  `${env.BASE_API_ENDPOINT}/payment/webhooks/konfhub`,
  `${env.BASE_API_ENDPOINT}/payment/webhooks/zonals`,
]);
app.use(
  createGlobalRateLimiter(GLOBAL_RATE_LIMIT_WINDOW, GLOBAL_RATE_LIMIT_MAX, {
    skip: (req) => KONFHUB_WEBHOOK_PATHS.has(req.path.replace(/\/+$/, "")),
  }),
);

// Health check endpoint (no auth, no rate limit)
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use(`${env.BASE_API_ENDPOINT}/user`, userRouter);
app.use(`${env.BASE_API_ENDPOINT}/admin`, adminRouter);
app.use(`${env.BASE_API_ENDPOINT}/aadhaar`, aadhaarRouter);
app.use(`${env.BASE_API_ENDPOINT}/events`, eventRouter);
app.use(`${env.BASE_API_ENDPOINT}/teams`, teamRouter);
app.use(`${env.BASE_API_ENDPOINT}/campus-ambassador`, caRouter);
app.use(`${env.BASE_API_ENDPOINT}/schedule`, scheduleRouter);
app.use(`${env.BASE_API_ENDPOINT}/payment`, paymentRouter);
app.use(`${env.BASE_API_ENDPOINT}/zonals`, zonalsRouter);

app.use(globalErrorHandler);

logger.info("Express app initialised", {
  baseEndpoint: env.BASE_API_ENDPOINT,
  nodeEnv: process.env.NODE_ENV,
});

export { app };
