/**
 * The slug a project gets from a directory name or a typed project name:
 * lowercase, anything outside `[a-z0-9-]` becomes `-`, runs collapse and the
 * ends are trimmed. One rule, so a new project's folder, its preview and its
 * slug cannot drift apart. Empty when the name has no letters or digits.
 */
export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
