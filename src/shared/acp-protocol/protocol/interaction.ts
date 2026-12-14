import type { QuestionValidation } from '@/shared/acp-protocol/question-validation';

/**
 * Option for AskUserQuestion.
 */
export interface AskUserQuestionOption {
  label: string;
  /** Transport value when the visible label differs from the provider choice. */
  value?: string;
  description: string;
}

/**
 * Question in AskUserQuestion input.
 */
export interface AskUserQuestion {
  id?: string;
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect?: boolean;
  optional?: boolean;
  /** Whether option questions accept an additional free-form answer. Defaults to true. */
  allowOther?: boolean;
  /** An optional form field displayed with its parent question, with its own answer ID. */
  companionNote?: { questionId: string; revealOnValue?: string };
  validation?: QuestionValidation;
}

/**
 * User question request for approval UI (Phase 11).
 */
export interface UserQuestionRequest {
  toolUseId?: string;
  delivery?: 'async';
  requestId: string;
  questions: AskUserQuestion[];
  /** Originating tool name (for targeted flows like ExitPlanMode). */
  toolName?: string;
  /** ACP option IDs mapped to answer labels for submitting the user's choice. */
  acpOptions?: Array<{
    optionId: string;
    name: string;
    kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
  }>;
  timestamp: string;
}

/**
 * Permission request for approval UI (Phase 9).
 */
export interface PermissionRequest {
  toolUseId?: string;
  requestId: string;
  toolName: string;
  /** Provider identity, distinct from the display label. */
  rawToolName?: string;
  toolInput: Record<string, unknown>;
  elicitation?: 'form' | 'url';
  timestamp: string;
  /** Plan content for ExitPlanMode requests (markdown) */
  planContent?: string | null;
  /** ACP permission options for multi-option UI. When present, frontend renders option buttons. */
  acpOptions?: Array<{
    optionId: string;
    name: string;
    kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
  }>;
}
