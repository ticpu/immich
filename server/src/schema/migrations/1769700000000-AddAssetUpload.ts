import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE "asset_upload" (
      "id" uuid PRIMARY KEY DEFAULT immich_uuid_v7(),
      "userId" uuid NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
      "fileChecksum" bytea NOT NULL,
      "fileName" character varying NOT NULL,
      "fileSize" bigint NOT NULL,
      "chunkSize" bigint NOT NULL,
      "chunksReceived" integer NOT NULL DEFAULT 0,
      "chunksExpected" integer NOT NULL,
      "tempPath" character varying NOT NULL,
      "status" character varying NOT NULL DEFAULT 'active',
      "metadata" jsonb NOT NULL
    )
  `.execute(db);

  await sql`
    CREATE INDEX "asset_upload_createdAt_idx" ON "asset_upload" ("createdAt")
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS "asset_upload_createdAt_idx"`.execute(db);
  await sql`DROP TABLE IF EXISTS "asset_upload"`.execute(db);
}
