/**
 * SillyTavern's image metadata index (src/endpoints/image-metadata.js): `image-metadata.json` in the user's folder,
 * each image's hash, aspect ratio, animation, average color and virtual folders by its path from the folder, made
 * when asked for and kept while the file's time stays the same; and the virtual folders of the background
 * gallery. ST reads images with image-size and Jimp; this reads them with sharp.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import writeFileAtomic from 'write-file-atomic';

export const METADATA_FILE = 'image-metadata.json';

export interface ImageMetadata {
  hash?: string;
  aspectRatio?: number;
  isAnimated?: boolean;
  dominantColor?: string;
  folderIds: string[];
  addedTimestamp?: number;
  thumbnailResolution?: number;
  mtime?: number;
}
export interface MetadataFolder { id: string; name: string; thumbnailFile: string }
export interface MetadataIndex { version: number; images: Record<string, ImageMetadata>; folders: MetadataFolder[] }
export type ThumbnailType = 'bg' | 'avatar' | 'persona';

/** ST's thumbnail dimensions (config.yaml thumbnails.dimensions defaults) */
const THUMBNAIL_DIMENSIONS: Record<ThumbnailType, [number, number]> = { bg: [160, 90], avatar: [96, 144], persona: [96, 144] };
/** ST getThumbnailResolution */
export const thumbnailResolution = (type: unknown): number => {
  const dims = THUMBNAIL_DIMENSIONS[type as ThumbnailType];
  return dims ? dims[0] * dims[1] : 0;
};

/** ST isPathUnderParent */
const isPathUnderParent = (parent: string, child: string) => {
  const rel = path.relative(path.normalize(parent), path.normalize(child));
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** ST generateImageMetadata: what the index keeps of one image; throws when it is not an image. */
export async function generateImageMetadata(filePath: string, type: unknown): Promise<ImageMetadata> {
  const buffer = await fs.readFile(filePath);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const meta = await sharp(buffer, { animated: true }).metadata();
  const width = meta.width, height = meta.pageHeight ?? meta.height;
  if (!width || !height) throw new Error('Could not determine image dimensions.');
  const head = buffer.subarray(0, 200);
  // ST: a GIF counts as animated; a PNG with an acTL chunk, a WebP with ANIM or ANMF
  const isAnimated = meta.format === 'gif' ? true : meta.format === 'png' ? head.includes('acTL') : meta.format === 'webp' ? head.includes('ANIM') || head.includes('ANMF') : false;
  let dominantColor = '#808080';
  if (!isAnimated) {
    try {
      const { data } = await sharp(buffer).resize(1, 1, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      dominantColor = `#${[...data.subarray(0, 3)].map(c => c.toString(16).padStart(2, '0')).join('')}`;
    } catch (error) {
      console.warn('[ImageMetadata] Failed to calculate average color:', (error as Error).message);
    }
  }
  let addedTimestamp: number;
  try {
    const stats = await fs.stat(filePath);
    addedTimestamp = Math.floor(stats.birthtimeMs || stats.mtimeMs);
  } catch {
    addedTimestamp = Date.now();
  }
  return { hash, aspectRatio: parseFloat((width / height).toFixed(4)), isAnimated, dominantColor, folderIds: [], addedTimestamp, thumbnailResolution: thumbnailResolution(type) };
}

/** ST readMetadataIndex: the index, or an empty one. */
export async function readMetadataIndex(root: string): Promise<MetadataIndex> {
  try {
    return JSON.parse(await fs.readFile(path.join(root, METADATA_FILE), 'utf8'));
  } catch {
    return { version: 1, images: {}, folders: [] };
  }
}

export async function writeMetadataIndex(root: string, index: MetadataIndex): Promise<void> {
  await writeFileAtomic(path.join(root, METADATA_FILE), JSON.stringify(index, null, 4), 'utf8');
}

const posix = (p: string) => p.replaceAll(path.sep, path.posix.sep);

/** ST getOrGenerateMetadataBatch: each image's metadata, made again where the file changed. */
export async function getOrGenerateMetadataBatch(root: string, relativePaths: string[], type: unknown): Promise<{ results: Record<string, ImageMetadata>; generatedCount: number }> {
  const results: Record<string, ImageMetadata> = {};
  const index = await readMetadataIndex(root);
  let modified = false, generatedCount = 0;
  for (const relativePath of relativePaths) {
    const key = posix(relativePath);
    let stats;
    try {
      stats = await fs.stat(path.join(root, relativePath));
    } catch {
      continue;
    }
    const cached = index.images[key];
    if (cached && cached.mtime === stats.mtimeMs) {
      results[relativePath] = cached;
      continue;
    }
    try {
      const metadata = await generateImageMetadata(path.join(root, relativePath), type);
      metadata.mtime = stats.mtimeMs;
      if (cached?.folderIds) metadata.folderIds = cached.folderIds;
      index.images[key] = metadata;
      results[relativePath] = metadata;
      modified = true;
      generatedCount++;
    } catch (error) {
      console.warn(`[ImageMetadata] Failed to generate metadata for ${relativePath}:`, (error as Error).message);
    }
  }
  if (modified) await writeMetadataIndex(root, index);
  return { results, generatedCount };
}

/** ST removeMetadata: an image's entry goes, and folders that showed it lose their picture. */
export async function removeMetadata(root: string, relativePath: string): Promise<void> {
  const key = posix(relativePath);
  const index = await readMetadataIndex(root);
  if (!index.images[key]) return;
  delete index.images[key];
  const name = path.posix.basename(key);
  for (const folder of Array.isArray(index.folders) ? index.folders : []) if (folder.thumbnailFile === name) folder.thumbnailFile = '';
  await writeMetadataIndex(root, index);
}

/** ST renameMetadata: an image's entry under its new path (throws when it has none). */
export async function renameMetadata(root: string, oldPath: string, newPath: string): Promise<ImageMetadata> {
  const from = posix(oldPath), to = posix(newPath);
  const index = await readMetadataIndex(root);
  const data = index.images[from];
  if (!data) throw new Error(`Image '${oldPath}' not found in metadata.`);
  delete index.images[from];
  index.images[to] = data;
  const oldName = path.posix.basename(from), newName = path.posix.basename(to);
  if (oldName !== newName) for (const folder of Array.isArray(index.folders) ? index.folders : []) if (folder.thumbnailFile === oldName) folder.thumbnailFile = newName;
  await writeMetadataIndex(root, index);
  return data;
}

/** ST cleanupOrphanedMetadata: the entries whose files are gone (or outside the folder) are removed and returned. */
export async function cleanupOrphanedMetadata(root: string): Promise<string[]> {
  const index = await readMetadataIndex(root);
  const orphaned: string[] = [];
  for (const relativePath of Object.keys(index.images)) {
    const full = path.resolve(root, relativePath);
    const gone = !isPathUnderParent(root, full) || await fs.access(full).then(() => false, () => true);
    if (gone) { orphaned.push(relativePath); delete index.images[relativePath]; }
  }
  if (orphaned.length) await writeMetadataIndex(root, index);
  return orphaned;
}

export async function createFolder(root: string, name: string): Promise<MetadataFolder> {
  const index = await readMetadataIndex(root);
  const folder = { id: crypto.randomUUID(), name, thumbnailFile: '' };
  index.folders.push(folder);
  await writeMetadataIndex(root, index);
  return folder;
}

export async function setFolderThumbnailsBatch(root: string, updates: Array<{ id: string; thumbnailFile: string }>): Promise<void> {
  const index = await readMetadataIndex(root);
  for (const { id, thumbnailFile } of updates) {
    const folder = index.folders.find(f => f.id === id);
    if (folder) folder.thumbnailFile = thumbnailFile;
  }
  await writeMetadataIndex(root, index);
}

export async function updateFolder(root: string, folderId: string, updates: { name?: string; thumbnailFile?: string }): Promise<MetadataFolder> {
  const index = await readMetadataIndex(root);
  const folder = index.folders.find(f => f.id === folderId);
  if (!folder) throw new Error(`Folder '${folderId}' not found.`);
  if (updates.name !== undefined) folder.name = updates.name;
  if (updates.thumbnailFile !== undefined) folder.thumbnailFile = updates.thumbnailFile;
  await writeMetadataIndex(root, index);
  return folder;
}

export async function deleteFolder(root: string, folderId: string): Promise<void> {
  const index = await readMetadataIndex(root);
  const at = index.folders.findIndex(f => f.id === folderId);
  if (at === -1) throw new Error(`Folder '${folderId}' not found.`);
  index.folders.splice(at, 1);
  for (const meta of Object.values(index.images)) {
    const i = Array.isArray(meta.folderIds) ? meta.folderIds.indexOf(folderId) : -1;
    if (i !== -1) meta.folderIds.splice(i, 1);
  }
  await writeMetadataIndex(root, index);
}

/** ST assignImagesToFolder: backgrounds only; a missing file is skipped, one without metadata gets a stub entry. */
export async function assignImagesToFolder(root: string, folderId: string, relativePaths: string[]): Promise<void> {
  const index = await readMetadataIndex(root);
  if (!index.folders.some(f => f.id === folderId)) throw new Error(`Folder '${folderId}' not found.`);
  for (const rp of relativePaths) {
    const key = posix(String(rp));
    const normalized = path.posix.normalize(key);
    if (!normalized.startsWith('backgrounds/') || normalized.split('/').some(seg => seg === '..')) throw new Error(`Invalid background path: '${key}'`);
    if (await fs.access(path.join(root, normalized)).then(() => false, () => true)) {
      console.warn(`[ImageMetadata] Skipping missing background file: '${key}'`);
      continue;
    }
    const meta = (index.images[normalized] ??= { folderIds: [] });
    if (!Array.isArray(meta.folderIds)) meta.folderIds = [];
    if (!meta.folderIds.includes(folderId)) meta.folderIds.push(folderId);
  }
  await writeMetadataIndex(root, index);
}

export async function unassignImagesFromFolder(root: string, folderId: string, relativePaths: string[]): Promise<void> {
  const index = await readMetadataIndex(root);
  for (const rp of relativePaths) {
    const meta = index.images[posix(String(rp))];
    const i = meta && Array.isArray(meta.folderIds) ? meta.folderIds.indexOf(folderId) : -1;
    if (i !== -1) meta.folderIds.splice(i, 1);
  }
  await writeMetadataIndex(root, index);
}

/** ST's check that a path from the request stays in the user's folder. */
export function underRoot(root: string, relativePath: string): boolean {
  return isPathUnderParent(root, path.resolve(root, relativePath));
}
