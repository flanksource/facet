import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

export interface RuntimeBuildGit {
  commit?: string;
  tag?: string;
  dirty: boolean;
}

export function isRuntimeBuildGit(value: unknown): value is RuntimeBuildGit {
  if (!value || typeof value !== 'object') return false;
  const { commit, tag, dirty } = value as Partial<RuntimeBuildGit>;
  return typeof dirty === 'boolean'
    && (commit === undefined || (typeof commit === 'string' && commit.length > 0))
    && (tag === undefined || (typeof tag === 'string' && tag.length > 0 && commit !== undefined));
}

export async function readBuildGit(project: string): Promise<RuntimeBuildGit | undefined> {
  const options = { cwd: project, env: { ...process.env, LC_ALL: 'C' } };
  let status: string;
  try {
    ({ stdout: status } = await run('git', ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal'], options));
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === 'ENOENT' || error.stderr?.startsWith('fatal: not a git repository')) return undefined;
    throw new Error(`Could not read Git state for ${project}`, { cause });
  }
  const lines = status.trimEnd().split('\n');
  const commit = lines.find(line => line.startsWith('# branch.oid '))?.slice('# branch.oid '.length);
  if (!commit) throw new Error(`Missing Git commit state for ${project}`);
  const dirty = lines.some(line => !line.startsWith('# '));
  if (commit === '(initial)') return { dirty };
  try {
    const { stdout } = await run('git', ['tag', '--points-at', commit, '--sort=-version:refname'], options);
    const [tag] = stdout.trimEnd().split('\n');
    return { commit, ...(tag && { tag }), dirty };
  } catch (cause) {
    throw new Error(`Could not read Git tags for ${commit} in ${project}`, { cause });
  }
}
