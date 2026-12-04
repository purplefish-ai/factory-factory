import type { ReactNode } from 'react';
import { ImageDropZone } from '@/client/components/image-drop-zone';
import type { ChatComposerView, ChatSessionView } from './workspace-chat-view-model';

interface WorkspaceChatImageDropZoneProps {
  workspaceId: string;
  sessionId: string | null;
  connected: boolean;
  sessionStatus: ChatSessionView['status'];
  chatCapabilities: ChatComposerView['capabilities'];
  inputDraftGeneration?: number;
  setInputAttachments: ChatComposerView['setAttachments'];
  inputRef: ChatComposerView['inputRef'];
  children: ReactNode;
}

export function WorkspaceChatImageDropZone(props: WorkspaceChatImageDropZoneProps) {
  return (
    <ImageDropZone
      dropIdentity={`${props.workspaceId}/${props.sessionId ?? 'none'}/${props.inputDraftGeneration ?? 0}`}
      disabled={
        !(props.sessionId && props.connected) ||
        props.sessionStatus.phase === 'loading' ||
        !props.chatCapabilities.attachments.enabled ||
        !props.chatCapabilities.attachments.kinds.includes('image')
      }
      label="Drop images to attach to your message"
      onAttachments={(attachments) => {
        props.setInputAttachments((previous) => [...previous, ...attachments]);
        props.inputRef.current?.focus();
      }}
    >
      {props.children}
    </ImageDropZone>
  );
}
