/**
 * A user's data (`data/<handle>`, `data/default-user` for the one user), a SillyTavern user directory. SillyTavern's
 * characters, world books and presets show through, read-only: changing one saves a copy here that
 * shadows SillyTavern's file of the same name, and deleting or renaming one only hides it here.
 * Everything else (chats, groups, persona avatars, backgrounds, quick replies, themes) is myTavern's
 * alone, including the chats with SillyTavern's characters.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PathError, STData, safeJoin, sanitizeFileName } from './stdata';
import type { Character, Preset, WorldBook } from '../core/st/types';

type Layered = 'characters' | 'worlds' | 'presets';
const DIRS: Record<Layered, string> = { characters: 'characters', worlds: 'worlds', presets: 'OpenAI Settings' };

export class Library extends STData {
  /** SillyTavern's user data directory, never written */
  readonly source: STData;
  private hiddenFile: string;
  /** SillyTavern items deleted or renamed here: card file names, world and preset names */
  private hidden: Partial<Record<Layered, string[]>> = {};

  constructor(root: string, backupRoot: string | undefined, stRoot: string) {
    super(root, backupRoot);
    this.source = new STData(stRoot);
    fs.mkdirSync(this.dir('characters'), { recursive: true });
    this.hiddenFile = this.dir('hidden.json');
    try {
      this.hidden = JSON.parse(fs.readFileSync(this.hiddenFile, 'utf8'));
    } catch { /* nothing hidden yet */ }
  }

  private async hide(kind: Layered, name: string): Promise<void> {
    const list = (this.hidden[kind] ??= []);
    if (list.includes(name)) return;
    list.push(name);
    await fsp.writeFile(this.hiddenFile, JSON.stringify(this.hidden, null, 2));
  }

  /** SillyTavern's file `file` of a kind, when it shows through. */
  private theirs(kind: Layered, file: string): string | null {
    if (!this.source.available) return null;
    const name = kind === 'characters' ? file : file.replace(/\.json$/, '');
    if (this.hidden[kind]?.includes(name)) return null;
    const full = safeJoin(this.source.dir(DIRS[kind]), file);
    return fs.existsSync(full) ? full : null;
  }

  private own(kind: Layered, file: string): string {
    return safeJoin(this.dir(DIRS[kind]), file);
  }

  /** Copy SillyTavern's file here before it changes. */
  private async adopt(kind: Layered, file: string): Promise<void> {
    const own = this.own(kind, file);
    if (fs.existsSync(own)) return;
    const theirs = this.theirs(kind, file);
    if (!theirs) throw new PathError(`"${file}" not found`);
    await fsp.mkdir(path.dirname(own), { recursive: true });
    await fsp.copyFile(theirs, own);
  }

  /** Remove an item: myTavern's copy is deleted (`remove`), SillyTavern's file only hidden. */
  private async removeLayered(kind: Layered, file: string, remove: () => Promise<void>): Promise<void> {
    const theirs = this.theirs(kind, file);
    if (fs.existsSync(this.own(kind, file))) await remove();
    else if (!theirs) throw new PathError(`"${file}" not found`);
    if (theirs) await this.hide(kind, kind === 'characters' ? file : file.replace(/\.json$/, ''));
  }

  private async renameLayered(kind: 'worlds' | 'presets', from: string, to: string, rename: () => Promise<string>): Promise<string> {
    const name = sanitizeFileName(to);
    if (name !== from && this.theirs(kind, `${name}.json`)) throw new PathError(`"${name}" already exists`);
    const theirs = this.theirs(kind, `${from}.json`);
    await this.adopt(kind, `${from}.json`);
    const result = await rename();
    if (theirs && result !== from) await this.hide(kind, from);
    return result;
  }

  private async names(kind: 'worlds' | 'presets', own: string[]): Promise<string[]> {
    const theirs = !this.source.available ? [] : kind === 'worlds' ? await this.source.listWorlds() : await this.source.listPresets();
    const visible = theirs.filter(name => !this.hidden[kind]?.includes(name));
    return [...new Set([...own, ...visible])].sort((a, b) => a.localeCompare(b));
  }

  // ---- characters --------------------------------------------------------

  protected override async characterFiles(): Promise<string[]> {
    const own = await super.characterFiles();
    if (!this.source.available) return own;
    const theirs = (await fsp.readdir(this.source.dir('characters'))).filter(f => f.toLowerCase().endsWith('.png') && !own.includes(f) && this.theirs('characters', f));
    return [...own, ...theirs];
  }

  override avatarPath(avatar: string): string {
    const own = super.avatarPath(avatar);
    return fs.existsSync(own) ? own : this.theirs('characters', avatar) ?? own;
  }

  override async saveCharacter(avatar: string, character: Character, options?: { backup?: boolean }): Promise<void> {
    await this.adopt('characters', avatar);
    return super.saveCharacter(avatar, character, options);
  }

  override async writeRawCard(name: string, card: any, image?: Buffer, options?: { backup?: boolean }): Promise<string> {
    const file = `${sanitizeFileName(name)}.png`;
    if (this.theirs('characters', file)) await this.adopt('characters', file);
    return super.writeRawCard(name, card, image, options);
  }

  override async replaceCharacterImage(avatar: string, image: Buffer, options?: { backup?: boolean }): Promise<void> {
    await this.adopt('characters', avatar);
    return super.replaceCharacterImage(avatar, image, options);
  }

  override async renameCharacter(avatar: string, name: string, renameMessages = false): Promise<string> {
    const theirs = this.theirs('characters', avatar);
    await this.adopt('characters', avatar);
    const next = await super.renameCharacter(avatar, name, renameMessages);
    if (theirs && next !== avatar) await this.hide('characters', avatar);
    return next;
  }

  override async deleteCharacter(avatar: string, deleteChats: boolean): Promise<void> {
    await this.removeLayered('characters', avatar, () => super.deleteCharacter(avatar, deleteChats));
    if (deleteChats) await this.deleteChats(avatar);
  }

  // ---- world info ------------------------------------------------------------

  override async listWorlds(): Promise<string[]> {
    return this.names('worlds', await super.listWorlds());
  }

  /** The file getWorld reads `name` from. */
  worldFile(name: string): string | null {
    const own = this.own('worlds', `${name}.json`);
    return fs.existsSync(own) ? own : this.theirs('worlds', `${name}.json`);
  }

  override async getWorld(name: string): Promise<WorldBook | null> {
    return (await super.getWorld(name)) ?? (this.theirs('worlds', `${name}.json`) ? this.source.getWorld(name) : null);
  }

  override async renameWorld(from: string, to: string): Promise<string> {
    return this.renameLayered('worlds', from, to, () => super.renameWorld(from, to));
  }

  override async deleteWorld(name: string): Promise<void> {
    return this.removeLayered('worlds', `${name}.json`, () => super.deleteWorld(name));
  }

  // ---- presets ------------------------------------------------------------------

  override async listPresets(): Promise<string[]> {
    return this.names('presets', await super.listPresets());
  }

  /** The file getPreset reads `name` from. */
  presetFile(name: string): string | null {
    const own = this.own('presets', `${name}.json`);
    return fs.existsSync(own) ? own : this.theirs('presets', `${name}.json`);
  }

  /**
   * The presets' names with the time and size of the files they are read from: it changes whenever what
   * allPresets returns can (the code that completes them aside), and costs no file reads.
   */
  async presetStamp(): Promise<string> {
    const stamps = await Promise.all((await this.listPresets()).map(async name => {
      const file = this.presetFile(name);
      const stat = file ? await fsp.stat(file).catch(() => null) : null;
      return `${name}|${file}|${stat?.mtimeMs}|${stat?.size}`;
    }));
    return stamps.join('\n');
  }

  override async getPreset(name: string): Promise<Preset | null> {
    return (await super.getPreset(name)) ?? (this.theirs('presets', `${name}.json`) ? this.source.getPreset(name) : null);
  }

  override async renamePreset(from: string, to: string): Promise<string> {
    return this.renameLayered('presets', from, to, () => super.renamePreset(from, to));
  }

  override async deletePreset(name: string): Promise<void> {
    return this.removeLayered('presets', `${name}.json`, () => super.deletePreset(name));
  }
}
