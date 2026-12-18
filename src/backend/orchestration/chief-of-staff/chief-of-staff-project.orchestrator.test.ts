import { describe, expect, it, vi } from 'vitest';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { Project } from '@prisma-gen/client';
import {
  CHIEF_OF_STAFF_PROJECT_NAME,
  type ChiefOfStaffProjectPorts,
  chiefOfStaffRepositoryParent,
  ensureChiefOfStaffProject,
} from './chief-of-staff-project.orchestrator';

const project = (name: string) =>
  unsafeCoerce<Project>({ id: 'cos', name, kind: 'CHIEF_OF_STAFF' });

function ports(
  destination: Partial<Awaited<ReturnType<ChiefOfStaffProjectPorts['inspectDestination']>>> = {}
) {
  const discard = vi.fn(async () => undefined);
  const value = {
    findChiefOfStaff: vi.fn(async (): Promise<Project | null> => null),
    repositoryParentDir: () => '/data',
    inspectDestination: vi.fn(async () => ({
      path: '/data/chief-of-staff',
      dirName: 'chief-of-staff',
      slug: 'chief-of-staff',
      exists: false,
      isEmpty: true,
      isGitRepository: false,
      ...destination,
    })),
    createRepository: vi.fn(async () => ({
      path: '/data/chief-of-staff',
      usedFallbackIdentity: false,
      discard,
    })),
    createProject: vi.fn(async () => project('Chief Of Staff')),
    renameProject: vi.fn(async (_id: string, name: string) => project(name)),
  } satisfies ChiefOfStaffProjectPorts;
  return { ...value, discard };
}

describe('ensureChiefOfStaffProject', () => {
  it('returns the existing project without touching the disk', async () => {
    const p = ports();
    p.findChiefOfStaff.mockResolvedValue(project(CHIEF_OF_STAFF_PROJECT_NAME));
    await expect(ensureChiefOfStaffProject(p)).resolves.toMatchObject({ id: 'cos' });
    expect(p.inspectDestination).not.toHaveBeenCalled();
    expect(p.createRepository).not.toHaveBeenCalled();
  });

  it('creates the repository in the data directory and a named Chief of Staff project', async () => {
    const p = ports();
    const created = await ensureChiefOfStaffProject(p);
    expect(p.createRepository).toHaveBeenCalledWith('/data', 'chief-of-staff');
    expect(p.createProject).toHaveBeenCalledWith({
      repoPath: '/data/chief-of-staff',
      kind: 'CHIEF_OF_STAFF',
    });
    expect(p.renameProject).toHaveBeenCalledWith('cos', CHIEF_OF_STAFF_PROJECT_NAME);
    expect(created.name).toBe(CHIEF_OF_STAFF_PROJECT_NAME);
  });

  it('adopts a repository left by an earlier attempt', async () => {
    const p = ports({ exists: true, isEmpty: false, isGitRepository: true });
    await ensureChiefOfStaffProject(p);
    expect(p.createRepository).not.toHaveBeenCalled();
    expect(p.createProject).toHaveBeenCalledWith({
      repoPath: '/data/chief-of-staff',
      kind: 'CHIEF_OF_STAFF',
    });
  });

  it('never removes an adopted repository when the project row cannot be written', async () => {
    const p = ports({ exists: true, isEmpty: false, isGitRepository: true });
    p.createProject.mockRejectedValue(new Error('database is locked'));
    await expect(ensureChiefOfStaffProject(p)).rejects.toThrow('database is locked');
    expect(p.discard).not.toHaveBeenCalled();
  });

  it('refuses a folder with other content and never writes into it', async () => {
    const p = ports({ exists: true, isEmpty: false, isGitRepository: false });
    await expect(ensureChiefOfStaffProject(p)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(p.createRepository).not.toHaveBeenCalled();
    expect(p.createProject).not.toHaveBeenCalled();
  });

  it('removes a repository it created when the project row cannot be written', async () => {
    const p = ports();
    p.createProject.mockRejectedValue(new Error('database is locked'));
    await expect(ensureChiefOfStaffProject(p)).rejects.toThrow('database is locked');
    expect(p.discard).toHaveBeenCalledOnce();
  });
});

describe('chiefOfStaffRepositoryParent', () => {
  const config = (root: string | null) => ({
    getBaseDir: () => '/data',
    getProjectRoot: () => root,
  });

  it('uses the data directory without a project root or when it lies inside the root', () => {
    const check = vi.fn(() => ({ valid: true }));
    expect(chiefOfStaffRepositoryParent(config(null), check)).toBe('/data');
    expect(check).not.toHaveBeenCalled();
    expect(chiefOfStaffRepositoryParent(config('/'), check)).toBe('/data');
    expect(check).toHaveBeenCalledWith('/data/chief-of-staff');
  });

  it('moves into the project root when the data directory lies outside it', () => {
    expect(chiefOfStaffRepositoryParent(config('/projects'), () => ({ valid: false }))).toBe(
      '/projects/.factory-factory'
    );
  });
});
