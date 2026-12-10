import { memo } from 'react';
import { MarkdownRenderer } from '@/client/features/markdown';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import { calculateTodoProgress } from '@/lib/todo-utils';
import type { AcpIdentifiedPlan } from '@/shared/acp-protocol/task-plan';
import { TodoItem } from './todo-item';
import type { TodoState } from './use-todo-tracker';

export interface TodoPanelProps {
  todoState: TodoState;
}

/** The latest task snapshot, displayed inline at the end of the conversation. */
export const TodoPanel = memo(function TodoPanel({ todoState }: TodoPanelProps) {
  if (todoState.todos.length === 0) {
    return null;
  }
  return (
    <ul aria-label="Tasks" className="my-4 space-y-2 rounded-xl border border-border/60 p-4">
      {withOccurrenceKeys(todoState.todos, (todo) => todo.content).map(({ item: todo, key }) => (
        <li key={key}>
          <TodoItem todo={todo} />
        </li>
      ))}
    </ul>
  );
});

export const IdentifiedPlanPanels = memo(function IdentifiedPlanPanels({
  plans,
}: {
  plans: AcpIdentifiedPlan[];
}) {
  return plans.map((plan) => {
    if (plan.type === 'items') {
      return (
        <TodoPanel
          key={plan.planId}
          todoState={{
            todos: plan.entries,
            ...calculateTodoProgress(plan.entries),
            lastUpdated: null,
          }}
        />
      );
    }
    if (!plan.content.trim()) {
      return null;
    }
    return (
      <section
        key={plan.planId}
        aria-label="Plan"
        className="my-4 min-w-0 rounded-xl border border-border/60 p-4"
      >
        <MarkdownRenderer content={plan.content} />
      </section>
    );
  });
});
