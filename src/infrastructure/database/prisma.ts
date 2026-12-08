import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __slackPrisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
  globalThis.__slackPrisma ||
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalThis.__slackPrisma = prisma;
}

export async function checkDatabaseReadiness(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
