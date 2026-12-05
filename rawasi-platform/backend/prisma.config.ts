import { defineConfig } from 'prisma/config';

// Prisma 7: the connection URL lives here instead of schema.prisma.
// Prisma no longer loads .env automatically; set DATABASE_URL in the environment
// before running migrate commands. Validation works without it.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? '',
  },
});
