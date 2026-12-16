import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AGENT_CADENCE_LABELS, supportsAgentClockTime } from './agent-schedule';
import type { AgentCadence } from './types';

export interface AgentScheduleFieldsProps {
  cadence: AgentCadence;
  scheduledTime: string;
  onCadenceChange: (cadence: AgentCadence) => void;
  onScheduledTimeChange: (time: string) => void;
  disabled?: boolean;
}

export function AgentScheduleFields({
  cadence,
  scheduledTime,
  onCadenceChange,
  onScheduledTimeChange,
  disabled,
}: AgentScheduleFieldsProps) {
  const id = useId();
  return (
    <div className="@container/schedule">
      <div className="grid gap-4 @[26rem]/schedule:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor={`${id}-cadence`}>Schedule</Label>
          <Select
            value={cadence}
            onValueChange={(value) => {
              if (value in AGENT_CADENCE_LABELS) {
                onCadenceChange(value as AgentCadence);
              }
            }}
            disabled={disabled}
          >
            <SelectTrigger id={`${id}-cadence`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(AGENT_CADENCE_LABELS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {supportsAgentClockTime(cadence) && (
          <div className="min-w-0 space-y-2">
            <Label htmlFor={`${id}-time`}>Run time (optional)</Label>
            <Input
              id={`${id}-time`}
              type="time"
              value={scheduledTime}
              onChange={(event) => onScheduledTimeChange(event.target.value)}
              disabled={disabled}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function AgentFirstRunFields({
  runOnCreate,
  onChange,
  disabled,
}: {
  runOnCreate: boolean;
  onChange: (runOnCreate: boolean) => void;
  disabled: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">First run</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Label className="font-normal leading-snug">
          <input
            type="radio"
            name={name}
            value="immediate"
            checked={runOnCreate}
            onChange={() => onChange(true)}
            className="accent-primary"
          />
          Shortly after creation
        </Label>
        <Label className="font-normal leading-snug">
          <input
            type="radio"
            name={name}
            value="scheduled"
            checked={!runOnCreate}
            onChange={() => onChange(false)}
            className="accent-primary"
          />
          At the next scheduled time
        </Label>
      </div>
      <p className="text-xs text-muted-foreground">
        {runOnCreate
          ? 'The first run starts shortly after creation, then follows this schedule.'
          : 'The automation waits for the next scheduled time before creating a workspace.'}
      </p>
    </fieldset>
  );
}
