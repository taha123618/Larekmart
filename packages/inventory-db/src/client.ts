import { PrismaClient } from "../generated/prisma";

const globalForPrisma = globalThis as unknown as {
  inventoryPrisma?: PrismaClient;
};

export function normalizePrismaUrl(url?: string): string | undefined {
  if (!url) return undefined;
  let normalized = url;
  if (normalized.includes(":6432") && !normalized.includes("pgbouncer=true")) {
    const sep = normalized.includes("?") ? "&" : "?";
    normalized = `${normalized}${sep}pgbouncer=true`;
  }
  if (
    (normalized.includes(":6432") || normalized.includes("pgbouncer=true")) &&
    !normalized.includes("statement_cache_size=0")
  ) {
    const sep = normalized.includes("?") ? "&" : "?";
    normalized = `${normalized}${sep}statement_cache_size=0`;
  }
  if (!normalized.includes("connection_limit=")) {
    const sep = normalized.includes("?") ? "&" : "?";
    normalized = `${normalized}${sep}connection_limit=${process.env.PRISMA_CONNECTION_LIMIT || "10"}`;
  }
  if (!normalized.includes("pool_timeout=")) {
    const sep = normalized.includes("?") ? "&" : "?";
    normalized = `${normalized}${sep}pool_timeout=${process.env.PRISMA_POOL_TIMEOUT || "15"}`;
  }
  return normalized;
}

const DEFAULT_DATABASE_URL =
  "postgresql://postgres:password123@localhost:5432/inventory_db?schema=public";
const dbUrl = normalizePrismaUrl(
  process.env.DATABASE_URL || DEFAULT_DATABASE_URL,
);

export const prisma =
  globalForPrisma.inventoryPrisma ||
  new PrismaClient(
    dbUrl
      ? {
          datasources: {
            db: {
              url: dbUrl,
            },
          },
        }
      : undefined,
  );

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.inventoryPrisma = prisma;
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}
