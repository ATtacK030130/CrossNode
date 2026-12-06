import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { id, fail } from '../../contracts/src/index.ts';
import { hash, canonical } from '../../p0-host/src/hash.ts';
import { validateImageInputs } from '../../agent-host/src/image-input.ts';
const frame = z
  .object({
    x: z.number().int().min(0),
    y: z.number().int().min(0),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    duration_ms: z.number().int().min(16).max(10000),
  })
  .strict();
export const characterImport = z
  .object({
    id,
    label: z.string().trim().min(1).max(100),
    mime_type: z.literal('image/png'),
    image_base64: z
      .string()
      .min(1)
      .max(Math.ceil((1024 * 1024) / 3) * 4),
    clips: z
      .record(
        id,
        z
          .object({ frames: z.array(frame).min(1).max(120), loop: z.boolean().default(true) })
          .strict(),
      )
      .default({}),
  })
  .strict();
export class CharacterAssets {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS character_assets(id TEXT PRIMARY KEY,label TEXT NOT NULL,content_hash TEXT NOT NULL,image BLOB NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,clips_json TEXT NOT NULL,created_at TEXT NOT NULL,archived_at TEXT)',
    );
  }
  import(input: z.input<typeof characterImport>) {
    const p = characterImport.parse(input),
      bytes = Buffer.from(p.image_base64, 'base64');
    validateImageInputs([
      {
        mime_type: 'image/png',
        image_base64: p.image_base64,
        bytes: bytes.length,
        sha256: hash(bytes),
      },
    ]);
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    for (const clip of Object.values(p.clips)) {
      if (clip.frames.reduce((total, frame) => total + frame.duration_ms, 0) > 120000)
        fail('INVALID_REQUEST', 'A character clip exceeds two minutes.');
      for (const frame of clip.frames)
        if (frame.x + frame.width > width || frame.y + frame.height > height)
          fail('INVALID_REQUEST', 'A sprite frame extends outside its image.');
    }
    const digest = hash(canonical({ label: p.label, image: hash(bytes), clips: p.clips }));
    const existing = this.db
      .prepare('SELECT content_hash FROM character_assets WHERE id=?')
      .get(p.id);
    if (existing) {
      if (existing.content_hash !== digest)
        fail(
          'IDEMPOTENCY_CONFLICT',
          'Character ID already identifies different immutable content.',
        );
      return this.get(p.id);
    }
    this.db
      .prepare('INSERT INTO character_assets VALUES(?,?,?,?,?,?,?,?,NULL)')
      .run(
        p.id,
        p.label,
        digest,
        bytes,
        width,
        height,
        JSON.stringify(p.clips),
        new Date().toISOString(),
      );
    return this.get(p.id);
  }
  get(assetId: string) {
    id.parse(assetId);
    const row = this.db
      .prepare(
        'SELECT id,label,content_hash,width,height,clips_json,created_at,archived_at,length(image) AS bytes FROM character_assets WHERE id=?',
      )
      .get(assetId);
    if (!row) fail('NOT_FOUND', 'Character asset not found.');
    return {
      id: String(row.id),
      label: String(row.label),
      hash: String(row.content_hash),
      width: Number(row.width),
      height: Number(row.height),
      bytes: Number(row.bytes),
      mime_type: 'image/png' as const,
      clips: JSON.parse(String(row.clips_json)) as z.infer<typeof characterImport>['clips'],
      created_at: String(row.created_at),
      archived_at: row.archived_at === null ? null : String(row.archived_at),
      available: row.archived_at === null,
      asset_url: '/api/v1/character-assets/' + assetId,
    };
  }
  optional(assetId?: string) {
    return assetId && this.db.prepare('SELECT 1 FROM character_assets WHERE id=?').get(assetId)
      ? this.get(assetId)
      : null;
  }
  list(includeArchived = false) {
    return this.db
      .prepare(
        'SELECT id FROM character_assets' +
          (includeArchived ? '' : ' WHERE archived_at IS NULL') +
          ' ORDER BY created_at DESC,id LIMIT 1000',
      )
      .all()
      .map((row) => this.get(String(row.id)));
  }
  archive(assetId: string, expectedHash: string) {
    const asset = this.get(assetId);
    if (asset.hash !== expectedHash) fail('VERSION_CONFLICT', 'Character asset hash changed.');
    this.db
      .prepare('UPDATE character_assets SET archived_at=COALESCE(archived_at,?) WHERE id=?')
      .run(new Date().toISOString(), assetId);
    return this.get(assetId);
  }
  read(assetId: string) {
    const info = this.get(assetId);
    if (!info.available) fail('NOT_FOUND', 'Character asset is archived.');
    const bytes = Buffer.from(
      this.db.prepare('SELECT image FROM character_assets WHERE id=?').get(assetId)!
        .image as Uint8Array,
    );
    if (hash(canonical({ label: info.label, image: hash(bytes), clips: info.clips })) !== info.hash)
      fail('VERSION_CONFLICT', 'Stored character asset integrity failed.');
    return { info, bytes };
  }
}
