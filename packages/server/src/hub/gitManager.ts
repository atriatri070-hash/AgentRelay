import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitDiffFile, GitDiffResponse } from '@agent-relay/shared';

const execFileAsync = promisify(execFile);

export interface GitSnapshotRecord {
  snapshotId: string;
  ref: string;
  branch?: string;
  message: string;
  createdAt: string;
}

export class GitManager {
  private readonly gitTimeoutMs = 10_000;
  private readonly maxDiffBytes = 120_000;

  private async runGit(
    workspacePath: string,
    args: string[],
  ): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('git', args, {
        cwd: workspacePath,
        timeout: this.gitTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
    } catch (err) {
      const error = err as { stdout?: string; stderr?: string; message?: string };
      return {
        ok: false,
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? error.message ?? '',
      };
    }
  }

  public async isGitRepo(workspacePath: string): Promise<boolean> {
    if (!fs.existsSync(workspacePath)) return false;
    const res = await this.runGit(workspacePath, ['rev-parse', '--is-inside-work-tree']);
    return res.ok && res.stdout.trim() === 'true';
  }

  public async getBranch(workspacePath: string): Promise<string | undefined> {
    if (!(await this.isGitRepo(workspacePath))) return undefined;
    const headRes = await this.runGit(workspacePath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (headRes.ok && headRes.stdout.trim()) {
      return headRes.stdout.trim();
    }
    const symRes = await this.runGit(workspacePath, ['symbolic-ref', '--short', 'HEAD']);
    return symRes.ok && symRes.stdout.trim() ? symRes.stdout.trim() : undefined;
  }

  public async getDiffStatSummary(workspacePath: string): Promise<string> {
    if (!(await this.isGitRepo(workspacePath))) {
      return '(非 Git 仓库)';
    }
    const statRes = await this.runGit(workspacePath, ['diff', '--stat']);
    const statusRes = await this.runGit(workspacePath, ['status', '--short']);
    const combined = [statRes.stdout.trim(), statusRes.stdout.trim()].filter(Boolean).join('\n');
    return combined || '(工作区干净，暂无 Git 变更)';
  }

  public async getDiff(workspacePath: string): Promise<GitDiffResponse> {
    const isRepo = await this.isGitRepo(workspacePath);
    if (!isRepo) {
      return {
        isGitRepo: false,
        clean: true,
        files: [],
        rawDiff: '',
      };
    }

    const branch = await this.getBranch(workspacePath);
    const statusRes = await this.runGit(workspacePath, ['status', '--porcelain']);
    const hasHead = (await this.runGit(workspacePath, ['rev-parse', '--verify', 'HEAD'])).ok;

    const numstatArgs = hasHead ? ['diff', '--numstat', 'HEAD'] : ['diff', '--numstat'];
    const numstatRes = await this.runGit(workspacePath, numstatArgs);

    const numstatMap = new Map<string, { additions: number; deletions: number }>();
    for (const line of numstatRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length >= 3) {
        const additions = Number.parseInt(parts[0], 10) || 0;
        const deletions = Number.parseInt(parts[1], 10) || 0;
        const filePath = parts.slice(2).join('\t');
        numstatMap.set(filePath, { additions, deletions });
      }
    }

    const files: GitDiffFile[] = [];
    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const code = line.slice(0, 2).trim() || 'M';
      let filePath = line.slice(3).trim();
      if (filePath.includes(' -> ')) {
        filePath = filePath.split(' -> ').pop() ?? filePath;
      }
      const stats = numstatMap.get(filePath) ?? { additions: 0, deletions: 0 };
      files.push({
        path: filePath,
        status: code,
        additions: stats.additions,
        deletions: stats.deletions,
      });
    }

    const diffArgs = hasHead ? ['diff', 'HEAD'] : ['diff'];
    const diffRes = await this.runGit(workspacePath, diffArgs);
    let rawDiff = diffRes.stdout;
    if (rawDiff.length > this.maxDiffBytes) {
      rawDiff = `${rawDiff.slice(0, this.maxDiffBytes)}\n\n... [Diff 已截断，超过 ${this.maxDiffBytes} 字符]`;
    }

    const lastSnapshot = this.readLastSnapshot(workspacePath)?.snapshotId;

    return {
      isGitRepo: true,
      branch,
      clean: files.length === 0,
      files,
      rawDiff,
      lastSnapshot,
    };
  }

  public async createSnapshot(
    workspacePath: string,
    label?: string,
  ): Promise<GitSnapshotRecord> {
    const isRepo = await this.isGitRepo(workspacePath);
    if (!isRepo) {
      throw new Error('当前工作区不是 Git 仓库，无法创建 Git 快照');
    }

    const branch = await this.getBranch(workspacePath);
    const stashCreate = await this.runGit(workspacePath, ['stash', 'create', label || 'agent-relay-snapshot']);
    let ref = stashCreate.stdout.trim();

    if (!ref) {
      // Working tree has no tracked diffs; fallback to HEAD commit
      const head = await this.runGit(workspacePath, ['rev-parse', '--short', 'HEAD']);
      ref = head.ok && head.stdout.trim() ? head.stdout.trim() : 'UNBORN_HEAD';
    } else {
      ref = ref.slice(0, 12);
    }

    const record: GitSnapshotRecord = {
      snapshotId: `snap_${Date.now()}`,
      ref,
      branch,
      message: label?.trim() || `AgentRelay 轻量快照 (${branch ?? 'detached'})`,
      createdAt: new Date().toISOString(),
    };

    const hubDir = path.join(path.resolve(workspacePath), '.agent-hub');
    if (fs.existsSync(hubDir)) {
      const snapFile = path.join(hubDir, 'snapshots.json');
      let list: GitSnapshotRecord[] = [];
      if (fs.existsSync(snapFile)) {
        try {
          list = JSON.parse(fs.readFileSync(snapFile, 'utf8')) as GitSnapshotRecord[];
        } catch {
          list = [];
        }
      }
      list.unshift(record);
      fs.writeFileSync(snapFile, JSON.stringify(list.slice(0, 30), null, 2), 'utf8');
    }

    return record;
  }

  public readLastSnapshot(workspacePath: string): GitSnapshotRecord | undefined {
    const snapFile = path.join(path.resolve(workspacePath), '.agent-hub', 'snapshots.json');
    if (!fs.existsSync(snapFile)) return undefined;
    try {
      const list = JSON.parse(fs.readFileSync(snapFile, 'utf8')) as GitSnapshotRecord[];
      return Array.isArray(list) ? list[0] : undefined;
    } catch {
      return undefined;
    }
  }
}
