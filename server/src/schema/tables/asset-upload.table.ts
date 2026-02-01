import { AssetVisibility } from 'src/enum';
import { UserTable } from 'src/schema/tables/user.table';
import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  Generated,
  Index,
  Int8,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
} from 'src/sql-tools';

export interface AssetUploadMetadata {
  deviceAssetId: string;
  deviceId: string;
  fileCreatedAt: string;
  fileModifiedAt: string;
  isFavorite?: boolean;
  visibility?: AssetVisibility;
  livePhotoVideoId?: string;
  duration?: string;
}

@Table('asset_upload')
@Index({ name: 'asset_upload_createdAt_idx', columns: ['createdAt'] })
export class AssetUploadTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  userId!: string;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @Column({ type: 'bytea' })
  fileChecksum!: Buffer;

  @Column({ type: 'character varying' })
  fileName!: string;

  @Column({ type: 'bigint' })
  fileSize!: Int8;

  @Column({ type: 'bigint' })
  chunkSize!: Int8;

  @Column({ type: 'integer', default: 0 })
  chunksReceived!: Generated<number>;

  @Column({ type: 'integer' })
  chunksExpected!: number;

  @Column({ type: 'character varying' })
  tempPath!: string;

  @Column({ type: 'character varying', default: "'active'" })
  status!: Generated<string>;

  @Column({ type: 'jsonb' })
  metadata!: AssetUploadMetadata;
}
