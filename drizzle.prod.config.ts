import { defineConfig } from "drizzle-kit";

// Used by Docker / production: reads DATABASE_URL from the environment.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
