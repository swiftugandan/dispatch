import type { ChiefTurnInput, SpecialistStepInput, SpecialistStepOutput } from '@dispatch/contracts';
import type { ChiefActivities, TaskActivities } from '@dispatch/workflows';
import { runChiefTurnActivity } from './chiefTurn.js';
import { createLandingActivities } from './landing.js';
import { runSpecialistStep } from './specialistStep.js';
import type { AgentActivityDeps } from './taskContext.js';

export type { AgentActivityDeps } from './taskContext.js';
export { isTransientAgentError } from './specialistStep.js';

/** Every activity the task and chief workflows call, bound to the worker's dependencies. */
export function createAgentActivities(deps: AgentActivityDeps): TaskActivities & ChiefActivities {
  return {
    ...createLandingActivities(deps),
    runSpecialistStepActivity: (input: SpecialistStepInput): Promise<SpecialistStepOutput> =>
      runSpecialistStep(deps, input),
    runChiefTurnActivity: (input: ChiefTurnInput) => runChiefTurnActivity(deps, input),
  };
}
