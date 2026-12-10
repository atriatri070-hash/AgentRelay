import fs from 'node:fs';
import path from 'node:path';

export function resolveSafePath(baseDir: string, relativePath: string): string {
  if (!relativePath || typeof relativePath !== 'string') {
    throw new Error('文件路径不能为空');
  }
  if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) {
    throw new Error(`禁止使用绝对路径: ${relativePath}`);
  }
  const base = path.resolve(baseDir);
  const target = path.resolve(base, relativePath);
  const relative = path.relative(base, target);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`检测到非法路径穿越: ${relativePath}`);
  }
  let entry = base;
  for (const segment of relative.split(path.sep)) {
    entry = path.join(entry, segment);
    if (fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('文件及父目录不能使用符号链接');
    }
  }
  return target;
}
