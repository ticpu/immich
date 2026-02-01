import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DummyValue, GenerateSql } from 'src/decorators';
import { DB } from 'src/schema';
import { AssetUploadTable } from 'src/schema/tables/asset-upload.table';
import { asUuid } from 'src/utils/database';

@Injectable()
export class AssetUploadRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [DummyValue.UUID] })
  getById(id: string) {
    return this.db
      .selectFrom('asset_upload')
      .selectAll()
      .where('id', '=', asUuid(id))
      .executeTakeFirst();
  }

  create(dto: Insertable<AssetUploadTable>) {
    return this.db
      .insertInto('asset_upload')
      .values(dto)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  update(id: string, dto: Updateable<AssetUploadTable>) {
    return this.db
      .updateTable('asset_upload')
      .set(dto)
      .where('asset_upload.id', '=', asUuid(id))
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  incrementChunksReceived(id: string) {
    return this.db
      .updateTable('asset_upload')
      .set({ chunksReceived: sql`"chunksReceived" + 1` })
      .where('asset_upload.id', '=', asUuid(id))
      .where((eb) => eb('chunksReceived', '<', eb.ref('chunksExpected')))
      .returningAll()
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  claimFinalize(id: string) {
    return this.db
      .updateTable('asset_upload')
      .set({ status: 'finalizing' })
      .where('asset_upload.id', '=', asUuid(id))
      .where('status', '=', 'active')
      .returningAll()
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  cancelSession(id: string) {
    return this.db
      .updateTable('asset_upload')
      .set({ status: 'canceled' })
      .where('asset_upload.id', '=', asUuid(id))
      .where('status', 'in', ['active', 'finalizing'])
      .returningAll()
      .executeTakeFirst();
  }

  async delete(id: string) {
    await this.db
      .deleteFrom('asset_upload')
      .where('id', '=', asUuid(id))
      .execute();
  }

  @GenerateSql({ params: [{ default: 'interval' }] })
  getExpired(cutoff: Date) {
    return this.db
      .selectFrom('asset_upload')
      .selectAll()
      .where('createdAt', '<', cutoff)
      .where('status', 'in', ['active', 'canceled'])
      .execute();
  }
}
