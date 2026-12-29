import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, "..");

// Use the single .env file at the project root.
dotenv.config({ path: path.resolve(SERVER_ROOT, "..", ".env") });

function parseIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFloatEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  port: parseIntEnv("PORT", 3001),
  host: process.env.HOST ?? "0.0.0.0",
  nodeEnv: process.env.NODE_ENV ?? "development",
  serverRoot: SERVER_ROOT,
  dbPath: path.resolve(SERVER_ROOT, process.env.DB_PATH ?? "./storage/twiggy.db"),
  dataDir: path.resolve(SERVER_ROOT, process.env.DATA_DIR ?? "../data"),
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  confirmationTtlSeconds: parseIntEnv("CONFIRMATION_TTL_SECONDS", 300),
  highValueThresholdInr: parseIntEnv("HIGH_VALUE_THRESHOLD_INR", 2000),
  orderStageSeconds: parseIntEnv("ORDER_STAGE_SECONDS", 15),
  deliveryFeeInr: parseFloatEnv("DELIVERY_FEE_INR", 0),
  taxRate: parseFloatEnv("TAX_RATE", 0),
  tokenTtlDays: parseIntEnv("TOKEN_TTL_DAYS", 30),
  groqApiKey: process.env.GROQ_API_KEY?.trim() ?? "",
  groqModel: process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b",
};
