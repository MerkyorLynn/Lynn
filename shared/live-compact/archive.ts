import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const digest = (input: string) => createHash("sha256").update(input).digest("hex");
export const estimate = (text: string) => Math.ceil(Buffer.byteLength(text) / 3);
export type Item = { target: string; text: string; catalog?: string; children?: string[] };

function ensurePrivate(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error("Unsafe archive directory");
  if (process.platform !== "win32" && (st.mode & 0o077)) fs.chmodSync(dir, 0o700);
}

function read(file: string) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > 64 * 1024 * 1024) throw Error("Invalid archive file");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (st.dev !== opened.dev || st.ino !== opened.ino || opened.nlink !== 1) throw Error("Archive changed");
    return fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
}

function write(file: string, body: string) {
  if (Buffer.byteLength(body) > 64 * 1024 * 1024) throw Error("Live Compact archive item too large");
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// Each root belongs to one session. Paths are never taken from model arguments.
export class Archive {
  private revision = "";
  private readonly verified = new Map<string, string>();
  private identity(file: string) {
    const s = fs.lstatSync(file, { bigint: true });
    if (!s.isFile() || s.nlink !== 1n) throw Error("Invalid archive file");
    return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join("/");
  }
  verify(target: string) {
    const file = this.file(digest(target) + ".json");
    if (this.verified.get(target) !== this.identity(file)) this.get(target);
  }
  constructor(readonly root: string) {}
  private file(name: string) {
    ensurePrivate(this.root);
    return path.join(this.root, name);
  }
  load<T>(): T | null {
    const file = path.join(this.root, "projection.json");
    if (!fs.existsSync(file)) return null;
    const body = read(this.file("projection.json"));
    const { state, checksum } = JSON.parse(body);
    if (checksum !== digest(JSON.stringify(state))) throw Error("Invalid projection checksum");
    this.revision = digest(body);
    return state as T;
  }
  commit(state: unknown) {
    const file = this.file("projection.json");
    const lock = file + ".lock";
    const fd = fs.openSync(lock, "wx", 0o600);
    const tmp = file + "." + randomUUID();
    try {
      if ((fs.existsSync(file) ? digest(read(file)) : "") !== this.revision) throw Error("Stale session projection");
      const body = JSON.stringify({ state, checksum: digest(JSON.stringify(state)) });
      write(tmp, body);
      fs.renameSync(tmp, file);
      this.revision = digest(body);
    } finally {
      fs.closeSync(fd);
      fs.rmSync(lock, { force: true });
      fs.rmSync(tmp, { force: true });
    }
  }
  save(item: Item) {
    const file = this.file(digest(item.target) + ".json");
    const json = JSON.stringify(item);
    const body = JSON.stringify({ item, bytes: Buffer.byteLength(item.text), sha256: digest(json) });
    if (!fs.existsSync(file)) write(file, body);
    if (JSON.stringify(this.get(item.target)) !== json) throw Error("Archive ID conflict");
  }
  get(target: string): Item {
    const file = this.file(digest(target) + ".json");
    const before = this.identity(file);
    const { item, bytes, sha256 } = JSON.parse(read(file));
    if (item.target !== target || Buffer.byteLength(item.text) !== bytes || digest(JSON.stringify(item)) !== sha256)
      throw Error("Unavailable or damaged session archive");
    if (this.identity(file) !== before) throw Error("Archive changed during verification");
    this.verified.set(target, before);
    return item;
  }
}
