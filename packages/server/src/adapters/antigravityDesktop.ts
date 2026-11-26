import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

type DesktopPreparation = { status: 'prefilled' | 'manual'; message: string; canConfirmWorkspace?: boolean };

const instructions: Record<string, string> = {
  project: '请在 Antigravity 中打开相同的本地项目，再粘贴待命指令。',
  project_local: '请在 Antigravity 中选择「This Computer」和当前项目。',
  project_select: '请在 Antigravity 中打开项目选择器并选择当前项目。',
  project_menu: '请在 Antigravity 的项目菜单中选择当前项目。',
  project_new: '请在 Antigravity 中为当前工作区新建一个本地项目。',
  project_folder: '请在 Antigravity 的项目窗口中添加当前工作区。',
  project_picker: '请在 Antigravity 的文件夹选择窗口中选择当前工作区。',
  project_path: '请在 Antigravity 的文件夹选择窗口中确认工作区路径。',
  project_confirm: '请在 Antigravity 中确认当前项目或处理工作区提示。',
  draft: 'Antigravity 已有一份草稿。可在新会话中粘贴待命指令。',
  input: '请打开 Antigravity 的代理会话，并将待命指令粘贴到消息框。',
  window: '请完成 Antigravity 的启动或登录，再在目标项目中打开会话。',
};
const manual = { status: 'manual', message: '自动填写未完成。请检查 Antigravity 窗口，或复制待命指令手动填写。' } as const;
const execFileAsync = promisify(execFile);
const projectIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export async function prepareAntigravityDesktop(
  repoRoot: string,
  dataDir: string,
  workspacePath: string,
  prompt: string,
  confirmWorkspace = false,
): Promise<DesktopPreparation> {
  if (process.platform !== 'win32') {
    return { status: 'manual', message: '可在 Antigravity 中打开当前项目并手动粘贴待命指令。自动填写适用于 Windows。' };
  }

  const executable = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity', 'Antigravity.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Antigravity', 'Antigravity.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Antigravity', 'Antigravity.exe'),
  ].find((candidate) => candidate && isFile(candidate));
  if (!executable) {
    return { status: 'manual', message: '未在常用安装位置找到 Antigravity。打开桌面端后可手动粘贴待命指令。' };
  }

  const windowsDir = process.env.SystemRoot || process.env.WINDIR;
  if (!windowsDir) return manual;

  const framework = ['Framework64', 'Framework']
    .map((folder) => path.join(windowsDir, 'Microsoft.NET', folder, 'v4.0.30319'))
    .find((folder) => isFile(path.join(folder, 'csc.exe')));
  if (!framework) return manual;

  let scratchDir: string | undefined;
  try {
    const workspaceKey = createHash('sha256').update(workspacePath.toLowerCase()).digest('hex');
    const bindingPath = path.join(dataDir, 'antigravity-project-' + workspaceKey);
    const binding = (await fs.promises.readFile(bindingPath, 'utf8').catch(() => '')).trim();
    const source = path.join(repoRoot, 'packages', 'server', 'desktop', 'AntigravityStandby.cs');
    scratchDir = await fs.promises.mkdtemp(path.join(path.resolve(dataDir), 'desktop-helper-'));
    const helper = path.join(scratchDir, 'AntigravityStandby.exe');
    await execFileAsync(path.join(framework, 'csc.exe'), [
      '/nologo', '/target:exe', '/out:' + helper,
      ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map((assembly) =>
        '/reference:' + path.join(framework, 'WPF', assembly + '.dll')),
      '/reference:' + path.join(framework, 'System.Windows.Forms.dll'),
      source,
    ], { windowsHide: true, timeout: 8000 });

    const input = [executable, workspacePath, prompt, projectIdPattern.test(binding) ? binding : '', confirmWorkspace ? 'yes' : 'no']
      .map((value) => Buffer.from(value).toString('base64')).join('\n');
    const result = await new Promise<string>((resolve) => {
      const child = spawn(helper, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        signal: AbortSignal.timeout(32_000),
      });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-256); });
      child.stdin.on('error', () => undefined);
      child.on('error', () => undefined);
      child.once('close', (code) => resolve(code === 0 ? stdout.trim() : 'unavailable'));
      child.stdin.end(input, 'utf8');
    });
    const [status, projectId] = result.split(' ');
    if (projectId && projectIdPattern.test(projectId)) {
      await fs.promises.writeFile(bindingPath, projectId, 'utf8').catch(() => undefined);
    }
    if (status === 'prefilled') {
      return { status: 'prefilled', message: '待命指令已填入 Antigravity。确认模型后发送，等待待命端上线。' };
    }
    if (status === 'project_unverified') {
      return {
        status: 'manual',
        message: '请在 Antigravity 的新会话中选择与 AgentRelay 相同的本地项目，然后确认工作区并重试。',
        canConfirmWorkspace: true,
      };
    }
    return { status: 'manual', message: instructions[status] ?? manual.message };
  } catch {
    return manual;
  } finally {
    if (scratchDir) await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
