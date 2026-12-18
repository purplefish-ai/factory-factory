import { describe, expect, it } from 'vitest';
import { hasNoCodeProjects, isChiefOfStaffKind, pinChiefOfStaffFirst } from './project-kind';

const code = (slug: string) => ({ slug, kind: 'CODE' });
const chief = { slug: 'chief-of-staff', kind: 'CHIEF_OF_STAFF' };

describe('project kind helpers', () => {
  it('recognises only the Chief of Staff kind', () => {
    expect(isChiefOfStaffKind('CHIEF_OF_STAFF')).toBe(true);
    expect(isChiefOfStaffKind('CODE')).toBe(false);
    expect(isChiefOfStaffKind(undefined)).toBe(false);
  });

  it('pins the Chief of Staff first and keeps the rest in server order', () => {
    const list = [code('b'), code('a'), chief, code('c')];
    expect(pinChiefOfStaffFirst(list).map((project) => project.slug)).toEqual([
      'chief-of-staff',
      'b',
      'a',
      'c',
    ]);
  });

  it('returns the same list when there is no Chief of Staff project', () => {
    const list = [code('a'), { slug: 'legacy', kind: undefined }];
    expect(pinChiefOfStaffFirst(list)).toBe(list);
  });

  it('treats a list with only the Chief of Staff as having no code projects', () => {
    expect(hasNoCodeProjects(undefined)).toBeUndefined();
    expect(hasNoCodeProjects([])).toBe(true);
    expect(hasNoCodeProjects([chief])).toBe(true);
    expect(hasNoCodeProjects([chief, code('a')])).toBe(false);
  });
});
