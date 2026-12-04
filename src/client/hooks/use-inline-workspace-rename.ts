import { useLayoutEffect, useRef, useState } from 'react';
import { useLatestRef } from '@/client/hooks/use-stable-callback';

interface RenameIdentity {
  workspaceId: string;
  projectId: string;
}

/** The editor of one visit to a workspace, with its re-entry guards. */
interface RenameOwner {
  identity: RenameIdentity;
  editing: boolean;
  saving: boolean;
}

/** Own an inline edit and its entire save, including cache reconciliation. */
export function useInlineWorkspaceRename({
  workspaceId,
  projectId,
  name,
  onRename,
}: {
  workspaceId: string;
  projectId: string;
  name: string;
  onRename?: (workspaceId: string, name: string) => Promise<void>;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(name);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Another workspace or project starts closed, in the same render. Each visit
  // gets a new identity, so navigation, including A/B/A, gives the new editor
  // a different owner.
  const [identity, setIdentity] = useState<RenameIdentity>({ workspaceId, projectId });
  if (identity.workspaceId !== workspaceId || identity.projectId !== projectId) {
    setIdentity({ workspaceId, projectId });
    setIsEditing(false);
    setIsSaving(false);
  }
  const committedIdentity = useLatestRef(identity);
  const ownerRef = useRef<RenameOwner | null>(null);
  const currentOwner = (): RenameOwner => {
    if (ownerRef.current?.identity !== identity) {
      ownerRef.current = { identity, editing: false, saving: false };
    }
    return ownerRef.current;
  };

  useLayoutEffect(() => {
    if (isEditing) {
      inputRef.current?.select();
    }
  }, [isEditing]);

  const handleStartEdit = () => {
    const owner = currentOwner();
    if (owner.editing || owner.saving || !onRename) {
      return;
    }
    owner.editing = true;
    setEditValue(name);
    setIsEditing(true);
  };

  const handleCancelRename = () => {
    currentOwner().editing = false;
    setIsEditing(false);
    setEditValue(name);
  };

  const handleSaveRename = async () => {
    const owner = currentOwner();
    // A ref blocks re-entry even before React commits the pending state.
    if (!owner.editing || owner.saving) {
      return;
    }
    const trimmed = editValue.trim();
    if (!trimmed || trimmed === name || !onRename) {
      handleCancelRename();
      return;
    }
    owner.saving = true;
    setIsSaving(true);
    try {
      await onRename(workspaceId, trimmed);
    } catch {
      // The mutation surfaces the error; close and allow a fresh edit to retry.
      if (committedIdentity.current === owner.identity) {
        setEditValue(name);
      }
    } finally {
      owner.editing = false;
      owner.saving = false;
      if (committedIdentity.current === owner.identity) {
        setIsEditing(false);
        setIsSaving(false);
      }
    }
  };

  return {
    isEditing,
    editValue,
    setEditValue,
    isSaving,
    inputRef,
    handleStartEdit,
    handleSaveRename,
    handleCancelRename,
  };
}
