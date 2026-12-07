import { configService } from '@/backend/services/config.service';
import { claudeAccountAccessor } from './resources/claude-account.accessor';
import { readClaudeAuthStatus } from './service/claude-account-auth';
import { canonicalClaudeProfile } from './service/claude-account-profile';
import { ClaudeAccountService } from './service/claude-account.service';

export type { ClaudeRuntimeContext } from './service/claude-account-profile';
export { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';

export function createClaudeAccountService(): ClaudeAccountService {
  return new ClaudeAccountService({
    ...claudeAccountAccessor,
    getNativeConfigDir: () => configService.getClaudeConfigDir(),
    getChildProcessEnv: () => configService.getChildProcessEnv(),
    canonicalize: canonicalClaudeProfile,
    readIdentity: readClaudeAuthStatus,
  });
}
export {
  exportClaudeAccountMetadata,
  resolveRestoredClaudeAccountId,
  restoreClaudeAccountMetadata,
} from './service/claude-account-backup';
