import elenaPortrait from '../assets/images/actor_chief_elena_1797797381091.jpg';
import soraPortrait from '../assets/images/actor_researcher_sora_1797797381113.jpg';
import marcusPortrait from '../assets/images/actor_architect_marcus_1797797380386.jpg';
import devonPortrait from '../assets/images/actor_builder_devon_1797797380712.jpg';
import nadiaPortrait from '../assets/images/actor_reviewer_nadia_1797797383125.jpg';
import type { ActorId } from '@dispatch/contracts';

export const ACTOR_PORTRAITS: Record<ActorId, string> = {
  elena: elenaPortrait,
  sora: soraPortrait,
  marcus: marcusPortrait,
  devon: devonPortrait,
  nadia: nadiaPortrait,
};
