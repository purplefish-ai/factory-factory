import {
  admitBatch,
  claimDueBatch,
  settleBatch,
} from '@/backend/services/agent-definition/resources/agent-batch-claim.accessor';
import { compareSlackTimestamps } from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import { configService } from '@/backend/services/config.service';
import {
  AgentEvaluationPipeline,
  type AgentEvaluationPorts,
} from './agent-event-evaluation.service';

export class AgentBatchEvaluationService {
  private readonly pipeline: AgentEvaluationPipeline;

  constructor(private readonly ports: AgentEvaluationPorts) {
    this.pipeline = new AgentEvaluationPipeline(ports);
  }

  async evaluateDue(signal: AbortSignal): Promise<void> {
    // A separate, bounded page keeps a continuous immediate backlog from starving batches.
    const limit = configService.getAgentRuntimeLimits().evaluationBatchSize;
    for (let index = 0; index < limit && !signal.aborted; index++) {
      const claim = await claimDueBatch(this.ports.now?.());
      if (!claim || signal.aborted) {
        return;
      }
      if (claim.evaluation?.status === 'MATCHED') {
        await admitBatch(claim, claim.evaluation.id);
        continue;
      }
      // Stable sort preserves receipt order when Slack timestamps are equal.
      const members = claim.members.toSorted((a, b) =>
        compareSlackTimestamps(a.payload.eventTs, b.payload.eventTs)
      );
      const { decision, retryable, retryAfterMs } = await this.pipeline.decide(
        claim,
        this.ports.now?.() ?? new Date(),
        signal,
        members
      );
      if (!signal.aborted) {
        await settleBatch(claim, decision, { now: this.ports.now?.(), retryable, retryAfterMs });
      }
    }
  }
}
